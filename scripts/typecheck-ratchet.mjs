// Fails when a change ADDS type errors. The codebase carries old ones, recorded in typecheck-baseline.json;
// counting per file+code (not line) means unrelated edits do not trip it.
//   npm run typecheck                  check against the baseline
//   npm run typecheck -- --update      lower the baseline after fixing some (it refuses to raise it)
//   npm run typecheck:all              see every error
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';

const FILE = new URL('./typecheck-baseline.json', import.meta.url);
const run = spawnSync(process.execPath, ['node_modules/typescript/bin/tsc', '--noEmit', '--pretty', 'false'], { encoding: 'utf8', maxBuffer: 1 << 26 });
if (run.error || run.signal || (run.status !== 0 && !/error TS\d+/.test(run.stdout))) {
  console.error('tsc did not run:', run.error ?? run.signal ?? run.stderr ?? run.stdout);
  process.exit(1);
}

const now = {}; const lines = {};
for (const line of run.stdout.split('\n')) {
  const m = line.match(/^(.+?)\(\d+,\d+\): error (TS\d+)/) ?? line.match(/^()error (TS\d+)/);
  if (!m) continue;
  const key = `${m[1].replaceAll('\\', '/')} ${m[2]}`;
  now[key] = (now[key] ?? 0) + 1;
  (lines[key] ??= []).push(line);
}
const total = o => Object.values(o).reduce((a, b) => a + b, 0);
const save = () => writeFileSync(FILE, JSON.stringify(Object.fromEntries(Object.entries(now).sort()), null, 1) + '\n');

if (!existsSync(FILE)) { save(); console.log(`Baseline created: ${total(now)} known errors.`); process.exit(0); }
const base = JSON.parse(readFileSync(FILE, 'utf8'));
const worse = Object.keys(now).filter(k => now[k] > (base[k] ?? 0));
if (worse.length) {
  console.error(`New type errors:\n${worse.flatMap(k => [`  ${k}: ${base[k] ?? 0} -> ${now[k]}`, ...lines[k].map(l => `    ${l}`)]).join('\n')}`);
  process.exit(1);
}
if (process.argv.includes('--update')) save();
console.log(`Typecheck OK: no new errors (${total(now)} old ones remain, baseline ${total(base)}).`);
