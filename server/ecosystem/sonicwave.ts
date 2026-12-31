/**
 * SonicStream ↔ SonicWave, and the event feed Orion Prime shares with it.
 *   V12_SONICWAVE_URL              where SonicWave runs
 *   V12_SONICWAVE_WEBHOOK_SECRET   signs events both ways   (V12_SONICSTREAM_WEBHOOK_SECRET on SonicWave)
 *   V12_SONICWAVE_HANDOFF_SECRET   signs members in there   (V12_SONICSTREAM_HANDOFF_SECRET on SonicWave)
 *   V12_ORION_PRIME_URL / _WEBHOOK_SECRET   (V12_FEED_SONICSTREAM_KEY on Orion Prime)
 */
import { randomUUID } from 'node:crypto';
import jwt from 'jsonwebtoken';
import { buildSignedWebhook } from './webhooks.js';

export const SONICWAVE_STUDIO = 'https://sonicwave-wg5l.onrender.com/studio/';

/** SonicWave and Orion Prime run the same feed intake (v12-feed-intake.ts), which wants the versioned envelope. */
const toFeed = (peer: 'SONICWAVE' | 'ORION_PRIME') => async (
  type: string, data: Record<string, unknown> = {}, env: NodeJS.ProcessEnv = process.env,
): Promise<{ sent: boolean; status?: number; reason?: string }> => {
  const url = env[`V12_${peer}_URL`]?.trim(); const secret = env[`V12_${peer}_WEBHOOK_SECRET`];
  if (!url || !secret) return { sent: false, reason: 'not_configured' };
  const { headers, body } = buildSignedWebhook(secret, {
    id: `evt_${randomUUID()}`, type, version: '1.0', source: 'sonicstream', occurredAt: new Date().toISOString(), payload: data,
  });
  try {
    const r = await fetch(`${url.replace(/\/+$/, '')}/api/ecosystem/feed/events`, {
      method: 'POST', headers: { ...headers, 'X-V12-Service': 'sonicstream' }, body, signal: AbortSignal.timeout(10_000),
    });
    return { sent: r.ok, status: r.status, ...(r.ok ? {} : { reason: (await r.text()).slice(0, 200) }) };
  } catch (e: any) {
    return { sent: false, reason: e?.name === 'TimeoutError' ? 'timeout' : 'network error' };
  }
};
export const sendToSonicWave = toFeed('SONICWAVE');
export const sendToOrionPrime = toFeed('ORION_PRIME');

/**
 * Where to send a member who opens SonicWave. Signed in on arrival when their email is confirmed; otherwise the plain
 * Studio, because an unconfirmed address may belong to someone else. The pass lasts two minutes, works once, and sits
 * in the #fragment so it never reaches a server log.
 */
export function sonicWaveLink(user: any, env: NodeJS.ProcessEnv = process.env): string {
  const secret = env.V12_SONICWAVE_HANDOFF_SECRET;
  if (!secret || !user?.email || !user.emailVerified) return SONICWAVE_STUDIO;
  const token = jwt.sign({ email: user.email, email_verified: true, name: user.name ?? undefined }, secret, {
    subject: String(user.id), audience: 'sonicwave', issuer: 'sonicstream', jwtid: randomUUID(), expiresIn: '2m',
  });
  return `${SONICWAVE_STUDIO}#v12_sso=${encodeURIComponent(token)}`;
}
