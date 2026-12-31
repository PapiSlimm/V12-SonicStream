/**
 * V12 Multimedia has no mail account of its own, so SonicStream sends its sign-up and password emails.
 *   V12_MAIL_KEY   shared by the two apps and used for nothing else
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
const ours = (url: string) => { try { const h = new URL(url).hostname; return h === 'v12-multimedia-ckbx.onrender.com' || /(^|\.)v12multimedia\.com$/.test(h); } catch { return false; } };

export async function mailHandler(req: Request, res: Response) {
  const key = process.env.V12_MAIL_KEY;
  if (!key || key.length < 32) return res.status(503).json({ error: 'mail_not_configured' });
  const raw = Buffer.isBuffer(req.body) ? req.body.toString('utf8') : '';
  try { verifyWebhook(key, raw, String(req.headers[SIGNATURE_HEADER] ?? '')); } catch { return res.status(403).json({ error: 'bad_signature' }); }
  let body: unknown; try { body = JSON.parse(raw); } catch { body = null; }
  const mail = message.safeParse(body);
  if (!mail.success) return res.status(400).json({ error: 'bad_message' });
  const { to, subject, html, text } = mail.data;
  // Even with the key, this can only ever carry links to V12 Multimedia.
  if ([...`${html} ${text ?? ''}`.matchAll(LINK)].some((m) => !ours(m[1]))) return res.status(400).json({ error: 'foreign_link' });
  const sent = await sendEmail(to, subject, html, text, 'V12 Multimedia');
  return res.status(sent.success ? 200 : 502).json({ delivered: sent.success });
}
