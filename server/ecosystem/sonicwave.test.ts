import { describe, it, expect } from 'vitest';
import jwt from 'jsonwebtoken';
import { sonicWaveLink, sendToSonicWave, SONICWAVE_STUDIO } from './sonicwave.js';

const env = { V12_SONICWAVE_HANDOFF_SECRET: 'h'.repeat(40) } as any;
const member = { id: 'u_1', email: 'a@b.com', name: 'A', emailVerified: 1 };

describe('opening SonicWave', () => {
  it('signs a confirmed member in with a short, single-purpose pass', () => {
    const url = new URL(sonicWaveLink(member, env));
    expect(url.search).toBe('');
    const c: any = jwt.verify(new URLSearchParams(url.hash.slice(1)).get('v12_sso')!, env.V12_SONICWAVE_HANDOFF_SECRET, { audience: 'sonicwave', issuer: 'sonicstream' });
    expect(c).toMatchObject({ sub: 'u_1', email: 'a@b.com', email_verified: true });
    expect(c.jti).toBeTruthy();
    expect(c.exp - c.iat).toBe(120);
  });
  it('sends an unconfirmed member, or an unconfigured link, to the plain Studio', () => {
    expect(sonicWaveLink({ ...member, emailVerified: 0 }, env)).toBe(SONICWAVE_STUDIO);
    expect(sonicWaveLink(member, {} as any)).toBe(SONICWAVE_STUDIO);
  });
  it('sends nothing when unconfigured', async () => {
    expect((await sendToSonicWave('x', {}, {} as any)).reason).toBe('not_configured');
  });
});
