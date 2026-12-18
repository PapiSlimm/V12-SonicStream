/**
 * Secret accessor — self-hosted, NO Google Cloud (2026-12).
 *
 * Secrets come from the service's encrypted environment (Render env vars), so
 * there is no external secret-manager dependency. Previously this reached for
 * Google Cloud Secret Manager when running inside Cloud Run; that path is gone
 * (the service runs on Render), and the behaviour here matches what actually
 * happened at runtime: read from process.env, with an optional fallback.
 */
import { logger } from '../middleware/error.js';

export async function getSecret(secretName: string, fallbackValue?: string): Promise<string | undefined> {
  const value = process.env[secretName] ?? fallbackValue;
  if (value === undefined) {
    logger.debug(`[SecretManager] ${secretName} not set in environment and no fallback provided.`);
  }
  return value;
}
