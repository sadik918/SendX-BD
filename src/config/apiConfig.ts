// =============================================================================
// Single Source of Truth for API Base URLs, Failover & Resilient JSON Handling
// =============================================================================

import { APP_ENVIRONMENT } from './firebaseConfig';
import {
  DEFAULT_PRODUCTION_WORKER_URL,
  resolveEnvironmentApiBaseUrls,
  resolveEnvironmentFromHostname,
  resolveFrontendOriginForCheckout,
  SENDX_ENV_HEADER,
  shouldAttachEnvHeader,
} from '../utils/environmentRules';

export const FRIENDLY_API_UNAVAILABLE_BN = 'সার্ভার এখন পাওয়া যাচ্ছে না, একটু পরে চেষ্টা করুন।';
export const FRIENDLY_API_UNAVAILABLE_EN =
  'Server is currently unavailable, please try again shortly.';

/**
 * Ordered list of production API base URLs.
 * Primary: Cloudflare Worker.
 * Backup: Append Render backup URL here later (e.g. 'https://sendxbd-api.onrender.com').
 */
export const DEFAULT_API_BASE_URLS: readonly string[] = [
  DEFAULT_PRODUCTION_WORKER_URL,
];

export const API_FETCH_TIMEOUT_MS = 8_000;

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

export function parseApiBaseUrlList(rawList?: string | null): string[] {
  if (!rawList || typeof rawList !== 'string') return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of rawList.split(',')) {
    const normalized = normalizeApiBaseUrl(part);
    if (normalized && !seen.has(normalized)) {
      seen.add(normalized);
      out.push(normalized);
    }
  }
  return out;
}

function resolveConfiguredApiBaseUrls(): readonly string[] {
  const collectList = (rawList?: string, rawSingle?: string): string[] => {
    const out = parseApiBaseUrlList(rawList);
    const single = normalizeApiBaseUrl(rawSingle);
    if (single && !out.includes(single)) {
      out.push(single);
    }
    return out;
  };

  let prodApiBaseUrls: string[] = [];
  let testApiBaseUrls: string[] = [];
  let genericApiBaseUrls: string[] = [];

  try {
    const meta = import.meta as unknown as { env?: Record<string, string | undefined> };
    prodApiBaseUrls = collectList(meta?.env?.VITE_PROD_API_BASE_URLS, meta?.env?.VITE_PROD_API_BASE_URL);
    testApiBaseUrls = collectList(meta?.env?.VITE_TEST_API_BASE_URLS, meta?.env?.VITE_TEST_API_BASE_URL);
    genericApiBaseUrls = collectList(meta?.env?.VITE_API_BASE_URLS, meta?.env?.VITE_API_BASE_URL);
  } catch {
    // Non-Vite runtime (e.g. Node unit tests)
  }

  const isBrowser = typeof window !== 'undefined' && Boolean(window.location);
  const hostname = isBrowser ? window.location.hostname : '';

  return resolveEnvironmentApiBaseUrls({
    env: APP_ENVIRONMENT,
    isBrowser,
    hostname,
    prodApiBaseUrls,
    testApiBaseUrls,
    genericApiBaseUrls,
    defaultProdApiBaseUrls: DEFAULT_API_BASE_URLS,
  });
}

export const API_BASE_URLS: readonly string[] = resolveConfiguredApiBaseUrls();
export const API_BASE_URL: string = API_BASE_URLS[0] ?? '';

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
    baseOverride !== undefined ? normalizeApiBaseUrl(baseOverride) : API_BASE_URLS[0] || '';
  return base ? `${base}${normalizedPath}` : normalizedPath;
}

export function getPublicApiBaseUrl(fallbackOrigin?: string): string {
  if (API_BASE_URLS[0]) return API_BASE_URLS[0];
  if (fallbackOrigin) return normalizeApiBaseUrl(fallbackOrigin);
  if (typeof window !== 'undefined' && window.location?.origin) {
    return window.location.origin.replace(/\/+$/, '');
  }
  return '';
}

export function getDefaultPayVerifyWebhookUrl(): string {
  const base = getPublicApiBaseUrl();
  if (base) {
    return `${base}/api/payments/payverify/webhook`;
  }
  return `${DEFAULT_PRODUCTION_WORKER_URL}/api/payments/payverify/webhook`;
}

export function getFrontendCheckoutReturnPayload(tenantSlug?: string | null): {
  frontendOrigin: string;
  returnBaseUrl: string;
  returnUrl: string;
  successUrl: string;
  failUrl: string;
  cancelUrl: string;
} {
  let browserOrigin: string | null = null;
  let browserHost: string | null = null;
  let browserProto: string | null = null;
  let effectiveEnv = APP_ENVIRONMENT;
  if (typeof window !== 'undefined' && window.location) {
    browserOrigin = window.location.origin || null;
    browserHost = window.location.host || null;
    browserProto = window.location.protocol ? window.location.protocol.replace(':', '') : null;
    effectiveEnv = resolveEnvironmentFromHostname(window.location.hostname);
  }

  const frontendOrigin = resolveFrontendOriginForCheckout({
    env: effectiveEnv,
    explicitOrigin: browserOrigin,
    requestHost: browserHost,
    requestProto: browserProto,
  });
  const slug = (tenantSlug ?? '').trim().toLowerCase();
  const basePath = slug
    ? `/t/${encodeURIComponent(slug)}/checkout/return`
    : '/checkout/return';
  const returnBaseUrl = `${frontendOrigin}${basePath}`;
  return {
    frontendOrigin,
    returnBaseUrl,
    returnUrl: `${returnBaseUrl}?payment=return`,
    successUrl: `${returnBaseUrl}?payment=success`,
    failUrl: `${returnBaseUrl}?payment=fail`,
    cancelUrl: `${returnBaseUrl}?payment=cancelled`,
  };
}

export function isStaticHostingWithoutApiBase(
  hostnameOverride?: string,
  baseOverride?: string
): boolean {
  const base =
    baseOverride !== undefined ? normalizeApiBaseUrl(baseOverride) : API_BASE_URLS[0] || '';
  if (base) return false;
  const host = (
    hostnameOverride ??
    (typeof window !== 'undefined' ? window.location.hostname : '')
  )
    .trim()
    .toLowerCase();
  return host.endsWith('.web.app') || host.endsWith('.firebaseapp.com');
}

export function isTestStaticHostingWithoutApi(
  hostnameOverride?: string,
  baseOverride?: string
): boolean {
  return (
    APP_ENVIRONMENT === 'test' &&
    isStaticHostingWithoutApiBase(hostnameOverride, baseOverride)
  );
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
    lower.includes('aborterror') ||
    lower.includes('timed out') ||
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

function isNonJsonDownloadContentType(contentType: string | null): boolean {
  const ct = (contentType || '').toLowerCase();
  return (
    ct.includes('text/csv') ||
    ct.includes('application/octet-stream') ||
    ct.includes('application/zip')
  );
}

function attachSafeJsonReader(res: Response, language?: 'bn' | 'en', cachedText?: string): Response {
  if (cachedText !== undefined) {
    const rebuilt = new Response(cachedText, {
      status: res.status,
      statusText: res.statusText,
      headers: res.headers,
    });
    Object.defineProperty(rebuilt, 'json', {
      configurable: true,
      value: async () => {
        try {
          return JSON.parse(cachedText);
        } catch {
          throw new ApiUnavailableError(getFriendlyApiErrorMessage(language), rebuilt.status || null);
        }
      },
    });
    return rebuilt;
  }

  Object.defineProperty(res, 'json', {
    configurable: true,
    value: () => readApiJson(res, language),
  });
  return res;
}

async function fetchWithTimeout(
  target: RequestInfo | URL,
  init: RequestInit | undefined,
  timeoutMs: number,
  fetchImpl: typeof fetch
): Promise<Response> {
  const controller = new AbortController();
  const callerSignal = init?.signal;
  let timedOut = false;

  const onCallerAbort = () => controller.abort();
  if (callerSignal) {
    if (callerSignal.aborted) {
      controller.abort();
    } else {
      callerSignal.addEventListener('abort', onCallerAbort, { once: true });
    }
  }

  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, Math.max(500, timeoutMs));

  try {
    return await fetchImpl(target, { ...init, signal: controller.signal });
  } catch (err) {
    if (timedOut) {
      throw new Error('Request timed out');
    }
    throw err;
  } finally {
    clearTimeout(timer);
    if (callerSignal) {
      callerSignal.removeEventListener('abort', onCallerAbort);
    }
  }
}

export interface ApiFetchOptions {
  language?: 'bn' | 'en';
  bases?: readonly string[];
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

export async function apiFetchWithOptions(
  input: RequestInfo | URL,
  init?: RequestInit,
  options: ApiFetchOptions = {}
): Promise<Response> {
  const language = options.language;
  const timeoutMs = options.timeoutMs ?? API_FETCH_TIMEOUT_MS;
  const fetchImpl = options.fetchImpl ?? fetch;

  const isAbsoluteOrNonString = typeof input !== 'string' || /^https?:\/\//i.test(input.trim());
  const candidateTargets: Array<RequestInfo | URL> = isAbsoluteOrNonString
    ? [input]
    : (options.bases && options.bases.length > 0 ? options.bases : API_BASE_URLS).map((base) =>
        apiUrl(input, base)
      );

  if (candidateTargets.length === 0) {
    throw new ApiUnavailableError(getFriendlyApiErrorMessage(language), null);
  }

  let lastStatus: number | null = null;
  let lastValidGateway5xx: Response | null = null;
  const isBrowserRuntime = typeof window !== 'undefined' && Boolean(window.location);
  const currentOrigin = isBrowserRuntime ? window.location.origin : null;

  for (let i = 0; i < candidateTargets.length; i++) {
    const target = candidateTargets[i];
    const hasMoreBases = i < candidateTargets.length - 1;
    const targetUrlString =
      typeof target === 'string'
        ? target
        : target instanceof URL
          ? target.href
          : target.url;

    const targetHeaders = new Headers(init?.headers);
    if (
      !targetHeaders.has(SENDX_ENV_HEADER) &&
      shouldAttachEnvHeader(targetUrlString, isBrowserRuntime, currentOrigin)
    ) {
      targetHeaders.set(SENDX_ENV_HEADER, APP_ENVIRONMENT);
    }
    const envTaggedInit: RequestInit = {
      ...init,
      headers: targetHeaders,
    };

    let res: Response;
    try {
      res = await fetchWithTimeout(target, envTaggedInit, timeoutMs, fetchImpl);
    } catch {
      continue;
    }

    lastStatus = res.status || null;
    const contentType = res.headers.get('content-type');

    // Handle 204 No Content or non-JSON file export downloads (e.g. CSV backup/export)
    if (res.status === 204 || isNonJsonDownloadContentType(contentType)) {
      return attachSafeJsonReader(res, language);
    }

    // Read response body so we can verify it is real JSON before committing to this base.
    // On HTML SPA fallback, empty payload, or malformed JSON, fail over to the next base.
    let rawText = '';
    try {
      rawText = await res.text();
    } catch {
      continue;
    }

    if (!rawText.trim() || isHtmlPayload(rawText, contentType)) {
      continue;
    }

    let parsedJson: unknown = null;
    try {
      parsedJson = JSON.parse(rawText);
    } catch {
      continue;
    }

    if (
      res.status === 401 &&
      typeof window !== 'undefined' &&
      parsedJson &&
      typeof parsedJson === 'object' &&
      (parsedJson as { errorCode?: string }).errorCode === 'SESSION_REVOKED'
    ) {
      const payload = parsedJson as { message?: string; messageEn?: string };
      window.dispatchEvent(
        new CustomEvent('sendx:session-revoked', {
          detail: {
            messageBn:
              payload.message || 'এই সেশনটি বাতিল করা হয়েছে। অনুগ্রহ করে আবার লগইন করুন।',
            messageEn:
              payload.messageEn || 'This session has been revoked. Please sign in again.',
          },
        })
      );
    }

    const wrapped = attachSafeJsonReader(res, language, rawText);

    // If primary returned a transient upstream gateway failure (502/503/504) and a backup URL exists,
    // try the backup base before giving up.
    if (hasMoreBases && (res.status === 502 || res.status === 503 || res.status === 504)) {
      lastValidGateway5xx = wrapped;
      continue;
    }

    return wrapped;
  }

  if (lastValidGateway5xx) {
    return lastValidGateway5xx;
  }

  throw new ApiUnavailableError(getFriendlyApiErrorMessage(language), lastStatus);
}

export async function apiFetch(
  input: RequestInfo | URL,
  init?: RequestInit,
  language?: 'bn' | 'en'
): Promise<Response> {
  return apiFetchWithOptions(input, init, { language });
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
