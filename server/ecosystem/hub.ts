/**
 * SonicStream → V12 Multimedia hub: signed events (V12-Signature, see webhooks.ts).
 * Configured by V12_V12_MULTIMEDIA_URL and V12_V12_MULTIMEDIA_WEBHOOK_SECRET. Without both, nothing is sent.
 * Events carry counts and types only, never a member's name or email.
 */
import { randomUUID } from 'node:crypto';
import { buildSignedWebhook } from './webhooks.js';

export async function sendToHub(
  type: string, data: Record<string, unknown> = {}, env: NodeJS.ProcessEnv = process.env,
): Promise<{ sent: boolean; status?: number; reason?: string }> {
  const url = env.V12_V12_MULTIMEDIA_URL?.trim();
  const secret = env.V12_V12_MULTIMEDIA_WEBHOOK_SECRET || env.V12_WEBHOOK_SECRET || env.ECOSYSTEM_SECRET;
  if (!url || !secret) return { sent: false, reason: 'not_configured' };
  const { headers, body } = buildSignedWebhook(secret, {
    id: `evt_${randomUUID()}`, type, source: 'sonicstream', createdAt: new Date().toISOString(), data,
  });
  try {
    const r = await fetch(`${url.replace(/\/+$/, '')}/api/ecosystem/webhook`, {
      method: 'POST', headers, body, signal: AbortSignal.timeout(10_000),
    });
    return { sent: r.ok, status: r.status, ...(r.ok ? {} : { reason: (await r.text()).slice(0, 200) }) };
  } catch (e: any) {
    return { sent: false, reason: e?.name === 'TimeoutError' ? 'timeout' : 'network error' };
  }
}

/** Fire and forget: the hub being down must never slow or break a sign-up or a payment. */
export function notifyHub(type: string, data?: Record<string, unknown>): void {
  void sendToHub(type, data).then(r => {
    if (!r.sent && r.reason !== 'not_configured') console.error(`[hub] ${type} not delivered: ${r.status ?? ''} ${r.reason}`);
  });
}

/** Proves at boot that the two apps really share a secret, instead of merely both having one. */
export async function logHubCheck(): Promise<void> {
  const r = await sendToHub('sonicstream.online');
  const line = `[hub] V12 Multimedia link: ${r.sent ? 'OK' : 'NOT WORKING'}${r.status ? ` (${r.status})` : ''}${r.reason ? ` ${r.reason}` : ''}`;
  if (r.sent) console.log(line); else console.error(line);
}
