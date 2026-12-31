/**
 * V12 Multimedia, SonicWave, SonicVisual and V12 Business Suites have no mail account of their own, so SonicStream sends their sign-up and
 * password emails. Each has its own key, used for nothing else, and can only send links to its own addresses.
 *   V12_MAIL_KEY              V12 Multimedia
 *   V12_MAIL_SONICWAVE_KEY    SonicWave
 *   V12_MAIL_SONICVISUAL_KEY  SonicVisual
 *   V12_MAIL_SUITES_KEY       V12 Business Suites
 * Nothing about a message is stored or logged: the links inside can open an account.
 */
import type { Request, Response } from 'express';
import { z } from 'zod';
import { sendEmail } from '../domains/social/notification.service.js';
import { SIGNATURE_HEADER, verifyWebhook } from './webhooks.js';

const message = z.object({
  to: z.string().email().max(300),
  subject: z.string().min(1).max(200).regex(/^[^\r\n]*$/),
  html: z.string().min(1).max(100_000),
  text: z.string().max(100_000).optional(),
});
const LINK = /(?:href\s*=\s*["']?|\b)(https?:\/\/[^\s"'<>]+)/gi;
interface Sender { name: string; env: string; hosts: RegExp }
const SENDERS: Record<string, Sender> = {
  hub: { name: 'V12 Multimedia', env: 'V12_MAIL_KEY', hosts: /^(v12-multimedia-ckbx\.onrender\.com|(.+\.)?v12multimedia\.com)$/ },
  sonicwave: { name: 'SonicWave', env: 'V12_MAIL_SONICWAVE_KEY', hosts: /^(sonicwave-wg5l\.onrender\.com|(.+\.)?v12sonicwave\.com)$/ },
  sonicvisual: { name: 'SonicVisual', env: 'V12_MAIL_SONICVISUAL_KEY', hosts: /^(v12-sonicvisual\.onrender\.com|(.+\.)?v12sonicvisual\.com)$/ },
  suites: { name: 'V12 Business Suites', env: 'V12_MAIL_SUITES_KEY', hosts: /^(.+\.)?v12businesssuites\.com$/ },
};
const isOwn = (url: string, hosts: RegExp) => { try { return hosts.test(new URL(url).hostname); } catch { return false; } };

export async function mailHandler(req: Request, res: Response) {
  // The claimed name only picks which key to test; nothing is believed until the signature checks out.
  const claimed = String(req.headers['x-v12-service'] ?? 'hub');
  const sender = Object.hasOwn(SENDERS, claimed) ? SENDERS[claimed] : null;
  if (!sender) return res.status(403).json({ error: 'bad_signature' });
  const key = process.env[sender.env];
  if (!key || key.length < 32) return res.status(503).json({ error: 'mail_not_configured' });
  const raw = Buffer.isBuffer(req.body) ? req.body.toString('utf8') : '';
  try { verifyWebhook(key, raw, String(req.headers[SIGNATURE_HEADER] ?? '')); } catch { return res.status(403).json({ error: 'bad_signature' }); }
  let body: unknown; try { body = JSON.parse(raw); } catch { body = null; }
  const mail = message.safeParse(body);
  if (!mail.success) return res.status(400).json({ error: 'bad_message' });
  const { to, subject, html, text } = mail.data;
  // Even with the key, this can only ever carry links to that app.
  if ([...`${html} ${text ?? ''}`.matchAll(LINK)].some((m) => !isOwn(m[1], sender.hosts))) return res.status(400).json({ error: 'foreign_link' });
  const sent = await sendEmail(to, subject, html, text, sender.name);
  return res.status(sent.success ? 200 : 502).json({ delivered: sent.success });
}
