# Creator payouts: audit and switch-on guide, 31 Dec 2026

## What was wrong
| # | Problem | Now |
|---|---|---|
| 1 | Store and track sales never reached a balance a creator could withdraw. The withdraw button checked `users.balance`, which no sale ever added to, so every request failed | One wallet per creator, fed by sales, bookings, deposits and royalties |
| 2 | An admin pressing "Mark as Completed" told the creator they were paid. No money was sent | The button sends a real Stripe transfer. Old requests need a payment reference |
| 3 | Three separate withdraw routes used two different balances. One could spend the same money twice | All three use one service, with a lock on the creator |
| 4 | `PayoutService` sent the transfer before booking it, with no idempotency key | Money is reserved first, sent with a key, and checked again after a timeout |
| 5 | Refunds and disputes did not touch creator earnings, and a refunded buyer kept the download | Share taken back or held, download locked on a full refund |
| 6 | Connect status waited for an event Stripe does not send to this webhook | Asked for directly |
| 7 | Direct sales through Connect were recorded like ordinary sales. A wallet would have paid those creators twice | Marked `connect` and left out |
| 8 | `/api/artist/earnings` failed for every artist (missing column), and `/api/marketplace/vendor/payouts` failed for everyone (missing table) | Both work |

The Stripe webhook already rejected forged events. Tests now also cover unsigned events, old replays and a missing secret.

## How money moves
Sale → creator's share enters the wallet → clears after 7 days → creator withdraws → admin sends → Stripe pays their bank.
Commission rates are unchanged. All amounts are whole cents. The minimum is the creator's own threshold, never under $10.

## Switching it on (in this order)
1. Stripe Dashboard → Connect: turn it on and finish the platform profile. Choose Express accounts.
2. Stripe Dashboard → Webhooks → the SonicStream endpoint: add `charge.refunded`, `charge.dispute.created`, `charge.dispute.closed`, `transfer.created`, `transfer.reversed`. **Without these, refunds do not come off creator balances.** The boot log names any that are missing.
3. Merge this branch. The database changes run at boot. Payouts stay off.
4. Check old sales marked `review`: `SELECT * FROM bst_sales WHERE settlement = 'review'`. Set each to `platform` (owed) or `connect` (already paid).
5. Try one small payout in Stripe test mode.
6. Set `PAYOUTS_ENABLED=1` on Render.

Keep enough in the Stripe balance to cover payouts. If it runs short, the payout waits and nothing is lost.
Turning it off again is `PAYOUTS_ENABLED=0`; balances are untouched.

## Not covered
- Event tickets are booked entirely to the platform. Organisers are credited nothing.
- Affiliate commissions are recorded but not paid, and a refund does not reverse them.
- A refund or dispute on a direct (Connect) sale is not taken from the creator automatically.
- The ledger's admin revenue totals still show sales before refunds.
- A booking deposit clears after 7 days even if the event is later than that.
- A balance typed into `users.balance` by an admin can no longer be withdrawn.
