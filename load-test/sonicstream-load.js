/*
 * SonicStream load test (k6) — READ-ONLY, safe to run against any environment.
 * -----------------------------------------------------------------------------
 * It only issues GETs to health and public read endpoints. It never writes,
 * pays, uploads, or calls paid AI, so it cannot create data, move money, or
 * incur generation costs.
 *
 * Install k6:  https://k6.io/docs/get-started/installation/
 *   macOS:   brew install k6
 *   Windows: winget install k6 --source winget      (or: choco install k6)
 *   Linux:   see the docs link above
 *
 * Run:
 *   k6 run load-test/sonicstream-load.js
 *   BASE_URL=https://v12-sonicstream.onrender.com k6 run load-test/sonicstream-load.js
 *   PROFILE=smoke k6 run load-test/sonicstream-load.js
 *   AUTH_TOKEN=<a real JWT> k6 run load-test/sonicstream-load.js   # also exercises authed reads
 *
 * ⚠️  CAPACITY WARNING: production runs on a Render 0.5 CPU / 512 MB single
 * instance. Start with PROFILE=smoke, then 'load'. Do NOT run 'stress' or
 * 'spike' against production unless you deliberately want to find its breaking
 * point (scale the instance first). Prefer pointing BASE_URL at a staging copy.
 *
 * Profiles (set via PROFILE env): smoke | load (default) | stress | spike | soak
 */

import http from 'k6/http';
import { check, sleep, group } from 'k6';
import { Rate } from 'k6/metrics';
import { textSummary } from 'https://jslib.k6.io/k6-summary/0.0.3/index.js';

const BASE_URL = (__ENV.BASE_URL || 'https://v12-sonicstream.onrender.com').replace(/\/+$/, '');
const AUTH_TOKEN = __ENV.AUTH_TOKEN || '';
const PROFILE = (__ENV.PROFILE || 'load').toLowerCase();

const errorRate = new Rate('errors');

// ── Load profiles ────────────────────────────────────────────────────────────
const PROFILES = {
  // Quick confidence check — a couple of virtual users for 30s.
  smoke: [{ duration: '30s', target: 2 }],
  // Steady, modest concurrency — the default. Safe-ish for a small instance.
  load: [
    { duration: '1m', target: 10 },
    { duration: '3m', target: 10 },
    { duration: '1m', target: 0 },
  ],
  // Find the ceiling. HEAVY — do not point at an unscaled production box.
  stress: [
    { duration: '2m', target: 50 },
    { duration: '3m', target: 50 },
    { duration: '1m', target: 100 },
    { duration: '2m', target: 100 },
    { duration: '1m', target: 0 },
  ],
  // Sudden burst — tests autoscaling / cold starts. HEAVY.
  spike: [
    { duration: '10s', target: 100 },
    { duration: '1m', target: 100 },
    { duration: '10s', target: 0 },
  ],
  // Endurance — ~1h at steady load to surface leaks / slow degradation.
  soak: [
    { duration: '2m', target: 15 },
    { duration: '56m', target: 15 },
    { duration: '2m', target: 0 },
  ],
};

export const options = {
  stages: PROFILES[PROFILE] || PROFILES.load,
  thresholds: {
    // Overall: fewer than 1% failed requests / checks.
    http_req_failed: ['rate<0.01'],
    errors: ['rate<0.01'],
    // Latency budgets (tune to your SLOs).
    http_req_duration: ['p(95)<1000', 'p(99)<2500'],
    'http_req_duration{group:::health}': ['p(95)<500'],
    'http_req_duration{group:::reads}': ['p(95)<1200'],
  },
  // Keep summary output readable.
  summaryTrendStats: ['avg', 'min', 'med', 'p(90)', 'p(95)', 'p(99)', 'max'],
};

const AUTH = AUTH_TOKEN ? { Authorization: `Bearer ${AUTH_TOKEN}` } : undefined;

// Issue one GET, tag it, and record pass/fail against `ok`.
function hit(path, { name, headers, ok } = {}) {
  name = name || path;
  const res = http.get(`${BASE_URL}${path}`, { tags: { name }, headers });
  const okFn = ok || ((r) => r.status >= 200 && r.status < 400);
  const passed = check(res, { [`${name} ok`]: okFn });
  errorRate.add(!passed);
  return res;
}

export default function () {
  // Health / readiness probes.
  group('health', () => {
    hit('/health/live', { name: 'health_live' });
    // /health/ready returns 200 when ready, 503 when the DB is down — BOTH are
    // valid probe responses, so we count "did it answer" rather than only 200.
    hit('/health/ready', { name: 'health_ready', ok: (r) => r.status === 200 || r.status === 503 });
    hit('/api/health', { name: 'api_health' });
  });

  // Public reads (no auth required).
  group('reads', () => {
    hit('/', { name: 'spa_root' });
    hit('/api/events', { name: 'events_list' });
  });

  // Authenticated reads — only when AUTH_TOKEN is supplied. Still read-only.
  if (AUTH) {
    group('authed_reads', () => {
      hit('/api/events/mine', { name: 'events_mine', headers: AUTH });
      hit('/api/playlists', { name: 'playlists_mine', headers: AUTH });
    });
  }

  // Think time so a single VU does not behave like a tight loop.
  sleep(Math.random() * 2 + 1); // 1–3s
}

// Print a compact summary to the console and drop a JSON artifact next to it.
export function handleSummary(data) {
  return {
    stdout: '\n' + textSummary(data, { indent: ' ', enableColors: true }) + '\n',
    'load-test/last-summary.json': JSON.stringify(data, null, 2),
  };
}
