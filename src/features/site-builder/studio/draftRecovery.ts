import type { PageDoc } from './studioCore.js';

export interface DraftBackup { version: 1; revision: number; updatedAt: number; doc: PageDoc }
export function draftKey(account: string, pageId: number): string {
  return 'sonic-studio-draft:v1:' + encodeURIComponent(account) + ':' + pageId;
}
export function decodeBackup(raw: string | null, validate: (value: unknown) => string[]): DraftBackup | null {
  if (!raw || raw.length > 950000) return null;
  try {
    const value = JSON.parse(raw);
    if (!value || value.version !== 1 || !Number.isSafeInteger(value.revision) || value.revision < 0 ||
      !Number.isSafeInteger(value.updatedAt) || value.updatedAt <= 0 || validate(value.doc).length) return null;
    return value as DraftBackup;
  } catch { return null; }
}
export function encodeBackup(doc: PageDoc, revision: number, validate: (value: unknown) => string[]): string | null {
  if (!Number.isSafeInteger(revision) || revision < 0 || validate(doc).length) return null;
  const raw = JSON.stringify({version:1,revision,updatedAt:Date.now(),doc});
  return raw.length <= 950000 ? raw : null;
}
export function canRestore(backup: DraftBackup, revision: number): boolean {
  return backup.revision === revision;
}
/** Compare the exact record observed by this editor. Never deliberately replace another tab's backup. */
export function writeBackup(storage: Pick<Storage,'getItem'|'setItem'|'removeItem'>, key: string, expected: string | null, next: string | null): boolean {
  if(storage.getItem(key) !== expected) return false;
  if(next === null) storage.removeItem(key); else storage.setItem(key,next);
  return true;
}
