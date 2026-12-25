# Redesign feature inventory (taken from `main` @ b0eeee9, before any move)

Every action, link, banner, form and state on the seven screens, with where it lives after the redesign. "Kept" means the component and its behaviour are unchanged; only the surface around it moves.

## /dashboard (becomes the assistant home)

| Item | Today | New location |
|---|---|---|
| Header: company link, Sign out, nav (Chat, Business) | AppHeader | Monogram top right opens Settings; Sign out in Settings; Chat is Home itself; Business in Settings |
| Subscription / billing banners (`/settings#subscription`, `/settings#billing`) | top of dashboard | One slim row under the green block on Home |
| Free-allowance-spent panel (AllowanceSpentPanel) | dashboard | Same slim banner row on Home |
| Money hero ("owed to you", unsent drafts, uninvoiced work, "You're all square") | DashboardHero | Green hero block on Home, taps through to Money |
| Brand-new user: "Send your first quote" | dashboard empty state | Hi-vis panel on Home |
| Needs you: draft quotes to finish, accepted awaiting contract, accepted awaiting invoice | dashboard sections | Home "Needs you" panel + rows; See all opens `/jobs?filter=needs-you` |
| Create contract form, Create invoice form, Mark complete, Mark as paid | open on dashboard | Behind the row's action, on the job page Next step |
| Archive quote button | dashboard rows | Swipe plus visible Archive button on Jobs rows |
| Waiting on customers: outstanding quotes, contracts awaiting signature, unpaid invoices | dashboard | `/jobs?filter=with-customer`; unpaid invoices also on Money |
| Signed and declined contracts, archived contracts link (`/dashboard/archived-contracts`) | dashboard | Jobs "Signed" filter; archived-contracts link kept on Jobs |
| Links: `/jobs/new`, `/jobs?filter=completed`, `/jobs?filter=archived`, `/jobs` | dashboard | Home suggestions; Jobs filters |
| Customer links `/c/[id]`, `/i/[id]` | pipeline rows | Job page Documents section |

## /jobs

| Item | New location |
|---|---|
| Filters all / paid / completed / archived (`?filter=`) | Filter chips: Needs you, With customer, Signed, Done, Archived. `all`, `paid`, `completed`, `archived` URLs still resolve |
| New quote (`/jobs/new`) | Header action and Home suggestion |
| Job rows to `/jobs/[id]`, swipe to archive | Full-width rows; Archive also as a visible button |
| Ledger query link (`/ledger/query`) | Money |

## /jobs/[id]

Header, status banner (green, with copy-link fallback), timeline, Actions card, Create contract, Create invoice, Mark complete, Mark as paid, Refund, Send reminder, Withdraw contract, Share links (quote, contract, invoice), PDF downloads (quote, contract), statement of work, "How this quote was built" (`/run`), incomplete-capture card, payment stages, invoices section, costs section, P&L, push prompt, archive and restore: all kept. New layout: header, figure, one Next step panel (same source as the bottom bar), progress tracker, then Work / Money / Documents and activity sections, with archive, withdraw, refund and other rare actions behind an overflow menu, each with its existing confirmation.

## /money

Today: owed, overdue, paid in 30 days, unpaid list. Added: ledger, payouts and statements links, reminder action on overdue rows.

## /motko and /chat

`/motko` three options (new quote `/jobs/new`, add cost `/costs/voice`, change rates `/setup`) become the Home suggestions. `/chat` (ChatClient, chat cards, confirm cards, needs-attention) becomes Home. Both URLs redirect to `/dashboard` keeping query parameters.

## /settings

Subscription, Stripe Connect, payout details, billing, referral, support: each becomes a focused section behind a grouped list. Anchors `#subscription` and `#billing` keep working.
