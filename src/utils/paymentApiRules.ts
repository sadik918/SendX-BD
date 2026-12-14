import crypto from 'node:crypto';
import { analyzeSmsText, validateBdPhone } from './smsUtils';

export const PURCHASE_EXPIRY_MS = 30 * 60 * 1000; // 30 minutes
export const DEFAULT_TOPUP_RATE_BDT = 0.3;
export const DEFAULT_MIN_TOPUP_SMS = 100;
export const MAX_BULK_RECIPIENTS = 500;
export const API_RATE_LIMIT_PER_MIN = 60;
export const WEBHOOK_MAX_RETRIES = 3;

export const DEFAULT_PAYVERIFY_BASE_URL_HINT =
  'https://pay-verify.sadikulislam45974.workers.dev';
export const DEFAULT_SENDX_PAYVERIFY_WEBHOOK_URL =
  'https://sendxbd.sadikulislam45974.workers.dev/api/payments/payverify/webhook';

export type SmsApiType = 'otp' | 'alert' | 'campaign';
export type SmsType = SmsApiType;
export type PurchaseType = 'plan' | 'topup';
export type PurchaseStatusV3 = 'payment_pending' | 'paid' | 'expired' | 'amount_mismatch';

export interface PayVerifyConnectionInput {
  baseUrl?: string | null;
  storeIdSaved?: boolean;
  storeKeySaved?: boolean;
  webhookSecretSaved?: boolean;
  lastTestOk?: boolean | null;
}

/**
 * Returns true ONLY when Base URL, Store ID, Store API Key, and Webhook Secret
 * are all saved AND the last connection test succeeded.
 */
export function isPayVerifyConnected(state: PayVerifyConnectionInput): boolean {
  const hasBaseUrl = typeof state.baseUrl === 'string' && state.baseUrl.trim().length > 0;
  return Boolean(
    hasBaseUrl &&
      state.storeIdSaved === true &&
      state.storeKeySaved === true &&
      state.webhookSecretSaved === true &&
      state.lastTestOk === true
  );
}

/**
 * Merges a partial PayVerify settings edit while strictly preserving untouched
 * saved values (never wiping existing Base URL, Store ID, Store Key, or Webhook Secret).
 */
export function mergePayVerifySettingsUpdate(params: {
  existing: {
    baseUrl: string;
    storeId: string;
    storeKey: string;
    webhookSecret: string;
  };
  incoming: {
    baseUrl?: string;
    storeId?: string;
    storeKey?: string;
    webhookSecret?: string;
  };
}): {
  baseUrl: string;
  storeId: string;
  storeKey: string;
  webhookSecret: string;
  storeIdChanged: boolean;
  storeKeyChanged: boolean;
  webhookSecretChanged: boolean;
  baseUrlChanged: boolean;
  credentialsChanged: boolean;
} {
  const incomingBaseUrl =
    typeof params.incoming.baseUrl === 'string' ? params.incoming.baseUrl.trim() : '';
  const incomingStoreId =
    typeof params.incoming.storeId === 'string' ? params.incoming.storeId.trim() : '';
  const incomingStoreKey =
    typeof params.incoming.storeKey === 'string' ? params.incoming.storeKey.trim() : '';
  const incomingWebhookSecret =
    typeof params.incoming.webhookSecret === 'string' ? params.incoming.webhookSecret.trim() : '';

  const baseUrl = incomingBaseUrl || params.existing.baseUrl;
  const storeId = incomingStoreId || params.existing.storeId;
  const storeKey = incomingStoreKey || params.existing.storeKey;
  const webhookSecret = incomingWebhookSecret || params.existing.webhookSecret;

  const baseUrlChanged = Boolean(incomingBaseUrl && incomingBaseUrl !== params.existing.baseUrl);
  const storeIdChanged = Boolean(incomingStoreId && incomingStoreId !== params.existing.storeId);
  const storeKeyChanged = Boolean(incomingStoreKey && incomingStoreKey !== params.existing.storeKey);
  const webhookSecretChanged = Boolean(
    incomingWebhookSecret && incomingWebhookSecret !== params.existing.webhookSecret
  );

  return {
    baseUrl,
    storeId,
    storeKey,
    webhookSecret,
    baseUrlChanged,
    storeIdChanged,
    storeKeyChanged,
    webhookSecretChanged,
    credentialsChanged:
      baseUrlChanged || storeIdChanged || storeKeyChanged || webhookSecretChanged,
  };
}

/**
 * Maps API message type to queue priority.
 * otp and alert get 'high' priority ahead of 'campaign' ('normal').
 */
export function resolveSmsPriority(type?: unknown): { smsType: SmsApiType; priority: 'high' | 'normal' } {
  const raw = typeof type === 'string' ? type.trim().toLowerCase() : 'alert';
  if (raw === 'otp') return { smsType: 'otp', priority: 'high' };
  if (raw === 'campaign') return { smsType: 'campaign', priority: 'normal' };
  return { smsType: 'alert', priority: 'high' };
}

/**
 * Computes exact custom top-up amount in BDT rounded to 2 decimal places.
 */
export function calculateTopUpAmountBdt(smsCount: number, rateBdt: number): number {
  const count = Math.floor(smsCount);
  if (!Number.isFinite(count) || count <= 0 || !Number.isFinite(rateBdt) || rateBdt <= 0) {
    return 0;
  }
  return Math.round(count * rateBdt * 100) / 100;
}

/**
 * Exact BDT amount comparison at paisa precision (1/100 BDT).
 */
export function isExactBdtAmountMatch(expectedBdt: number, paidBdt: number): boolean {
  if (!Number.isFinite(expectedBdt) || !Number.isFinite(paidBdt)) return false;
  if (expectedBdt <= 0 || paidBdt <= 0) return false;
  return Math.round(expectedBdt * 100) === Math.round(paidBdt * 100);
}

export function isPurchaseExpired(expiresAtMs: number, nowMs: number = Date.now()): boolean {
  return nowMs >= expiresAtMs;
}

/**
 * Masks any secret string (Store Key, Webhook Secret) revealing at most first 6 and last 4 chars.
 */
export function maskSecretValue(rawSecret: string): string {
  const clean = rawSecret.trim();
  if (clean.length <= 6) return '••••••';
  if (clean.length <= 12) return `${clean.slice(0, 3)}••••${clean.slice(-2)}`;
  return `${clean.slice(0, 6)}••••••${clean.slice(-4)}`;
}

/**
 * Computes HMAC-SHA256 signature header value ("sha256=<hex>") for webhook payloads.
 */
export function signWebhookPayload(rawBody: string, secret: string): string {
  const digest = crypto.createHmac('sha256', secret).update(rawBody, 'utf8').digest('hex');
  return `sha256=${digest}`;
}

/**
 * Constant-time verification supporting either:
 * 1. HMAC-SHA256 of rawBody ("sha256=<hex>" or "<hex>") in signature header, OR
 * 2. Direct shared secret header (for PayVerify configs that send the raw webhook secret header).
 */
export function verifyIncomingWebhookSecret(params: {
  rawBody: string;
  configuredSecret: string;
  signatureHeader?: string | null;
  directSecretHeader?: string | null;
}): boolean {
  const secret = params.configuredSecret.trim();
  if (!secret) return false;

  const safeCompare = (a: string, b: string) => {
    const bufA = Buffer.from(a, 'utf8');
    const bufB = Buffer.from(b, 'utf8');
    if (bufA.length !== bufB.length) return false;
    return crypto.timingSafeEqual(bufA, bufB);
  };

  if (params.signatureHeader && params.signatureHeader.trim()) {
    const incoming = params.signatureHeader.trim();
    const expectedHex = crypto.createHmac('sha256', secret).update(params.rawBody, 'utf8').digest('hex');
    const normalizedIncoming = incoming.toLowerCase().startsWith('sha256=')
      ? incoming.slice(7).trim().toLowerCase()
      : incoming.toLowerCase();
    if (safeCompare(normalizedIncoming, expectedHex)) return true;
  }

  if (params.directSecretHeader && params.directSecretHeader.trim()) {
    if (safeCompare(params.directSecretHeader.trim(), secret)) return true;
  }

  return false;
}

export function canonicalizeBdPhone(raw: string): { valid: boolean; normalized: string } {
  const check = validateBdPhone(raw);
  if (!check.valid) return check;
  const canonical = check.normalized.replace(/^\+?88/, '');
  return { valid: true, normalized: canonical };
}

/**
 * Validates and deduplicates bulk SMS recipients (max 500 per call).
 * Returns canonical BD phone numbers ('01XXXXXXXXX'), duplicate count, and any invalid inputs.
 */
export function prepareBulkRecipients(rawRecipients: unknown): {
  valid: boolean;
  errorCode?: string;
  errorBn?: string;
  uniqueRecipients: string[];
  duplicatesRemoved: number;
  invalidRecipients: string[];
} {
  if (!Array.isArray(rawRecipients) || rawRecipients.length === 0) {
    return {
      valid: false,
      errorCode: 'EMPTY_RECIPIENTS',
      errorBn: 'কমপক্ষে ১টি প্রাপকের নম্বর প্রদান করুন।',
      uniqueRecipients: [],
      duplicatesRemoved: 0,
      invalidRecipients: [],
    };
  }

  if (rawRecipients.length > MAX_BULK_RECIPIENTS) {
    return {
      valid: false,
      errorCode: 'TOO_MANY_RECIPIENTS',
      errorBn: `একবারে সর্বোচ্চ ${MAX_BULK_RECIPIENTS}টি নম্বরে SMS পাঠানো যাবে।`,
      uniqueRecipients: [],
      duplicatesRemoved: 0,
      invalidRecipients: [],
    };
  }

  const seen = new Set<string>();
  const uniqueRecipients: string[] = [];
  const invalidRecipients: string[] = [];
  let duplicatesRemoved = 0;

  for (const item of rawRecipients) {
    const raw = typeof item === 'string' || typeof item === 'number' ? String(item).trim() : '';
    const check = canonicalizeBdPhone(raw);
    if (!check.valid) {
      invalidRecipients.push(raw || '(খালি)');
      continue;
    }
    if (seen.has(check.normalized)) {
      duplicatesRemoved += 1;
    } else {
      seen.add(check.normalized);
      uniqueRecipients.push(check.normalized);
    }
  }

  if (invalidRecipients.length > 0) {
    return {
      valid: false,
      errorCode: 'INVALID_RECIPIENTS',
      errorBn: `অবৈধ বাংলাদেশী মোবাইল নম্বর পাওয়া গেছে (${invalidRecipients.slice(0, 3).join(', ')})। কোনো SMS কিউ করা হয়নি।`,
      uniqueRecipients: [],
      duplicatesRemoved,
      invalidRecipients,
    };
  }

  return {
    valid: true,
    uniqueRecipients,
    duplicatesRemoved,
    invalidRecipients: [],
  };
}

/**
 * Calculates bulk SMS parts strictly server-side.
 */
export function calculateBulkSmsCost(recipientCount: number, messageText: string) {
  const analysis = analyzeSmsText(messageText.trim());
  return {
    ...analysis,
    totalParts: analysis.parts * Math.max(0, recipientCount),
  };
}

/**
 * Validates external URLs (PayVerify base URL, Customer Webhook URL) against SSRF:
 * - Only http: and https: schemes allowed
 * - Blocks localhost, loopback, private RFC1918, link-local metadata (169.254.x.x), and .internal/.local hosts
 */
export function validateSafeExternalUrl(rawUrl: string): {
  valid: boolean;
  normalized: string;
  reasonBn?: string;
} {
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > 300) {
    return { valid: false, normalized: '', reasonBn: 'সঠিক URL লিখুন (সর্বোচ্চ ৩০০ অক্ষর)।' };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { valid: false, normalized: '', reasonBn: 'URL-এর ফরম্যাট সঠিক নয় (যেমন: https://example.com/webhook)।' };
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return { valid: false, normalized: '', reasonBn: 'শুধুমাত্র http:// অথবা https:// URL অনুমোদিত।' };
  }

  const host = parsed.hostname.toLowerCase();
  if (
    host === 'localhost' ||
    host === '0.0.0.0' ||
    host === '[::1]' ||
    host === '::1' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    /^127\./.test(host) ||
    /^10\./.test(host) ||
    /^192\.168\./.test(host) ||
    /^169\.254\./.test(host) ||
    /^172\.(1[6-9]|2\d|3[0-1])\./.test(host) ||
    /^fc[0-9a-f]{2}:/i.test(host) ||
    /^fd[0-9a-f]{2}:/i.test(host) ||
    /^fe80:/i.test(host)
  ) {
    return {
      valid: false,
      normalized: '',
      reasonBn: 'লোকালহোস্ট বা প্রাইভেট নেটওয়ার্ক ঠিকানা অনুমোদিত নয়। পাবলিক URL দিন।',
    };
  }

  if (!host.includes('.')) {
    return { valid: false, normalized: '', reasonBn: 'সঠিক পাবলিক ডোমেইনসহ URL দিন।' };
  }

  return { valid: true, normalized: parsed.toString().replace(/\/+$/, '') };
}

export interface WebhookAttemptResult {
  attempt: number;
  ok: boolean;
  httpStatus: number | null;
  errorMessage: string | null;
}

/**
 * Pure retryable webhook dispatcher (1 initial attempt + maxRetries retries).
 * Injectable `sendFn` and `sleepFn` allow deterministic unit testing without network waits.
 */
export async function dispatchSignedWebhookWithRetries(params: {
  url: string;
  secret: string;
  payload: Record<string, unknown>;
  maxRetries?: number;
  retryDelaysMs?: number[];
  sendFn?: (
    url: string,
    body: string,
    headers: Record<string, string>
  ) => Promise<{ ok: boolean; status: number | null; error?: string }>;
  sleepFn?: (ms: number) => Promise<void>;
  onAttempt?: (result: WebhookAttemptResult) => Promise<void> | void;
}): Promise<{ delivered: boolean; attempts: WebhookAttemptResult[] }> {
  const maxRetries = params.maxRetries ?? WEBHOOK_MAX_RETRIES;
  const delays = params.retryDelaysMs ?? [2000, 5000, 10000];
  const rawBody = JSON.stringify(params.payload);
  const signature = signWebhookPayload(rawBody, params.secret);
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'X-SendX-Signature': signature,
    'User-Agent': 'SendX-BD-Webhook/1.0',
  };

  const defaultSend = async (u: string, body: string, hdrs: Record<string, string>) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    try {
      const res = await fetch(u, {
        method: 'POST',
        headers: hdrs,
        body,
        signal: controller.signal,
      });
      return { ok: res.ok, status: res.status };
    } catch (err) {
      return {
        ok: false,
        status: null,
        error: err instanceof Error ? err.message.slice(0, 160) : 'নেটওয়ার্ক সংযোগ ব্যর্থ',
      };
    } finally {
      clearTimeout(timer);
    }
  };

  const sendFn = params.sendFn ?? defaultSend;
  const sleepFn = params.sleepFn ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  const attempts: WebhookAttemptResult[] = [];
  const totalAttempts = 1 + Math.max(0, maxRetries);

  for (let i = 0; i < totalAttempts; i++) {
    if (i > 0) {
      const delayMs = delays[Math.min(i - 1, delays.length - 1)] ?? 2000;
      await sleepFn(delayMs);
    }

    const res = await sendFn(params.url, rawBody, headers);
    const record: WebhookAttemptResult = {
      attempt: i + 1,
      ok: res.ok,
      httpStatus: res.status,
      errorMessage: res.ok ? null : res.error || (res.status ? `HTTP ${res.status}` : 'সংযোগ ব্যর্থ'),
    };
    attempts.push(record);
    if (params.onAttempt) {
      await params.onAttempt(record);
    }

    if (res.ok) {
      return { delivered: true, attempts };
    }
  }

  return { delivered: false, attempts };
}

export function getPurchaseStatusLabelBn(status: PurchaseStatusV3): string {
  switch (status) {
    case 'payment_pending':
      return 'পেমেন্ট বাকি';
    case 'paid':
      return 'পরিশোধিত';
    case 'expired':
      return 'মেয়াদ শেষ';
    case 'amount_mismatch':
      return 'পরিমাণ মেলেনি';
  }
}

export function buildRechargeButtonSnippet(rechargeUrl: string, websiteName: string): string {
  const safeUrl = rechargeUrl.replace(/"/g, '&quot;');
  const safeLabel = websiteName
    ? `${websiteName} — SMS রিচার্জ করুন`
    : 'SendX BD SMS রিচার্জ করুন';
  return `<a href="${safeUrl}" target="_blank" rel="noopener noreferrer" style="display:inline-block;padding:10px 18px;background:#0E6B5C;color:#ffffff;font-weight:600;border-radius:10px;text-decoration:none;font-family:sans-serif;">${safeLabel}</a>`;
}
