/**
 * Slows down password guessing. The limit on /api/auth is per internet address, so guesses spread over many addresses
 * walked past it. These count WRONG passwords per account. Kept in memory: a restart clears them.
 */
import { RateLimiterMemory } from 'rate-limiter-flexible';

const WINDOW = 15 * 60;
// Low for one visitor; much higher across everybody, so a stranger cannot easily lock a member out.
const perVisitor = new RateLimiterMemory({ keyPrefix: 'login-visitor', points: 10, duration: WINDOW });
const perAccount = new RateLimiterMemory({ keyPrefix: 'login-account', points: 50, duration: WINDOW });
const resetEmails = new RateLimiterMemory({ keyPrefix: 'reset-email', points: 3, duration: 60 * 60 });

const visitor = (mail: string, ip?: string) => `${ip || 'unknown'}|${mail}`;
const spent = async (limiter: RateLimiterMemory, key: string) => ((await limiter.get(key))?.consumedPoints ?? 0) >= limiter.points;
const count = (limiter: RateLimiterMemory, key: string) => limiter.consume(key).then(() => true, () => false);

export const loginBlocked = async (mail: string, ip?: string) => await spent(perVisitor, visitor(mail, ip)) || await spent(perAccount, mail);
export const loginFailed = async (mail: string, ip?: string) => { await count(perVisitor, visitor(mail, ip)); await count(perAccount, mail); };
export const loginSucceeded = async (mail: string, ip?: string) => { await perVisitor.delete(visitor(mail, ip)); };

/** At most 3 reset emails an hour to one address, so the form cannot be used to flood somebody's inbox. */
export const mayEmailReset = (mail: string) => count(resetEmails, mail);
