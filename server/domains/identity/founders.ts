/**
 * The first 200 members use everything on SonicStream free, on the Pro plan. Whether someone is a founder is kept on their
 * own row, so buying or cancelling a plan later never gives the seat to somebody else.
 */
import { all, get, run } from '../../db.js';

/** FOUNDER_SEATS=0 closes the offer. */
const seats = () => Number(process.env.FOUNDER_SEATS ?? 200) || 0;

/** One statement, so two people arriving together cannot both take the last seat. */
export async function claimFounderSeat(userId: string): Promise<boolean> {
  const r = await run(
    `UPDATE users SET founder = 1, subscription_tier = 'pro', is_pro = 1, subscription_status = 'active', onboarded = 1
     WHERE id = ? AND COALESCE(founder, 0) = 0 AND COALESCE(subscription_tier, 'free') = 'free'
       AND (SELECT COUNT(*) FROM users WHERE founder = 1) < ?`,
    [userId, seats()]
  );
  return !!r.changes;
}

/** Runs once, the first time this ships: everyone who already joined free is among the first 200. */
export async function seatExistingMembers(): Promise<void> {
  try {
    const taken = await get<any>('SELECT COUNT(*) AS n FROM users WHERE founder = 1');
    if (Number(taken?.n)) return;
    let seated = 0;
    for (const u of await all<any>(`SELECT id FROM users WHERE COALESCE(subscription_tier, 'free') = 'free' ORDER BY created_at LIMIT ${seats()}`)) if (await claimFounderSeat(u.id)) seated++;
    if (seated) console.log(`[founders] ${seated} existing members now have free Pro access`);
  } catch (e: any) { console.error('[founders] could not seat existing members:', e?.message); }
}

/** Real numbers for the public countdown. */
export async function founderSeats(): Promise<{ total: number; left: number }> {
  const total = seats();
  const taken = await get<any>('SELECT COUNT(*) AS n FROM users WHERE founder = 1');
  return { total, left: Math.max(0, total - Number(taken?.n || 0)) };
}

/**
 * OWNER_EMAILS (comma separated) are the people who run SonicStream: administrators with every feature. The address must
 * have been confirmed from its inbox first, so nobody can become an owner just by typing the owner's email at sign-up.
 * Owners do not use up one of the free seats.
 */
export async function promoteOwners(): Promise<void> {
  for (const email of (process.env.OWNER_EMAILS || '').split(',').map(e => e.trim().toLowerCase()).filter(Boolean)) {
    try {
      const r = await run(
        `UPDATE users SET user_type = 'admin', subscription_tier = 'enterprise', is_pro = 1, subscription_status = 'active', onboarded = 1, founder = 0
         WHERE LOWER(email) = ? AND email_verified = 1 AND COALESCE(user_type, '') <> 'admin'`, [email]);
      if (r.changes) console.log('[owners] an owner account now has full access');
    } catch (e: any) { console.error('[owners] could not update an owner account:', e?.message); }
  }
}
