// =============================================================================
// Pure PayVerify Session Creation, Config Resolution, Error Mapping &
// Checkout Idempotency / Retry Deduplication Rules
// Zero External Dependencies — Shared by Browser, Node Server & Unit Tests
// =============================================================================

import { isMaskedSecretPlaceholder, isPurchaseExpired } from './paymentClientUtils';

export interface ResolvedPayVerifyConfig {
  baseUrl: string;
  storeId: string;
  storeKey: string;
  webhookSecret: string;
  missingForCheckoutBn: string[];
  missingForTestBn: string[];
  isCompleteForCheckout: boolean;
  isCompleteForTest: boolean;
}

function readCleanConfigString(val: unknown): string {
  if (typeof val !== 'string') return '';
  const trimmed = val.trim();
  if (!trimmed || isMaskedSecretPlaceholder(trimmed)) return '';
  return trimmed;
}

/**
 * Single source of truth for reading saved PayVerify credentials across BOTH
 * connection test AND merchant/guest checkout creation so they NEVER diverge.
 */
export function mergeSavedPayVerifyConfig(
  secretDoc: Record<string, unknown> | null | undefined,
  paymentConfigDoc: Record<string, unknown> | null | undefined
): ResolvedPayVerifyConfig {
  const sec = secretDoc ?? {};
  const cfg = paymentConfigDoc ?? {};

  const baseUrl =
    readCleanConfigString(sec.baseUrl) ||
    readCleanConfigString(cfg.baseUrl);
  const storeId =
    readCleanConfigString(sec.storeId) ||
    readCleanConfigString(sec.store_id) ||
    readCleanConfigString(cfg.storeId) ||
    readCleanConfigString(cfg.store_id);
  const storeKey =
    readCleanConfigString(sec.storeKey) ||
    readCleanConfigString(sec.store_key);
  const webhookSecret =
    readCleanConfigString(sec.webhookSecret) ||
    readCleanConfigString(sec.webhook_secret);

  const missingForCheckoutBn: string[] = [];
  if (!baseUrl) missingForCheckoutBn.push('PayVerify Base URL');
  if (!storeId) missingForCheckoutBn.push('Store ID');
  if (!storeKey) missingForCheckoutBn.push('Store API Key (x-store-key)');

  const missingForTestBn = [...missingForCheckoutBn];
  if (!webhookSecret) missingForTestBn.push('Webhook Secret');

  return {
    baseUrl,
    storeId,
    storeKey,
    webhookSecret,
    missingForCheckoutBn,
    missingForTestBn,
    isCompleteForCheckout: missingForCheckoutBn.length === 0,
    isCompleteForTest: missingForTestBn.length === 0,
  };
}

/**
 * Returns a specific Bangla error & machine errorCode if required PayVerify
 * checkout config is missing.
 */
export function getPayVerifyConfigMissingError(cfg: ResolvedPayVerifyConfig): {
  errorCode: string;
  errorBn: string;
} | null {
  if (cfg.isCompleteForCheckout) return null;

  if (cfg.missingForCheckoutBn.length === 3) {
    return {
      errorCode: 'PAYVERIFY_NOT_CONFIGURED',
      errorBn:
        'পেমেন্ট গেটওয়ে (PayVerify) কনফিগার করা হয়নি। অ্যাডমিন প্যানেলের পেমেন্ট সেটিংস থেকে Base URL, Store ID ও Store API Key সংরক্ষণ করুন।',
    };
  }

  if (!cfg.storeId && cfg.baseUrl && cfg.storeKey) {
    return {
      errorCode: 'PAYVERIFY_STORE_ID_MISSING',
      errorBn:
        'PayVerify Store ID সংরক্ষিত নয়। অ্যাডমিন প্যানেলের পেমেন্ট সেটিংস থেকে Store ID সংরক্ষণ করুন।',
    };
  }

  if (!cfg.storeKey && cfg.baseUrl && cfg.storeId) {
    return {
      errorCode: 'PAYVERIFY_STORE_KEY_MISSING',
      errorBn:
        'PayVerify Store API Key (x-store-key) সংরক্ষিত নয়। অ্যাডমিন প্যানেলের পেমেন্ট সেটিংস থেকে Store API Key সংরক্ষণ করুন।',
    };
  }

  if (!cfg.baseUrl && cfg.storeId && cfg.storeKey) {
    return {
      errorCode: 'PAYVERIFY_BASE_URL_MISSING',
      errorBn:
        'PayVerify Base URL সংরক্ষিত নয়। অ্যাডমিন প্যানেলের পেমেন্ট সেটিংস থেকে Base URL সংরক্ষণ করুন।',
    };
  }

  return {
    errorCode: 'PAYVERIFY_CONFIG_INCOMPLETE',
    errorBn: `পেমেন্ট কনফিগারেশন অসম্পূর্ণ: ${cfg.missingForCheckoutBn.join(', ')} সংরক্ষিত নয়। পেমেন্ট সেটিংস থেকে সংরক্ষণ করুন।`,
  };
}

/**
 * Ordered PayVerify session creation endpoints.
 * Primary contract: POST /session/create with header x-store-key.
 * Secondary compatibility fallbacks only if 404/405.
 */
export function buildPayVerifySessionEndpoints(normalizedBaseUrl: string): string[] {
  const base = normalizedBaseUrl.trim().replace(/\/+$/, '');
  if (!base) return [];
  return [
    `${base}/session/create`,
    `${base}/api/session/create`,
    `${base}/api/checkout`,
  ];
}

/**
 * Extracts a safe absolute checkout URL from any PayVerify session creation response.
 * Supports full URLs as well as relative paths returned alongside baseUrl.
 */
export function extractPayVerifyCheckoutUrl(
  body: unknown,
  normalizedBaseUrl: string
): string | null {
  if (!body || typeof body !== 'object') return null;
  const obj = body as Record<string, unknown>;
  const dataObj =
    obj.data && typeof obj.data === 'object' ? (obj.data as Record<string, unknown>) : null;
  const sessionObj =
    obj.session && typeof obj.session === 'object'
      ? (obj.session as Record<string, unknown>)
      : null;

  const candidates: unknown[] = [
    obj.checkout_url,
    obj.checkoutUrl,
    obj.payment_url,
    obj.paymentUrl,
    obj.session_url,
    obj.sessionUrl,
    obj.pay_url,
    obj.payUrl,
    obj.redirect_url,
    obj.redirectUrl,
    obj.url,
    dataObj?.checkout_url,
    dataObj?.checkoutUrl,
    dataObj?.payment_url,
    dataObj?.paymentUrl,
    dataObj?.session_url,
    dataObj?.sessionUrl,
    dataObj?.pay_url,
    dataObj?.payUrl,
    dataObj?.url,
    sessionObj?.checkout_url,
    sessionObj?.checkoutUrl,
    sessionObj?.payment_url,
    sessionObj?.paymentUrl,
    sessionObj?.url,
  ];

  const base = normalizedBaseUrl.trim().replace(/\/+$/, '');

  for (const cand of candidates) {
    if (typeof cand !== 'string') continue;
    const trimmed = cand.trim();
    if (!trimmed) continue;

    if (/^https?:\/\//i.test(trimmed)) {
      try {
        const parsed = new URL(trimmed);
        if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
          return parsed.toString();
        }
      } catch {
        continue;
      }
    }

    // Relative payment path returned by PayVerify (e.g. "/pay/sess_123")
    if (trimmed.startsWith('/') && !trimmed.startsWith('//') && base) {
      try {
        const resolved = new URL(trimmed, `${base}/`);
        if (resolved.protocol === 'https:' || resolved.protocol === 'http:') {
          return resolved.toString();
        }
      } catch {
        continue;
      }
    }
  }

  return null;
}

function extractUpstreamErrorMessage(body: unknown): string | null {
  if (!body) return null;
  if (typeof body === 'string') {
    const clean = body.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    return clean ? clean.slice(0, 140) : null;
  }
  if (typeof body !== 'object') return null;
  const obj = body as Record<string, unknown>;
  const dataObj =
    obj.data && typeof obj.data === 'object' ? (obj.data as Record<string, unknown>) : null;
  const candidates = [
    obj.messageBn,
    obj.message,
    obj.error,
    obj.detail,
    obj.reason,
    dataObj?.message,
    dataObj?.error,
  ];
  for (const c of candidates) {
    if (typeof c === 'string' && c.trim()) {
      return c.trim().slice(0, 160);
    }
  }
  return null;
}

/**
 * Maps PayVerify HTTP/network failures into honest, actionable Bangla messages.
 */
export function mapPayVerifyHttpFailureToBangla(params: {
  httpStatus: number | null;
  upstreamBody?: unknown;
  isTimeout?: boolean;
}): {
  errorCode: string;
  errorBn: string;
  isConfigError: boolean;
} {
  const { httpStatus, upstreamBody, isTimeout = false } = params;
  const upstreamMsg = extractUpstreamErrorMessage(upstreamBody);

  if (httpStatus === 401 || httpStatus === 403) {
    return {
      errorCode: 'PAYVERIFY_AUTH_FAILED',
      errorBn: upstreamMsg
        ? `PayVerify অনুমোদন ব্যর্থ (${upstreamMsg})। পেমেন্ট সেটিংস থেকে Store ID ও Store API Key যাচাই করুন।`
        : `PayVerify Store API Key বা Store ID সঠিক নয় (HTTP ${httpStatus})। পেমেন্ট সেটিংস যাচাই করুন।`,
      isConfigError: true,
    };
  }

  if (httpStatus === 404 || httpStatus === 405) {
    return {
      errorCode: 'PAYVERIFY_ENDPOINT_NOT_FOUND',
      errorBn:
        'PayVerify সেশন এন্ডপয়েন্ট (/session/create) পাওয়া যায়নি। পেমেন্ট সেটিংস থেকে PayVerify Base URL যাচাই করুন।',
      isConfigError: true,
    };
  }

  if (httpStatus === 400 || httpStatus === 422) {
    return {
      errorCode: 'PAYVERIFY_SESSION_REJECTED',
      errorBn: upstreamMsg
        ? `PayVerify পেমেন্ট সেশন গ্রহণ করেনি: ${upstreamMsg}`
        : `PayVerify পেমেন্ট সেশন তৈরি করতে পারেনি (HTTP ${httpStatus})। Store ID ও পেমেন্ট তথ্য যাচাই করুন।`,
      isConfigError: false,
    };
  }

  if (httpStatus !== null && httpStatus >= 500) {
    return {
      errorCode: 'PAYVERIFY_UPSTREAM_ERROR',
      errorBn: upstreamMsg
        ? `PayVerify সার্ভারে সাময়িক ত্রুটি (HTTP ${httpStatus}): ${upstreamMsg}`
        : `PayVerify সার্ভারে সাময়িক ত্রুটি হয়েছে (HTTP ${httpStatus})। একটু পর আবার চেষ্টা করুন।`,
      isConfigError: false,
    };
  }

  if (isTimeout) {
    return {
      errorCode: 'PAYVERIFY_TIMEOUT',
      errorBn: 'PayVerify সার্ভার থেকে সময়মতো সাড়া পাওয়া যায়নি। একটু পর আবার চেষ্টা করুন।',
      isConfigError: false,
    };
  }

  return {
    errorCode: 'PAYVERIFY_NETWORK_ERROR',
    errorBn:
      'PayVerify সার্ভারের সাথে সংযোগ স্থাপন করা যায়নি। Base URL ও সার্ভারের অবস্থা যাচাই করে আবার চেষ্টা করুন।',
    isConfigError: false,
  };
}

/**
 * Deterministic signature for a checkout intent so retries & double-clicks
 * reuse the exact same order instead of creating duplicate pending orders.
 */
export function buildCheckoutDedupeSignature(params: {
  scopeId: string;
  type: 'plan' | 'topup' | 'package';
  planId?: string | null;
  packageId?: string | null;
  smsCount?: number | null;
}): string {
  const scope = (params.scopeId || '').trim().toLowerCase();
  if (params.type === 'plan') {
    return `${scope}:plan:${(params.planId || '').trim().toLowerCase()}`;
  }
  if (params.type === 'package') {
    return `${scope}:package:${(params.packageId || '').trim().toLowerCase()}`;
  }
  const qty = Math.max(0, Math.floor(Number(params.smsCount || 0)));
  return `${scope}:topup:${qty}`;
}

/**
 * Returns true ONLY when a purchase has a real active PayVerify checkout URL
 * and an unexpired countdown timer. Prevents fake pending orders with timers
 * when PayVerify session creation failed.
 */
export function hasRealPendingCheckoutSession(
  purchase: {
    status?: string | null;
    checkoutUrl?: string | null;
    expiresAtMs?: number | null;
  },
  nowMs: number = Date.now()
): boolean {
  if (purchase.status !== 'payment_pending') return false;
  const url = typeof purchase.checkoutUrl === 'string' ? purchase.checkoutUrl.trim() : '';
  if (!/^https?:\/\//i.test(url)) return false;
  const expMs = typeof purchase.expiresAtMs === 'number' ? purchase.expiresAtMs : 0;
  if (expMs > 0 && isPurchaseExpired(expMs, nowMs)) return false;
  return true;
}

/**
 * Checks whether an existing failed purchase doc can be safely reused on retry
 * so clicking "Try Again" updates the SAME reference & order rather than duplicating.
 */
export function canReuseFailedCheckoutRecord(
  record: {
    status?: string | null;
    reference?: string | null;
    idempotencyKey?: string | null;
    dedupeSignature?: string | null;
    updatedAtMs?: number | null;
  },
  incoming: {
    retryReference?: string | null;
    idempotencyKey?: string | null;
    dedupeSignature?: string | null;
    nowMs?: number;
    maxAgeMs?: number;
  }
): boolean {
  if (record.status !== 'failed') return false;
  const retryRef = (incoming.retryReference || '').trim();
  if (retryRef && record.reference && record.reference.trim() === retryRef) {
    return true;
  }
  const idem = (incoming.idempotencyKey || '').trim();
  if (idem && record.idempotencyKey && record.idempotencyKey.trim() === idem) {
    return true;
  }
  const sig = (incoming.dedupeSignature || '').trim();
  const nowMs = incoming.nowMs ?? Date.now();
  const maxAgeMs = incoming.maxAgeMs ?? 15 * 60 * 1000;
  if (
    sig &&
    record.dedupeSignature === sig &&
    typeof record.updatedAtMs === 'number' &&
    nowMs - record.updatedAtMs <= maxAgeMs
  ) {
    return true;
  }
  return false;
}

export const PAYMENT_SLOW_NOTICE_THRESHOLD_MS = 10_000;
export const PAYMENT_UPSTREAM_TIMEOUT_MS = 35_000;
export const PAYMENT_CLIENT_TIMEOUT_MS = 45_000;

export function isPaymentSessionWaitSlow(elapsedMs: number): boolean {
  return Number.isFinite(elapsedMs) && elapsedMs >= PAYMENT_SLOW_NOTICE_THRESHOLD_MS;
}

export function getPaymentLoadingCopy(
  language: 'bn' | 'en' = 'bn',
  elapsedMs: number = 0
): {
  creatingLabel: string;
  retryLabel: string;
  slowNotice: string | null;
} {
  const slow = isPaymentSessionWaitSlow(elapsedMs);
  if (language === 'en') {
    return {
      creatingLabel: 'Creating payment page…',
      retryLabel: 'Try Again',
      slowNotice: slow ? 'Please wait a little longer…' : null,
    };
  }
  return {
    creatingLabel: 'পেমেন্ট পেজ তৈরি হচ্ছে…',
    retryLabel: 'আবার চেষ্টা করুন',
    slowNotice: slow ? 'আরেকটু অপেক্ষা করুন…' : null,
  };
}

