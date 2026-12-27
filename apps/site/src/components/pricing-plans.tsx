import { useEffect, useEffectEvent, useState } from 'react';
import AddCredits from '@/components/add-credits';
import { captureException, setAnalyticsUser, track } from '@/lib/analytics/client';
import {
	billingRefusalMessage,
	chargeSavedPaymentMethod,
	clearPurchaseAttempt,
	fetchCustomerPortalUrl,
	fetchMySubscription,
	fetchPurchaseStatus,
	isTransientFailure,
	loadPricingSession,
	readPurchaseAttempt,
	signInForCheckout,
	signOutOfPricing,
	startCheckout
} from '@/lib/pricing/billing';
import {
	buildPlanCards,
	readPurchase,
	usdCents,
	type PlanCard,
	type Purchase
} from '@/lib/pricing/catalog';
import type {
	BillingInterval,
	CheckoutStatus,
	MySubscription,
	PublicPricingCatalog,
	TopUpStatus
} from '@/lib/pricing/convex-types';
import { cn } from '@/utils';

type User = { id: string; email: string };

type Notice = { text: string; error: boolean; retryParams?: URLSearchParams };

const SUPPORT_EMAIL = 'aarav@usesprocket.dev';
const SUPPORT_HREF = `mailto:${SUPPORT_EMAIL}?subject=Sprocket%20billing%20support`;
const ACTIVATION_TIMEOUT_MS = 30_000;
const ACTIVATION_POLL_MS = 2_000;
const CREDITS_BUTTON = 'credits';

// Dodo appends `payment_id`, `status` and `email` to the return URL.
const CHECKOUT_PARAMS = [
	'checkout',
	'tier',
	'interval',
	'credits',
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

const primaryCtaClass = 'bg-foreground text-background hover:bg-foreground/90';

function revealNotice(notice: HTMLElement | null) {
	notice?.scrollIntoView({ block: 'nearest' });
}

function purchaseId(purchase: Purchase): string {
	return 'creditCents' in purchase ? CREDITS_BUTTON : purchase.tier;
}

function purchaseProps(purchase: Purchase) {
	return 'creditCents' in purchase
		? { credits_usd: purchase.creditCents / 100 }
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
	const [creditAmount, setCreditAmount] = useState('10');

	const cards = buildPlanCards(catalog);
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

	async function loadAccount() {
		const { user: current } = await loadPricingSession({ reload: true });
		setAnalyticsUser(current);
		setUser(current);
		const currentSubscription = current ? await fetchMySubscription() : null;
		setSubscription(currentSubscription);

		return { user: current, subscription: currentSubscription };
	}

	async function purchaseConfirmedNotice(
		purchase: Purchase,
		status: CheckoutStatus | NonNullable<TopUpStatus>
	): Promise<string | null> {
		if ('creditCents' in purchase) {
			if (!status.creditsAdded) return null;
			await fetchMySubscription()
				.then(setSubscription)
				.catch(() => {});

			return `We added ${usdCents(purchase.creditCents)} in credits to your account. They expire one year after payment.`;
		}

		if (!('activated' in status) || !status.activated) return null;
		const current = await fetchMySubscription();
		setSubscription(current);

		return current.tier === purchase.tier
			? `${current.tierLabel} is active. You can manage billing anytime from this page.`
			: null;
	}

	async function recoverAttempt(signedInUser: User | null): Promise<boolean> {
		const attempt = signedInUser && readPurchaseAttempt(signedInUser.id);

		if (!attempt) return false;
		const { purchase } = attempt;

		const purchaseLabel =
			'creditCents' in purchase
				? `${usdCents(purchase.creditCents)} credit purchase`
				: `${cards.find((card) => card.id === purchase.tier)?.name ?? purchase.tier} subscription`;

		if ('creditCents' in purchase) setCreditAmount(String(purchase.creditCents / 100));
		setPending(true);
		setBusy({ buttonFor: purchaseId(purchase), label: 'Confirming…' });
		setNotice({ text: `Confirming your ${purchaseLabel}…`, error: false });
		const deadline = Date.now() + ACTIVATION_TIMEOUT_MS;

		while (Date.now() < deadline) {
			const status = await fetchPurchaseStatus(attempt).catch(() => null);

			if (status?.status === 'awaiting_payment') {
				setBusy(null);
				setNotice({ text: `You haven't paid for your ${purchaseLabel} yet.`, error: false });

				return true;
			}

			if (status?.status === 'failed') {
				clearPurchaseAttempt();
				setPending(false);
				setBusy(null);
				setNotice({
					text:
						attempt.method === 'saved'
							? 'The payment did not go through, so no credits were added. Try again, or update your payment method in Manage billing.'
							: 'Your previous checkout did not complete. You can start a new checkout below.',
					error: attempt.method === 'saved'
				});
				await loadAccount().catch(() => {});

				return true;
			}

			const confirmed = status && (await purchaseConfirmedNotice(purchase, status));

			if (confirmed) {
				clearPurchaseAttempt();
				setPending(false);
				setBusy(null);
				setNotice({ text: confirmed, error: false });

				if ('creditCents' in purchase) {
					track('pricing_credits_added', { credits_usd: purchase.creditCents / 100 });
				} else track('pricing_subscription_activated', { plan: purchase.tier });

				return true;
			}

			await new Promise((resolve) => setTimeout(resolve, ACTIVATION_POLL_MS));
		}

		setBusy(null);
		setNotice({
			text: `We couldn't confirm your ${purchaseLabel}. Check the payment status again in a moment. This won't charge you again.`,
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
			setPending(readPurchaseAttempt(signedInUser.id) !== null);

			if (billingRefusalMessage(error)) await loadAccount().catch(() => {});
		}
	}

	async function chargeSavedMethod(creditCents: number, signedInUser: User) {
		setNotice(null);
		setBusy({ buttonFor: CREDITS_BUTTON, label: 'Charging your payment method…' });

		try {
			await chargeSavedPaymentMethod(creditCents);
		} catch (error) {
			const refused = billingRefusalMessage(error);

			if (refused || !readPurchaseAttempt(signedInUser.id)) {
				if (refused) clearPurchaseAttempt();
				track('pricing_checkout_failed', { credits_usd: creditCents / 100 });
				fail(error, 'Could not add credits.');

				if (refused) await loadAccount().catch(() => {});

				return;
			}

			// The charge may have gone through, so find out below instead of offering to pay again.
			if (!isTransientFailure(error)) captureException(error, 'Could not confirm a top-up charge.');
		}

		if (await recoverAttempt(signedInUser)) return;
		setBusy(null);
		setNotice({
			text: 'Could not confirm the payment. Check your credit balance before trying again.',
			error: true
		});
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

	const chargesSavedMethod = user !== null && subscription?.hasSavedPaymentMethod === true;

	function addCredits(creditCents: number) {
		track('pricing_credits_selected', {
			credits_usd: creditCents / 100,
			method: chargesSavedMethod ? 'saved' : 'checkout',
			signed_in: user !== null
		});

		if (chargesSavedMethod) void chargeSavedMethod(creditCents, user);
		else void checkout({ creditCents }, user);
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
			const { user: signedInUser, subscription: current } = await loadAccount();
			const purchase = readPurchase(params);

			if (params.get('checkout') === 'resume' && purchase) {
				if ('creditCents' in purchase) setCreditAmount(String(purchase.creditCents / 100));

				// Never send the user back to sign-in from here, which would loop if the session cookie is lost.
				if (!signedInUser)
					throw new Error('Your sign-in could not be restored. Choose your purchase to try again.');

				if ('creditCents' in purchase && current?.hasSavedPaymentMethod) {
					setNotice({
						text: 'You are signed in. Review the total under Add credits, then pay with your saved payment method.',
						error: false
					});

					return;
				}

				await checkout(purchase, signedInUser);

				return;
			}

			if (params.get('sign_in') === 'incomplete') {
				track('pricing_sign_in_failed', { reason: 'incomplete' });
				setNotice({ text: 'Sign-in was cancelled or expired. Try again.', error: false });
			} else if (params.get('sign_in') === 'failed') {
				track('pricing_sign_in_failed', { reason: 'error' });
				setNotice({ text: 'Sign-in could not be completed. Try again.', error: true });
			} else if (params.get('checkout') === 'cancel') {
				clearPurchaseAttempt();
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
							key={notice.text}
							ref={revealNotice}
							className={cn(
								'mt-6 max-w-2xl scroll-mt-28 rounded-xl border px-4 py-3 text-left text-sm',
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
										card.isFree ? 'text-foreground/20 max-lg:hidden' : 'text-accent-strong/55'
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
									{!card.isFree && (
										<p className="text-muted-foreground mt-2 text-sm">
											Renews automatically until canceled.{' '}
											<a className={linkClass} href="/refunds">
												Cancellation and refunds
											</a>
										</p>
									)}
								</div>
								<button
									type="button"
									className={cn(
										ctaClass,
										card.isFree
											? 'border-foreground/35 hover:bg-foreground/5 border'
											: primaryCtaClass
									)}
									disabled={buttonDisabled(card)}
									onClick={() => selectPlan(card)}
								>
									{buttonLabel(card)}
								</button>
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

			{catalog?.topUpsAvailable && (
				<AddCredits
					amount={creditAmount}
					onAmountChange={setCreditAmount}
					chargesSavedMethod={chargesSavedMethod}
					disabled={loading || !!busy}
					busyLabel={busy?.buttonFor === CREDITS_BUTTON ? busy.label : null}
					onSubmit={addCredits}
					linkClass={linkClass}
					buttonClass={cn(ctaClass, primaryCtaClass)}
				/>
			)}
		</>
	);
}
