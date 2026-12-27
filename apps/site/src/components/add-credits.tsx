import type { SubmitEvent } from 'react';
import { MIN_TOP_UP_CENTS, topUpFeeCents } from '@convex/lib/topUps';
import { observeSection } from '@/lib/analytics/client';
import { parseCreditCents, usdCents } from '@/lib/pricing/catalog';
import { cn } from '@/utils';

function observeCredits(section: HTMLElement | null) {
	if (section) return observeSection(section);
}

function creditSummary(cents: number) {
	const fee = topUpFeeCents(cents);

	return { credits: usdCents(cents), fee: usdCents(fee), total: `${usdCents(cents + fee)} + tax` };
}

export default function AddCredits({
	amount,
	onAmountChange,
	chargesSavedMethod,
	disabled,
	busyLabel,
	onSubmit,
	linkClass,
	buttonClass
}: {
	amount: string;
	onAmountChange: (amount: string) => void;
	chargesSavedMethod: boolean;
	disabled: boolean;
	busyLabel: string | null;
	onSubmit: (creditCents: number) => void;
	linkClass: string;
	buttonClass: string;
}) {
	const creditCents = parseCreditCents(amount);
	const summary = creditCents === null ? null : creditSummary(creditCents);
	const payLabel = summary ? `Pay ${summary.total} now` : 'Pay now';

	function submit(event: SubmitEvent) {
		event.preventDefault();

		if (!disabled && creditCents !== null) onSubmit(creditCents);
	}

	return (
		<section
			ref={observeCredits}
			className="mt-20"
			aria-labelledby="add-credits-heading"
			data-ph-capture-attribute-section="pricing_credits"
		>
			<h2 id="add-credits-heading" className="section-title">
				Add credits
			</h2>
			<p className="text-muted-foreground mt-3 text-base leading-relaxed">
				Use credits on Free or after you use up your Go allowance. Credits expire one year after
				payment.{' '}
				<a className={linkClass} href="/refunds">
					Refund policy
				</a>
			</p>
			<form
				className="border-border mt-6 grid grid-cols-1 gap-6 border-y py-6 sm:grid-cols-2 sm:gap-12"
				onSubmit={submit}
			>
				<div>
					<label htmlFor="credit-amount" className="text-sm font-medium">
						Amount in US dollars
					</label>
					<div className="border-border focus-within:ring-accent-strong bg-surface mt-2 flex items-center rounded-xl border px-4 focus-within:ring-2">
						<span className="text-muted-foreground text-2xl" aria-hidden="true">
							$
						</span>
						<input
							id="credit-amount"
							className="min-w-0 flex-1 bg-transparent py-3 pl-1 text-2xl font-medium tracking-tight outline-none"
							type="text"
							inputMode="decimal"
							autoComplete="off"
							value={amount}
							readOnly={disabled}
							aria-invalid={creditCents === null}
							aria-describedby="credit-minimum"
							onChange={(event) => onAmountChange(event.target.value)}
						/>
					</div>
					<p
						id="credit-minimum"
						className={cn(
							'mt-2 text-sm',
							creditCents === null ? 'text-red-800' : 'text-muted-foreground'
						)}
					>
						Minimum {usdCents(MIN_TOP_UP_CENTS)}. Use up to two decimal places.
					</p>
				</div>
				<div>
					<dl className="grid grid-cols-[1fr_auto] gap-y-2 text-[15px]">
						<dt>Credits</dt>
						<dd className="text-right">{summary?.credits ?? '-'}</dd>
						<dt>Payment processing fee</dt>
						<dd className="text-right">{summary?.fee ?? '-'}</dd>
						<dt className="border-border border-t pt-2 font-medium">Total</dt>
						<dd className="border-border border-t pt-2 text-right font-medium" aria-live="polite">
							{summary?.total ?? '-'}
						</dd>
					</dl>
					<button
						type="submit"
						className={cn(buttonClass, 'mt-5 w-full')}
						aria-describedby="credit-payment-method"
						disabled={disabled || creditCents === null}
					>
						{busyLabel ?? (chargesSavedMethod ? payLabel : 'Continue to checkout')}
					</button>
					<p id="credit-payment-method" className="text-muted-foreground mt-3 text-sm">
						{chargesSavedMethod
							? 'Pay now charges your saved payment method immediately. To change it first, choose Manage billing.'
							: 'Checkout saves your payment method for future top-ups. Credits never refill automatically.'}
					</p>
				</div>
			</form>
		</section>
	);
}
