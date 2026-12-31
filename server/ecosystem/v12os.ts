/**
 * SonicStream ↔ V12 OS over its signed transit bus (V12 OS: backend/src/core/transit.js, Constitution Art. IX).
 * Each message is signed over timestamp, nonce, tenant, correlation id and body, so it cannot be altered or replayed.
 *
 *   V12_V12_OS_URL             https://v12-os.onrender.com
 *   V12_V12_OS_WEBHOOK_SECRET  the same value as V12_APP_SONICSTREAM_SECRET on V12 OS
 *
 * Messages carry event types and counts only, never a member's name or email.
 */
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

const SKEW_MS = 5 * 60 * 1000;
const TENANT = 'sonicstream';

/** Key order must not change the signature, so both sides sorted-serialise the body. */
function stable(o: any): string {
  if (Array.isArray(o)) return `[${o.map(stable).join(',')}]`;
  if (o && typeof o === 'object') return `{${Object.keys(o).sort().map(k => `${JSON.stringify(k)}:${stable(o[k])}`).join(',')}}`;
  return JSON.stringify(o === undefined ? null : o);
}

interface Parts { ts: number; nonce: string; tenant: string; correlation: string; body: unknown }
export function signTransit(secret: string, p: Parts): string {
  return 'sha256=' + createHmac('sha256', secret)
    .update(`v1:${p.ts}:${p.nonce}:${p.tenant}:${p.correlation}:${stable(p.body || {})}`).digest('hex');
}

const secretOf = (env: NodeJS.ProcessEnv) => env.V12_V12_OS_WEBHOOK_SECRET?.trim() || '';

export async function sendToV12OS(
  type: string, data: Record<string, unknown> = {}, env: NodeJS.ProcessEnv = process.env,
): Promise<{ sent: boolean; status?: number; reason?: string }> {
  const url = env.V12_V12_OS_URL?.trim(); const secret = secretOf(env);
  if (!url || !secret) return { sent: false, reason: 'not_configured' };
  const body = JSON.parse(JSON.stringify({ action: { type, data }, rationale: `SonicStream reports ${type} for the ecosystem record.` }));
  const p: Parts = { ts: Date.now(), nonce: randomBytes(12).toString('hex'), tenant: TENANT, correlation: `cor_${randomBytes(8).toString('hex')}`, body };
  try {
    const r = await fetch(`${url.replace(/\/+$/, '')}/api/v1/transit/inbound/sonicstream`, {
      method: 'POST', body: JSON.stringify(body), signal: AbortSignal.timeout(10_000),
      headers: {
        'content-type': 'application/json', 'x-v12-origin': TENANT, 'x-v12-tenant': p.tenant, 'x-v12-correlation': p.correlation,
        'x-v12-timestamp': String(p.ts), 'x-v12-nonce': p.nonce, 'x-v12-signature': signTransit(secret, p),
      },
    });
    return { sent: r.ok, status: r.status, ...(r.ok ? {} : { reason: (await r.text()).slice(0, 200) }) };
  } catch (e: any) {
    return { sent: false, reason: e?.name === 'TimeoutError' ? 'timeout' : 'network error' };
  }
}

const seen = new Map<string, number>();
/** Verify a message V12 OS dispatched to us. Returns null when it is genuine, otherwise the reason it is not. */
export function rejectReason(headers: Record<string, any>, body: unknown, env: NodeJS.ProcessEnv = process.env): string | null {
  const secret = secretOf(env);
  if (!secret) return 'channel-not-established';
  const ts = Number(headers['x-v12-timestamp']);
  const { 'x-v12-nonce': nonce, 'x-v12-tenant': tenant, 'x-v12-correlation': correlation, 'x-v12-signature': given } = headers;
  if (!ts || ![nonce, tenant, correlation, given].every(v => typeof v === 'string' && v)) return 'missing-signature-headers';
  const now = Date.now();
  if (Math.abs(now - ts) > SKEW_MS) return 'stale-timestamp';
  const a = Buffer.from(signTransit(secret, { ts, nonce, tenant, correlation, body })); const b = Buffer.from(given);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return 'bad-signature';
  for (const [k, expires] of seen) if (expires < now) seen.delete(k);
  if (seen.has(nonce)) return 'replay';
  seen.set(nonce, now + 2 * SKEW_MS);
  return null;
}
