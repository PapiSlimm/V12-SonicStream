/**
 * Creator payouts through Stripe Connect Express. The ONLY code that sends creators money.
 *
 *   pending ──approve──▶ processing ──transfer made──▶ completed ──Stripe reverses it──▶ reversed
 *      │                    ├─ Stripe says no ─▶ failed (money back in the wallet)
 *      └─reject─▶ failed    └─ no clear answer ─▶ stays processing until reconcile() finds out
 *
 * The amount leaves the wallet when the payout is requested, under a lock on the creator, so two requests can
 * never spend the same money. A transfer is sent with an idempotency key, so a repeat cannot pay twice.
 * Everything is off unless PAYOUTS_ENABLED=1 and Stripe is configured.
 */
import { randomUUID } from 'crypto';
import { db } from '../../db.js';
import { AppError } from '../../middleware/error.js';
import { eventBus, EVENTS } from '../../services/EventBus.js';
import { notify, notifyAdmins } from '../social/notification.service.js';
import { StripeService } from './stripe.service.js';
import { addEntry, balanceOf, getWallet, holdDays, importEarnings, lockCreator } from './creator-wallet.service.js';

export const payoutsEnabled = () => process.env.PAYOUTS_ENABLED === '1' && !!process.env.STRIPE_SECRET_KEY;
const autoApprove = () => process.env.PAYOUTS_AUTO_APPROVE === '1';
const OFF = 'Withdrawals are not switched on yet. Your earnings are safe and will be here when they are.';
const usd = (cents: number) => `$${(cents / 100).toFixed(2)}`;
const FLOOR_CENTS = 1000;

/** Dollars from a form to whole cents. Refuses fractions of a cent instead of rounding someone's money. */
export function toCents(amount: unknown): number {
  const n = Number(amount), cents = Math.round(n * 100);
  if (!Number.isSafeInteger(cents) || cents <= 0 || Math.abs(n * 100 - cents) > 1e-6) throw new AppError('Enter an amount in dollars and cents.', 400);
  return cents;
}

export class PayoutService {
  static assertEnabled() { if (!payoutsEnabled()) throw new AppError(OFF, 503); }

  // ── Connect ────────────────────────────────────────────────────────────────

  static async startOnboarding(userId: string): Promise<string> {
    this.assertEnabled();
    const user = await db.get<any>('SELECT email, stripe_account_id FROM users WHERE id = ?', [userId]);
    if (!user) throw new AppError('User not found', 404);
    let accountId = user.stripeAccountId;
    if (!accountId) {
      // Keyed by creator, so a double click gets the same Stripe account back.
      const account = await StripeService.createConnectAccount(userId, user.email);
      await db.run('UPDATE users SET stripe_account_id = ? WHERE id = ? AND stripe_account_id IS NULL', [account.id, userId]);
      accountId = (await db.get<any>('SELECT stripe_account_id FROM users WHERE id = ?', [userId]))!.stripeAccountId;
    }
    return (await StripeService.createOnboardingLink(accountId, 'dashboard/revenue')).url;
  }

  /** Stripe sends a creator's account.updated only to a separate Connect webhook, so ask Stripe directly. */
  static async refreshConnect(userId: string) {
    const user = await db.get<any>('SELECT stripe_account_id FROM users WHERE id = ?', [userId]);
    if (!user?.stripeAccountId) return { connected: false, ready: false };
    return { connected: true, ready: await this.saveAccountState(await StripeService.retrieveAccount(user.stripeAccountId)) };
  }

  static async saveAccountState(account: any): Promise<boolean> {
    const transfers = account.capabilities?.transfers;
    const ready = !!(account.details_submitted && account.payouts_enabled && (transfers === undefined || transfers === 'active'));
    await db.run('UPDATE users SET payout_enabled = ? WHERE stripe_account_id = ?', [ready ? 1 : 0, account.id]);
    return ready;
  }

  static async dashboardLink(userId: string): Promise<string> {
    this.assertEnabled();
    const user = await db.get<any>('SELECT stripe_account_id FROM users WHERE id = ?', [userId]);
    if (!user?.stripeAccountId) throw new AppError('Connect your payout account first.', 409);
    return (await StripeService.createLoginLink(user.stripeAccountId)).url;
  }

  // ── Creator side ───────────────────────────────────────────────────────────

  static async minimumCents(userId: string) {
    const u = await db.get<any>('SELECT payout_threshold FROM users WHERE id = ?', [userId]);
    return Math.max(FLOOR_CENTS, Math.round(Number(u?.payoutThreshold ?? 10) * 100));
  }

  static async summary(userId: string) {
    const wallet = await getWallet(userId);
    const u = await db.get<any>('SELECT stripe_account_id, payout_enabled FROM users WHERE id = ?', [userId]);
    let connect = { connected: !!u?.stripeAccountId, ready: !!u?.payoutEnabled };
    if (payoutsEnabled() && connect.connected && !connect.ready) connect = await this.refreshConnect(userId).catch(() => connect);
    return { enabled: payoutsEnabled(), ...wallet, minimumCents: await this.minimumCents(userId), holdDays: holdDays(), connect };
  }

  static list(userId: string) {
    return db.all<any>('SELECT id, amount, amount_cents, currency, method, status, created_at, requested_at FROM payouts WHERE user_id = ? ORDER BY created_at DESC', [userId]);
  }

  static async request(userId: string, amountCents: number, opts: { requestKey?: string; fraudHold?: boolean } = {}) {
    this.assertEnabled();
    const minimum = await this.minimumCents(userId);
    if (amountCents < minimum) throw new AppError(`Minimum payout amount is ${usd(minimum)}`, 400);

    const user = await db.get<any>('SELECT payout_enabled, stripe_account_id FROM users WHERE id = ?', [userId]);
    if (!user) throw new AppError('User not found', 404);
    if (!user.stripeAccountId) throw new AppError('Connect your payout account first.', 409);
    if (!user.payoutEnabled && !(await this.refreshConnect(userId)).ready) throw new AppError('Stripe still needs some details before it can pay you. Finish setting up your payout account.', 409);

    const id = `pay_${randomUUID()}`, status = opts.fraudHold ? 'fraud_review_hold' : 'pending';
    const key = opts.requestKey ? `${userId}:${opts.requestKey.slice(0, 200)}` : null;
    const payout = await db.transaction(async (tx: any) => {
      await lockCreator(tx, userId);
      // The same button press sent twice is one payout.
      const before = key && await tx.get('SELECT id, status, amount_cents FROM payouts WHERE request_key = ?', [key]);
      if (before) return { id: String(before.id), status: String(before.status), amountCents: Number(before.amountCents), repeat: true };
      await importEarnings(tx, userId);
      const { availableCents } = await balanceOf(tx, userId);
      if (availableCents < amountCents) throw new AppError(`Insufficient balance. You can withdraw ${usd(Math.max(0, availableCents))} right now.`, 400);
      await tx.run(
        `INSERT INTO payouts (id, user_id, amount, amount_cents, currency, method, status, stripe_account_id, request_key, attempt, requested_at)
         VALUES (?, ?, ?, ?, 'USD', 'stripe', ?, ?, ?, 1, CURRENT_TIMESTAMP)`,
        [id, userId, amountCents / 100, amountCents, status, user.stripeAccountId, key]);
      await addEntry(tx, { id: `payout:${id}`, userId, kind: 'payout', amountCents: -amountCents, availableAtMs: 0, description: 'Withdrawal' });
      return { id, status, amountCents, repeat: false };
    });
    if (payout.repeat) return payout;

    eventBus.emit(EVENTS.PAYOUT_CREATED, { payoutId: id, userId, amount: amountCents / 100 });
    if (autoApprove() && status === 'pending') return { ...payout, status: await this.approve(id) };
    await notifyAdmins('payout_request', `New payout request: ${usd(amountCents)}${opts.fraudHold ? ' (flagged for review)' : ''}`).catch(() => {});
    return payout;
  }

  // ── Admin side ─────────────────────────────────────────────────────────────

  /** Claim the payout, then send it. Only one caller can ever claim it. */
  static async approve(id: string): Promise<string> {
    this.assertEnabled();
    const claimed = await db.run(
      "UPDATE payouts SET status = 'processing', attempted_at_ms = ?, last_error = NULL WHERE id = ? AND amount_cents IS NOT NULL AND status IN ('pending', 'fraud_review_hold')",
      [Date.now(), id]);
    if (!claimed.changes) throw new AppError('This payout was already processed.', 409);
    return this.send(id);
  }

  static async reject(id: string): Promise<void> {
    const p = await db.get<any>('SELECT amount, amount_cents, status FROM payouts WHERE id = ?', [id]);
    if (!p) throw new AppError('Payout request not found.', 404);
    // An old-style request held for fraud review never took any money, so there is nothing to give back.
    const cents = p.amountCents != null ? Number(p.amountCents) : p.status === 'fraud_review_hold' ? 0 : Math.round(Number(p.amount) * 100);
    if (!(await this.release(id, ['pending', 'fraud_review_hold'], 'Rejected on review', cents))) throw new AppError('This payout was already processed.', 409);
  }

  /** Close a payout that did not happen and return the money, once. */
  private static async release(id: string, from: string[], reason: string, cents: number): Promise<boolean> {
    return db.transaction(async (tx: any) => {
      const p = await tx.get('SELECT user_id FROM payouts WHERE id = ?', [id]);
      await lockCreator(tx, p.userId);
      const r = await tx.run(`UPDATE payouts SET status = 'failed', last_error = ? WHERE id = ? AND status IN (${from.map(() => '?').join(',')})`, [reason, id, ...from]);
      if (!r.changes) return false;
      if (cents) await addEntry(tx, { id: `payout-release:${id}`, userId: p.userId, kind: 'payout_returned', amountCents: cents, availableAtMs: 0, description: 'Withdrawal returned' });
      return true;
    });
  }

  /** The row must already be 'processing'. Safe to run again: same key, same transfer. */
  private static async send(id: string): Promise<string> {
    const p = await db.get<any>('SELECT * FROM payouts WHERE id = ?', [id]);
    const cents = Number(p.amountCents), attempt = Number(p.attempt ?? 1);
    let transfer: any;
    try {
      transfer = await StripeService.createTransfer({
        amount: cents, destination: p.stripeAccountId, description: 'SonicStream creator payout',
        transferGroup: id, metadata: { payoutId: id, userId: p.userId }, idempotencyKey: `sonicstream_${id}_${attempt}`,
      });
    } catch (err: any) {
      const reason = String(err?.message ?? 'Transfer failed').slice(0, 300);
      if (err?.code === 'balance_insufficient') {
        // Our Stripe balance is short, not the creator's. Back in the queue under a fresh key.
        await db.run("UPDATE payouts SET status = 'pending', attempt = ?, last_error = ? WHERE id = ? AND status = 'processing' AND attempt = ?", [attempt + 1, reason, id, attempt]);
        await notifyAdmins('payout_request', `Payout ${id} is waiting: the platform's Stripe balance is too low.`).catch(() => {});
        return 'pending';
      }
      // Only a request Stripe examined and refused is safe to call off. After a timeout the money may have moved.
      if (['StripeInvalidRequestError', 'StripePermissionError'].includes(err?.type)) {
        if (await this.release(id, ['processing'], reason, cents)) await notify(p.userId, 'payout_failed', `Your ${usd(cents)} payout could not be sent and is back in your balance. Check your payout account details.`).catch(() => {});
        return 'failed';
      }
      console.error(`[payouts] ${id}: no clear answer from Stripe, will check again:`, reason);
      await db.run("UPDATE payouts SET last_error = ? WHERE id = ? AND status = 'processing'", [reason, id]);
      return 'processing';
    }
    await this.complete(id, transfer.id);
    return 'completed';
  }

  static async complete(id: string, transferId: string): Promise<void> {
    const r = await db.run("UPDATE payouts SET status = 'completed', stripe_transfer_id = ?, last_error = NULL, processed_at_ms = ? WHERE id = ? AND status = 'processing'", [transferId, Date.now(), id]);
    if (!r.changes) return;
    const p = await db.get<any>('SELECT user_id, amount_cents FROM payouts WHERE id = ?', [id]);
    await notify(p.userId, 'payout_paid', `${usd(Number(p.amountCents))} was sent to your Stripe payout account. Stripe deposits it to your bank on its own schedule.`).catch(() => {});
  }

  /** Settle payouts left 'processing' by a timeout or a restart. Looks for the transfer before sending again. */
  static async reconcile(olderThanMs = 120_000): Promise<void> {
    if (!payoutsEnabled()) return;
    const stuck = await db.all<any>("SELECT id FROM payouts WHERE status = 'processing' AND amount_cents IS NOT NULL AND attempted_at_ms <= ?", [Date.now() - olderThanMs]);
    for (const { id } of stuck) {
      try {
        const found = await StripeService.findTransfer(id);
        if (found) await this.complete(id, found.id); else await this.send(id);
      } catch (err: any) { console.error(`[payouts] could not reconcile ${id}:`, err?.message); }
    }
  }

  // ── Webhook ────────────────────────────────────────────────────────────────

  /** transfer.reversed: money pulled back from the creator's Stripe account returns to their wallet. */
  static async transferReversed(transfer: any): Promise<void> {
    const id = transfer.metadata?.payoutId;
    const p = id && await db.get<any>('SELECT user_id, amount_cents FROM payouts WHERE id = ?', [id]);
    if (!p) return;
    await db.transaction(async (tx: any) => {
      await lockCreator(tx, p.userId);
      const back = Number((await tx.get("SELECT COALESCE(SUM(amount_cents), 0) AS n FROM creator_wallet_entries WHERE parent_id = ? AND kind = 'payout_returned'", [`payout:${id}`]))?.n ?? 0);
      const total = Math.min(transfer.amount_reversed ?? 0, Number(p.amountCents));
      if (total > back) await addEntry(tx, { id: `transfer-reversal:${id}:${total}`, userId: p.userId, kind: 'payout_returned', amountCents: total - back, availableAtMs: 0, description: 'Withdrawal reversed by Stripe', parentId: `payout:${id}` });
      if (total >= Number(p.amountCents)) await tx.run("UPDATE payouts SET status = 'reversed', stripe_transfer_id = COALESCE(stripe_transfer_id, ?) WHERE id = ? AND status IN ('completed', 'processing')", [transfer.id, id]);
    });
  }
}
