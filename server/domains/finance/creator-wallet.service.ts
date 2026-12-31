/**
 * Creator wallet: what each creator has earned, what they can withdraw, and what has been held or paid.
 *
 * One table, creator_wallet_entries, in whole cents. A balance is the sum of its rows and is never stored.
 * Every row id is derived from what caused it (sale:12, refund:..., payout:...), so replaying a webhook,
 * a retry or a backfill cannot book the same money twice.
 *
 * Earnings arrive from two places and are copied in once each:
 *   bst_sales       store and track sales settled to the platform's Stripe account
 *   ledger_entries  bookings, deposits and royalties already credited to a USER account
 * Sales settled through Connect were paid to the creator by Stripe at the moment of sale, so they never enter.
 */
import { db } from '../../db.js';
import { StripeService, STRIPE_APP_TAG } from './stripe.service.js';

const DAY = 86_400_000;
/** New earnings wait this long, so an ordinary refund lands before the money has left. */
export const holdDays = () => {
  const n = Number(process.env.PAYOUT_HOLD_DAYS ?? 7);
  return Number.isFinite(n) && n >= 0 ? n : 7;
};

/** SQLite hands back 'YYYY-MM-DD HH:MM:SS' in UTC; node-postgres hands back a Date. */
export const toMs = (v: any): number => {
  if (v instanceof Date) return v.getTime();
  const t = Date.parse(typeof v === 'string' && /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d/.test(v) ? v.replace(' ', 'T') + 'Z' : v);
  return Number.isFinite(t) ? t : Date.now();
};

export type Entry = {
  id: string; userId: string; kind: string; amountCents: number; availableAtMs: number;
  description?: string; sessionId?: string | null; parentId?: string | null; createdAtMs?: number;
};

export async function addEntry(tx: any, e: Entry): Promise<void> {
  if (!Number.isSafeInteger(e.amountCents)) throw new Error(`Wallet amount must be whole cents (${e.id})`);
  await tx.run(
    `INSERT INTO creator_wallet_entries (id, user_id, kind, amount_cents, available_at_ms, description, session_id, parent_id, created_at_ms)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (id) DO NOTHING`,
    [e.id, e.userId, e.kind, e.amountCents, e.availableAtMs, e.description ?? null, e.sessionId ?? null, e.parentId ?? null, e.createdAtMs ?? Date.now()]);
}

/** Serialises everything that spends or takes back one creator's money until the transaction ends. */
export const lockCreator = (tx: any, userId: string) => tx.run('UPDATE users SET id = id WHERE id = ?', [userId]);

/** Copy in earnings that are not in the wallet yet. Safe to call as often as you like. */
export async function importEarnings(tx: any, userId: string): Promise<void> {
  const sales = await tx.all(
    `SELECT s.id, s.seller_revenue, s.stripe_session_id, s.created_at
     FROM bst_sales s LEFT JOIN creator_wallet_entries w ON w.id = 'sale:' || CAST(s.id AS TEXT)
     WHERE s.seller_id = ? AND s.status = 'completed' AND s.settlement = 'platform' AND w.id IS NULL`, [userId]);
  for (const s of sales) {
    const at = toMs(s.createdAt), cents = Math.round(Number(s.sellerRevenue) * 100);
    if (cents > 0) await addEntry(tx, { id: `sale:${s.id}`, userId, kind: 'sale', amountCents: cents, availableAtMs: at + holdDays() * DAY, description: 'Sale', sessionId: s.stripeSessionId, createdAtMs: at });
  }
  const credits = await tx.all(
    `SELECT e.id, e.amount, e.description, e.created_at, t.stripe_session_id, t.type
     FROM ledger_entries e JOIN ledger_transactions t ON t.id = e.transaction_id
     LEFT JOIN creator_wallet_entries w ON w.id = 'ledger:' || e.id
     WHERE e.user_id = ? AND e.account_type = 'USER' AND t.status = 'completed' AND w.id IS NULL`, [userId]);
  for (const c of credits) {
    const at = toMs(c.createdAt), cents = Math.round(Number(c.amount) * 100);
    // Old payout debits count straight away; money in waits out the hold.
    if (cents) await addEntry(tx, { id: `ledger:${c.id}`, userId, kind: c.type || 'earning', amountCents: cents, availableAtMs: cents > 0 ? at + holdDays() * DAY : 0, description: c.description, sessionId: c.stripeSessionId, createdAtMs: at });
  }
}

/** available can be negative: a refund that lands after a withdrawal is a debt the next earnings pay off. */
export async function balanceOf(tx: any, userId: string, now = Date.now()) {
  const r = await tx.get(
    `SELECT COALESCE(SUM(CASE WHEN available_at_ms <= ? THEN amount_cents ELSE 0 END), 0) AS available,
            COALESCE(SUM(CASE WHEN available_at_ms > ? THEN amount_cents ELSE 0 END), 0) AS pending,
            COALESCE(SUM(CASE WHEN kind = 'dispute_hold' THEN -amount_cents ELSE 0 END), 0) AS held
     FROM creator_wallet_entries WHERE user_id = ?`, [now, now, userId]);
  return { availableCents: Number(r?.available ?? 0), pendingCents: Number(r?.pending ?? 0), heldCents: Number(r?.held ?? 0) };
}

/** For display. Spending checks the balance again under lockCreator. */
export async function getWallet(userId: string) {
  await importEarnings(db, userId);
  return balanceOf(db, userId);
}

export const getEntries = (userId: string, limit = 200) => db.all<any>(
  'SELECT id, kind, amount_cents, available_at_ms, description, created_at_ms FROM creator_wallet_entries WHERE user_id = ? ORDER BY created_at_ms DESC LIMIT ?',
  [userId, limit]);

// ── Refunds and disputes ──────────────────────────────────────────────────────

/** Remember which Stripe payment paid for which checkout. Refunds and disputes only name the payment. */
export async function rememberPayment(session: any): Promise<void> {
  const pi = typeof session.payment_intent === 'string' ? session.payment_intent : session.payment_intent?.id;
  if (!pi) return;
  await db.run(
    'INSERT INTO creator_payments (payment_intent, session_id, gross_cents, created_at_ms) VALUES (?, ?, ?, ?) ON CONFLICT (payment_intent) DO NOTHING',
    [pi, session.id, session.amount_total ?? 0, Date.now()]);
}

/** Null when the payment belongs to one of the other V12 apps on this Stripe account. */
async function paymentFor(paymentIntent: any): Promise<{ sessionId: string; grossCents: number } | null> {
  const pi = typeof paymentIntent === 'string' ? paymentIntent : paymentIntent?.id;
  if (!pi) return null;
  const known = await db.get<any>('SELECT session_id, gross_cents FROM creator_payments WHERE payment_intent = ?', [pi]);
  if (known) return { sessionId: known.sessionId, grossCents: Number(known.grossCents) };
  // Paid before this table existed: ask Stripe.
  const session = await StripeService.findSessionByPaymentIntent(pi);
  if (!session || session.metadata?.app !== STRIPE_APP_TAG) return null;
  await rememberPayment({ ...session, payment_intent: pi });
  return { sessionId: session.id, grossCents: session.amount_total ?? 0 };
}

type Credit = { id: string; userId: string; amount: number; availableAtMs: number; outstanding: number };

/** Runs `fn` for every creator credit from one checkout, with each creator locked (in a fixed order) and up to date. */
async function eachCredit(sessionId: string, fn: (tx: any, credit: Credit) => Promise<void>, after?: (tx: any) => Promise<void>) {
  await db.transaction(async (tx: any) => {
    const owners = await tx.all(
      `SELECT seller_id AS uid FROM bst_sales WHERE stripe_session_id = ? AND seller_id IS NOT NULL
       UNION SELECT e.user_id AS uid FROM ledger_entries e JOIN ledger_transactions t ON t.id = e.transaction_id
       WHERE t.stripe_session_id = ? AND e.account_type = 'USER' AND e.user_id IS NOT NULL`, [sessionId, sessionId]);
    for (const uid of owners.map((o: any) => String(o.uid)).sort()) {
      await lockCreator(tx, uid);
      await importEarnings(tx, uid);
      const credits = await tx.all('SELECT id, amount_cents, available_at_ms FROM creator_wallet_entries WHERE user_id = ? AND session_id = ? AND parent_id IS NULL AND amount_cents > 0 ORDER BY id', [uid, sessionId]);
      for (const c of credits) {
        const adj = await tx.get('SELECT COALESCE(SUM(amount_cents), 0) AS n FROM creator_wallet_entries WHERE parent_id = ?', [c.id]);
        await fn(tx, { id: c.id, userId: uid, amount: Number(c.amountCents), availableAtMs: Number(c.availableAtMs), outstanding: Number(c.amountCents) + Number(adj?.n ?? 0) });
      }
    }
    await after?.(tx);
  });
}

/** charge.refunded: take back the creator's share of whatever has been refunded so far. */
export async function applyRefund(charge: any): Promise<void> {
  const pay = await paymentFor(charge.payment_intent);
  if (!pay) return;
  const gross = charge.amount || pay.grossCents, refunded = Math.min(charge.amount_refunded ?? 0, gross);
  if (!(gross > 0) || !(refunded > 0)) return;
  await eachCredit(pay.sessionId, async (tx, c) => {
    const done = -Number((await tx.get("SELECT COALESCE(SUM(amount_cents), 0) AS n FROM creator_wallet_entries WHERE parent_id = ? AND kind = 'refund'", [c.id]))?.n ?? 0);
    // amount_refunded is a running total, so book only the part not taken back yet, whatever order events arrive in.
    const take = Math.min(Math.round(c.amount * refunded / gross) - done, c.outstanding);
    if (take > 0) await addEntry(tx, { id: `refund:${c.id}:${refunded}`, userId: c.userId, kind: 'refund', amountCents: -take, availableAtMs: c.availableAtMs, description: 'Refunded to the buyer', sessionId: pay.sessionId, parentId: c.id });
  }, async (tx) => {
    // Fully refunded: the purchase no longer unlocks its download.
    if (refunded >= gross) await tx.run("UPDATE bst_sales SET status = 'refunded' WHERE stripe_session_id = ? AND status = 'completed'", [pay.sessionId]);
  });
}

const WON = ['won', 'warning_closed', 'prevented'];
/** charge.dispute.created / closed: hold the creator's share, then give it back if the dispute is won. */
export async function applyDispute(dispute: any): Promise<void> {
  const pay = await paymentFor(dispute.payment_intent);
  if (!pay || !(pay.grossCents > 0)) return;
  const share = Math.min(1, (dispute.amount ?? 0) / pay.grossCents);
  const won = WON.includes(dispute.status), lost = dispute.status === 'lost';
  await eachCredit(pay.sessionId, async (tx, c) => {
    const id = `dispute:${dispute.id}:${c.id}`;
    const seen = await tx.get('SELECT amount_cents FROM creator_wallet_entries WHERE id = ?', [id]);
    let held = -Number(seen?.amountCents ?? 0);
    if (!seen) {
      held = Math.min(Math.round(c.amount * share), c.outstanding);
      if (held <= 0) return;
      await addEntry(tx, { id, userId: c.userId, kind: 'dispute_hold', amountCents: -held, availableAtMs: c.availableAtMs, description: 'On hold: the buyer disputed this payment', sessionId: pay.sessionId, parentId: c.id });
    }
    if (won) await addEntry(tx, { id: `${id}:won`, userId: c.userId, kind: 'dispute_won', amountCents: held, availableAtMs: c.availableAtMs, description: 'Dispute won: hold released', sessionId: pay.sessionId, parentId: c.id });
    if (won || lost) await tx.run("UPDATE creator_wallet_entries SET kind = ? WHERE id = ? AND kind = 'dispute_hold'", [won ? 'dispute_closed' : 'dispute_lost', id]);
  });
}
