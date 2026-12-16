/**
 * The bus, after delegating to the protocol.
 *
 * The test that earns its place is the privileged-scope one. Everything else
 * here guards the promise that this migration is NON-BREAKING: ordinary
 * traffic must keep working over HMAC, because the other end of the bus lives
 * in a different repository and does not deploy at the same time.
 */

import { test } from 'vitest';
import assert from 'node:assert/strict';
import { generateKeyPairSync, createHmac } from 'node:crypto';

import {
  signServiceToken,
  verifyServiceToken,
  EcosystemAuthError,
  httpStatusFor,
  resetKeyCaches,
  selfSigningKey,
} from './bus.js';

const SECRET = 'shared-secret-every-app-holds';
const SELF = 'sonicstream';
const PEER = 'radius-iq';

function ed25519() {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  return {
    privatePem: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
    publicPem: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
  };
}

function catchAuth(fn: () => unknown): EcosystemAuthError {
  try {
    fn();
  } catch (e) {
    assert.ok(e instanceof EcosystemAuthError, `expected EcosystemAuthError, got ${String(e)}`);
    return e as EcosystemAuthError;
  }
  assert.fail('expected a refusal');
}

// ------------------------------------------------- the non-breaking promise

test('ordinary scopes still round-trip over HMAC — the other end need not change', () => {
  resetKeyCaches();
  for (const scope of [['ping'], ['user:handoff'], ['data:read'], ['ping', 'data:read']]) {
    const t = signServiceToken(SECRET, { iss: PEER, aud: SELF, scope });
    const claims = verifyServiceToken(SECRET, t, { aud: SELF, scope: scope[0] });
    assert.equal(claims.iss, PEER);
    assert.deepEqual(claims.scope, scope);
  }
});

test('audience isolation still holds — a token for someone else is refused', () => {
  resetKeyCaches();
  const t = signServiceToken(SECRET, { iss: PEER, aud: 'ceos', scope: ['ping'] });
  const err = catchAuth(() => verifyServiceToken(SECRET, t, { aud: SELF }));
  assert.equal(err.code, 'WRONG_AUDIENCE');
});

test('a missing scope is still refused', () => {
  resetKeyCaches();
  const t = signServiceToken(SECRET, { iss: PEER, aud: SELF, scope: ['ping'] });
  const err = catchAuth(() => verifyServiceToken(SECRET, t, { aud: SELF, scope: 'data:read' }));
  assert.equal(err.code, 'MISSING_SCOPE');
});

test('a tampered signature is still refused', () => {
  resetKeyCaches();
  const t = signServiceToken(SECRET, { iss: PEER, aud: SELF, scope: ['ping'] });
  const [h, b] = t.split('.');
  const err = catchAuth(() => verifyServiceToken(SECRET, `${h}.${b}.not-the-signature`, { aud: SELF }));
  assert.ok(['BAD_SIGNATURE', 'MALFORMED'].includes(err.code), `got ${err.code}`);
});

// ------------------------------------------------------------ D3, the point

test('A PRIVILEGED SCOPE CANNOT BE HMAC-MINTED — refused at the source', () => {
  resetKeyCaches();
  for (const scope of ['ledger:submit', 'release:request', 'intelligence:approve']) {
    const err = catchAuth(() => signServiceToken(SECRET, { iss: SELF, aud: PEER, scope: [scope] }));
    assert.equal(err.code, 'WEAK_ALGORITHM', `${scope} should refuse to be HMAC-signed`);
    assert.match(err.message, /every app/i);
  }
});

test('a privileged scope smuggled in beside an ordinary one is still refused', () => {
  resetKeyCaches();
  const err = catchAuth(() =>
    signServiceToken(SECRET, { iss: SELF, aud: PEER, scope: ['ping', 'ledger:submit'] }),
  );
  assert.equal(err.code, 'WEAK_ALGORITHM');
});

test('and refused on RECEIPT too, however it was minted', () => {
  // The minting refusal protects us from ourselves. This one protects us from
  // a peer running the old hand-rolled signer, which will HMAC anything.
  resetKeyCaches();
  const forged = (() => {
    const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
    const now = Math.floor(Date.now() / 1000);
    const h = b64({ alg: 'HS256', typ: 'V12-SVC' });
    const body = b64({ iss: PEER, aud: SELF, scope: ['ledger:submit'], iat: now, exp: now + 60 });
    const sig = createHmac('sha256', SECRET).update(`${h}.${body}`).digest('base64url');
    return `${h}.${body}.${sig}`;
  })();
  const err = catchAuth(() => verifyServiceToken(SECRET, forged, { aud: SELF }));
  assert.equal(err.code, 'WEAK_ALGORITHM');
  assert.match(err.message, /Ed25519/);
});

// ------------------------------------------------------------------ Ed25519

test('with a key, privileged scopes mint and verify', () => {
  resetKeyCaches();
  const { privatePem, publicPem } = ed25519();
  process.env.V12_SIGNING_KEY = privatePem;
  process.env.V12_SIGNING_KID = 'k1';
  process.env.V12_APP_ID = SELF;
  process.env.V12_PEER_PUBLIC_KEYS = JSON.stringify({ [SELF]: { k1: publicPem } });

  assert.ok(selfSigningKey(), 'a key should be configured');
  const t = signServiceToken(SECRET, { iss: SELF, aud: PEER, scope: ['ledger:submit'] });
  const claims = verifyServiceToken(SECRET, t, { aud: PEER, scope: 'ledger:submit' });
  assert.equal(claims.iss, SELF);

  delete process.env.V12_SIGNING_KEY;
  delete process.env.V12_SIGNING_KID;
  delete process.env.V12_PEER_PUBLIC_KEYS;
  resetKeyCaches();
});

test('a MALFORMED key does not silently fall back to HMAC', () => {
  // A rotation typo must not quietly downgrade every privileged call.
  resetKeyCaches();
  process.env.V12_SIGNING_KEY = '-----BEGIN PRIVATE KEY-----\nnonsense\n-----END PRIVATE KEY-----\n';
  process.env.V12_SIGNING_KID = 'k1';
  assert.equal(selfSigningKey(), null, 'a bad key resolves to no key');
  const err = catchAuth(() => signServiceToken(SECRET, { iss: SELF, aud: PEER, scope: ['ledger:submit'] }));
  assert.equal(err.code, 'WEAK_ALGORITHM', 'privileged stays refused rather than HMAC-signed');
  delete process.env.V12_SIGNING_KEY;
  delete process.env.V12_SIGNING_KID;
  resetKeyCaches();
});

test('a malformed peer key directory does not break ordinary verification', () => {
  // A typo in V12_PEER_PUBLIC_KEYS must not take the whole bus down. It leaves
  // the directory empty, so Ed25519 tokens are refused with NO_KEY while
  // HMAC traffic — everything the bus actually carries today — keeps working.
  resetKeyCaches();
  process.env.V12_PEER_PUBLIC_KEYS = '{not json at all';
  const t = signServiceToken(SECRET, { iss: PEER, aud: SELF, scope: ['ping'] });
  const claims = verifyServiceToken(SECRET, t, { aud: SELF, scope: 'ping' });
  assert.equal(claims.iss, PEER);
  delete process.env.V12_PEER_PUBLIC_KEYS;
  resetKeyCaches();
});

// -------------------------------------------------------------- status codes

test('"we do not believe you" is 401; "we do, and no" is 403', () => {
  // Answering 403 to alg:none would confirm the guessed issuer is a real app.
  assert.equal(httpStatusFor('MALFORMED'), 401);
  assert.equal(httpStatusFor('BAD_SIGNATURE'), 401);
  assert.equal(httpStatusFor('UNKNOWN_ISSUER'), 401);
  assert.equal(httpStatusFor('NO_KEY'), 401);
  assert.equal(httpStatusFor('WEAK_ALGORITHM'), 403);
  assert.equal(httpStatusFor('MISSING_SCOPE'), 403);
  assert.equal(httpStatusFor('WRONG_AUDIENCE'), 403);
});

test('an unknown issuer is refused before any signature work', () => {
  resetKeyCaches();
  const t = signServiceToken(SECRET, { iss: 'not-an-app', aud: SELF, scope: ['ping'] });
  const err = catchAuth(() => verifyServiceToken(SECRET, t, { aud: SELF }));
  assert.equal(err.code, 'UNKNOWN_ISSUER');
});
