// =============================================================================
// Pure Rules for App Updates, Guest Checkout, Paid-But-Unclaimed Recovery,
// and Google Account Linking / Email Transfer
// =============================================================================

import { canonicalizeBdPhone } from './paymentApiRules';

export const CLAIM_WINDOW_DAYS = 30;
export const CLAIM_WINDOW_MS = CLAIM_WINDOW_DAYS * 24 * 60 * 60 * 1000;

export type AppUpdateSourceType = 'link' | 'apk' | 'both';

export interface AppVersionConfigInput {
  latestVersion: string;
  latestVersionCode: number | string;
  apkUrl?: string;
  manualApkUrl?: string;
  uploadedApkUrl?: string | null;
  backupApkUrl?: string | null;
  apkFileName?: string | null;
  apkFileSize?: number | null;
  releaseNotesBn?: string;
  mandatory?: boolean;
}

export interface ValidatedAppVersionConfig {
  latestVersion: string;
  latestVersionCode: number;
  apkUrl: string;
  uploadedApkUrl: string | null;
  backupApkUrl: string | null;
  apkFileName: string | null;
  apkFileSize: number | null;
  downloadSource: AppUpdateSourceType;
  releaseNotesBn: string;
  mandatory: boolean;
}

export const MISSING_APK_SOURCE_ERROR_BN = 'APK লিংক দিন অথবা APK ফাইল আপলোড করুন।';

export function validateHttpsApkUrl(rawUrl: string): {
  valid: boolean;
  normalizedUrl?: string;
  errorBn?: string;
} {
  const trimmed = String(rawUrl ?? '').trim();
  if (!trimmed || trimmed.length > 1000) {
    return {
      valid: false,
      errorBn: 'সঠিক HTTPS APK ডাউনলোড লিংক লিখুন (https://...)।',
    };
  }
  const lower = trimmed.toLowerCase();
  if (lower.startsWith('blob:') || lower.startsWith('data:')) {
    return {
      valid: false,
      errorBn: 'অস্থায়ী blob লিংক সংরক্ষণ করা যাবে না — স্থায়ী https:// লিংক দিন বা ফাইল আপলোড করুন।',
    };
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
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
  return { valid: true, normalizedUrl: parsed.toString() };
}

export function isFirebaseStorageApkUrl(url: string | null | undefined): boolean {
  const s = String(url ?? '').trim().toLowerCase();
  if (!s) return false;
  return (
    (s.includes('firebasestorage.googleapis.com') || s.includes('storage.googleapis.com')) &&
    (s.includes('app-releases') || s.includes('.apk'))
  );
}

export function inferAppUpdateSourceFields(raw: {
  apkUrl?: string | null;
  uploadedApkUrl?: string | null;
  backupApkUrl?: string | null;
  downloadSource?: string | null;
}): {
  apkUrl: string;
  uploadedApkUrl: string | null;
  backupApkUrl: string | null;
  downloadSource: AppUpdateSourceType;
} {
  const apkUrl = String(raw.apkUrl ?? '').trim();
  const explicitUploaded = String(raw.uploadedApkUrl ?? '').trim() || null;
  const explicitBackup = String(raw.backupApkUrl ?? '').trim() || null;

  if (explicitUploaded && explicitBackup) {
    return {
      apkUrl: explicitUploaded,
      uploadedApkUrl: explicitUploaded,
      backupApkUrl: explicitBackup,
      downloadSource: 'both',
    };
  }
  if (explicitUploaded) {
    const backup = apkUrl && apkUrl !== explicitUploaded ? apkUrl : null;
    return {
      apkUrl: explicitUploaded,
      uploadedApkUrl: explicitUploaded,
      backupApkUrl: backup,
      downloadSource: backup ? 'both' : 'apk',
    };
  }
  if (raw.downloadSource === 'apk' && apkUrl) {
    return {
      apkUrl,
      uploadedApkUrl: apkUrl,
      backupApkUrl: explicitBackup,
      downloadSource: explicitBackup ? 'both' : 'apk',
    };
  }
  if (raw.downloadSource === 'both' && apkUrl) {
    return {
      apkUrl,
      uploadedApkUrl: apkUrl,
      backupApkUrl: explicitBackup,
      downloadSource: explicitBackup ? 'both' : 'apk',
    };
  }
  if (apkUrl && isFirebaseStorageApkUrl(apkUrl)) {
    return {
      apkUrl,
      uploadedApkUrl: apkUrl,
      backupApkUrl: explicitBackup,
      downloadSource: explicitBackup ? 'both' : 'apk',
    };
  }
  return {
    apkUrl,
    uploadedApkUrl: null,
    backupApkUrl: null,
    downloadSource: 'link',
  };
}

export function getAppUpdateSourceLabelBn(source: AppUpdateSourceType | string | undefined): string {
  if (source === 'both') return 'দুটোই';
  if (source === 'apk') return 'APK আপলোড';
  return 'লিংক';
}

export function extractFileNameFromApkUrl(url: string | null | undefined): string | null {
  const s = String(url ?? '').trim();
  if (!s) return null;
  try {
    const u = new URL(s);
    const decoded = decodeURIComponent(u.pathname);
    const parts = decoded.split('/').filter(Boolean);
    const last = parts[parts.length - 1] || '';
    if (last && /\.apk$/i.test(last)) return last;
  } catch {
    // ignore
  }
  return null;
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

  const rawUploaded = String(input.uploadedApkUrl ?? '').trim();
  // Manual link can come via manualApkUrl, backupApkUrl, or legacy apkUrl (when not identical to uploadedApkUrl)
  const rawManualCandidate =
    input.manualApkUrl !== undefined
      ? String(input.manualApkUrl ?? '').trim()
      : input.backupApkUrl !== undefined && rawUploaded
        ? String(input.backupApkUrl ?? '').trim()
        : !rawUploaded
          ? String(input.apkUrl ?? '').trim()
          : '';

  if (!rawUploaded && !rawManualCandidate) {
    return {
      valid: false,
      errorBn: MISSING_APK_SOURCE_ERROR_BN,
    };
  }

  let validatedUploadedUrl: string | null = null;
  if (rawUploaded) {
    const check = validateHttpsApkUrl(rawUploaded);
    if (!check.valid || !check.normalizedUrl) {
      return { valid: false, errorBn: check.errorBn };
    }
    validatedUploadedUrl = check.normalizedUrl;
  }

  let validatedManualUrl: string | null = null;
  if (rawManualCandidate) {
    const check = validateHttpsApkUrl(rawManualCandidate);
    if (!check.valid || !check.normalizedUrl) {
      return { valid: false, errorBn: check.errorBn };
    }
    validatedManualUrl = check.normalizedUrl;
  }

  let primaryApkUrl = '';
  let backupApkUrl: string | null = null;
  let downloadSource: AppUpdateSourceType = 'link';

  if (validatedUploadedUrl && validatedManualUrl && validatedUploadedUrl !== validatedManualUrl) {
    primaryApkUrl = validatedUploadedUrl;
    backupApkUrl = validatedManualUrl;
    downloadSource = 'both';
  } else if (validatedUploadedUrl) {
    primaryApkUrl = validatedUploadedUrl;
    backupApkUrl = null;
    downloadSource = 'apk';
  } else if (validatedManualUrl) {
    primaryApkUrl = validatedManualUrl;
    backupApkUrl = null;
    downloadSource = isFirebaseStorageApkUrl(validatedManualUrl) ? 'apk' : 'link';
    if (downloadSource === 'apk') {
      validatedUploadedUrl = validatedManualUrl;
    }
  }

  const releaseNotesBn = String(input.releaseNotesBn ?? '').trim().slice(0, 2000);
  const mandatory = Boolean(input.mandatory);
  const cleanFileName =
    typeof input.apkFileName === 'string' && input.apkFileName.trim()
      ? input.apkFileName.trim().slice(0, 160)
      : validatedUploadedUrl
        ? extractFileNameFromApkUrl(validatedUploadedUrl)
        : null;
  const cleanFileSize =
    typeof input.apkFileSize === 'number' && Number.isFinite(input.apkFileSize) && input.apkFileSize > 0
      ? Math.round(input.apkFileSize)
      : null;

  return {
    valid: true,
    data: {
      latestVersion,
      latestVersionCode: rawCode,
      apkUrl: primaryApkUrl,
      uploadedApkUrl: validatedUploadedUrl,
      backupApkUrl,
      apkFileName: validatedUploadedUrl ? cleanFileName : null,
      apkFileSize: validatedUploadedUrl ? cleanFileSize : null,
      downloadSource,
      releaseNotesBn,
      mandatory,
    },
  };
}

export interface MergeableAppUpdateLog {
  id: string;
  latestVersion: string;
  latestVersionCode: number;
  apkUrl: string;
  uploadedApkUrl: string | null;
  backupApkUrl: string | null;
  apkFileName: string | null;
  apkFileSize: number | null;
  downloadSource: AppUpdateSourceType;
  releaseNotesBn: string;
  mandatory: boolean;
  publishedAtIso: string | null;
  publishedByName: string;
  publishedByEmail: string | null;
  isRollback?: boolean;
  isBackfilledFromCurrent?: boolean;
}

export function mergeAppUpdateLogsWithCurrent(
  logs: MergeableAppUpdateLog[],
  currentConfig: {
    configured?: boolean;
    latestVersion: string;
    latestVersionCode: number;
    apkUrl: string;
    uploadedApkUrl?: string | null;
    backupApkUrl?: string | null;
    apkFileName?: string | null;
    apkFileSize?: number | null;
    downloadSource?: AppUpdateSourceType;
    releaseNotesBn: string;
    mandatory: boolean;
    updatedAtIso: string | null;
    updatedByName?: string | null;
    updatedByEmail?: string | null;
  } | null
): MergeableAppUpdateLog[] {
  const sorted = [...logs].sort((a, b) => {
    const aMs = a.publishedAtIso ? Date.parse(a.publishedAtIso) : 0;
    const bMs = b.publishedAtIso ? Date.parse(b.publishedAtIso) : 0;
    return (Number.isFinite(bMs) ? bMs : 0) - (Number.isFinite(aMs) ? aMs : 0);
  });

  if (!currentConfig || !currentConfig.configured || !currentConfig.latestVersion || !currentConfig.apkUrl) {
    return sorted;
  }

  // If logs already contain the current published version with matching apkUrl & versionCode, don't duplicate
  const alreadyPresent = sorted.some(
    (entry) =>
      entry.latestVersion === currentConfig.latestVersion &&
      entry.latestVersionCode === currentConfig.latestVersionCode &&
      entry.apkUrl === currentConfig.apkUrl
  );

  if (alreadyPresent) {
    return sorted;
  }

  const inferred = inferAppUpdateSourceFields(currentConfig);
  const backfilled: MergeableAppUpdateLog = {
    id: 'current-published-snapshot',
    latestVersion: currentConfig.latestVersion,
    latestVersionCode: currentConfig.latestVersionCode,
    apkUrl: inferred.apkUrl,
    uploadedApkUrl: inferred.uploadedApkUrl,
    backupApkUrl: inferred.backupApkUrl,
    apkFileName:
      currentConfig.apkFileName ||
      (inferred.uploadedApkUrl ? extractFileNameFromApkUrl(inferred.uploadedApkUrl) : null),
    apkFileSize:
      typeof currentConfig.apkFileSize === 'number' && currentConfig.apkFileSize > 0
        ? currentConfig.apkFileSize
        : null,
    downloadSource: currentConfig.downloadSource || inferred.downloadSource,
    releaseNotesBn: currentConfig.releaseNotesBn || '',
    mandatory: Boolean(currentConfig.mandatory),
    publishedAtIso: currentConfig.updatedAtIso || null,
    publishedByName: currentConfig.updatedByName || 'সুপার অ্যাডমিন',
    publishedByEmail: currentConfig.updatedByEmail || null,
    isRollback: false,
    isBackfilledFromCurrent: true,
  };

  return [backfilled, ...sorted].sort((a, b) => {
    const aMs = a.publishedAtIso ? Date.parse(a.publishedAtIso) : 0;
    const bMs = b.publishedAtIso ? Date.parse(b.publishedAtIso) : 0;
    return (Number.isFinite(bMs) ? bMs : 0) - (Number.isFinite(aMs) ? aMs : 0);
  });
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

// =============================================================================
// Super Admin Unclaimed Payments (Firestore Direct Mapping & Filtering)
// =============================================================================

export type UnclaimedPaymentDateFilter = 'all' | 'today' | 'older_7d';

export interface UnclaimedPaymentRow {
  id: string;
  reference: string;
  status: string;
  buyerName: string;
  buyerPhone: string;
  buyerEmail: string;
  planName: string;
  smsCount: number;
  amountBdt: number;
  trxId: string;
  paymentMethod: string;
  paidAtMs: number | null;
  createdAtMs: number | null;
  sortMs: number;
  waitingDurationBn: string;
  tenantId: string | null;
}

const BANGLA_DIGITS = ['০', '১', '২', '৩', '৪', '৫', '৬', '৭', '৮', '৯'];

export function toBanglaDigits(value: number | string): string {
  return String(value).replace(/\d/g, (d) => BANGLA_DIGITS[Number(d)] ?? d);
}

export function extractRecordTimestampMs(value: unknown): number | null {
  if (typeof value === 'number') {
    return Number.isFinite(value) && value > 0 ? value : null;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return null;
    const parsed = Date.parse(trimmed);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
  }
  if (value && typeof value === 'object') {
    const maybeToMillis = (value as { toMillis?: unknown }).toMillis;
    if (typeof maybeToMillis === 'function') {
      try {
        const ms = (value as { toMillis: () => number }).toMillis();
        return Number.isFinite(ms) && ms > 0 ? ms : null;
      } catch {
        return null;
      }
    }
    const seconds = (value as { seconds?: unknown }).seconds;
    if (typeof seconds === 'number' && Number.isFinite(seconds) && seconds > 0) {
      const nanos =
        typeof (value as { nanoseconds?: unknown }).nanoseconds === 'number'
          ? (value as { nanoseconds: number }).nanoseconds
          : 0;
      return Math.floor(seconds * 1000 + nanos / 1_000_000);
    }
  }
  return null;
}

export function formatWaitingDurationBn(
  sinceMs: number | null,
  nowMs: number = Date.now()
): string {
  if (!sinceMs || !Number.isFinite(sinceMs)) {
    return '—';
  }
  const diffSec = Math.max(0, Math.floor((nowMs - sinceMs) / 1000));
  if (diffSec < 60) {
    return 'এইমাত্র';
  }
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) {
    return `${toBanglaDigits(diffMin)} মিনিট আগে`;
  }
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) {
    return `${toBanglaDigits(diffHr)} ঘণ্টা আগে`;
  }
  const diffDay = Math.floor(diffHr / 24);
  return `${toBanglaDigits(diffDay)} দিন আগে`;
}

export function isUnclaimedPaymentRecord(raw: Record<string, unknown>): boolean {
  const status = typeof raw.status === 'string' ? raw.status.trim() : '';
  const claimedUid =
    (typeof raw.claimedByUid === 'string' && raw.claimedByUid.trim()) ||
    (typeof raw.claimedByUserId === 'string' && raw.claimedByUserId.trim()) ||
    '';

  if (claimedUid) {
    return false;
  }

  if (status === 'paid_unclaimed') {
    return true;
  }

  if (
    status === 'paid' ||
    status === 'claimed' ||
    status === 'refunded' ||
    status === 'expired' ||
    status === 'amount_mismatch' ||
    status === 'payment_pending'
  ) {
    return false;
  }

  const ownerUid = typeof raw.userId === 'string' ? raw.userId.trim() : '';
  if (ownerUid) {
    return false;
  }

  const paidMs = extractRecordTimestampMs(raw.paidAt ?? raw.paidAtIso);
  return paidMs !== null || raw.webhookVerified === true;
}

function firstNonEmptyString(...candidates: unknown[]): string {
  for (const candidate of candidates) {
    if (typeof candidate === 'string') {
      const trimmed = candidate.trim();
      if (trimmed) return trimmed;
    }
  }
  return '';
}

export function mapPurchaseDocToUnclaimedRow(
  id: string,
  raw: Record<string, unknown>,
  nowMs: number = Date.now()
): UnclaimedPaymentRow {
  const buyerName =
    firstNonEmptyString(raw.buyerName, raw.userName, raw.customerName) || '—';
  const buyerPhone =
    firstNonEmptyString(raw.buyerPhone, raw.phone, raw.customerPhone, raw.buyerMobile) || '—';
  const buyerEmail =
    firstNonEmptyString(raw.buyerEmail, raw.userEmail, raw.customerEmail) || '—';
  const planName =
    firstNonEmptyString(raw.planName, raw.planId) || 'SMS প্ল্যান';

  const rawSms = Number(raw.smsCount);
  const smsCount = Number.isFinite(rawSms) && rawSms > 0 ? Math.floor(rawSms) : 0;

  const rawPaidAmt = Number(raw.paidAmountBdt);
  const rawAmt = Number(raw.amountBdt);
  const amountBdt =
    Number.isFinite(rawPaidAmt) && rawPaidAmt > 0
      ? rawPaidAmt
      : Number.isFinite(rawAmt) && rawAmt > 0
        ? rawAmt
        : 0;

  const trxId =
    firstNonEmptyString(raw.transactionId, raw.trxId, raw.submittedTrxId) || '—';

  const explicitMethod = firstNonEmptyString(
    raw.paymentMethod,
    raw.gatewayMethod,
    raw.method,
    raw.channel,
    raw.provider
  );
  const paymentMethod =
    explicitMethod ||
    (raw.source === 'guest_checkout' || raw.webhookVerified === true ? 'PayVerify' : '—');

  const reference = firstNonEmptyString(raw.reference) || id;
  const status = firstNonEmptyString(raw.status) || 'paid_unclaimed';

  const paidAtMs = extractRecordTimestampMs(raw.paidAt ?? raw.paidAtIso);
  const createdAtMs = extractRecordTimestampMs(raw.createdAt ?? raw.createdAtIso);
  const sortMs = paidAtMs ?? createdAtMs ?? 0;

  const tenantId =
    typeof raw.tenantId === 'string' && raw.tenantId.trim() ? raw.tenantId.trim() : null;

  return {
    id,
    reference,
    status,
    buyerName,
    buyerPhone,
    buyerEmail,
    planName,
    smsCount,
    amountBdt,
    trxId,
    paymentMethod,
    paidAtMs,
    createdAtMs,
    sortMs,
    waitingDurationBn: formatWaitingDurationBn(paidAtMs ?? createdAtMs, nowMs),
    tenantId,
  };
}

export function getBangladeshDayStartMs(nowMs: number = Date.now()): number {
  const dhakaOffsetMs = 6 * 60 * 60 * 1000;
  const shifted = new Date(nowMs + dhakaOffsetMs);
  return (
    Date.UTC(shifted.getUTCFullYear(), shifted.getUTCMonth(), shifted.getUTCDate()) -
    dhakaOffsetMs
  );
}

const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;

export function filterAndSearchUnclaimedRows(
  rows: readonly UnclaimedPaymentRow[],
  options: {
    query: string;
    dateFilter: UnclaimedPaymentDateFilter;
    nowMs?: number;
  }
): UnclaimedPaymentRow[] {
  const nowMs = options.nowMs ?? Date.now();
  const todayStartMs = getBangladeshDayStartMs(nowMs);
  const q = options.query.trim().toLowerCase();
  const qDigits = q.replace(/\D/g, '');

  return rows
    .filter((row) => {
      if (options.dateFilter === 'today') {
        if (!row.sortMs || row.sortMs < todayStartMs) return false;
      } else if (options.dateFilter === 'older_7d') {
        if (!row.sortMs || nowMs - row.sortMs <= SEVEN_DAYS_MS) return false;
      }

      if (!q) return true;

      if (
        row.buyerPhone.toLowerCase().includes(q) ||
        row.buyerEmail.toLowerCase().includes(q) ||
        row.reference.toLowerCase().includes(q) ||
        row.trxId.toLowerCase().includes(q) ||
        row.buyerName.toLowerCase().includes(q)
      ) {
        return true;
      }

      if (qDigits.length >= 3) {
        const phoneDigits = row.buyerPhone.replace(/\D/g, '');
        if (phoneDigits.includes(qDigits)) return true;
      }

      return false;
    })
    .slice()
    .sort((a, b) => b.sortMs - a.sortMs);
}

export function buildUnclaimedContactCopyTextBn(row: UnclaimedPaymentRow): string {
  return [
    'SendX BD — অদাবিকৃত পেমেন্ট তথ্য',
    `ক্রেতার নাম: ${row.buyerName}`,
    `মোবাইল: ${row.buyerPhone}`,
    `ইমেইল: ${row.buyerEmail}`,
    `প্ল্যান: ${row.planName} (${row.smsCount} SMS)`,
    `পরিমাণ: ৳${row.amountBdt}`,
    `পেমেন্ট মাধ্যম: ${row.paymentMethod}`,
    `TrxID: ${row.trxId}`,
    `রেফারেন্স: ${row.reference}`,
  ].join('\n');
}
