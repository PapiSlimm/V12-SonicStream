/**
 * The release gate — the one place a track becomes public.
 *
 * WHY THIS FILE EXISTS
 * --------------------
 * Two things were true of SonicStream before it:
 *
 * 1. `APP_REGISTRY["sonicstream"]` says, in the ecosystem protocol:
 *
 *        "Public feed — publication to it is a release under §13.3(1)."
 *
 *    §13.3 releases are refused while the Inspectorate is below quorum.
 *    Nothing in this application had ever consulted it.
 *
 * 2. There was a moderation queue that could never receive anything. Both
 *    upload paths in `domains/music/tracks.routes.ts` insert `status = 'live'`
 *    directly, and `routes/admin.ts` serves `/pending-tracks` from
 *    `WHERE status = 'pending'`. Nothing is ever written as pending, so the
 *    queue is always empty and `/approve-track` can never fire for an upload.
 *    The moderation feature was real code with no reachable input.
 *
 * Both are the same defect wearing two hats: publication had no chokepoint.
 * Three call sites each decided, independently and silently, that a track was
 * live. This module is the single decision, and every publication path must
 * come through it.
 *
 * WHAT IT DELIBERATELY DOES NOT DO
 * --------------------------------
 * It does not reach the network, read the database, or import anything. A gate
 * that needs a service to be up is a gate that fails open the day that service
 * is down — which is the day it matters. The policy is read once from the
 * environment and the decision is pure, so it is exhaustively testable and
 * cannot fail for an operational reason.
 *
 * ON THE DEFAULT, STATED PLAINLY
 * ------------------------------
 * The default is `open`, which is exactly today's behaviour: everything
 * publishes immediately. That is a deliberate choice about DEPLOYMENT RISK,
 * not a judgement that `open` is correct — switching a running platform to
 * fail-closed without warning would be a worse failure than the one being
 * fixed. `describePolicyAtBoot()` says so on every boot, in terms an operator
 * cannot read as routine, so the temporary default cannot quietly become
 * permanent.
 *
 * A MISCONFIGURED POLICY IS NOT `open`
 * ------------------------------------
 * An unrecognised value — a typo, a stale deploy, an empty string that was
 * meant to be set — resolves to `halted`, not to the default. The reasoning is
 * the same one `assertRatified()` uses in Apex: when a system cannot tell what
 * it is supposed to be doing, the safe answer is to do nothing, and the
 * dangerous answer is to guess the permissive one. `V12_RELEASE_POLICY=moderatd`
 * must never publish the internet.
 */

/** What this deployment does with a publication request. */
export type ReleasePolicy =
  /** Everything publishes at once. Today's behaviour; no gate in effect. */
  | 'open'
  /** Verified creators publish; everyone else lands in the moderation queue. */
  | 'moderated'
  /** Nothing publishes. The §13.3(1) / below-quorum case. */
  | 'halted';

export const RELEASE_POLICIES: readonly ReleasePolicy[] = ['open', 'moderated', 'halted'];

/** The status column a track is written with. */
export type TrackStatus = 'live' | 'pending';

export interface ReleaseRequest {
  /** Is the uploading account a verified creator? */
  actorVerified: boolean;
  /** For the audit line. Never used in the decision. */
  actorId?: string | null;
  title?: string;
}

export type ReleaseDecision =
  | {
      published: true;
      status: 'live';
      policy: ReleasePolicy;
      /** One line, for the audit log and the response. */
      reason: string;
    }
  | {
      published: false;
      /** Held for review — written to the queue, not refused. */
      status: 'pending';
      policy: ReleasePolicy;
      reason: string;
      /** What a person does next. A hold without a path is a black hole. */
      humanPath: string;
    }
  | {
      published: false;
      /** Not written at all. The upload is rejected. */
      status: null;
      policy: ReleasePolicy;
      reason: string;
      humanPath: string;
    };

/**
 * Resolve the policy from the environment.
 *
 * Unset is the documented default. Anything unrecognised is `halted` — see the
 * header. The two cases are distinguished on purpose: "nobody has configured
 * this yet" and "somebody configured this wrongly" are different situations
 * and only one of them is safe to carry on through.
 */
export function readPolicy(env: Record<string, string | undefined> = process.env): ReleasePolicy {
  const raw = (env.V12_RELEASE_POLICY ?? '').trim().toLowerCase();
  if (raw === '') return 'open';
  return (RELEASE_POLICIES as readonly string[]).includes(raw) ? (raw as ReleasePolicy) : 'halted';
}

/** Was the policy explicitly set to something this build does not understand? */
export function isMisconfigured(env: Record<string, string | undefined> = process.env): boolean {
  const raw = (env.V12_RELEASE_POLICY ?? '').trim().toLowerCase();
  return raw !== '' && !(RELEASE_POLICIES as readonly string[]).includes(raw);
}

/**
 * The single decision. Pure: same inputs, same answer, no I/O.
 */
export function decidePublication(request: ReleaseRequest, policy: ReleasePolicy): ReleaseDecision {
  switch (policy) {
    case 'halted':
      return {
        published: false,
        status: null,
        policy,
        reason:
          'Publication to the public feed is a release under §13.3(1), and releases are refused ' +
          'while this deployment is halted or its release policy is unreadable.',
        humanPath:
          'A person with the authority to lift the halt lifts it, or sets V12_RELEASE_POLICY to a ' +
          'value this build recognises: open, moderated or halted. There is no path from here that ' +
          'an upload can take on its own.',
      };

    case 'moderated':
      if (request.actorVerified) {
        return {
          published: true,
          status: 'live',
          policy,
          reason: 'Verified creator; publishes without review under the moderated policy.',
        };
      }
      return {
        published: false,
        status: 'pending',
        policy,
        reason: 'Unverified uploader; held for review rather than published.',
        humanPath:
          'An administrator reviews it at /admin/pending-tracks and approves or rejects it. Until ' +
          'this policy was in force that queue could never receive anything, because every upload ' +
          'was written live.',
      };

    case 'open':
      return {
        published: true,
        status: 'live',
        policy,
        reason:
          'Open policy: published without review. No moderation and no release check applied — ' +
          'this is the pre-gate behaviour, kept as the default so enabling the gate is a decision ' +
          'rather than a surprise.',
      };
  }
}

/**
 * The boot line. Deliberately uncomfortable when the gate is off.
 *
 * A warning that reads like status text gets filtered out of a log within a
 * week. This one names what is not happening.
 */
export function describePolicyAtBoot(
  policy: ReleasePolicy,
  misconfigured = false,
): string {
  if (misconfigured) {
    return (
      '[release-gate] V12_RELEASE_POLICY is set to a value this build does not recognise. ' +
      'Falling back to HALTED, not to open — a policy that cannot be read must not be guessed as ' +
      'the permissive one. NOTHING WILL PUBLISH until it is set to open, moderated or halted.'
    );
  }
  switch (policy) {
    case 'halted':
      return '[release-gate] policy=halted — no track will publish. Releases are refused under §13.3(1).';
    case 'moderated':
      return '[release-gate] policy=moderated — verified creators publish; everyone else is held at /admin/pending-tracks.';
    case 'open':
      return (
        '[release-gate] policy=open — EVERY UPLOAD PUBLISHES IMMEDIATELY. Moderation is bypassed and ' +
        'no release check under §13.3(1) is applied. This is the default so that enabling the gate is ' +
        'a deliberate act; it is not the intended steady state. Set V12_RELEASE_POLICY=moderated.'
      );
  }
}
