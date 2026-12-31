import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
const sendEmail = vi.fn(async () => ({ success: true }));
vi.mock('../domains/social/notification.service.js', () => ({ sendEmail }));
const { mailHandler } = await import('./mail.js');
const { buildSignedWebhook } = await import('./webhooks.js');

const KEY = 'k'.repeat(40);
const good = { to: 'a@example.com', subject: 'Verify', html: '<a href="https://v12multimedia.com/verify-email?token=x">Go</a>' };
async function call(payload: unknown, key = KEY, service?: string) {
  const { headers, body } = buildSignedWebhook(key, payload);
  const h = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
  let status = 200, json: any;
  const res: any = { status: (s: number) => { status = s; return res; }, json: (j: any) => { json = j; return res; } };
  if (service) h['x-v12-service'] = service;
  await mailHandler({ headers: h, body: Buffer.from(body) } as any, res);
  return { status, json };
}
describe('mail for V12 Multimedia', () => {
  beforeEach(() => { process.env.V12_MAIL_KEY = KEY; sendEmail.mockClear(); });
  afterEach(() => { delete process.env.V12_MAIL_KEY; });
  it('sends a genuine message under the V12 Multimedia name', async () => {
    expect((await call(good)).status).toBe(200);
    expect(sendEmail).toHaveBeenCalledWith(good.to, good.subject, good.html, undefined, 'V12 Multimedia');
  });
  it('sends nothing for a wrong key, no key, a foreign link or a header trick', async () => {
    expect((await call(good, 'x'.repeat(40))).status).toBe(403);
    expect((await call({ ...good, html: '<a href="https://evil.com">x</a>' })).status).toBe(400);
    expect((await call({ ...good, html: '<a href="https://v12multimedia.com.evil.com">x</a>' })).status).toBe(400);
    expect((await call({ ...good, subject: 'a\r\nBcc: b@example.com' })).status).toBe(400);
    delete process.env.V12_MAIL_KEY;
    expect((await call(good)).status).toBe(503);
    expect(sendEmail).not.toHaveBeenCalled();
  });
  it('each app sends under its own name, with its own key, to its own addresses only', async () => {
    process.env.V12_MAIL_SONICWAVE_KEY = 'w'.repeat(40);
    try {
      const mail = { ...good, html: '<a href="https://sonicwave-wg5l.onrender.com/api/auth/confirm-email?token=x">Go</a>' };
      expect((await call(mail, 'w'.repeat(40), 'sonicwave')).status).toBe(200);
      expect(sendEmail).toHaveBeenCalledWith(mail.to, mail.subject, mail.html, undefined, 'SonicWave');
      expect((await call(mail, KEY, 'sonicwave')).status).toBe(403);
      expect((await call(good, 'w'.repeat(40), 'sonicwave')).status).toBe(400);
      expect((await call(good, KEY, 'toString')).status).toBe(403);
    } finally { delete process.env.V12_MAIL_SONICWAVE_KEY; }
  });
  it('V12 Business Suites can only link to its own address', async () => {
    process.env.V12_MAIL_SUITES_KEY = 's'.repeat(40);
    try {
      const mail = { ...good, html: '<a href="https://v12businesssuites.com/reset#x">Go</a>' };
      expect((await call(mail, 's'.repeat(40), 'suites')).status).toBe(200);
      expect(sendEmail).toHaveBeenCalledWith(mail.to, mail.subject, mail.html, undefined, 'V12 Business Suites');
      expect((await call({ ...good, html: '<a href="https://xv12businesssuites.com">x</a>' }, 's'.repeat(40), 'suites')).status).toBe(400);
      expect((await call(good, 's'.repeat(40), 'suites')).status).toBe(400);
    } finally { delete process.env.V12_MAIL_SUITES_KEY; }
  });
});
