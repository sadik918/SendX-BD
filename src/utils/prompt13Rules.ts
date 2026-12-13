// =============================================================================
// Pure Business Rules for Prompt 13:
// Provider Edition, Tenant Isolation, Licence Limits, 7-Day Grace,
// Platform Abuse Floor, Support-Access Toggle & 30-Day Soft-Delete
// =============================================================================

import type {
  GlobalAbuseSettings,
  LicenceLimitsConfig,
  LicenceRecord,
  TenantRecord,
} from '../types/models';
import {
  getEffectiveLicenceStatus,
  normalizeLicenceDomain,
  type LicenceEdition,
} from './prompt04Rules';

export const GRACE_WINDOW_DAYS = 7;
export const GRACE_WINDOW_MS = GRACE_WINDOW_DAYS * 24 * 60 * 60 * 1000;
export const TENANT_SOFT_DELETE_DAYS = 30;
export const TENANT_SOFT_DELETE_MS = TENANT_SOFT_DELETE_DAYS * 24 * 60 * 60 * 1000;
export const SUPPORT_ACCESS_MAX_HOURS = 168; // 7 days max grant

export const DEFAULT_LICENCE_LIMITS: LicenceLimitsConfig = {
  maxCustomers: 0, // 0 = unlimited
  allowedPhones: 2,
  maxWebsitesPerCustomer: 0, // 0 = unlimited
  monthlySmsCap: 0, // 0 = unlimited
  allowedDomains: [],
  supportLevelNote: null,
};

export function sanitizePositiveOrZeroInt(val: unknown, max: number = 100_000_000): number {
  const n = Number(val);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.min(max, Math.floor(n));
}

export function sanitizeAllowedDomainsList(
  primaryDomain: string,
  extraDomains?: unknown
): string[] {
  const set = new Set<string>();
  const primary = normalizeLicenceDomain(primaryDomain || '');
  if (primary) set.add(primary);
  if (Array.isArray(extraDomains)) {
    for (const raw of extraDomains) {
      if (typeof raw !== 'string') continue;
      const norm = normalizeLicenceDomain(raw);
      if (norm) set.add(norm);
    }
  } else if (typeof extraDomains === 'string') {
    for (const part of extraDomains.split(/[\n,]+/)) {
      const norm = normalizeLicenceDomain(part);
      if (norm) set.add(norm);
    }
  }
  return Array.from(set).slice(0, 20);
}

export function extractLicenceLimits(
  licence: Partial<LicenceRecord> | null | undefined
): LicenceLimitsConfig {
  if (!licence) return { ...DEFAULT_LICENCE_LIMITS };
  const allowedPhones = Math.max(1, Math.min(500, Math.floor(Number(licence.allowedPhones || 1))));
  const maxCustomers = sanitizePositiveOrZeroInt(licence.maxCustomers, 1_000_000);
  const maxWebsitesPerCustomer = sanitizePositiveOrZeroInt(licence.maxWebsitesPerCustomer, 10_000);
  const monthlySmsCap = sanitizePositiveOrZeroInt(licence.monthlySmsCap, 100_000_000);
  const allowedDomains = sanitizeAllowedDomainsList(
    String(licence.boundDomain || ''),
    licence.allowedDomains
  );
  const supportLevelNote =
    typeof licence.supportLevelNote === 'string' && licence.supportLevelNote.trim()
      ? licence.supportLevelNote.trim().slice(0, 300)
      : null;

  return {
    maxCustomers,
    allowedPhones,
    maxWebsitesPerCustomer,
    monthlySmsCap,
    allowedDomains,
    supportLevelNote,
  };
}

// =============================================================================
// Licence Action-Time Limit Evaluators (Never delete data when lowered!)
// =============================================================================

export interface LimitCheckResult {
  allowed: boolean;
  limit: number;
  currentUsage: number;
  errorCode?: string;
  messageBn?: string;
  messageEn?: string;
}

export function evaluateCustomerLimit(params: {
  maxCustomers: number; // 0 = unlimited
  currentCustomerCount: number;
  supportContact?: string | null;
}): LimitCheckResult {
  const limit = Math.max(0, Math.floor(params.maxCustomers || 0));
  const current = Math.max(0, Math.floor(params.currentCustomerCount || 0));
  if (limit === 0 || current < limit) {
    return { allowed: true, limit, currentUsage: current };
  }
  const contactHint = params.supportContact ? ` (${params.supportContact})` : '';
  return {
    allowed: false,
    limit,
    currentUsage: current,
    errorCode: 'LICENCE_CUSTOMER_LIMIT_REACHED',
    messageBn: `গ্রাহক সীমা পূর্ণ হয়েছে (বর্তমান ${current} / অনুমোদিত ${limit})। সীমা বাড়াতে প্রোভাইডার/সাপোর্টের সাথে যোগাযোগ করুন${contactHint}।`,
    messageEn: `Customer limit reached (${current} / ${limit}). Contact your provider to increase this limit${contactHint}.`,
  };
}

export function evaluatePhoneLimit(params: {
  allowedPhones: number;
  currentPhoneCount: number;
  supportContact?: string | null;
}): LimitCheckResult {
  const limit = Math.max(1, Math.floor(params.allowedPhones || 1));
  const current = Math.max(0, Math.floor(params.currentPhoneCount || 0));
  if (current < limit) {
    return { allowed: true, limit, currentUsage: current };
  }
  const contactHint = params.supportContact ? ` (${params.supportContact})` : '';
  return {
    allowed: false,
    limit,
    currentUsage: current,
    errorCode: 'LICENCE_PHONE_LIMIT_REACHED',
    messageBn: `গেটওয়ে ফোনের সীমা পূর্ণ হয়েছে (বর্তমান ${current} / অনুমোদিত ${limit})। অতিরিক্ত ফোন যুক্ত করতে সীমা বাড়ান${contactHint}।`,
    messageEn: `Gateway phone limit reached (${current} / ${limit}). Increase the licence limit to connect another phone${contactHint}.`,
  };
}

export function evaluateWebsiteLimit(params: {
  maxWebsitesPerCustomer: number; // 0 = unlimited
  currentWebsiteCount: number;
  supportContact?: string | null;
}): LimitCheckResult {
  const limit = Math.max(0, Math.floor(params.maxWebsitesPerCustomer || 0));
  const current = Math.max(0, Math.floor(params.currentWebsiteCount || 0));
  if (limit === 0 || current < limit) {
    return { allowed: true, limit, currentUsage: current };
  }
  const contactHint = params.supportContact ? ` (${params.supportContact})` : '';
  return {
    allowed: false,
    limit,
    currentUsage: current,
    errorCode: 'LICENCE_WEBSITE_LIMIT_REACHED',
    messageBn: `প্রতি গ্রাহক ওয়েবসাইট সীমা পূর্ণ হয়েছে (বর্তমান ${current} / অনুমোদিত ${limit})${contactHint}।`,
    messageEn: `Website limit per customer reached (${current} / ${limit})${contactHint}.`,
  };
}

export function evaluateMonthlySmsCap(params: {
  monthlySmsCap: number; // 0 = unlimited
  currentMonthSentOrQueuedParts: number;
  incomingParts: number;
  supportContact?: string | null;
}): LimitCheckResult {
  const limit = Math.max(0, Math.floor(params.monthlySmsCap || 0));
  const current = Math.max(0, Math.floor(params.currentMonthSentOrQueuedParts || 0));
  const incoming = Math.max(0, Math.floor(params.incomingParts || 0));
  if (limit === 0 || current + incoming <= limit) {
    return { allowed: true, limit, currentUsage: current };
  }
  const contactHint = params.supportContact ? ` (${params.supportContact})` : '';
  return {
    allowed: false,
    limit,
    currentUsage: current,
    errorCode: 'LICENCE_MONTHLY_SMS_CAP_REACHED',
    messageBn: `মাসিক SMS সীমা পূর্ণ হয়েছে (ব্যবহৃত ${current} / মাসিক সীমা ${limit} পার্ট)। সীমা বাড়াতে মালিকের সাথে যোগাযোগ করুন${contactHint}।`,
    messageEn: `Monthly SMS cap reached (${current} / ${limit} parts). Contact owner to increase the monthly cap${contactHint}.`,
  };
}

// =============================================================================
// Licence Expiry, 14/7/1-Day Warnings & 7-Day Grace Window
// =============================================================================

export type LicenceLifecyclePhase =
  | 'platform_unlimited'
  | 'active'
  | 'expiring_soon'
  | 'grace_window'
  | 'expired_paused'
  | 'revoked'
  | 'tenant_suspended'
  | 'tenant_deleted';

export interface LicenceLifecycleState {
  phase: LicenceLifecyclePhase;
  warningTier: 'none' | '14d' | '7d' | '1d';
  daysRemainingBeforeExpiry: number | null;
  graceEndsAtMs: number | null;
  graceDaysRemaining: number | null;
  allowNewRegistrations: boolean;
  allowNewPurchases: boolean;
  allowCampaignSends: boolean;
  allowOtpAndAlertSends: boolean;
  allowDataViewAndExport: boolean;
  bannerBn: string | null;
  bannerEn: string | null;
}

export function evaluateLicenceExpiryAndGrace(params: {
  isPlatformOwner?: boolean;
  tenantStatus?: 'pending_setup' | 'active' | 'suspended' | 'deleted' | null;
  suspendedReasonBn?: string | null;
  licence: {
    status: 'active' | 'revoked';
    isLifetime: boolean;
    expiresAtMs: number | null;
  } | null;
  nowMs?: number;
}): LicenceLifecycleState {
  // Owner's main platform has NO expiry and NO limits
  if (params.isPlatformOwner) {
    return {
      phase: 'platform_unlimited',
      warningTier: 'none',
      daysRemainingBeforeExpiry: null,
      graceEndsAtMs: null,
      graceDaysRemaining: null,
      allowNewRegistrations: true,
      allowNewPurchases: true,
      allowCampaignSends: true,
      allowOtpAndAlertSends: true,
      allowDataViewAndExport: true,
      bannerBn: null,
      bannerEn: null,
    };
  }

  if (params.tenantStatus === 'deleted') {
    return {
      phase: 'tenant_deleted',
      warningTier: 'none',
      daysRemainingBeforeExpiry: null,
      graceEndsAtMs: null,
      graceDaysRemaining: null,
      allowNewRegistrations: false,
      allowNewPurchases: false,
      allowCampaignSends: false,
      allowOtpAndAlertSends: false,
      allowDataViewAndExport: true,
      bannerBn: 'এই প্রোভাইডার অ্যাকাউন্টটি মুছে ফেলার জন্য নির্ধারিত (৩০ দিনের মধ্যে পুনরুদ্ধারযোগ্য)।',
      bannerEn: 'This provider account is scheduled for deletion (recoverable within 30 days).',
    };
  }

  if (params.tenantStatus === 'suspended') {
    const reasonText = params.suspendedReasonBn ? ` কারণ: ${params.suspendedReasonBn}` : '';
    return {
      phase: 'tenant_suspended',
      warningTier: 'none',
      daysRemainingBeforeExpiry: null,
      graceEndsAtMs: null,
      graceDaysRemaining: null,
      allowNewRegistrations: false,
      allowNewPurchases: false,
      allowCampaignSends: false,
      allowOtpAndAlertSends: false,
      allowDataViewAndExport: true,
      bannerBn: `এই প্রোভাইডার সেবাটি সাময়িকভাবে স্থগিত করা হয়েছে।${reasonText} সব ডেটা দেখা ও এক্সপোর্ট করা যাবে।`,
      bannerEn: `This provider service is temporarily suspended.${reasonText} Existing data remains viewable and exportable.`,
    };
  }

  if (!params.licence) {
    return {
      phase: 'revoked',
      warningTier: 'none',
      daysRemainingBeforeExpiry: null,
      graceEndsAtMs: null,
      graceDaysRemaining: null,
      allowNewRegistrations: false,
      allowNewPurchases: false,
      allowCampaignSends: false,
      allowOtpAndAlertSends: false,
      allowDataViewAndExport: true,
      bannerBn: 'সক্রিয় লাইসেন্স পাওয়া যায়নি। সব ডেটা দেখা ও এক্সপোর্ট করা যাবে।',
      bannerEn: 'No active licence found. Existing data remains viewable and exportable.',
    };
  }

  const nowMs = params.nowMs ?? Date.now();
  const eff = getEffectiveLicenceStatus(params.licence, nowMs);

  if (eff === 'revoked') {
    return {
      phase: 'revoked',
      warningTier: 'none',
      daysRemainingBeforeExpiry: null,
      graceEndsAtMs: null,
      graceDaysRemaining: null,
      allowNewRegistrations: false,
      allowNewPurchases: false,
      allowCampaignSends: false,
      allowOtpAndAlertSends: false,
      allowDataViewAndExport: true,
      bannerBn: 'লাইসেন্সটি বাতিল/বন্ধ করা হয়েছে। নতুন রেজিস্ট্রেশন, পেমেন্ট ও SMS পাঠানো বন্ধ আছে; সব ডেটা সংরক্ষিত আছে।',
      bannerEn: 'Licence has been revoked. Registrations, purchases, and SMS sending are paused; all data remains safe.',
    };
  }

  if (params.licence.isLifetime || params.licence.expiresAtMs === null) {
    return {
      phase: 'active',
      warningTier: 'none',
      daysRemainingBeforeExpiry: null,
      graceEndsAtMs: null,
      graceDaysRemaining: null,
      allowNewRegistrations: true,
      allowNewPurchases: true,
      allowCampaignSends: true,
      allowOtpAndAlertSends: true,
      allowDataViewAndExport: true,
      bannerBn: null,
      bannerEn: null,
    };
  }

  const expiresAtMs = params.licence.expiresAtMs;
  const msUntilExpiry = expiresAtMs - nowMs;

  if (msUntilExpiry > 0) {
    const daysLeft = Math.ceil(msUntilExpiry / (24 * 60 * 60 * 1000));
    if (daysLeft <= 1) {
      return {
        phase: 'expiring_soon',
        warningTier: '1d',
        daysRemainingBeforeExpiry: daysLeft,
        graceEndsAtMs: expiresAtMs + GRACE_WINDOW_MS,
        graceDaysRemaining: GRACE_WINDOW_DAYS,
        allowNewRegistrations: true,
        allowNewPurchases: true,
        allowCampaignSends: true,
        allowOtpAndAlertSends: true,
        allowDataViewAndExport: true,
        bannerBn: 'সতর্কতা: আপনার লাইসেন্সের মেয়াদ আগামী ১ দিনের মধ্যে শেষ হবে। সেবা সচল রাখতে নবায়ন করুন।',
        bannerEn: 'Warning: Your licence expires within 1 day. Renew now to avoid interruption.',
      };
    }
    if (daysLeft <= 7) {
      return {
        phase: 'expiring_soon',
        warningTier: '7d',
        daysRemainingBeforeExpiry: daysLeft,
        graceEndsAtMs: expiresAtMs + GRACE_WINDOW_MS,
        graceDaysRemaining: GRACE_WINDOW_DAYS,
        allowNewRegistrations: true,
        allowNewPurchases: true,
        allowCampaignSends: true,
        allowOtpAndAlertSends: true,
        allowDataViewAndExport: true,
        bannerBn: `সতর্কতা: আপনার লাইসেন্সের মেয়াদ আর মাত্র ${daysLeft} দিন বাকি আছে।`,
        bannerEn: `Warning: Your licence expires in ${daysLeft} days.`,
      };
    }
    if (daysLeft <= 14) {
      return {
        phase: 'expiring_soon',
        warningTier: '14d',
        daysRemainingBeforeExpiry: daysLeft,
        graceEndsAtMs: expiresAtMs + GRACE_WINDOW_MS,
        graceDaysRemaining: GRACE_WINDOW_DAYS,
        allowNewRegistrations: true,
        allowNewPurchases: true,
        allowCampaignSends: true,
        allowOtpAndAlertSends: true,
        allowDataViewAndExport: true,
        bannerBn: `বিজ্ঞপ্তি: আপনার লাইসেন্সের মেয়াদ ${daysLeft} দিন পর শেষ হবে।`,
        bannerEn: `Notice: Your licence expires in ${daysLeft} days.`,
      };
    }
    return {
      phase: 'active',
      warningTier: 'none',
      daysRemainingBeforeExpiry: daysLeft,
      graceEndsAtMs: expiresAtMs + GRACE_WINDOW_MS,
      graceDaysRemaining: GRACE_WINDOW_DAYS,
      allowNewRegistrations: true,
      allowNewPurchases: true,
      allowCampaignSends: true,
      allowOtpAndAlertSends: true,
      allowDataViewAndExport: true,
      bannerBn: null,
      bannerEn: null,
    };
  }

  // Expired! Check 7-day grace window
  const graceEndsAtMs = expiresAtMs + GRACE_WINDOW_MS;
  const graceLeftMs = graceEndsAtMs - nowMs;
  if (graceLeftMs > 0) {
    const graceDaysLeft = Math.max(1, Math.ceil(graceLeftMs / (24 * 60 * 60 * 1000)));
    return {
      phase: 'grace_window',
      warningTier: 'none',
      daysRemainingBeforeExpiry: 0,
      graceEndsAtMs,
      graceDaysRemaining: graceDaysLeft,
      allowNewRegistrations: false,
      allowNewPurchases: false,
      allowCampaignSends: false,
      allowOtpAndAlertSends: true, // Grace permits existing customers' OTP & alert SMS
      allowDataViewAndExport: true,
      bannerBn: `লাইসেন্সের মেয়াদ শেষ হয়েছে — ৭ দিনের গ্রেস পিরিয়ড চলছে (আর ${graceDaysLeft} দিন)। নতুন নিবন্ধন, ক্রয় ও ক্যাম্পেইন স্থগিত, তবে বিদ্যমান গ্রাহকদের OTP/সতর্কতা SMS চালু আছে।`,
      bannerEn: `Licence expired — 7-day grace window active (${graceDaysLeft} day(s) left). New registrations, purchases, and campaigns are paused; existing customers' OTP/alert SMS continue.`,
    };
  }

  // Grace period also expired -> full send pause; data remains viewable & exportable
  return {
    phase: 'expired_paused',
    warningTier: 'none',
    daysRemainingBeforeExpiry: 0,
    graceEndsAtMs,
    graceDaysRemaining: 0,
    allowNewRegistrations: false,
    allowNewPurchases: false,
    allowCampaignSends: false,
    allowOtpAndAlertSends: false,
    allowDataViewAndExport: true,
    bannerBn: 'লাইসেন্স ও ৭ দিনের গ্রেস পিরিয়ড শেষ হয়েছে। নবায়ন না হওয়া পর্যন্ত সব SMS প্রেরণ, নিবন্ধন ও ক্রয় বন্ধ আছে। সব ডেটা ও রিপোর্ট দেখা ও এক্সপোর্ট করা যাবে।',
    bannerEn: 'Licence and 7-day grace period have ended. All sending, registrations, and purchases are paused until renewed. All data remains viewable and exportable.',
  };
}

// =============================================================================
// Edition Migration Safety Rules (Single-User <-> Provider)
// =============================================================================

export function evaluateEditionMigrationEligibility(params: {
  fromEdition: LicenceEdition;
  toEdition: LicenceEdition;
  existingCustomerCount: number;
}): { ok: boolean; errorCode?: string; messageBn?: string; messageEn?: string } {
  if (params.fromEdition === params.toEdition) {
    return { ok: true };
  }
  if (params.fromEdition === 'single_user' && params.toEdition === 'provider') {
    return { ok: true };
  }
  // Provider -> Single-User requires 0 tenant customers
  const custCount = Math.max(0, Math.floor(params.existingCustomerCount || 0));
  if (custCount > 0) {
    return {
      ok: false,
      errorCode: 'DOWNGRADE_BLOCKED_CUSTOMERS_EXIST',
      messageBn: `এই টেন্যান্টে ${custCount} জন গ্রাহক অ্যাকাউন্ট রয়েছে। গ্রাহক থাকা অবস্থায় Provider থেকে Single-User এডিশনে নামানো যাবে না।`,
      messageEn: `Cannot downgrade from Provider to Single-User while ${custCount} customer account(s) exist.`,
    };
  }
  return { ok: true };
}

// =============================================================================
// Platform Abuse Floor (Tenant can tighten, NEVER loosen below platform floor)
// =============================================================================

export function enforcePlatformAbuseFloor(
  platformFloor: GlobalAbuseSettings,
  tenantConfig: Partial<GlobalAbuseSettings> | null | undefined
): GlobalAbuseSettings {
  const t = tenantConfig ?? {};

  // Blocked words = strict union of platform words and tenant words
  const wordSet = new Set<string>();
  for (const w of platformFloor.blockedWords || []) {
    const clean = String(w || '').normalize('NFC').trim();
    if (clean) wordSet.add(clean);
  }
  for (const w of Array.isArray(t.blockedWords) ? t.blockedWords : []) {
    const clean = String(w || '').normalize('NFC').trim();
    if (clean) wordSet.add(clean);
  }

  const pickCap = (platformVal: number, tenantVal: unknown): number => {
    const tv = Number(tenantVal);
    if (!Number.isFinite(tv) || tv <= 0) return platformVal;
    return Math.min(platformVal, Math.floor(tv));
  };

  const pickFloorMin = (platformVal: number, tenantVal: unknown): number => {
    const tv = Number(tenantVal);
    if (!Number.isFinite(tv) || tv < 0) return platformVal;
    return Math.max(platformVal, Math.floor(tv));
  };

  return {
    defaultMaxCampaignPartsPerDay: pickCap(
      platformFloor.defaultMaxCampaignPartsPerDay,
      t.defaultMaxCampaignPartsPerDay
    ),
    defaultMaxRecipientsPerCampaign: pickCap(
      platformFloor.defaultMaxRecipientsPerCampaign,
      t.defaultMaxRecipientsPerCampaign
    ),
    defaultMaxIdenticalCampaignPerHour: pickCap(
      platformFloor.defaultMaxIdenticalCampaignPerHour,
      t.defaultMaxIdenticalCampaignPerHour
    ),
    defaultMaxOtpPartsPerDay: pickCap(
      platformFloor.defaultMaxOtpPartsPerDay,
      t.defaultMaxOtpPartsPerDay
    ),
    newCustomerApprovalEnabled:
      Boolean(platformFloor.newCustomerApprovalEnabled) || Boolean(t.newCustomerApprovalEnabled),
    minAccountAgeDays: pickFloorMin(platformFloor.minAccountAgeDays, t.minAccountAgeDays),
    minTotalSentCount: pickFloorMin(platformFloor.minTotalSentCount, t.minTotalSentCount),
    approvalRecipientThreshold: pickCap(
      platformFloor.approvalRecipientThreshold,
      t.approvalRecipientThreshold
    ),
    blockedWords: Array.from(wordSet).slice(0, 600),
    invalidRateWarningThresholdPct: pickCap(
      platformFloor.invalidRateWarningThresholdPct,
      t.invalidRateWarningThresholdPct
    ),
    invalidRateMinSends24h: pickCap(platformFloor.invalidRateMinSends24h, t.invalidRateMinSends24h),
    autoSuspendOnInvalidRate:
      Boolean(platformFloor.autoSuspendOnInvalidRate) || Boolean(t.autoSuspendOnInvalidRate),
    cooldownHours: pickFloorMin(platformFloor.cooldownHours, t.cooldownHours),
  };
}

// =============================================================================
// Support-Access Toggle (Default OFF, Time-Boxed) & Soft-Delete 30-Day Window
// =============================================================================

export function evaluateSupportAccessWindow(
  grant: TenantRecord['supportAccess'] | null | undefined,
  nowMs: number = Date.now()
): { active: boolean; expiresAtMs: number | null; remainingHours: number | null } {
  if (!grant || grant.enabled !== true || typeof grant.expiresAtMs !== 'number') {
    return { active: false, expiresAtMs: null, remainingHours: null };
  }
  const remMs = grant.expiresAtMs - nowMs;
  if (remMs <= 0) {
    return { active: false, expiresAtMs: grant.expiresAtMs, remainingHours: 0 };
  }
  return {
    active: true,
    expiresAtMs: grant.expiresAtMs,
    remainingHours: Math.max(1, Math.ceil(remMs / (60 * 60 * 1000))),
  };
}

export function evaluateTenantSoftDeleteWindow(
  tenant: Pick<TenantRecord, 'status' | 'deletedAtMs' | 'purgeAfterMs'>,
  nowMs: number = Date.now()
): {
  isDeleted: boolean;
  canRestore: boolean;
  canPurgePermanently: boolean;
  daysUntilPurge: number | null;
} {
  if (tenant.status !== 'deleted') {
    return {
      isDeleted: false,
      canRestore: false,
      canPurgePermanently: false,
      daysUntilPurge: null,
    };
  }
  const deletedAt = typeof tenant.deletedAtMs === 'number' ? tenant.deletedAtMs : nowMs;
  const purgeAt =
    typeof tenant.purgeAfterMs === 'number' ? tenant.purgeAfterMs : deletedAt + TENANT_SOFT_DELETE_MS;
  const remainingMs = purgeAt - nowMs;
  if (remainingMs > 0) {
    return {
      isDeleted: true,
      canRestore: true,
      canPurgePermanently: false,
      daysUntilPurge: Math.max(1, Math.ceil(remainingMs / (24 * 60 * 60 * 1000))),
    };
  }
  return {
    isDeleted: true,
    canRestore: false,
    canPurgePermanently: true,
    daysUntilPurge: 0,
  };
}

// =============================================================================
// Absolute Tenant Isolation Helpers
// =============================================================================

export function normalizeTenantId(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed === 'platform' || trimmed === 'null' || trimmed === 'undefined') {
    return null;
  }
  return trimmed;
}

export function evaluateTenantBoundary(
  actorTenantId: unknown,
  resourceTenantId: unknown
): { allowed: boolean; actorTenant: string | null; resourceTenant: string | null } {
  const actorTenant = normalizeTenantId(actorTenantId);
  const resourceTenant = normalizeTenantId(resourceTenantId);
  return {
    allowed: actorTenant === resourceTenant,
    actorTenant,
    resourceTenant,
  };
}

export function isValidTenantSlug(slug: string): boolean {
  return /^[a-z0-9][a-z0-9-]{1,46}[a-z0-9]$/.test(slug);
}

export function slugifyTenantBrand(name: string): string {
  const clean = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  if (clean.length >= 3) return clean;
  return `partner-${Math.floor(100 + Math.random() * 900)}`;
}
