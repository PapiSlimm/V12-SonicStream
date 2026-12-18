/**
 * The identity assertion.
 *
 * These run against the REAL published registry, not a fixture. That is the
 * point: the check is only worth anything if it breaks when the registry and
 * this application disagree, and a fixture would agree with whatever it was
 * written beside.
 */

import { test } from 'vitest';
import assert from 'node:assert/strict';

import {
  assertIdentity,
  describeIdentityAtBoot,
  IdentityError,
  REQUIRED_SCOPES,
  DEFAULT_APP_ID,
} from './identity.js';
import { APP_REGISTRY, SCOPE_GRANTS } from '@v12/ledger-protocol';

/** node:assert's throws() returns nothing, so capture the error to inspect it. */
function refusal(fn: () => unknown): IdentityError {
  try {
    fn();
  } catch (e) {
    assert.ok(e instanceof IdentityError, `expected IdentityError, got ${String(e)}`);
    return e as IdentityError;
  }
  assert.fail('expected a refusal, but the boot was allowed');
}

test('this application resolves against the published registry', () => {
  const id = assertIdentity({});
  assert.equal(id.appId, DEFAULT_APP_ID);
  assert.equal(id.name, 'V12 SonicStream');
  assert.equal(id.status, 'live');
});

test('every scope this application declares is actually granted to it', () => {
  // The assertion that would have caught SonicVisual. If someone adds a
  // feature needing media:process, this fails on the next boot rather than on
  // the first call that needed it.
  const granted = SCOPE_GRANTS[DEFAULT_APP_ID];
  for (const s of REQUIRED_SCOPES) {
    assert.ok(granted.includes(s as never), `${s} is declared but not granted`);
  }
});

test('an unregistered app id refuses the boot, and says what to do instead', () => {
  const err = refusal(() => assertIdentity({ V12_APP_ID: 'sonicstreem' }));
  assert.equal(err.code, 'unknown_app');
  assert.match(err.message, /unknown issuer/);
  // The remedy must not be "make the error go away".
  assert.match(err.humanPath, /Do not change V12_APP_ID/);
});

test('a RESERVED app refuses the boot — named is not admitted', () => {
  // Pick a genuinely reserved id from the live registry rather than inventing
  // one, so this test tracks reality.
  const reserved = Object.keys(APP_REGISTRY).find(
    (k) => (APP_REGISTRY as Record<string, { status: string }>)[k].status === 'reserved',
  );
  assert.ok(reserved, 'the registry should contain reserved apps');
  const err = refusal(() => assertIdentity({ V12_APP_ID: reserved! }));
  assert.equal(err.code, 'reserved_app');
  assert.match(err.humanPath, /reviewed one-word change/);
});

test('an app granted fewer scopes than it needs refuses the boot', () => {
  // Found in the live registry rather than hardcoded, so this tracks reality.
  // It must be LIVE: a reserved app is refused by the earlier check, and
  // asserting ungranted_scope against one would be testing the wrong rule.
  const underGranted = Object.keys(APP_REGISTRY).find((k) => {
    const d = (APP_REGISTRY as Record<string, { status: string }>)[k];
    const g = (SCOPE_GRANTS as Record<string, readonly string[] | undefined>)[k] ?? [];
    return d.status === 'live' && REQUIRED_SCOPES.some((s) => !g.includes(s));
  });
  assert.ok(underGranted, 'expected at least one live app granted less than SonicStream needs');

  const err = refusal(() => assertIdentity({ V12_APP_ID: underGranted! }));
  assert.equal(err.code, 'ungranted_scope');
  assert.match(err.message, /disagree about what it may do/);
  assert.match(err.humanPath, /neither is made by editing REQUIRED_SCOPES/);
});

test('V12_APP_ID overrides the default, and whitespace does not defeat the check', () => {
  const id = assertIdentity({ V12_APP_ID: '  sonicstream  ' });
  assert.equal(id.appId, 'sonicstream');
});

test('over-granted scopes are reported, not refused', () => {
  const id = assertIdentity({});
  // SonicStream is granted 11 and declares 4. The surplus is a finding to
  // surface, not a reason to refuse to start.
  assert.ok(id.unused.length > 0, 'this app is over-granted today');
  assert.equal(id.granted.length, id.unused.length + REQUIRED_SCOPES.length);
  assert.match(describeIdentityAtBoot(id), /Granted and unused:/);
  assert.match(describeIdentityAtBoot(id), /nobody is watching/);
});

test('the boot line stays one line when nothing is over-granted', () => {
  const line = describeIdentityAtBoot({
    appId: 'sonicstream' as never,
    name: 'V12 SonicStream',
    status: 'live',
    granted: [...REQUIRED_SCOPES],
    unused: [],
  });
  assert.equal(line.includes('Granted and unused'), false);
  assert.match(line, /4\/4 granted scopes in use/);
});

test('no scope is declared twice', () => {
  assert.equal(new Set(REQUIRED_SCOPES).size, REQUIRED_SCOPES.length);
});
