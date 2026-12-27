# motko.co.uk Marketing Site

> ⚠️ **NOT THE PUBLISHED SITE, AND NOT VERIFIED.** The live marketing copy is
> published from the website itself, not from this directory (Jacob, 7 Sep
> 2026), and no test holds these files to the charge. They were rewritten on
> 27 Dec 2026 for transaction-fee-only pricing (no monthly charge; 0.99% + 39.6p
> of the payment excluding VAT, no maximum; one free credit on a first Pay by
> Bank payment). If the charge changes again, read the numbers off
> `src/lib/pricing-facts.ts`, which derives them from `motkoFeePennies`, and
> never from this file. The published site needs the same change by hand.

Static marketing site for motko, to be deployed to motko.co.uk (separate from the motko.app product).

## Structure

- `index.html` - Homepage with "no monthly charge, first Pay by Bank payment has no fee" messaging, and
  the **only App Store link in either codebase** — motko.app is held to zero App
  Store references by `tests/regression/app-store-link.test.ts`, so if the
  listing moves, `site/index.html` is the one line to change.
- `pricing.html` - Full pricing page with the fee table and referral rewards
- `styles.css` - Basic styling for the marketing site

## Deployment

This site should be deployed to motko.co.uk using Vercel or similar static hosting.

Configure the deployment:
1. Set the root directory to `site/`
2. Deploy to motko.co.uk domain
3. No build step required (static HTML)

## Key Messaging

### Homepage
- "Your first Pay by Bank payment has no fee" and "no monthly charge"
- No "free while in early access" or similar open-ended claims
- No "beta" used to imply pricing

### Pricing Page
The pricing page publishes the complete fee structure. **Every figure on it is
derived from `src/lib/pricing-facts.ts`, which in turn computes them by calling
`motkoFeePennies`.** Do not edit a number on `pricing.html` by hand — change the
ladder in `src/lib/motko-fee.ts` and update the page to match what
`tests/regression/pricing-copy.test.ts` then reports.

**One fee:**
- 0.99% of the payment (excluding VAT) plus 39.6p, rounded to the nearest
  penny, **no maximum**
- **No payment-processing pass-through.** The fee is a stated price, never
  described as a mark-up on Stripe's price.

**Key points:**
- Charged on the job value **excluding VAT**
- Charged **per payment** — a job paid in stages is charged per stage
- Nothing charged until the contractor is paid
- The fee is fixed on the **payment** date, not the quote date
- motko is **not** VAT registered; fees are not VAT-inclusive

**Referral rewards:**
- 3 free credits per referral who sends their first quote
- After 5 successful referrals: 5 free credits per referral
- Credits stack and do not expire; up to 10 held at once

**Free credit rule:**
- A new trade gets one. A credit applies to **one Pay by Bank payment**, not a
  whole job, and waives the whole fee on it
- Cash and ordinary bank transfer have no fee and do not use a credit

## Deployment Sequencing

⚠️ **Important:** the site must never state a price the app does not display,
and vice versa. FEE-3 recorded this for the first reprice; FEE-9 inherits it,
and `tests/regression/pricing-copy.test.ts` now enforces it against
`motkoFeePennies` rather than trusting anyone to remember.

FEE-7's processing pass-through was **dropped** (#475), so this page no longer
describes one and there is no longer a code dependency holding the site back.

Still outstanding before this page goes live, both human rather than technical:
the founder notice email to existing contractors, and the accountant's sign-off
on the VAT wording. Both are recorded on #468.
