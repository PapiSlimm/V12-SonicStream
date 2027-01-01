import { describe, it, expect, vi, afterEach } from 'vitest';
import express from 'express';
import { Writable } from 'stream';
import { createLogger, redact, cleanSentry, HIDDEN } from './redact.js';

const SECRET = 'Hunter2-do-not-log';
afterEach(() => { vi.restoreAllMocks(); });

describe('secrets never reach a log', () => {
  it('a failed login, and any failed request, leaves no password in the output', async () => {
    const out: string[] = [];
    const keep = (chunk: any) => { out.push(String(chunk)); return true; };
    vi.resetModules();
    vi.doMock('./redact.js', async (orig) => {
      const real = await orig<typeof import('./redact.js')>();
      return { ...real, createLogger: () => real.createLogger(new Writable({ write(c, _e, done) { keep(c); done(); } })) };
    });
    vi.spyOn(process.stdout, 'write').mockImplementation(keep as any);
    vi.spyOn(process.stderr, 'write').mockImplementation(keep as any);
    for (const m of ['log', 'info', 'warn', 'error'] as const) vi.spyOn(console, m).mockImplementation((...a) => { keep(a.map(x => x instanceof Error ? x.stack : JSON.stringify(x)).join(' ')); });
    const { errorHandler, AppError } = await import('../middleware/error.js');

    const app = express(); app.use(express.json());
    app.post(['/api/auth/login', '/api/orders'], () => { throw new AppError('Invalid email or password', 401); });
    app.use(errorHandler);
    const srv = app.listen(0); const base = `http://127.0.0.1:${(srv.address() as any).port}`;
    for (const path of ['/api/auth/login', `/api/orders?token=${SECRET}`]) {
      const r = await fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${SECRET}` }, body: JSON.stringify({ email: 'a@b.co', password: SECRET, note: 'keep me', deep: [{ refreshToken: SECRET }] }) });
      expect(r.status).toBe(401);
    }
    srv.close(); vi.restoreAllMocks(); vi.doUnmock('./redact.js');

    const text = out.join('\n');
    expect(text).toContain('Invalid email or password'); // the error itself is still recorded
    expect(text).toContain('keep me');
    expect(text).not.toContain(SECRET);
    expect(text.split('\n').find(l => l.includes('/api/auth/login'))).not.toContain('a@b.co');
  });

  it('hides secret fields at any depth and keeps the rest', () => {
    const loop: any = { title: 'Song' }; loop.self = loop;
    expect(redact({ a: [{ newPassword: SECRET, API_KEY: SECRET, cardNumber: 1, Cookie: SECRET, ok: 5 }], loop })).toEqual({
      a: [{ newPassword: HIDDEN, API_KEY: HIDDEN, cardNumber: HIDDEN, Cookie: HIDDEN, ok: 5 }], loop: { title: 'Song', self: '[repeated]' },
    });
    expect(redact('paid with 4242 4242 4242 4242')).toBe(`paid with ${HIDDEN}`);
    expect(redact('order 1798775508819')).toBe('order 1798775508819');
  });

  it('cleans errors and every way of calling the logger', () => {
    const out: string[] = [];
    const log = createLogger(new Writable({ write(c, _e, done) { out.push(String(c)); done(); } }));
    const err = Object.assign(new Error(`bad token=${SECRET}`), { config: { headers: { Authorization: SECRET } } });
    log.error(err); log.error({ err }, 'x'); log.warn({ session: { password: SECRET } }, `password: ${SECRET}`); log.info('%o', { secret: SECRET });
    expect(out).toHaveLength(4);
    expect(out.join('')).not.toContain(SECRET);
  });

  it('Sentry gets no request body, cookies or headers', () => {
    const e: any = cleanSentry({ request: { url: '/x', data: SECRET, cookies: SECRET, headers: { a: SECRET } }, extra: { password: SECRET } });
    expect(JSON.stringify(e)).not.toContain(SECRET);
    expect(e.request.url).toBe('/x');
  });
});
