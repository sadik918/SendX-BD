// =============================================================================
// Pure Business Rules for Prompt 04:
// - Licence key masking, domain normalization, activation & binding validation
// - Branding preset palette & safe logo validation
// - Remote gateway phone command lifecycle (10-min timeout, masked numbers)
// - Single-User Edition mode sending & access rules
// =============================================================================

export type LicenceEdition = 'single_user' | 'provider';
export type StoredLicenceStatus = 'active' | 'revoked';
export type EffectiveLicenceStatus = 'active' | 'expired' | 'revoked';

export type LicenceActivationErrorCode =
  | 'invalid_key'
  | 'domain_mismatch'
  | 'already_bound'
  | 'expired'
  | 'revoked';

export interface BoundLicencePhone {
  fingerprint: string;
  deviceName: string;
  deviceUid: string | null;
  boundAtIso: string;
}

export interface LicenceEvaluationInput {
  edition?: LicenceEdition;
  status: StoredLicenceStatus;
  isLifetime: boolean;
  expiresAtMs: number | null;
  boundDomain: string;
  allowedPhones: number;
  boundPhones: BoundLicencePhone[];
}

export type EditionMode = 'provider' | 'single_user';

export interface BrandAccentPreset {
  id: string;
  nameBn: string;
  primary: string;
  hover: string;
  soft: string;
}

/**
 * Curated high-contrast accent palette (all >= 5.2:1 contrast with white text on primary buttons).
 * Deep Teal #0E6B5C is the default.
 */
export const BRAND_ACCENT_PRESETS: BrandAccentPreset[] = [
  {
    id: 'deep-teal',
    nameBn: 'ডিপ টিল (মূল রং)',
    primary: '#0E6B5C',
    hover: '#0B564A',
    soft: '#EEF6F4',
  },
  {
    id: 'emerald-forest',
    nameBn: 'গাঢ় সবুজ',
    primary: '#166534',
    hover: '#14532D',
    soft: '#EDF7F0',
  },
  {
    id: 'royal-navy',
    nameBn: 'নেভি ব্লু',
    primary: '#1E3A5F',
    hover: '#162D4A',
    soft: '#EEF3F8',
  },
  {
    id: 'deep-indigo',
    nameBn: 'গাঢ় ইন্ডিগো',
    primary: '#3730A3',
    hover: '#2B2582',
    soft: '#F0F0FA',
  },
  {
    id: 'warm-burgundy',
    nameBn: 'গাঢ় মেরুন',
    primary: '#881337',
    hover: '#6F0F2C',
    soft: '#FAF0F3',
  },
  {
    id: 'slate-charcoal',
    nameBn: 'ডার্ক স্লেট',
    primary: '#334155',
    hover: '#1E293B',
    soft: '#F1F5F9',
  },
];

export const DEFAULT_BRAND_NAME = 'SendX BD';
export const DEFAULT_ACCENT_PRESET = BRAND_ACCENT_PRESETS[0];

export function resolveAccentPreset(hexColor?: string | null): BrandAccentPreset {
  const clean = (hexColor ?? '').trim().toUpperCase();
  const match = BRAND_ACCENT_PRESETS.find((p) => p.primary.toUpperCase() === clean);
  return match ?? DEFAULT_ACCENT_PRESET;
}

/**
 * Validates uploaded branding logo (raster PNG/JPEG/WEBP data URI up to 220KB, or safe https URL).
 * Blocks SVG / javascript: / arbitrary schemes to prevent XSS.
 */
export function validateBrandLogoValue(raw: string): { valid: boolean; reasonBn?: string } {
  const trimmed = raw.trim();
  if (!trimmed) return { valid: true };

  if (/^data:image\/(png|jpeg|jpg|webp);base64,[A-Za-z0-9+/=]+$/.test(trimmed)) {
    if (trimmed.length > 260_000) {
      return { valid: false, reasonBn: 'লোগো ফাইলের আকার খুব বড়। অনুগ্রহ করে ছোট PNG/JPG/WebP ছবি দিন।' };
    }
    return { valid: true };
  }

  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'https:' && trimmed.length <= 500) {
      return { valid: true };
    }
  } catch {
    // Fall through
  }

  return { valid: false, reasonBn: 'শুধুমাত্র PNG, JPG বা WebP লোগো আপলোড করা যাবে।' };
}

/**
 * Masks a licence key showing first 6 and last 4 characters, e.g. "SXBLIC••••••9F2A".
 */
export function maskLicenceKey(rawKey: string): string {
  const clean = rawKey.trim();
  if (clean.length <= 10) {
    return `${clean.slice(0, 3)}••••`;
  }
  return `${clean.slice(0, 6)}••••••${clean.slice(-4)}`;
}

/**
 * Normalizes a bound domain for exact licence matching:
 * - Strips optional http:// or https:// scheme
 * - Strips leading www.
 * - Strips trailing slash(es)
 * - Lowercases
 * Preserves subdomains (e.g. sms.example.com !== example.com) and paths if any.
 */
export function normalizeLicenceDomain(raw: string): string {
  let s = raw.trim().toLowerCase();
  s = s.replace(/^https?:\/\//, '');
  s = s.replace(/\/+$/, '');
  if (s.startsWith('www.')) {
    s = s.slice(4);
  }
  return s;
}

export function isValidLicenceDomain(raw: string): boolean {
  const norm = normalizeLicenceDomain(raw);
  if (!norm || norm.length < 3 || norm.length > 120) return false;
  if (/\s/.test(norm)) return false;
  if (norm.includes('/')) return false;
  return /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/.test(norm);
}

export function getEffectiveLicenceStatus(
  licence: Pick<LicenceEvaluationInput, 'status' | 'isLifetime' | 'expiresAtMs'>,
  nowMs: number = Date.now()
): EffectiveLicenceStatus {
  if (licence.status === 'revoked') return 'revoked';
  if (!licence.isLifetime && licence.expiresAtMs !== null && licence.expiresAtMs <= nowMs) {
    return 'expired';
  }
  return 'active';
}

export function getLicenceStatusLabelBn(status: EffectiveLicenceStatus): string {
  if (status === 'revoked') return 'বন্ধ করা';
  if (status === 'expired') return 'মেয়াদ শেষ';
  return 'সক্রিয়';
}

export function getLicenceEditionLabelBn(edition: LicenceEdition): string {
  return edition === 'single_user' ? 'Single-User Edition' : 'Provider Edition';
}

/**
 * Evaluates a phone licence activation attempt against all Prompt 04 rules.
 * Never silently moves a binding from one phone to another.
 */
export function evaluateLicenceActivation(params: {
  licence: LicenceEvaluationInput | null;
  domain: string;
  deviceFingerprint: string;
  nowMs?: number;
}):
  | {
      ok: true;
      alreadyBoundToSamePhone: boolean;
      normalizedDomain: string;
    }
  | {
      ok: false;
      errorCode: LicenceActivationErrorCode;
      messageBn: string;
    } {
  const { licence, domain, deviceFingerprint } = params;
  const nowMs = params.nowMs ?? Date.now();

  if (!licence) {
    return {
      ok: false,
      errorCode: 'invalid_key',
      messageBn: 'লাইসেন্স কী সঠিক নয়। অনুগ্রহ করে সঠিক কী যাচাই করে আবার চেষ্টা করুন।',
    };
  }

  if (licence.status === 'revoked') {
    return {
      ok: false,
      errorCode: 'revoked',
      messageBn: 'এই লাইসেন্সটি বন্ধ করা হয়েছে। সহায়তার জন্য বিক্রেতার সাথে যোগাযোগ করুন।',
    };
  }

  if (!licence.isLifetime && licence.expiresAtMs !== null && licence.expiresAtMs <= nowMs) {
    return {
      ok: false,
      errorCode: 'expired',
      messageBn: 'এই লাইসেন্সের মেয়াদ শেষ হয়ে গেছে। মেয়াদ নবায়ন করুন।',
    };
  }

  const expectedDomain = normalizeLicenceDomain(licence.boundDomain);
  const incomingDomain = normalizeLicenceDomain(domain);
  if (!incomingDomain || incomingDomain !== expectedDomain) {
    return {
      ok: false,
      errorCode: 'domain_mismatch',
      messageBn: 'এই লাইসেন্সটি ভিন্ন ডোমেইনের জন্য নির্ধারিত। সঠিক ডোমেইন ব্যবহার করুন।',
    };
  }

  const cleanFp = deviceFingerprint.trim();
  const alreadyMatches = licence.boundPhones.some((p) => p.fingerprint === cleanFp);
  if (alreadyMatches) {
    return {
      ok: true,
      alreadyBoundToSamePhone: true,
      normalizedDomain: expectedDomain,
    };
  }

  const allowed = Math.max(1, Math.floor(licence.allowedPhones || 1));
  if (licence.boundPhones.length >= allowed) {
    return {
      ok: false,
      errorCode: 'already_bound',
      messageBn:
        'এই লাইসেন্সটি ইতিমধ্যে নির্ধারিত ফোনে বাঁধা আছে। নতুন ফোনে ব্যবহার করতে অ্যাডমিনকে ফোন বাইন্ডিং রিসেট করতে বলুন।',
    };
  }

  return {
    ok: true,
    alreadyBoundToSamePhone: false,
    normalizedDomain: expectedDomain,
  };
}

/**
 * Evaluates whether a gateway phone is currently allowed to claim jobs with respect to licence binding.
 * CRITICAL SAFETY: Phones with NO licence bound (licenceId == null) are ALWAYS unaffected and allowed!
 */
export function evaluateDeviceLicenceForClaim(params: {
  licenceId: string | null | undefined;
  deviceFingerprint: string | null | undefined;
  licence: LicenceEvaluationInput | null;
  nowMs?: number;
}): {
  allowed: boolean;
  licencePayload?: {
    edition: LicenceEdition;
    expiryDate: string | null;
    status: EffectiveLicenceStatus;
    reasonBn?: string;
  };
  errorCode?: 'LICENCE_REVOKED' | 'LICENCE_EXPIRED' | 'LICENCE_UNBOUND';
  reasonBn?: string;
} {
  if (!params.licenceId) {
    // Owner's own unlicensed phone — completely unaffected
    return { allowed: true };
  }

  if (!params.licence) {
    return {
      allowed: false,
      errorCode: 'LICENCE_UNBOUND',
      reasonBn: 'এই ফোনের লাইসেন্স সংযোগ রিসেট বা বাতিল করা হয়েছে।',
    };
  }

  const nowMs = params.nowMs ?? Date.now();
  const effective = getEffectiveLicenceStatus(params.licence, nowMs);
  const resolvedEdition: LicenceEdition = params.licence.edition ?? 'single_user';
  const expiryDate =
    params.licence.isLifetime || params.licence.expiresAtMs === null
      ? null
      : new Date(params.licence.expiresAtMs).toISOString();

  // Check if fingerprint is still bound (handles Super Admin reset-binding immediately!)
  const fp = (params.deviceFingerprint ?? '').trim();
  if (fp && !params.licence.boundPhones.some((p) => p.fingerprint === fp)) {
    return {
      allowed: false,
      errorCode: 'LICENCE_UNBOUND',
      reasonBn: 'এই ফোনের লাইসেন্স বাইন্ডিং রিসেট করা হয়েছে। পুনরায় সক্রিয় করা প্রয়োজন।',
      licencePayload: {
        edition: resolvedEdition,
        expiryDate,
        status: 'revoked',
        reasonBn: 'ফোন বাইন্ডিং রিসেট করা হয়েছে।',
      },
    };
  }

  if (effective === 'revoked') {
    return {
      allowed: false,
      errorCode: 'LICENCE_REVOKED',
      reasonBn: 'সংযুক্ত লাইসেন্সটি বন্ধ করা হয়েছে। নতুন SMS কাজ দেওয়া বন্ধ আছে।',
      licencePayload: {
        edition: resolvedEdition,
        expiryDate,
        status: 'revoked',
        reasonBn: 'লাইসেন্স বন্ধ করা হয়েছে।',
      },
    };
  }

  if (effective === 'expired') {
    return {
      allowed: false,
      errorCode: 'LICENCE_EXPIRED',
      reasonBn: 'সংযুক্ত লাইসেন্সের মেয়াদ শেষ হয়েছে। নতুন SMS কাজ দেওয়া বন্ধ আছে।',
      licencePayload: {
        edition: resolvedEdition,
        expiryDate,
        status: 'expired',
        reasonBn: 'লাইসেন্সের মেয়াদ শেষ হয়েছে।',
      },
    };
  }

  return {
    allowed: true,
    licencePayload: {
      edition: resolvedEdition,
      expiryDate,
      status: 'active',
    },
  };
}

// =============================================================================
// Phone Remote Control Command Lifecycle
// =============================================================================

export type RemoteCommandType = 'pause' | 'resume' | 'sync_now' | 'test_sms';
export type RemoteCommandStatus = 'pending' | 'sent' | 'completed' | 'timed_out';

export const REMOTE_COMMAND_TIMEOUT_MS = 10 * 60 * 1000; // 10 minutes

export function getRemoteCommandTypeLabelBn(type: RemoteCommandType): string {
  switch (type) {
    case 'pause':
      return 'বন্ধ করুন (Pause)';
    case 'resume':
      return 'চালু করুন (Resume)';
    case 'sync_now':
      return 'এখনই সিঙ্ক করুন';
    case 'test_sms':
      return 'টেস্ট SMS পাঠান';
  }
}

export function getRemoteCommandStatusLabelBn(status: RemoteCommandStatus): string {
  switch (status) {
    case 'pending':
      return 'অপেক্ষমাণ';
    case 'sent':
      return 'পাঠানো হয়েছে';
    case 'completed':
      return 'সম্পন্ন';
    case 'timed_out':
      return 'সাড়া পাওয়া যায়নি';
  }
}

/**
 * Masks a phone number for remote command lists/logs so full recipient numbers are never exposed.
 */
export function maskPhoneNumberForLog(phone: string): string {
  const digits = phone.replace(/\D/g, '');
  if (digits.length < 7) return '••••••';
  return `${digits.slice(0, 3)}••••${digits.slice(-3)}`;
}

/**
 * Computes effective remote command status considering the 10-minute unacknowledged timeout.
 */
export function getEffectiveRemoteCommandStatus(params: {
  status: RemoteCommandStatus;
  createdAtMs: number | null;
  sentAtMs: number | null;
  nowMs?: number;
}): RemoteCommandStatus {
  if (params.status === 'completed' || params.status === 'timed_out') {
    return params.status;
  }
  const nowMs = params.nowMs ?? Date.now();
  const refMs = params.sentAtMs ?? params.createdAtMs;
  if (refMs !== null && nowMs - refMs >= REMOTE_COMMAND_TIMEOUT_MS) {
    return 'timed_out';
  }
  return params.status;
}

// =============================================================================
// Single-User Edition Mode Sending & Access Rules
// =============================================================================

export function evaluateSingleUserSendGate(params: {
  editionMode: EditionMode;
  isOwnerOrAdmin: boolean;
  hardStopOnEmptyStock: boolean;
  activePhoneReportedSimsCount: number;
  activePhoneBundleRemaining: number;
  simStockRemaining: number;
  hasManualSimStock: boolean;
}): { allowed: boolean; skipWalletDeduction: boolean; errorCode?: string; reasonBn?: string } {
  if (params.editionMode !== 'single_user') {
    return { allowed: true, skipWalletDeduction: false };
  }

  if (!params.isOwnerOrAdmin) {
    return {
      allowed: false,
      skipWalletDeduction: false,
      errorCode: 'SINGLE_USER_MODE_ACTIVE',
      reasonBn: 'এই সিস্টেমটি বর্তমানে Single-User মোডে চালু আছে। শুধুমাত্র মালিকের অ্যাকাউন্ট থেকে SMS পাঠানো যাবে।',
    };
  }

  // In Single-User mode, wallet balance NEVER blocks the owner; ONLY SIM bundle stock + hard-stop applies
  if (params.hardStopOnEmptyStock) {
    if (params.activePhoneReportedSimsCount > 0 && params.activePhoneBundleRemaining <= 0) {
      return {
        allowed: false,
        skipWalletDeduction: true,
        errorCode: 'SIM_BUNDLE_EMPTY_HARD_STOP',
        reasonBn: 'গেটওয়ে ফোনের SIM বান্ডেল শেষ (0 SMS) এবং হার্ড-স্টপ চালু থাকায় SMS পাঠানো বন্ধ আছে।',
      };
    }
    if (
      params.activePhoneReportedSimsCount === 0 &&
      params.hasManualSimStock &&
      params.simStockRemaining <= 0
    ) {
      return {
        allowed: false,
        skipWalletDeduction: true,
        errorCode: 'SIM_BUNDLE_EMPTY_HARD_STOP',
        reasonBn: 'SIM বান্ডেল স্টক শেষ (0 SMS) এবং হার্ড-স্টপ চালু থাকায় SMS পাঠানো বন্ধ আছে।',
      };
    }
  }

  return { allowed: true, skipWalletDeduction: true };
}
