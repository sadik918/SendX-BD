// =============================================================================
// Single Source of Truth for API Base URL & Resilient Fetch / JSON Handling
// =============================================================================

export const FRIENDLY_API_UNAVAILABLE_BN = 'সার্ভার এখন পাওয়া যাচ্ছে না, একটু পরে চেষ্টা করুন।';
export const FRIENDLY_API_UNAVAILABLE_EN =
  'Server is currently unavailable, please try again shortly.';

export class ApiUnavailableError extends Error {
  readonly code = 'API_UNAVAILABLE';
  readonly httpStatus: number | null;

  constructor(message?: string, httpStatus: number | null = null) {
    super(message || getFriendlyApiErrorMessage());
    this.name = 'ApiUnavailableError';
    this.httpStatus = httpStatus;
  }
}

export function normalizeApiBaseUrl(raw?: string | null): string {
  if (!raw || typeof raw !== 'string') return '';
  const trimmed = raw.trim().replace(/\/+$/, '');
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return '';
    }
    return `${parsed.origin}${parsed.pathname}`.replace(/\/+$/, '');
  } catch {
    return '';
  }
}

function readEnvApiBaseUrl(): string {
  try {
    const meta = import.meta as unknown as { env?: Record<string, string | undefined> };
    return normalizeApiBaseUrl(meta?.env?.VITE_API_BASE_URL ?? '');
  } catch {
    return '';
  }
}

export const API_BASE_URL: string = readEnvApiBaseUrl();

export function getActiveUiLanguage(): 'bn' | 'en' {
  if (typeof document !== 'undefined') {
    const docLang = (document.documentElement.lang || '').toLowerCase();
    if (docLang.startsWith('en')) return 'en';
  }
  return 'bn';
}

export function getFriendlyApiErrorMessage(language?: 'bn' | 'en'): string {
  const lang = language ?? getActiveUiLanguage();
  return lang === 'en' ? FRIENDLY_API_UNAVAILABLE_EN : FRIENDLY_API_UNAVAILABLE_BN;
}

export function apiUrl(path: string, baseOverride?: string): string {
  const trimmed = path.trim();
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  const normalizedPath = trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
  const base =
    baseOverride !== undefined ? normalizeApiBaseUrl(baseOverride) : API_BASE_URL;
  return base ? `${base}${normalizedPath}` : normalizedPath;
}

export function getPublicApiBaseUrl(fallbackOrigin?: string): string {
  if (API_BASE_URL) return API_BASE_URL;
  if (fallbackOrigin) return normalizeApiBaseUrl(fallbackOrigin);
  if (typeof window !== 'undefined' && window.location?.origin) {
    return window.location.origin.replace(/\/+$/, '');
  }
  return '';
}

export function isStaticHostingWithoutApiBase(
  hostnameOverride?: string,
  baseOverride?: string
): boolean {
  const base =
    baseOverride !== undefined ? normalizeApiBaseUrl(baseOverride) : API_BASE_URL;
  if (base) return false;
  const host = (
    hostnameOverride ??
    (typeof window !== 'undefined' ? window.location.hostname : '')
  )
    .trim()
    .toLowerCase();
  return host.endsWith('.web.app') || host.endsWith('.firebaseapp.com');
}

export function isHtmlPayload(bodyText: string, contentType: string | null): boolean {
  const ct = (contentType || '').toLowerCase();
  if (ct.includes('text/html') || ct.includes('application/xhtml')) return true;
  const sample = bodyText.trimStart().slice(0, 64).toLowerCase();
  return sample.startsWith('<!doctype html') || sample.startsWith('<html');
}

export async function readApiJson<T = unknown>(
  res: Response,
  language?: 'bn' | 'en'
): Promise<T> {
  const contentType = res.headers.get('content-type');
  let rawText = '';
  try {
    rawText = await res.text();
  } catch {
    throw new ApiUnavailableError(getFriendlyApiErrorMessage(language), res.status || null);
  }

  if (!rawText.trim() || isHtmlPayload(rawText, contentType)) {
    throw new ApiUnavailableError(getFriendlyApiErrorMessage(language), res.status || null);
  }

  try {
    return JSON.parse(rawText) as T;
  } catch {
    throw new ApiUnavailableError(getFriendlyApiErrorMessage(language), res.status || null);
  }
}

export function isLikelyRawParseOrNetworkError(message: string): boolean {
  const lower = (message || '').toLowerCase();
  return (
    lower.includes('unexpected token') ||
    lower.includes('is not valid json') ||
    lower.includes('unexpected end of json') ||
    lower.includes('failed to fetch') ||
    lower.includes('networkerror') ||
    lower.includes('load failed') ||
    lower.includes('err_connection') ||
    lower.includes('<!doctype')
  );
}

export function sanitizeUiErrorMessage(
  err: unknown,
  fallbackBn: string,
  fallbackEn?: string,
  language?: 'bn' | 'en'
): string {
  if (err instanceof ApiUnavailableError) {
    return getFriendlyApiErrorMessage(language);
  }
  const msg = err instanceof Error ? err.message : typeof err === 'string' ? err : '';
  if (!msg.trim()) {
    const lang = language ?? getActiveUiLanguage();
    return lang === 'en' && fallbackEn ? fallbackEn : fallbackBn;
  }
  if (isLikelyRawParseOrNetworkError(msg)) {
    return getFriendlyApiErrorMessage(language);
  }
  return msg;
}

export async function apiFetch(
  input: RequestInfo | URL,
  init?: RequestInit,
  language?: 'bn' | 'en'
): Promise<Response> {
  const target: RequestInfo | URL =
    typeof input === 'string' ? apiUrl(input) : input;

  let res: Response;
  try {
    res = await fetch(target, init);
  } catch {
    throw new ApiUnavailableError(getFriendlyApiErrorMessage(language), null);
  }

  // Wrap res.json() so any SPA HTML fallback or malformed response throws a clean bilingual error
  // instead of a raw SyntaxError ("Unexpected token '<'").
  Object.defineProperty(res, 'json', {
    configurable: true,
    value: () => readApiJson(res, language),
  });

  return res;
}

export interface ApiHealthCheckResult {
  ok: boolean;
  time: string | null;
  httpStatus: number | null;
  errorMessage?: string;
}

export async function checkApiHealth(language?: 'bn' | 'en'): Promise<ApiHealthCheckResult> {
  try {
    const res = await apiFetch('/api/v1/health', { method: 'GET', cache: 'no-store' }, language);
    const data = (await res.json()) as { ok?: boolean; time?: string };
    if (!res.ok || data.ok !== true) {
      return {
        ok: false,
        time: null,
        httpStatus: res.status,
        errorMessage: getFriendlyApiErrorMessage(language),
      };
    }
    return {
      ok: true,
      time: typeof data.time === 'string' ? data.time : null,
      httpStatus: res.status,
    };
  } catch (err) {
    return {
      ok: false,
      time: null,
      httpStatus: err instanceof ApiUnavailableError ? err.httpStatus : null,
      errorMessage: getFriendlyApiErrorMessage(language),
    };
  }
}
