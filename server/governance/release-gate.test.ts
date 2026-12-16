/**
 * The release gate.
 *
 * The test that matters most is the misconfiguration one. Everything else here
 * is arithmetic; `V12_RELEASE_POLICY=moderatd` resolving to `open` would
 * publish the internet on a typo, and it is the only failure in this file that
 * is silent in production.
 */

import { test } from 'vitest';
import assert from 'node:assert/strict';

import {
  readPolicy,
  isMisconfigured,
  decidePublication,
  describePolicyAtBoot,
  RELEASE_POLICIES,
  type ReleasePolicy,
} from '../server/governance/release-gate.ts';

const verified = { actorVerified: true, actorId: 'u1', title: 'T' };
const unverified = { actorVerified: false, actorId: 'u2', title: 'T' };

// ---------------------------------------------------------------- policy read

test('unset means open — the documented default, not an accident', () => {
  assert.equal(readPolicy({}), 'open');
  assert.equal(readPolicy({ V12_RELEASE_POLICY: '' }), 'open');
  assert.equal(readPolicy({ V12_RELEASE_POLICY: '   ' }), 'open');
  assert.equal(isMisconfigured({}), false);
});

test('A TYPO IS NOT OPEN — an unreadable policy halts rather than publishes', () => {
  // The whole point. A system that cannot tell what it is meant to be doing
  // must do nothing; guessing the permissive option is how a one-character
  // deploy mistake becomes a public incident.
  // Note: 'OPEN ' is NOT in this list. Padding and case are legitimate input
  // and the test below asserts they round-trip. Only values that name no
  // policy at all belong here.
  for (const bad of ['moderatd', 'Moderate', 'yes', 'true', 'halt', '0', 'null']) {
    const env = { V12_RELEASE_POLICY: bad };
    const policy = readPolicy(env);
    assert.notEqual(policy, 'open', `${JSON.stringify(bad)} must not resolve to open`);
  }
  assert.equal(readPolicy({ V12_RELEASE_POLICY: 'moderatd' }), 'halted');
  assert.equal(isMisconfigured({ V12_RELEASE_POLICY: 'moderatd' }), true);
});

test('each recognised policy round-trips, case and padding insensitive', () => {
  for (const p of RELEASE_POLICIES) {
    assert.equal(readPolicy({ V12_RELEASE_POLICY: p }), p);
    assert.equal(readPolicy({ V12_RELEASE_POLICY: `  ${p.toUpperCase()}  ` }), p);
    assert.equal(isMisconfigured({ V12_RELEASE_POLICY: p }), false);
  }
});

test('unset and misconfigured are distinguishable — they are different situations', () => {
  assert.equal(isMisconfigured({}), false);
  assert.equal(isMisconfigured({ V12_RELEASE_POLICY: 'nonsense' }), true);
});

// ------------------------------------------------------------------ decisions

test('halted publishes nothing, and writes nothing', () => {
  for (const who of [verified, unverified]) {
    const d = decidePublication(who, 'halted');
    assert.equal(d.published, false);
    assert.equal(d.status, null, 'halted must not even write a pending row');
    assert.match(d.reason, /§13\.3\(1\)/);
    assert.ok('humanPath' in d && d.humanPath.length > 40);
  }
});

test('halted refuses a VERIFIED creator too — a halt with exceptions is not a halt', () => {
  const d = decidePublication(verified, 'halted');
  assert.equal(d.published, false);
});

test('moderated: verified publishes, unverified is HELD rather than refused', () => {
  const v = decidePublication(verified, 'moderated');
  assert.equal(v.published, true);
  assert.equal(v.status, 'live');

  const u = decidePublication(unverified, 'moderated');
  assert.equal(u.published, false);
  assert.equal(u.status, 'pending', 'held, not rejected — the upload is kept');
  assert.ok('humanPath' in u && /pending-tracks/.test(u.humanPath));
});

test('moderated is what makes the admin queue reachable at all', () => {
  // Before the gate, both upload paths inserted status='live' and
  // /pending-tracks selected WHERE status='pending'. The queue could never
  // receive anything. This asserts the gate produces the status that feeds it.
  const u = decidePublication(unverified, 'moderated');
  assert.equal(u.status, 'pending');
});

test('open publishes everyone, and says in its own reason that nothing was checked', () => {
  for (const who of [verified, unverified]) {
    const d = decidePublication(who, 'open');
    assert.equal(d.published, true);
    assert.equal(d.status, 'live');
    assert.match(d.reason, /without review/i);
  }
});

test('the decision is pure — identical inputs, identical output, no I/O', () => {
  const a = decidePublication(unverified, 'moderated');
  const b = decidePublication({ ...unverified }, 'moderated');
  assert.deepEqual(a, b);
});

test('every policy is handled; none falls through to undefined', () => {
  for (const p of RELEASE_POLICIES) {
    for (const who of [verified, unverified]) {
      const d = decidePublication(who, p as ReleasePolicy);
      assert.ok(d && typeof d.published === 'boolean', `${p} returned nothing`);
    }
  }
});

// ----------------------------------------------------------------- boot lines

test('the open boot line is uncomfortable on purpose', () => {
  const line = describePolicyAtBoot('open');
  // A warning that reads like status text is filtered out of a log within a
  // week. This one has to name what is NOT happening.
  assert.match(line, /EVERY UPLOAD PUBLISHES IMMEDIATELY/);
  assert.match(line, /bypassed/i);
  assert.match(line, /not the intended steady state/i);
});

test('a misconfigured boot line says it chose halted, and why', () => {
  const line = describePolicyAtBoot('halted', true);
  assert.match(line, /not to open/);
  assert.match(line, /NOTHING WILL PUBLISH/);
});

test('every policy has a boot line that names the policy', () => {
  for (const p of RELEASE_POLICIES) {
    assert.match(describePolicyAtBoot(p), new RegExp(`policy=${p}`));
  }
});
