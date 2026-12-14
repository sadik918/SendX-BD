// =============================================================================
// Pure Rules for App Updates, Guest Checkout, Paid-But-Unclaimed Recovery,
// and Google Account Linking / Email Transfer
// =============================================================================

import { canonicalizeBdPhone } from './paymentApiRules';

export const CLAIM_WINDOW_DAYS = 30;
export const CLAIM_WINDOW_MS = CLAIM_WINDOW_DAYS * 24 * 60 * 60 * 1000;

export interface AppVersionConfigInput {
  latestVersion: string;
  latestVersionCode: number | string;
  apkUrl: string;
  releaseNotesBn?: string;
  mandatory?: boolean;
}

export interface ValidatedAppVersionConfig {
  latestVersion: string;
  latestVersionCode: number;
  apkUrl: string;
  releaseNotesBn: string;
  mandatory: boolean;
}

export function validateAppVersionPayload(input: AppVersionConfigInput): {
  valid: boolean;
  data?: ValidatedAppVersionConfig;
  errorBn?: string;
} {
  const latestVersion = String(input.latestVersion ?? '').trim();
  if (!latestVersion || latestVersion.length > 32 || !/^[0-9]+(\.[0-9]+){1,3}(-[a-zA-Z0-9._-]+)?$/.test(latestVersion)) {
    return {
      valid: false,
      errorBn: 'সঠিক ভার্সন নম্বর লিখুন (যেমন: 1.2.0)।',
    };
  }

  const rawCode = Number(input.latestVersionCode);
  if (!Number.isInteger(rawCode) || rawCode < 1 || rawCode > 999_999_999) {
    return {
      valid: false,
      errorBn: 'Version Code অবশ্যই ১ বা তার বড় একটি পূর্ণসংখ্যা হতে হবে।',
    };
  }

  const apkUrl = String(input.apkUrl ?? '').trim();
  if (!apkUrl || apkUrl.length > 1000) {
    return {
      valid: false,
      errorBn: 'সঠিক HTTPS APK ডাউনলোড লিংক লিখুন অথবা .apk ফাইল আপলোড করুন।',
    };
  }

  if (apkUrl.toLowerCase().startsWith('blob:') || apkUrl.toLowerCase().startsWith('data:')) {
    return {
      valid: false,
      errorBn: 'অস্থায়ী blob লিংক সংরক্ষণ করা যাবে না — স্থায়ী https:// লিংক দিন বা ফাইল আপলোড করুন।',
    };
  }

  let parsed: URL;
  try {
    parsed = new URL(apkUrl);
  } catch {
    return {
      valid: false,
      errorBn: 'সঠিক HTTPS APK ডাউনলোড লিংক লিখুন (https://...)।',
    };
  }

  if (parsed.protocol !== 'https:') {
    return {
      valid: false,
      errorBn: 'নিরাপত্তার জন্য APK ডাউনলোড লিংক অবশ্যই https:// দিয়ে শুরু হতে হবে।',
    };
  }

  const host = parsed.hostname.toLowerCase();
  if (
    host === 'localhost' ||
    host === '127.0.0.1' ||
    host === '::1' ||
    host.startsWith('10.') ||
    host.startsWith('192.168.') ||
    host === '169.254.169.254'
  ) {
    return {
      valid: false,
      errorBn: 'লোকাল বা প্রাইভেট নেটওয়ার্ক APK লিংক অনুমোদিত নয়।',
    };
  }

  const releaseNotesBn = String(input.releaseNotesBn ?? '').trim().slice(0, 2000);
  const mandatory = Boolean(input.mandatory);

  return {
    valid: true,
    data: {
      latestVersion,
      latestVersionCode: rawCode,
      apkUrl: parsed.toString(),
      releaseNotesBn,
      mandatory,
    },
  };
}

export const MAX_APK_FILE_SIZE_BYTES = 200 * 1024 * 1024; // 200 MB

export function validateApkFileSelection(file: {
  name: string;
  size: number;
  type?: string;
}): { valid: boolean; errorBn?: string } {
  const fileName = String(file.name ?? '').trim();
  if (!fileName || !/\.apk$/i.test(fileName)) {
    return {
      valid: false,
      errorBn: 'শুধুমাত্র .apk ফাইল আপলোড করা যাবে। অনুগ্রহ করে সঠিক Android APK ফাইল বেছে নিন।',
    };
  }
  if (!Number.isFinite(file.size) || file.size <= 0) {
    return {
      valid: false,
      errorBn: 'নির্বাচিত APK ফাইলটি খালি অথবা পড়া যাচ্ছে না।',
    };
  }
  if (file.size > MAX_APK_FILE_SIZE_BYTES) {
    return {
      valid: false,
      errorBn: 'APK ফাইলের আকার ২০০ MB-এর বেশি হতে পারবে না।',
    };
  }
  return { valid: true };
}

export function formatApkFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function buildApkStorageObjectPath(
  fileName: string,
  version?: string,
  nowMs: number = Date.now()
): string {
  const cleanVer = String(version ?? '')
    .trim()
    .replace(/[^a-zA-Z0-9._-]/g, '');
  const baseName = String(fileName ?? 'sendx-gateway.apk')
    .trim()
    .replace(/\.apk$/i, '')
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64) || 'sendx-gateway';
  const verPrefix = cleanVer ? `v${cleanVer}-` : '';
  return `app-releases/${verPrefix}${nowMs}-${baseName}.apk`;
}

// =============================================================================
// Guest Plan Checkout & PayVerify Unclaimed Recovery Rules
// =============================================================================

export interface GuestCheckoutInput {
  buyerName: string;
  buyerPhone: string;
  buyerEmail: string;
  planId: string;
}

export interface ValidatedGuestCheckout {
  buyerName: string;
  buyerPhone: string;
  buyerEmail: string;
  buyerEmailLower: string;
  planId: string;
}

export function isValidEmailAddress(raw: string): boolean {
  const trimmed = String(raw ?? '').trim().toLowerCase();
  return trimmed.length >= 5 && trimmed.length <= 160 && /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(trimmed);
}

export function validateGuestCheckoutInput(input: GuestCheckoutInput): {
  valid: boolean;
  data?: ValidatedGuestCheckout;
  errorBn?: string;
} {
  const buyerName = String(input.buyerName ?? '').trim().replace(/\s+/g, ' ');
  if (buyerName.length < 2 || buyerName.length > 100) {
    return {
      valid: false,
      errorBn: 'আপনার সঠিক নাম লিখুন (কমপক্ষে ২ অক্ষর)।',
    };
  }

  const phoneCanon = canonicalizeBdPhone(String(input.buyerPhone ?? ''));
  if (!phoneCanon.valid || !phoneCanon.normalized) {
    return {
      valid: false,
      errorBn: 'সঠিক বাংলাদেশি মোবাইল নম্বর লিখুন (যেমন: 017XXXXXXXX)।',
    };
  }

  const buyerEmail = String(input.buyerEmail ?? '').trim();
  if (!isValidEmailAddress(buyerEmail)) {
    return {
      valid: false,
      errorBn: 'সঠিক ইমেইল ঠিকানা লিখুন।',
    };
  }

  const planId = String(input.planId ?? '').trim();
  if (!planId || !/^[a-zA-Z0-9_-]{1,64}$/.test(planId)) {
    return {
      valid: false,
      errorBn: 'সঠিক প্ল্যান নির্বাচন করুন।',
    };
  }

  return {
    valid: true,
    data: {
      buyerName,
      buyerPhone: phoneCanon.normalized,
      buyerEmail,
      buyerEmailLower: buyerEmail.toLowerCase(),
      planId,
    },
  };
}

export function normalizeTrxId(raw: string): string {
  return String(raw ?? '')
    .trim()
    .replace(/\s+/g, '')
    .toUpperCase()
    .slice(0, 64);
}

export function isValidTrxId(raw: string): boolean {
  const norm = normalizeTrxId(raw);
  return norm.length >= 4 && norm.length <= 64 && /^[A-Z0-9_-]+$/.test(norm);
}

export function normalizeBuyerContactForMatch(raw: string): {
  kind: 'email' | 'phone' | 'invalid';
  value: string;
} {
  const trimmed = String(raw ?? '').trim();
  if (!trimmed) return { kind: 'invalid', value: '' };
  if (trimmed.includes('@')) {
    return isValidEmailAddress(trimmed)
      ? { kind: 'email', value: trimmed.toLowerCase() }
      : { kind: 'invalid', value: '' };
  }
  const phone = canonicalizeBdPhone(trimmed);
  if (phone.valid && phone.normalized) return { kind: 'phone', value: phone.normalized };
  return { kind: 'invalid', value: '' };
}

export function matchesBuyerContact(params: {
  inputContact: string;
  buyerEmail?: string | null;
  buyerPhone?: string | null;
}): boolean {
  const parsed = normalizeBuyerContactForMatch(params.inputContact);
  if (parsed.kind === 'invalid') return false;
  if (parsed.kind === 'email') {
    const targetEmail = String(params.buyerEmail ?? '').trim().toLowerCase();
    return Boolean(targetEmail) && targetEmail === parsed.value;
  }
  const targetPhone = canonicalizeBdPhone(String(params.buyerPhone ?? ''));
  return targetPhone.valid && targetPhone.normalized === parsed.value;
}

export type UnclaimedEligibilityOutcome =
  | 'eligible'
  | 'already_claimed'
  | 'expired'
  | 'refunded'
  | 'unverified';

export function evaluateUnclaimedClaimEligibility(params: {
  status: string;
  webhookVerified?: boolean;
  claimedByUid?: string | null;
  claimExpiresAtMs?: number | null;
  paidAtMs?: number | null;
  nowMs?: number;
}): {
  outcome: UnclaimedEligibilityOutcome;
  messageBn: string;
} {
  const now = params.nowMs ?? Date.now();
  if (params.status === 'refunded') {
    return {
      outcome: 'refunded',
      messageBn: 'এই পেমেন্টটি রিফান্ড হিসেবে চিহ্নিত করা হয়েছে — এটি আর ক্লেইম করা যাবে না।',
    };
  }
  if (params.claimedByUid || params.status === 'paid' || params.status === 'claimed') {
    return {
      outcome: 'already_claimed',
      messageBn: 'এই TrxID ইতিমধ্যেই একটি অ্যাকাউন্টে যুক্ত করা হয়েছে।',
    };
  }
  if (params.status !== 'paid_unclaimed' || params.webhookVerified === false) {
    return {
      outcome: 'unverified',
      messageBn:
        'এই পেমেন্টটি এখনও অনলাইন পেমেন্ট গেটওয়ে থেকে যাচাই হয়নি অথবা তথ্য মেলেনি। যাচাই সম্পন্ন হলেই ক্লেইম করা যাবে।',
    };
  }

  const expiryMs =
    typeof params.claimExpiresAtMs === 'number' && Number.isFinite(params.claimExpiresAtMs)
      ? params.claimExpiresAtMs
      : typeof params.paidAtMs === 'number' && Number.isFinite(params.paidAtMs)
        ? params.paidAtMs + CLAIM_WINDOW_MS
        : null;

  if (expiryMs !== null && now > expiryMs) {
    return {
      outcome: 'expired',
      messageBn:
        'এই পেমেন্টটি ক্লেইম করার ৩০ দিনের মেয়াদ শেষ হয়ে গেছে। অ্যাডমিনের মাধ্যমে ম্যানুয়াল অনুমোদনের জন্য সাপোর্টে যোগাযোগ করুন।',
    };
  }

  return {
    outcome: 'eligible',
    messageBn: 'পেমেন্ট যাচাই সফল হয়েছে! এখন আপনার অ্যাকাউন্টে প্ল্যানটি যুক্ত করুন।',
  };
}

// =============================================================================
// Google Account Linking & Email Change Rules
// =============================================================================

export function isSameEmailCaseInsensitive(a: string | null | undefined, b: string | null | undefined): boolean {
  const cleanA = String(a ?? '').trim().toLowerCase();
  const cleanB = String(b ?? '').trim().toLowerCase();
  return Boolean(cleanA) && cleanA === cleanB;
}

export function canUnlinkGoogleProvider(params: {
  hasPassword: boolean;
  hasGoogle: boolean;
}): { allowed: boolean; reasonBn: string | null } {
  if (!params.hasGoogle) {
    return {
      allowed: false,
      reasonBn: 'এই অ্যাকাউন্টে কোনো Google অ্যাকাউন্ট যুক্ত নেই।',
    };
  }
  if (!params.hasPassword) {
    return {
      allowed: false,
      reasonBn: 'Google বিচ্ছিন্ন করার আগে অ্যাকাউন্টের জন্য একটি পাসওয়ার্ড সেট করুন, যাতে লগইন অ্যাক্সেস না হারান।',
    };
  }
  return { allowed: true, reasonBn: null };
}

export function validateEmailChangeInput(params: {
  currentEmail: string;
  newEmail: string;
  currentPassword?: string;
  hasPassword?: boolean;
  requirePassword?: boolean;
}): { valid: boolean; normalizedNewEmail?: string; errorBn?: string } {
  const mustRequirePassword = params.requirePassword ?? Boolean(params.hasPassword);
  if (params.hasPassword === false && params.requirePassword === true) {
    return {
      valid: false,
      errorBn: 'ইমেইল পরিবর্তন করার আগে এই অ্যাকাউন্টে একটি পাসওয়ার্ড সেট করুন।',
    };
  }
  const cleanCurrent = String(params.currentEmail ?? '').trim().toLowerCase();
  const cleanNew = String(params.newEmail ?? '').trim().toLowerCase();
  if (!isValidEmailAddress(cleanNew)) {
    return {
      valid: false,
      errorBn: 'সঠিক নতুন ইমেইল ঠিকানা লিখুন।',
    };
  }
  if (cleanNew === cleanCurrent) {
    return {
      valid: false,
      errorBn: 'নতুন ইমেইলটি বর্তমান ইমেইলের থেকে আলাদা হতে হবে।',
    };
  }
  if (mustRequirePassword && (!params.currentPassword || params.currentPassword.length < 6)) {
    return {
      valid: false,
      errorBn: 'নিরাপত্তা যাচাইয়ের জন্য আপনার বর্তমান পাসওয়ার্ড লিখুন।',
    };
  }
  return { valid: true, normalizedNewEmail: cleanNew };
}

export function formatLinkedProvidersSummaryBn(
  providers?: readonly string[] | null,
  googleEmail?: string | null
): string {
  const set = new Set((providers ?? []).map((p) => String(p).toLowerCase()));
  const labels: string[] = [];
  if (set.has('password')) labels.push('পাসওয়ার্ড');
  if (set.has('google.com')) {
    labels.push(googleEmail ? `Google (${googleEmail})` : 'Google');
  }
  return labels.length > 0 ? labels.join(' + ') : 'তথ্য নেই';
}
