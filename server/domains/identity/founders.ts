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
