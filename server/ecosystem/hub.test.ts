import { describe, it, expect, vi, afterEach } from 'vitest';
import { sendToHub } from './hub.js';
import { verifyWebhook } from './webhooks.js';

const env = { V12_V12_MULTIMEDIA_URL: 'https://hub.test/', V12_V12_MULTIMEDIA_WEBHOOK_SECRET: 'shared' } as any;
afterEach(() => vi.unstubAllGlobals());

describe('sendToHub', () => {
  it('sends an event the hub can verify', async () => {
    const f = vi.fn(async () => new Response('{"received":true}')); vi.stubGlobal('fetch', f);
    expect(await sendToHub('sonicstream.member.joined', { memberType: 'artist' }, env)).toEqual({ sent: true, status: 200 });
    const [url, init] = f.mock.calls[0] as any;
    expect(url).toBe('https://hub.test/api/ecosystem/webhook');
    expect(() => verifyWebhook('shared', init.body, init.headers['V12-Signature'])).not.toThrow();
    expect(JSON.parse(init.body)).toMatchObject({ type: 'sonicstream.member.joined', source: 'sonicstream', data: { memberType: 'artist' } });
  });
  it('reports a refusal and never throws', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('nope', { status: 403 })));
    expect(await sendToHub('x', {}, env)).toEqual({ sent: false, status: 403, reason: 'nope' });
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('down'); }));
    expect((await sendToHub('x', {}, env)).sent).toBe(false);
  });
  it('stays silent when unconfigured', async () => {
    const f = vi.fn(); vi.stubGlobal('fetch', f);
    expect(await sendToHub('x', {}, {} as any)).toEqual({ sent: false, reason: 'not_configured' });
    expect(f).not.toHaveBeenCalled();
  });
});
