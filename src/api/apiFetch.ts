import { getToken } from '../lib/sonicAuth';
import { ApiError } from './apiError';

// 2026-10-07 — SONIC AUTH: bearer token now comes from our own session store,
// not Firebase (whose suspended GCP project made every request hang/503).
const getAuthHeader = async (): Promise<Record<string, string>> => {
  const token = getToken();
  return token ? { 'Authorization': `Bearer ${token}` } : {};
};

/**
 * Standard JSON helper - now passes through camelCase to the server
 */
export const json = (data: any) => ({
  body: JSON.stringify(data),
  headers: { 'Content-Type': 'application/json' }
});

/** Files and AI answers take longer than 10 seconds, which is where every one of them used to be cut off. */
export const patience = (url: string, options: RequestInit): number =>
  options.body instanceof FormData ? 30 * 60_000 : /^\/api\/(ai|marketing|aijobs|v1\/ai)\b/.test(url) ? 150_000 : 30_000;

/** What the server says to the person, never its raw reply. */
const reason = (text: string, status: number): string => {
  try { const b = JSON.parse(text); const m = b?.message ?? b?.error?.message ?? b?.error; if (typeof m === 'string' && m) return m; } catch { /* not JSON */ }
  return status >= 500 ? 'Something went wrong on our side. Please try again.' : text && text.length < 200 && !text.includes('<') ? text : `Request failed with status ${status}`;
};

export const apiFetch = async <T>(url: string, options: RequestInit = {}): Promise<T> => {
  const authHeader = await getAuthHeader();
  
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), patience(url, options));

  const headers: Record<string, string> = {
    'Accept': 'application/json',
    ...(options.body && !(options.body instanceof FormData)
      ? { 'Content-Type': 'application/json' }
      : {}),
    ...authHeader,
    ...(options.headers as Record<string, string>),
  };

  try {
    const res = await fetch(url, {
      ...options,
      headers,
      signal: controller.signal,
    });

    clearTimeout(timeoutId);

    if (!res.ok) {
      const text = await res.text();
      throw new ApiError(reason(text, res.status), res.status);
    }

    if (res.status === 204) return {} as T;

    const contentType = res.headers.get('content-type') || '';
    if (!contentType.includes('application/json')) {
      const text = await res.text();
      throw new Error(`Expected JSON but got ${contentType}. ${text.slice(0, 200)}`);
    }

    // Server now returns camelCase (thanks to db mapping), so we just return it
    return await res.json() as T;
  } catch (error) {
    clearTimeout(timeoutId);
    if (error instanceof ApiError) throw error;
    if (error instanceof Error && error.name === 'AbortError') {
      throw new ApiError('That took too long. Please try again.', 408);
    }
    throw error;
  }
};

