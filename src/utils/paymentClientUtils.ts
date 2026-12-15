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
export const DEFAULT_PAYMENT_METHODS = ['bkash', 'nagad', 'rocket', 'upay'] as const;

export type SmsApiType = 'otp' | 'alert' | 'campaign';
export type PurchaseType = 'plan' | 'topup' | 'package';
export type PurchaseStatusV3 =
  | 'payment_pending'
  | 'paid'
  | 'paid_unclaimed'
  | 'failed'
  | 'expired'
  | 'amount_mismatch'
  | 'refunded';

export interface PayVerifyConnectionInput {
  baseUrl?: string | null;
  storeIdSaved?: boolean;
  storeKeySaved?: boolean;
  webhookSecretSaved?: boolean;
  lastTestOk?: boolean | null;
  lastTestMessageBn?: string | null;
}

export type PayVerifyConnectionStatus = 'connected' | 'untested' | 'disconnected';

export interface PayVerifyStatusSummary {
  status: PayVerifyConnectionStatus;
  connected: boolean;
  labelBn: string;
  reasonBn: string | null;
  missingFieldsBn: string[];
}

export function resolvePayVerifyStatus(state: PayVerifyConnectionInput): PayVerifyStatusSummary {
  const hasBaseUrl = typeof state.baseUrl === 'string' && state.baseUrl.trim().length > 0;
  const missingFieldsBn: string[] = [];
  if (!hasBaseUrl) missingFieldsBn.push('Base URL');
  if (state.storeIdSaved !== true) missingFieldsBn.push('Store ID');
  if (state.storeKeySaved !== true) missingFieldsBn.push('Store API Key');
  if (state.webhookSecretSaved !== true) missingFieldsBn.push('Webhook Secret');

  const testReason =
    typeof state.lastTestMessageBn === 'string' && state.lastTestMessageBn.trim()
      ? state.lastTestMessageBn.trim()
      : null;

  if (missingFieldsBn.length > 0) {
    return {
      status: 'disconnected',
      connected: false,
      labelBn: 'সংযোগ বিচ্ছিন্ন',
      reasonBn:
        state.lastTestOk === false && testReason
          ? testReason
          : `সংরক্ষিত নয়: ${missingFieldsBn.join(', ')}`,
      missingFieldsBn,
    };
  }

  if (state.lastTestOk === true) {
    return {
      status: 'connected',
      connected: true,
      labelBn: 'সংযুক্ত আছে',
      reasonBn: null,
      missingFieldsBn: [],
    };
  }

  if (state.lastTestOk === false) {
    return {
      status: 'disconnected',
      connected: false,
      labelBn: 'সংযোগ বিচ্ছিন্ন',
      reasonBn: testReason || 'সর্বশেষ সংযোগ পরীক্ষা ব্যর্থ হয়েছে।',
      missingFieldsBn: [],
    };
  }

  return {
    status: 'untested',
    connected: false,
    labelBn: 'পরীক্ষা করা হয়নি',
    reasonBn: 'সংরক্ষিত তথ্য যাচাই করতে "সংযোগ পরীক্ষা করুন" চাপুন।',
    missingFieldsBn: [],
  };
}

/**
 * Returns true ONLY when all 4 PayVerify credentials (Base URL, Store ID,
 * Store API Key, Webhook Secret) are saved AND the last connection test passed.
 */
export function isPayVerifyConnected(state: PayVerifyConnectionInput): boolean {
  return resolvePayVerifyStatus(state).connected;
}

export function isMaskedSecretPlaceholder(value: string | null | undefined): boolean {
  if (!value || typeof value !== 'string') return false;
  return value.includes('••••') || value.trim() === 'সংরক্ষিত আছে';
}

export function calculateTopUpAmountBdt(smsCount: number, rateBdt: number): number {
  const count = Math.floor(smsCount);
  if (!Number.isFinite(count) || count <= 0 || !Number.isFinite(rateBdt) || rateBdt <= 0) {
    return 0;
  }
  return Math.round(count * rateBdt * 100) / 100;
}

export function isPurchaseExpired(expiresAtMs: number, nowMs: number = Date.now()): boolean {
  return nowMs >= expiresAtMs;
}

export function formatExpiryCountdown(
  expiresAtMs: number,
  nowMs: number = Date.now()
): { expired: boolean; remainingSec: number; label: string } {
  const diffMs = expiresAtMs - nowMs;
  if (!Number.isFinite(diffMs) || diffMs <= 0) {
    return { expired: true, remainingSec: 0, label: '00:00' };
  }
  const remainingSec = Math.ceil(diffMs / 1000);
  const mins = Math.floor(remainingSec / 60);
  const secs = remainingSec % 60;
  const label = `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  return { expired: false, remainingSec, label };
}

export function getPurchaseStatusLabelBn(status: PurchaseStatusV3): string {
  switch (status) {
    case 'payment_pending':
      return 'পেমেন্ট বাকি';
    case 'paid':
      return 'পরিশোধিত';
    case 'paid_unclaimed':
      return 'অদাবিকৃত (পেইড)';
    case 'failed':
      return 'সেশন ব্যর্থ';
    case 'expired':
      return 'মেয়াদ শেষ';
    case 'amount_mismatch':
      return 'পরিমাণ মেলেনি';
    case 'refunded':
      return 'রিফান্ড করা';
  }
}

export function getPurchaseStatusLabelEn(status: PurchaseStatusV3): string {
  switch (status) {
    case 'payment_pending':
      return 'Payment Pending';
    case 'paid':
      return 'Paid';
    case 'paid_unclaimed':
      return 'Paid (Unclaimed)';
    case 'failed':
      return 'Session Failed';
    case 'expired':
      return 'Expired';
    case 'amount_mismatch':
      return 'Amount Mismatch';
    case 'refunded':
      return 'Refunded';
  }
}

export function formatBdtAmount(amount: number): string {
  if (!Number.isFinite(amount)) return '0';
  return Number.isInteger(amount)
    ? new Intl.NumberFormat('en-US').format(amount)
    : new Intl.NumberFormat('en-US', {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
      }).format(amount);
}

export function buildRechargeButtonSnippet(rechargeUrl: string, websiteName: string): string {
  const safeUrl = rechargeUrl.replace(/"/g, '&quot;');
  const safeLabel = websiteName
    ? `${websiteName} — SMS রিচার্জ করুন`
    : 'SendX BD SMS রিচার্জ করুন';
  return `<a href="${safeUrl}" target="_blank" rel="noopener noreferrer" style="display:inline-block;padding:10px 18px;background:#0E6B5C;color:#ffffff;font-weight:600;border-radius:10px;text-decoration:none;font-family:sans-serif;">${safeLabel}</a>`;
}

export function generateRechargeTokenBrowser(): string {
  const bytes = new Uint8Array(24);
  crypto.getRandomValues(bytes);
  return (
    'rcg_' +
    Array.from(bytes)
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('')
  );
}
