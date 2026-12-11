export const PURCHASE_EXPIRY_MS = 30 * 60 * 1000; // 30 minutes
export const DEFAULT_TOPUP_RATE_BDT = 0.3;
export const DEFAULT_MIN_TOPUP_SMS = 100;
export const MAX_BULK_RECIPIENTS = 500;
export const API_RATE_LIMIT_PER_MIN = 60;
export const WEBHOOK_MAX_RETRIES = 3;

export type SmsApiType = 'otp' | 'alert' | 'campaign';
export type PurchaseType = 'plan' | 'topup';
export type PurchaseStatusV3 = 'payment_pending' | 'paid' | 'expired' | 'amount_mismatch';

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
