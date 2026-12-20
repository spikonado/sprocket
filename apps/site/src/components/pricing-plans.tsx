import { useEffect, useEffectEvent, useState } from 'react';
import { captureException, observeSection, setAnalyticsUser, track } from '@/lib/analytics/client';
import {
	billingRefusalMessage,
	clearCheckoutAttempt,
	fetchCheckoutStatus,
	fetchCustomerPortalUrl,
	fetchMySubscription,
	isTransientFailure,
	loadPricingSession,
	readCheckoutAttempt,
	signInForCheckout,
	signOutOfPricing,
	startCheckout
} from '@/lib/pricing/billing';
import {
	buildCreditPackCards,
	buildPlanCards,
	readPurchase,
	type PlanCard,
	type Purchase
} from '@/lib/pricing/catalog';
import type {
	BillingInterval,
	CheckoutStatus,
	MySubscription,
	PublicPricingCatalog
} from '@/lib/pricing/convex-types';
import { cn } from '@/utils';

type User = { id: string; email: string };

type Notice = { text: string; error: boolean; retryParams?: URLSearchParams };

const SUPPORT_EMAIL = 'aarav@usesprocket.dev';
const SUPPORT_HREF = `mailto:${SUPPORT_EMAIL}?subject=Sprocket%20billing%20support`;
const ACTIVATION_TIMEOUT_MS = 30_000;
const ACTIVATION_POLL_MS = 2_000;

// Dodo appends `payment_id`, `status` and `email` to the return URL.
const CHECKOUT_PARAMS = [
	'checkout',
	'tier',
	'interval',
	'pack',
	'sign_in',
	'payment_id',
	'status',
	'email'
];

const INTERVALS = ['monthly', 'annual'] as const;

const linkClass =
	'font-medium text-accent-strong underline decoration-accent-strong/30 underline-offset-4 disabled:opacity-60';

const ctaClass =
	'inline-flex min-h-11 items-center justify-center rounded-full px-4 py-2 text-sm font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-60';

const secondaryCtaClass = 'bg-foreground/6 hover:bg-foreground/10';

function CheckoutNotice({ subscription = false }: { subscription?: boolean }) {
	return (
		<p className="text-muted-foreground text-sm leading-relaxed [&_a]:font-medium [&_a]:underline [&_a]:underline-offset-3">
			{subscription && 'Subscriptions renew automatically until canceled. '}
			By continuing to checkout, you agree to the <a href="/terms">Terms of Service</a> and{' '}
			<a href="/refunds">Refund Policy</a> and acknowledge the <a href="/privacy">Privacy Policy</a>
			.
		</p>
	);
}

function purchaseId(purchase: Purchase): string {
	return 'pack' in purchase ? purchase.pack : purchase.tier;
}

function purchaseProps(purchase: Purchase) {
	return 'pack' in purchase
		? { pack: purchase.pack }
		: { plan: purchase.tier, interval: purchase.interval };
}

export default function PricingPlans({ catalog }: { catalog: PublicPricingCatalog | null }) {
	const [selectedInterval, setBillingInterval] = useState<BillingInterval>('monthly');
	const [user, setUser] = useState<User | null>(null);
	const [subscription, setSubscription] = useState<MySubscription | null>(null);
	const [loading, setLoading] = useState(true);
	const [busy, setBusy] = useState<{ buttonFor: string | null; label: string } | null>(null);
	const [notice, setNotice] = useState<Notice | null>(null);
	const [pending, setPending] = useState(false);

	const cards = buildPlanCards(catalog);
	const packs = catalog ? buildCreditPackCards(catalog) : [];
	const go = cards[1];
	const interval = go.prices.annual ? selectedInterval : 'monthly';

	const changesPlanInPortal =
		subscription !== null && subscription.tier !== 'free' && subscription.billingManaged;

	function fail(cause: unknown, fallback: string, retryParams?: URLSearchParams) {
		setBusy(null);
		const transient = isTransientFailure(cause);
		const message = transient ? cause.message : billingRefusalMessage(cause);
		setNotice({
			text: message ?? (cause instanceof Error ? cause.message : fallback),
			error: true,
			retryParams: transient ? retryParams : undefined
		});

		if (!message) captureException(cause, fallback);
	}

	async function loadAccount(): Promise<User | null> {
		const { user: current } = await loadPricingSession({ reload: true });
		setAnalyticsUser(current);
		setUser(current);
		setSubscription(current ? await fetchMySubscription() : null);

		return current;
	}

	async function purchaseConfirmedNotice(
		purchase: Purchase,
		status: CheckoutStatus
	): Promise<string | null> {
		if ('pack' in purchase) {
			if (status.creditsAdded !== true) return null;

			const pack = packs.find((card) => card.productId === purchase.pack);

			return pack
				? `${pack.usage} of AI usage was added to your account. It expires ${pack.expiresAfter} after purchase.`
				: 'Your credit pack was added to your account.';
		}

		if (!status.activated) return null;
		const current = await fetchMySubscription();
		setSubscription(current);

		return current.tier === purchase.tier
			? `${current.tierLabel} is active. You can manage billing anytime from this page.`
			: null;
	}

	async function recoverAttempt(signedInUser: User | null): Promise<boolean> {
		const attempt = signedInUser && readCheckoutAttempt(signedInUser.id);

		if (!attempt) return false;
		const { purchase } = attempt;

		const label =
			'pack' in purchase
				? null
				: (catalog?.plans.find((plan) => plan.id === purchase.tier)?.label ?? purchase.tier);

		const what = label ? `${label} subscription` : 'credit pack';
		setPending(true);
		setBusy({
			buttonFor: purchaseId(purchase),
			label: label ? `Confirming ${label}…` : 'Confirming…'
		});
		setNotice({ text: `Confirming your ${what}…`, error: false });
		const deadline = Date.now() + ACTIVATION_TIMEOUT_MS;

		while (Date.now() < deadline) {
			const status = await fetchCheckoutStatus(attempt.attemptId).catch(() => null);

			if (status?.status === 'awaiting_payment') {
				setBusy(null);
				setNotice({ text: `Your ${what} checkout is not paid yet.`, error: false });

				return true;
			}

			if (status?.status === 'failed') {
				clearCheckoutAttempt();
				setPending(false);
				setBusy(null);
				setNotice({
					text: 'Your previous checkout did not complete. You can start a new checkout below.',
					error: false
				});

				return true;
			}

			const confirmed = status && (await purchaseConfirmedNotice(purchase, status));

			if (confirmed) {
				clearCheckoutAttempt();
				setPending(false);
				setBusy(null);
				setNotice({ text: confirmed, error: false });

				if ('pack' in purchase) track('pricing_credits_added', { pack: purchase.pack });
				else track('pricing_subscription_activated', { plan: purchase.tier });

				return true;
			}

			await new Promise((resolve) => setTimeout(resolve, ACTIVATION_POLL_MS));
		}

		setBusy(null);
		setNotice({
			text: `We could not confirm your ${what} payment yet. Check again in a moment. No new purchase will be started.`,
			error: false
		});
		track('pricing_activation_timed_out', purchaseProps(purchase));

		return true;
	}

	async function checkout(purchase: Purchase, signedInUser: User | null) {
		setNotice(null);
		const buttonFor = purchaseId(purchase);

		if (!signedInUser) {
			setBusy({ buttonFor, label: 'Redirecting to sign in…' });
			signInForCheckout(purchase);

			return;
		}

		setBusy({ buttonFor, label: 'Starting checkout…' });
		const props = purchaseProps(purchase);
		track('pricing_checkout_started', props);

		try {
			const checkoutUrl = await startCheckout(purchase);
			setBusy({ buttonFor, label: 'Redirecting to checkout…' });
			track('pricing_checkout_redirected', props);
			window.location.assign(checkoutUrl);
		} catch (error) {
			track('pricing_checkout_failed', props);
			fail(error, 'Could not start checkout.');
			setPending(readCheckoutAttempt(signedInUser.id) !== null);

			if (billingRefusalMessage(error)) await loadAccount().catch(() => {});
		}
	}

	async function manageBilling(buttonFor: string | null = null) {
		setBusy({ buttonFor, label: 'Opening billing portal…' });

		try {
			window.location.assign(await fetchCustomerPortalUrl());
		} catch (error) {
			fail(error, 'Could not open the billing portal.');
		}
	}

	async function checkPaymentStatus() {
		try {
			if (!(await recoverAttempt(user))) {
				await loadAccount();
				setPending(false);
				setNotice({ text: 'Your billing status has been refreshed.', error: false });
			}
		} catch (error) {
			fail(error, 'Could not check the payment status.');
		}
	}

	async function signOut() {
		setBusy({ buttonFor: null, label: 'Signing out…' });

		try {
			await signOutOfPricing();
			setAnalyticsUser(null);
			setUser(null);
			setSubscription(null);
			setPending(false);
			setBusy(null);
			setNotice(null);
		} catch (error) {
			fail(error, 'Could not sign out. Please try again.');
		}
	}

	function selectInterval(next: BillingInterval) {
		setBillingInterval(next);
		track('pricing_interval_selected', { interval: next });
	}

	function selectPlan(card: PlanCard) {
		if (!card.isFree && changesPlanInPortal) {
			void manageBilling(card.id);

			return;
		}

		track('pricing_plan_selected', { plan: card.id, interval, signed_in: user !== null });

		if (card.isFree) window.location.assign('/#download');
		else void checkout({ tier: card.id, interval }, user);
	}

	function buyPack(productId: string) {
		track('pricing_credit_pack_selected', { pack: productId, signed_in: user !== null });
		void checkout({ pack: productId }, user);
	}

	function buttonLabel(card: PlanCard): string {
		if (busy?.buttonFor === card.id) return busy.label;

		if (card.isFree) return 'Start free';

		if (card.id === subscription?.tier)
			return subscription.billingManaged ? 'Manage billing' : 'Current plan';

		if (!card.prices[interval]) return 'Unavailable';

		return changesPlanInPortal ? `Switch to ${card.name}` : `Get ${card.name}`;
	}

	function buttonDisabled(card: PlanCard): boolean {
		if (card.isFree) return false;

		if (loading || busy) return true;

		if (card.id === subscription?.tier) return !subscription.billingManaged;

		return !card.prices[interval];
	}

	async function loadPage(params: URLSearchParams) {
		setNotice(null);
		setLoading(true);

		try {
			const signedInUser = await loadAccount();
			const purchase = readPurchase(params);

			if (params.get('checkout') === 'resume' && purchase) {
				// Never send the user back to sign-in from here, which would loop if the session cookie is lost.
				if (!signedInUser)
					throw new Error('Your sign-in could not be restored. Choose your purchase to try again.');
				await checkout(purchase, signedInUser);

				return;
			}

			if (params.get('sign_in') === 'failed') {
				track('pricing_sign_in_failed', {});
				setNotice({ text: 'Sign-in could not be completed. Try again.', error: true });
			} else if (params.get('checkout') === 'cancel') {
				clearCheckoutAttempt();
				track('pricing_checkout_cancelled', {});
				setNotice({ text: 'Checkout was cancelled. You can try again anytime.', error: false });

				return;
			}

			await recoverAttempt(signedInUser);
		} catch (error) {
			fail(error, 'Could not load your account.', params);
		} finally {
			setLoading(false);
		}
	}

	const initialize = useEffectEvent(loadPage);

	useEffect(() => {
		const url = new URL(window.location.href);
		const params = new URLSearchParams(url.search);
		const requestedInterval = params.get('interval');

		if (requestedInterval === 'annual') setBillingInterval('annual');
		CHECKOUT_PARAMS.forEach((name) => url.searchParams.delete(name));
		window.history.replaceState(window.history.state, '', url);

		void initialize(params);

		const onPageShow = (event: PageTransitionEvent) => {
			if (!event.persisted) return;
			setBusy(null);
			void initialize(new URLSearchParams());
		};

		window.addEventListener('pageshow', onPageShow);

		return () => window.removeEventListener('pageshow', onPageShow);
	}, []);

	const retryParams = notice?.retryParams;

	return (
		<>
			<section aria-label="Plans" data-ph-capture-attribute-section="pricing_plans">
				<div className="flex flex-col items-center text-center">
					{go.prices.annual && (
						<fieldset className="border-border/70 bg-surface inline-flex min-w-0 rounded-full border p-1">
							<legend className="sr-only">Billing interval</legend>
							{INTERVALS.map((value) => (
								<label key={value} className="cursor-pointer">
									<input
										className="peer sr-only"
										type="radio"
										name="billing-interval"
										value={value}
										checked={interval === value}
										onChange={() => selectInterval(value)}
									/>
									<span className="text-muted-foreground peer-checked:bg-foreground peer-checked:text-background peer-focus-visible:ring-accent-strong flex flex-wrap items-center justify-center gap-x-2 rounded-full px-4 py-2 text-sm font-medium transition-colors peer-focus-visible:ring-2 sm:px-5">
										{value === 'monthly' ? 'Monthly' : 'Yearly'}
										{value === 'annual' && go.annualDiscountPercent > 0 && (
											<span className="text-xs">Save {go.annualDiscountPercent}%</span>
										)}
									</span>
								</label>
							))}
						</fieldset>
					)}

					{notice && (
						<p
							className={cn(
								'mt-6 max-w-2xl rounded-xl border px-4 py-3 text-left text-sm',
								notice.error
									? 'border-red-300/70 bg-red-50 text-red-900'
									: 'border-accent/25 bg-accent-soft text-foreground'
							)}
							role={notice.error ? 'alert' : 'status'}
						>
							{notice.text}
							{retryParams && (
								<>
									{' '}
									<button
										type="button"
										className={linkClass}
										disabled={!!busy}
										onClick={() => void loadPage(retryParams)}
									>
										Try again
									</button>
								</>
							)}
						</p>
					)}

					{user && pending && (
						<div className="mt-4 flex flex-wrap items-center justify-center gap-3 text-sm">
							<p className="text-muted-foreground w-full">
								Your payment is not confirmed yet. If you are stuck, email{' '}
								<a className={linkClass} href={SUPPORT_HREF}>
									{SUPPORT_EMAIL}
								</a>
								.
							</p>
							<button
								type="button"
								className={linkClass}
								disabled={!!busy}
								onClick={() => void checkPaymentStatus()}
							>
								Check payment status
							</button>
						</div>
					)}

					{user && (
						<div className="text-muted-foreground mt-4 flex flex-wrap items-center justify-center gap-3 text-sm">
							<p>
								Signed in as <span className="text-foreground">{user.email}</span>
								{subscription && subscription.tier !== 'free' && (
									<>
										. Current plan:{' '}
										<span className="text-foreground">{subscription.tierLabel}</span>
									</>
								)}
							</p>
							<button
								type="button"
								className={linkClass}
								disabled={!!busy}
								onClick={() => void signOut()}
							>
								Sign out
							</button>
							{subscription?.billingManaged && (
								<>
									<button
										type="button"
										className={linkClass}
										disabled={!!busy}
										onClick={() => void manageBilling()}
									>
										Manage billing
									</button>
									<a className={linkClass} href={SUPPORT_HREF}>
										Billing support
									</a>
								</>
							)}
						</div>
					)}
				</div>

				<div className="bg-surface mt-8 grid overflow-hidden rounded-3xl border md:grid-cols-2">
					{cards.map((card) => {
						const price = card.prices[interval];
						const yearly = interval === 'annual';

						return (
							<article
								key={card.id}
								className={cn(
									'relative row-span-4 grid min-w-0 grid-rows-subgrid gap-y-5 p-6 lg:p-10',
									!card.isFree && 'bg-accent-soft/60 border-t md:border-t-0 md:border-l'
								)}
							>
								<svg
									aria-hidden="true"
									viewBox="0 0 160 100"
									fill="none"
									stroke="currentColor"
									strokeWidth="2"
									className={cn(
										'absolute top-0 right-0 w-1/3',
										card.isFree ? 'text-foreground/20' : 'text-accent-strong/55'
									)}
								>
									<path d="M160 24h-46L84 54H46M160 36h-40L90 66H72M126 0l-12 12H80L60 32H26" />
									<circle cx="42" cy="54" r="4" />
									<circle cx="68" cy="66" r="4" />
									<circle cx="22" cy="32" r="4" />
									{!card.isFree && (
										<path d="M160 48h-34L96 78h-8m-8 0a4 4 0 1 0 8 0a4 4 0 1 0-8 0M76 0 56 20H44m-8 0a4 4 0 1 0 8 0a4 4 0 1 0-8 0" />
									)}
								</svg>
								<h2 className="text-3xl font-[550] tracking-tight">{card.name}</h2>
								<div>
									<p className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
										<span className="text-5xl font-[550] tracking-[-0.05em]">
											{(yearly ? card.annualPerMonth : price) ?? '$5'}
										</span>
										<span className="text-muted-foreground text-sm">
											{card.isFree ? 'No credit card required' : 'per month'}
											{!card.isFree && yearly && `, billed ${price} yearly`}
										</span>
									</p>
									<p className="mt-4">{card.description}</p>
								</div>
								<button
									type="button"
									className={cn(
										ctaClass,
										card.isFree
											? 'border-foreground/35 hover:bg-foreground/5 border'
											: 'bg-foreground text-background hover:bg-foreground/90'
									)}
									disabled={buttonDisabled(card)}
									onClick={() => selectPlan(card)}
								>
									{buttonLabel(card)}
								</button>
								{!card.isFree && !changesPlanInPortal && <CheckoutNotice subscription />}
								<ul className="space-y-3 pt-2 text-[15px]">
									{card.features.map((label) => (
										<li key={label} className="flex gap-2.5">
											<span className="text-accent-strong shrink-0" aria-hidden="true">
												✓
											</span>
											<span>{label}</span>
										</li>
									))}
								</ul>
							</article>
						);
					})}
				</div>
				<p className="text-muted-foreground mx-auto mt-5 max-w-2xl text-center text-sm text-balance">
					Both plans work in the desktop app, browser and terminal. You can also{' '}
					<a className={linkClass} href="/#open-source">
						build Sprocket from source
					</a>{' '}
					and self-host.
				</p>
			</section>

			{packs.length > 0 && (
				<section
					ref={(section) => (section ? observeSection(section) : undefined)}
					className="mt-20"
					aria-labelledby="credit-packs-heading"
					data-ph-capture-attribute-section="pricing_credit_packs"
				>
					<h2 id="credit-packs-heading" className="section-title">
						Credit packs
					</h2>
					<p className="text-muted-foreground mt-3 text-base leading-relaxed">
						Buy AI usage without a subscription on Free, or top up Go. Packs are one-time purchases.
					</p>
					<CheckoutNotice />
					<ul className="border-border divide-border mt-6 divide-y border-y" role="list">
						{packs.map((pack) => (
							<li
								key={pack.productId}
								className="flex flex-col gap-4 py-5 sm:flex-row sm:items-center sm:gap-6"
							>
								<div className="flex min-w-0 flex-1 flex-col gap-1 lg:flex-row lg:items-baseline lg:gap-8">
									<p
										id={`pack-${pack.productId}`}
										className="text-lg font-medium tracking-tight lg:w-64"
									>
										{pack.usage} of AI usage
									</p>
									<p className="text-muted-foreground text-sm">
										Expires {pack.expiresAfter} after purchase
									</p>
								</div>
								<button
									type="button"
									className={cn(ctaClass, secondaryCtaClass, 'w-full sm:w-48')}
									aria-describedby={`pack-${pack.productId}`}
									disabled={loading || !!busy}
									onClick={() => buyPack(pack.productId)}
								>
									{busy?.buttonFor === pack.productId ? busy.label : `Buy for ${pack.price}`}
								</button>
							</li>
						))}
					</ul>
				</section>
			)}
		</>
	);
}
