import { describe, it, expect, vi } from 'vitest';
import express from 'express';
import helmet from 'helmet';

vi.mock('../jobs.js', () => ({ connection: null }));
import { setFrameAncestors } from './frameAncestors.js';
import { rateLimit } from './rateLimit.js';

async function withApp(app: express.Express, test: (base: string) => Promise<void>) {
  const srv = app.listen(0);
  try { await test(`http://127.0.0.1:${(srv.address() as any).port}`); } finally { srv.close(); }
}

describe('security middleware', () => {
  it('frame rules keep the script rules', async () => {
    const app = express();
    app.use(helmet({ contentSecurityPolicy: { useDefaults: false, directives: { 'default-src': ["'self'"], 'script-src': ["'self'"] } } }));
    app.use((_q, res) => { setFrameAncestors(res, "'none'"); res.send('ok'); });
    await withApp(app, async base => {
      expect((await fetch(base)).headers.get('content-security-policy')).toBe("default-src 'self';script-src 'self';frame-ancestors 'none'");
    });
  });

  it('a made-up API key does not buy a fresh allowance', async () => {
    const app = express();
    app.use(rateLimit({ max: 3 }), (_q, res) => { res.send('ok'); });
    await withApp(app, async base => {
      const seen: number[] = [];
      for (let i = 0; i < 5; i++) seen.push((await fetch(`${base}/?apiKey=${i}`, { headers: { 'x-api-key': `k${i}` } })).status);
      expect(seen).toEqual([200, 200, 200, 429, 429]);
    });
  });
});
