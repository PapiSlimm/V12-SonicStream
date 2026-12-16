import { describe, it, expect } from 'vitest';
import { withReturning } from '../../db.js';
import { envSegment, resolvePeer } from '../ecosystem.js';
import { signServiceToken, verifyServiceToken } from '../../ecosystem/bus.js';
import { buildSignedWebhook, verifyWebhook } from '../../ecosystem/webhooks.js';

describe('Postgres lastID fix', () => {
  it('adds RETURNING * to plain INSERTs only', () => {
    expect(withReturning('INSERT INTO events (a) VALUES ($1)')).toBe('INSERT INTO events (a) VALUES ($1) RETURNING *');
    expect(withReturning('INSERT INTO t (a) VALUES ($1);')).toBe('INSERT INTO t (a) VALUES ($1) RETURNING *');
    expect(withReturning('INSERT INTO t (a) VALUES ($1) RETURNING id')).toBe('INSERT INTO t (a) VALUES ($1) RETURNING id');
    expect(withReturning('UPDATE t SET a = $1')).toBe('UPDATE t SET a = $1');
  });
});

describe('V12 bus contract (same as the hub)', () => {
  it('env naming', () => {
    expect(envSegment('radius-iq')).toBe('RADIUS_IQ');
    expect(resolvePeer('radius-iq', { V12_RADIUS_IQ_URL: 'https://r', V12_SERVICE_KEY: 'k' } as any)).toMatchObject({ url: 'https://r', key: 'k' });
  });
  it('tokens are audience-bound', () => {
    const t = signServiceToken('k', { iss: 'v12-multimedia', aud: 'sonicstream', scope: ['ping'] });
    expect(verifyServiceToken('k', t, { aud: 'sonicstream', scope: 'ping' }).iss).toBe('v12-multimedia');
    expect(() => verifyServiceToken('k', t, { aud: 'radius-iq' })).toThrow();
  });
  it('webhooks round-trip and reject tampering', () => {
    const { headers, body } = buildSignedWebhook('secret', { id: '1', type: 'radiusiq.campaign.created' });
    expect(() => verifyWebhook('secret', body, headers['V12-Signature'])).not.toThrow();
    expect(() => verifyWebhook('secret', body.replace('1', '2'), headers['V12-Signature'])).toThrow();
  });
});
