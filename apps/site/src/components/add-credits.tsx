import type { SubmitEvent } from 'react';
import { MIN_TOP_UP_CENTS, topUpFeeCents } from '@convex/lib/topUps';
import { observeSection } from '@/lib/analytics/client';
import { parseCreditCents, usdCents } from '@/lib/pricing/catalog';
import { cn } from '@/utils';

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
	const feeCents = creditCents === null ? null : topUpFeeCents(creditCents);
	const total = creditCents === null ? null : usdCents(creditCents + topUpFeeCents(creditCents));

	function submit(event: SubmitEvent) {
		event.preventDefault();

		if (creditCents !== null) onSubmit(creditCents);
	}

	return (
		<section
			ref={(section) => (section ? observeSection(section) : undefined)}
			className="mt-20"
			aria-labelledby="add-credits-heading"
			data-ph-capture-attribute-section="pricing_credits"
		>
			<h2 id="add-credits-heading" className="section-title">
				Add credits
			</h2>
			<p className="text-muted-foreground mt-3 text-base leading-relaxed">
				Buy AI usage without a subscription on Free, or top up Go. Credits expire one year after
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
						Minimum {usdCents(MIN_TOP_UP_CENTS)}
					</p>
				</div>
				<div>
					<dl className="grid grid-cols-[1fr_auto] gap-y-2 text-[15px]">
						<dt>Credits</dt>
						<dd className="text-right">{creditCents === null ? '-' : usdCents(creditCents)}</dd>
						<dt>Payment processing fee</dt>
						<dd className="text-right">{feeCents === null ? '-' : usdCents(feeCents)}</dd>
						<dt className="border-border border-t pt-2 font-medium">Total</dt>
						<dd className="border-border border-t pt-2 text-right font-medium">
							{total === null ? '-' : `${total} + tax`}
						</dd>
					</dl>
					<button
						type="submit"
						className={cn(buttonClass, 'mt-5 w-full')}
						aria-describedby="credit-payment-method"
						disabled={disabled || creditCents === null}
					>
						{busyLabel ??
							(chargesSavedMethod
								? `Pay ${total === null ? '' : `${total} + tax `}now`
								: 'Continue to checkout')}
					</button>
					<p id="credit-payment-method" className="text-muted-foreground mt-3 text-sm">
						{chargesSavedMethod
							? 'This charges your saved payment method right away, without a checkout page. You can change it in Manage billing.'
							: 'Checkout saves your payment method for future top-ups. It is only charged when you add credits.'}
					</p>
				</div>
			</form>
		</section>
	);
}
