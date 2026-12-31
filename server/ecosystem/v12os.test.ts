import { describe, it, expect, vi, afterEach } from 'vitest';
import { sendToV12OS, rejectReason, signTransit } from './v12os.js';

const env = { V12_V12_OS_URL: 'https://os.test', V12_V12_OS_WEBHOOK_SECRET: 'shared' } as any;
afterEach(() => vi.unstubAllGlobals());

// Produced by V12 OS's own transit.sign(). If either side changes the format, this fails.
const GOLDEN = { ts: 1798681000000, nonce: 'abc123', tenant: 'sonicstream', correlation: 'cor_1', body: { b: [1, { z: null, a: 'é' }], a: true } };

describe('V12 OS transit', () => {
  it("matches V12 OS's own signature", () => {
    expect(signTransit('shared', GOLDEN)).toBe('sha256=c9f51d71a031f41af41924fa15c4309e0f8d2c6da70dc8e10d0353f1b6211308');
  });
  const outgoing = async () => {
    const f = vi.fn(async () => new Response('{}')); vi.stubGlobal('fetch', f);
    expect((await sendToV12OS('sonicstream.member.joined', { memberType: 'artist', skip: undefined }, env)).sent).toBe(true);
    const [url, init] = f.mock.calls[0] as any;
    expect(url).toBe('https://os.test/api/v1/transit/inbound/sonicstream');
    return { headers: init.headers, body: JSON.parse(init.body) };
  };
  it('accepts a genuine message once, then calls it a replay', async () => {
    const m = await outgoing();
    expect(rejectReason(m.headers, m.body, env)).toBeNull();
    expect(rejectReason(m.headers, m.body, env)).toBe('replay');
  });
  it('drops altered, stale, unsigned and unconfigured messages', async () => {
    const m = await outgoing();
    expect(rejectReason(m.headers, { ...m.body, extra: 1 }, env)).toBe('bad-signature');
    expect(rejectReason({ ...m.headers, 'x-v12-timestamp': '1000' }, m.body, env)).toBe('stale-timestamp');
    expect(rejectReason({}, m.body, env)).toBe('missing-signature-headers');
    expect(rejectReason(m.headers, m.body, {} as any)).toBe('channel-not-established');
  });
});
