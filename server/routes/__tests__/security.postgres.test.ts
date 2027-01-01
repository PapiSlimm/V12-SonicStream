/**
 * Who may do what, on a real Postgres with the real migrations. Runs only when TEST_DATABASE_URL points at a disposable
 * database (CI provides one).
 */
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import express from 'express';
import 'express-async-errors';
import type { Server } from 'http';
import jwt from 'jsonwebtoken';

const url = process.env.TEST_DATABASE_URL;
const KEY = 'x'.repeat(48);
const mails = vi.hoisted(() => [] as { to: string; subject: string; html: string }[]);
vi.mock('../../domains/social/notification.service.js', async (orig) => ({
  ...(await orig<any>()),
  sendEmail: vi.fn(async (to: string, subject: string, html: string) => { mails.push({ to, subject, html }); return { success: true }; }),
}));

describe.skipIf(!url)('access control on Postgres', () => {
  let srv: Server; let base: string; let db: any; let n = 0;

  beforeAll(async () => {
    Object.assign(process.env, { DATABASE_URL: url, STRIPE_SECRET_KEY: 'sk_test_x', APP_URL: 'https://app.test', FOUNDER_SEATS: '0', JWT_SECRET: KEY, JWT_REFRESH_SECRET: 'y'.repeat(48) });
    const dbm = await import('../../db.js'); db = dbm.db; await dbm.initDB();
    await ((await import('../../services/MigrationService.js')) as any).runMigrations();
    const app = express();
    app.use(express.json());
    app.use('/api/auth', (await import('../../domains/identity/auth.routes.js')).default);
    app.use('/api/user', (await import('../../domains/identity/user.routes.js')).default);
    app.use('/api/admin', (await import('../admin.js')).default);
    app.use('/api/tenants', (await import('../tenants.js')).default);
    app.use('/api/tracks', (await import('../../domains/music/tracks.routes.js')).default);
    app.use('/api/notifications', (await import('../../domains/social/notifications.routes.js')).default);
    app.use('/api', (await import('../platform.js')).default);
    app.use((err: any, _q: any, res: any, _n: any) => res.status(err.statusCode || 500).json({ error: err.message }));
    srv = app.listen(0);
    base = `http://127.0.0.1:${(srv.address() as any).port}`;
  }, 120_000);
  afterAll(() => { srv?.close(); });

  const call = async (method: string, path: string, body?: any, token?: string) => {
    const r = await fetch(base + path, { method, redirect: 'manual', headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, body: await r.json().catch(() => ({})) as any };
  };
  const join = async () => {
    const email = `sec_${Date.now()}_${++n}@example.com`;
    const r = await call('POST', '/api/auth/register', { email, password: 'correct horse', name: `Member ${n}` });
    expect(r.status).toBe(201);
    return { id: r.body.user.id as string, token: r.body.token as string, refresh: r.body.refreshToken as string, email };
  };
  const sign = (claims: any, opts: any = {}) => jwt.sign(claims, KEY, { expiresIn: '7d', ...opts });
  const ago = (s: number) => Math.floor(Date.now() / 1000) - s;
  const resetLink = async (email: string) => {
    await call('POST', '/api/auth/forgot-password', { email });
    await vi.waitFor(() => expect(mails.some(m => m.to === email && /Reset/.test(m.subject))).toBe(true));
    return decodeURIComponent(/token=([^"<]+)/.exec(mails.filter(m => m.to === email && /Reset/.test(m.subject)).pop()!.html)![1]);
  };

  it('a password reset ends every earlier login, including administrator and refresh tokens', async () => {
    const m = await join();
    await db.run("UPDATE users SET user_type = 'admin' WHERE id = ?", [m.id]);
    const stolen = sign({ uid: m.id, email: m.email, type: 'access', iat: ago(60) });
    const stolenRefresh = sign({ uid: m.id, email: m.email, type: 'refresh', iat: ago(60) }, { expiresIn: '30d' });
    expect((await call('GET', '/api/auth/me', undefined, stolen)).status).toBe(200);
    expect((await call('GET', '/api/admin/users', undefined, stolen)).status).toBe(200);

    const done = await call('POST', '/api/auth/reset-password', { token: await resetLink(m.email), password: 'brand new pass' });
    expect(done.status).toBe(200);
    expect((await call('GET', '/api/auth/me', undefined, stolen)).status).toBe(401);
    expect((await call('GET', '/api/admin/users', undefined, stolen)).status).toBe(401);
    expect((await call('POST', '/api/auth/refresh', { refreshToken: stolenRefresh })).status).toBe(401);
    expect((await call('GET', '/api/auth/me', undefined, done.body.token)).status).toBe(200);
  });

  it('each kind of token only does its own job; refresh tokens from before this change still work', async () => {
    const m = await join();
    expect((await call('GET', '/api/auth/me', undefined, m.refresh)).status).toBe(401);
    expect((await call('POST', '/api/auth/refresh', { refreshToken: m.token })).status).toBe(401);
    expect((await call('POST', '/api/auth/refresh', { refreshToken: m.refresh })).status).toBe(200);
    expect((await call('POST', '/api/auth/refresh', { refreshToken: sign({ uid: m.id, email: m.email, type: 'access' }, { expiresIn: '30d' }) })).status).toBe(200);
  });

  it('a login for a deleted account does not bring the account back', async () => {
    const m = await join();
    await db.run('DELETE FROM users WHERE id = ?', [m.id]);
    expect((await call('GET', '/api/auth/me', undefined, m.token)).status).toBe(401);
    expect(await db.get('SELECT id FROM users WHERE id = ?', [m.id])).toBeFalsy();
  });

  it('wrong passwords are limited per account, and the right one is then refused too', async () => {
    const m = await join();
    for (let i = 0; i < 10; i++) expect((await call('POST', '/api/auth/login', { email: m.email, password: 'nope nope' })).status).toBe(401);
    expect((await call('POST', '/api/auth/login', { email: m.email, password: 'correct horse' })).status).toBe(429);
  });

  it('the reset form cannot flood an inbox', async () => {
    const m = await join();
    for (let i = 0; i < 6; i++) expect((await call('POST', '/api/auth/forgot-password', { email: m.email })).status).toBe(200);
    await new Promise(r => setTimeout(r, 100));
    expect(mails.filter(x => x.to === m.email && /Reset/.test(x.subject)).length).toBe(3);
  });

  it('member search never gives out email addresses', async () => {
    const a = await join(); const b = await join();
    expect((await call('GET', '/api/user/search?q=example.com', undefined, a.token)).body).toEqual([]);
    const exact = (await call('GET', `/api/user/search?q=${encodeURIComponent(b.email)}`, undefined, a.token)).body;
    expect(exact.map((u: any) => u.id)).toEqual([b.id]);
    expect(exact[0].email).toBeUndefined();
  });

  it('only administrators change the shared workspace, and nobody reaches another one', async () => {
    const m = await join();
    expect((await call('GET', '/api/tenants/default/settings', undefined, m.token)).status).toBe(200);
    expect((await call('POST', '/api/tenants/default/permissions', { customPayoutRate: 1 }, m.token)).status).toBe(403);
    expect((await call('GET', '/api/tenants/other/settings', undefined, m.token)).status).toBe(403);
    await db.run("UPDATE users SET user_type = 'admin' WHERE id = ?", [m.id]);
    expect((await call('POST', '/api/tenants/default/settings', { allowedEmailDomains: '*' }, m.token)).status).toBe(200);
  });

  it('a campaign is sent only by its author, and only to the people who follow them', async () => {
    const author = await join(); const fan = await join(); const stranger = await join();
    await db.run('INSERT INTO user_follows (follower_id, following_id) VALUES (?, ?)', [fan.id, author.id]);
    const { campaignId } = (await call('POST', '/api/notifications/campaigns', { name: 'New song', triggerType: 'OMNICHANNEL', subject: 'Out now', body: 'Listen', targetSegment: 'all' }, author.token)).body;
    expect((await call('POST', `/api/notifications/campaigns/${campaignId}/trigger`, {}, stranger.token)).status).toBe(404);
    expect((await call('GET', `/api/notifications/campaigns/${campaignId}/logs`, undefined, stranger.token)).status).toBe(404);
    expect((await call('POST', `/api/notifications/campaigns/${campaignId}/trigger`, {}, author.token)).body).toEqual({ success: true });
    expect((await db.all('SELECT user_id FROM campaign_subscribers WHERE campaign_id = ?', [campaignId])).map((r: any) => r.userId)).toEqual([fan.id]);
  });

  it('a song in review is heard only by its owner and administrators', async () => {
    const owner = await join(); const other = await join();
    const id = (await db.run("INSERT INTO tracks (user_id, owner_user_id, title, status, file_url, stream_url) VALUES (?, ?, 'Secret', 'pending', '/x.mp3', '/x.mp3')", [owner.id, owner.id])).lastID;
    for (const path of [`/api/tracks/${id}`, `/api/tracks/${id}/stream`, `/api/stream/${id}/index.m3u8`]) expect((await call('GET', path)).status, path).toBe(404);
    expect((await call('GET', `/api/tracks/${id}`, undefined, other.token)).status).toBe(404);
    expect((await call('GET', `/api/tracks/${id}`, undefined, owner.token)).status).toBe(200);
    await db.run("UPDATE tracks SET status = 'live' WHERE id = ?", [id]);
    expect((await call('GET', `/api/tracks/${id}`)).status).toBe(200);
    expect((await call('GET', `/api/tracks/${id}/stream`)).status).toBe(302);
  });
});
