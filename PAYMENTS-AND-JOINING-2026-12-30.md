# Payments and joining: audit trail, 30 Dec 2026

Every item was found in the live code. "Test" means it is covered by `server/routes/__tests__/payments.postgres.test.ts`,
which runs the real migrations and signed Stripe events on Postgres 16.

| # | Problem | Fix | Test |
|---|---|---|---|
| 1 | No SonicStream webhook existed in the live Stripe account, so no payment could ever activate anything | Boot check logs the account and shouts if the webhook is missing or under-subscribed; endpoint registered at deploy | |
| 2 | A webhook event that failed once was marked as seen and never retried | Failed events are retried by Stripe and handlers are idempotent | yes |
| 3 | Paid single-track, direct-sale and event-ticket checkouts were dropped: money taken, nothing delivered | Each is fulfilled; an unknown paid checkout now fails loudly | yes |
| 4 | "Pay deposit" charged nobody but credited the artist's withdrawable wallet | Opens a Stripe checkout; credited only on confirmed payment | yes |
| 5 | Downloads unlocked when a checkout was opened, not paid; one direct sale unlocked a track for everybody | Completed purchase by that buyer required | yes |
| 6 | Print orders credited the print cost to the buyer's wallet, and crashed on Postgres | Booked to the platform; crash removed | yes |
| 7 | Direct-sale price came from the browser | Server enforces the asking price as the minimum | |
| 8 | Unpaid (`incomplete`) subscriptions granted Pro; an old subscription ending cancelled the new one; portal upgrades did not change the tier | Status, subscription id and price now decide | yes |
| 9 | A subscriber could check out again and be billed twice | 409, sent to Manage Billing | yes |
| 10 | Sibling V12 apps' checkouts on the shared Stripe account were processed as ours | All sessions tagged `app=sonicstream`; others ignored | yes |
| 11 | Payout requests crashed on Postgres and could spend a balance twice; a rejection could refund twice | One transaction with the balance test inside it | yes |
| 12 | Admin login accepted Firebase only, which the app no longer uses | Accepts our own login; role still read from the database | yes |
| 13 | Any member could change any booking, sign any contract, or read any booking invoice | Participants only | yes |
| 14 | Paying members were treated as free by the tier gates | Plan loaded with the user | |
| 15 | No password reset existed | Emailed single-use link, one hour | yes |
| 16 | An old account with no password could be claimed by anyone who knew the email | Owner must use the emailed link | yes |
| 17 | Referral codes were read at sign-up and discarded | Recorded and counted; commission paid once | yes |
| 18 | Page loads counted toward the sign-in limit, locking out shared networks | Only attempts count | |
| 19 | Sign-up form led with a dead Google button | Removed; password rule shown | |
| 20 | camelCase aliases and snake_case reads returned nothing on Postgres | Quoted / corrected | partly |
| 21 | CI demanded zero type errors, never passed, and so never ran the tests; 11 tests were stale | New type errors block; old ones listed and may only fall; tests repaired | |
| 22 | SonicStream never contacted the V12 Multimedia hub, did not list it, and linked eight sibling apps at old or wrong addresses | Signed member-joined and subscription events (no personal details), a boot check that proves the link, hub listed, addresses corrected | yes |
| 23 | SonicStream and V12 OS had no working link: V12 OS approved SonicStream but held no shared key, and SonicStream spoke a different protocol | V12 OS signed transit implemented both ways; checked against V12 OS's own signing code and inbound route | yes |

## Known, not changed
- The hub verifies and acknowledges SonicStream's events but does not store or display them yet.
- Refunds issued in Stripe do not yet revoke a purchase or reverse a commission.
- Print fulfilment is simulated: no order is sent to a printer. Print prices also still come from the browser.
- Some dashboards show made-up sample figures (Revenue Dashboard business view, Direct Sales Hub).
- No user has the admin role yet.
