/**
 * Nothing that gets a person into an account, or is a card number, may reach a log, Sentry or the audit trail. Every
 * sink goes through here. A failed sign-in used to write the whole request, password included, to the server logs.
 */
import pino from 'pino';

export const HIDDEN = '[hidden]';
const SECRET_KEY = /pass(word|wd|phrase|code)|^(pass|pwd|pin|otp|jwt|auth|sid)$|secret|token|authorization|cookie|credential|api[-_]?key|private[-_]?key|signature|session[-_]?id|card|cvc|cvv|iban|ssn|(account|routing)[-_]?number/i;
const CARD_NUMBER = /\b\d(?:[ -]?\d){12,18}\b/g;
const BEARER = /\b(Bearer|Basic)\s+[\w.~+/=-]{8,}/gi;
const JWT = /\beyJ[\w-]{8,}\.[\w-]+\.[\w-]*/g;
const IN_TEXT = /((?:password|passwd|pwd|token|secret|api[-_]?key)["']?\s*[=:]\s*["']?)[^\s"'&,}]+/gi;

const passesLuhn = (digits: string) => [...digits].reverse().reduce((sum, c, i) => { const d = +c * (i % 2 ? 2 : 1); return sum + (d > 9 ? d - 9 : d); }, 0) % 10 === 0;

export const redactText = (text: string) => text
  .replace(BEARER, `$1 ${HIDDEN}`).replace(JWT, HIDDEN).replace(IN_TEXT, `$1${HIDDEN}`)
  .replace(CARD_NUMBER, m => passesLuhn(m.replace(/\D/g, '')) ? HIDDEN : m);

/** A copy with secrets hidden, at any depth. Never throws: a log line must not break a request. */
export function redact(value: any, seen = new WeakSet<object>()): any {
  if (typeof value === 'string') return redactText(value);
  if (!value || typeof value !== 'object') return value;
  if (Buffer.isBuffer(value) || ArrayBuffer.isView(value)) return '[binary]';
  if (value instanceof Date) return value;
  if (seen.has(value)) return '[repeated]';
  seen.add(value);
  try {
    if (value instanceof Error) return redact({ ...value, type: value.name, message: value.message, stack: value.stack }, seen);
    if (Array.isArray(value)) return value.map(v => redact(v, seen));
    if (value instanceof Map || value instanceof Set) return redact([...value], seen);
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, SECRET_KEY.test(k) && v != null && typeof v !== 'boolean' ? HIDDEN : redact(v, seen)]));
  } catch { return '[unreadable]'; }
}

const AUTH_ROUTE = /\/(auth|identity|sso|handoff)(\/|\?|$)|password/i;

/** What an error report may say about a request. Sign-in, sign-up and reset requests never include what was sent. */
export function safeRequest(req: any) {
  const url = String(req.originalUrl || req.url || '');
  return {
    method: req.method,
    url: redactText(url),
    body: AUTH_ROUTE.test(url) ? undefined : redact(req.body),
    user: req.user ? { id: req.user.id, userType: req.user.userType } : undefined,
  };
}

/** The one way to make a logger: everything handed to it is cleaned first, whoever calls it. */
export const createLogger = (destination?: pino.DestinationStream) => pino({
  serializers: { err: redact },
  hooks: {
    logMethod(args, method) { method.apply(this, args.map(a => a instanceof Error ? { err: redact(a), msg: redactText(a.message) } : redact(a)) as Parameters<typeof method>); },
  },
}, destination as pino.DestinationStream);

/** For Sentry's beforeSend, beforeSendTransaction and beforeBreadcrumb. */
export function cleanSentry<T>(event: T): T {
  const e: any = redact(event);
  if (e?.request) { delete e.request.data; delete e.request.cookies; delete e.request.headers; }
  return e;
}
export const sentryPrivacy = { sendDefaultPii: false, beforeSend: cleanSentry, beforeSendTransaction: cleanSentry, beforeBreadcrumb: cleanSentry };
