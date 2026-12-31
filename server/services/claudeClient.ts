/**
 * SONIC AI (2026-12) — Anthropic Claude backend.
 *
 * Replaces the Google Gemini (@google/genai) calls that powered AI Studio. The
 * platform's Google Cloud project is suspended, so every Gemini call returned
 * 503; these helpers run AI Studio's text features on the platform's own
 * Anthropic key instead.
 *
 * Text + JSON only. Image / video / audio generation is NOT handled here —
 * those run on Replicate / MiniMax, or return a clear "unavailable" response.
 *
 * No SDK dependency: this calls the Anthropic Messages API directly over the
 * global fetch (Node 18+), so nothing new needs to be installed.
 */
import { config } from '../config.js';

const ANTHROPIC_URL = 'https://api.anthropic.com/v1/messages';
const ANTHROPIC_VERSION = '2023-06-01';

export interface ClaudeOptions {
  system?: string;
  maxTokens?: number;
  temperature?: number;
  model?: string;
  timeoutMs?: number;
}

/** True when an Anthropic key is present, so callers can fall back gracefully. */
export function isClaudeConfigured(): boolean {
  return !!config.ANTHROPIC_API_KEY;
}

/** Asks (free of charge) whether the key and model are accepted, so a retired model shows in the log and not to members. */
export async function logClaudeCheck(): Promise<void> {
  if (!config.ANTHROPIC_API_KEY) return console.error('[AI] NOT WORKING: ANTHROPIC_API_KEY is not set');
  try {
    const r = await fetch(`https://api.anthropic.com/v1/models/${encodeURIComponent(config.ANTHROPIC_MODEL)}`, {
      headers: { 'x-api-key': config.ANTHROPIC_API_KEY, 'anthropic-version': ANTHROPIC_VERSION }, signal: AbortSignal.timeout(15_000),
    });
    if (r.ok) console.log(`[AI] ${config.ANTHROPIC_MODEL}: OK`);
    else console.error(`[AI] NOT WORKING: ${config.ANTHROPIC_MODEL} answered ${r.status}`);
  } catch (e: any) { console.error(`[AI] NOT WORKING: ${e?.name === 'TimeoutError' ? 'timeout' : 'network error'}`); }
}

/**
 * Send a single-prompt request to Claude and return the concatenated text.
 * Throws when the key is missing or the API errors — callers that have their
 * own fallback should wrap this in try/catch.
 */
export async function claudeText(prompt: string, opts: ClaudeOptions = {}): Promise<string> {
  if (!config.ANTHROPIC_API_KEY) {
    throw new Error('ANTHROPIC_API_KEY not configured');
  }

  const body: any = {
    model: opts.model || config.ANTHROPIC_MODEL,
    max_tokens: opts.maxTokens ?? 1024,
    messages: [{ role: 'user', content: prompt }],
  };
  if (opts.system) body.system = opts.system;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), opts.timeoutMs ?? 60_000);

  let res: any;
  try {
    res = await fetch(ANTHROPIC_URL, {
      method: 'POST',
      headers: {
        'x-api-key': config.ANTHROPIC_API_KEY,
        'anthropic-version': ANTHROPIC_VERSION,
        'content-type': 'application/json',
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timer);
  }

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Claude API error ${res.status}: ${errText.slice(0, 300)}`);
  }

  const data: any = await res.json();
  const text = (data?.content || [])
    .filter((b: any) => b?.type === 'text')
    .map((b: any) => b.text || '')
    .join('')
    .trim();
  return text;
}

/**
 * Ask Claude for strict JSON. Instructs Claude to return a single raw JSON
 * value, strips any accidental markdown fences, and parses it. Throws on
 * unparseable output so the caller's fallback can take over.
 */
export async function claudeJSON<T = any>(prompt: string, opts: ClaudeOptions = {}): Promise<T> {
  const system =
    (opts.system ? opts.system + '\n\n' : '') +
    'Respond with a single valid raw JSON value only. No prose, no explanation, and no markdown code fences.';
  const raw = await claudeText(prompt, { ...opts, system });
  const cleaned = raw.replace(/```json/gi, '').replace(/```/g, '').trim();
  return JSON.parse(cleaned) as T;
}

export default { claudeText, claudeJSON, isClaudeConfigured };
