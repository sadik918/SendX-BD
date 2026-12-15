// =============================================================================
// Pure Security, TOTP, Rate Limit, Backup/Restore, Status & Launch Checklist
// Rules for Prompt 11 (Zero-External-Dep, Node + Browser Safe)
// =============================================================================

import type {
  BackupReminderInterval,
  LaunchChecklistItem,
  LaunchChecklistResult,
  MaintenanceSettings,
  PublicStatusPayload,
  RateLimitConfig,
  SecuritySettings,
} from '../types/models';
import { isPayVerifyDomainHost, isWorkersDevHostname } from './environmentRules';

export const BACKUP_SCHEMA_VERSION = 'sendx-backup-v1';

export const DEFAULT_RATE_LIMITS: RateLimitConfig = {
  authPerMinPerIp: 15,
  rechargePerMinPerIp: 25,
  sendApiPerMinPerKey: 60,
  sandboxApiPerMinPerKey: 20,
  sendApiPerMinPerIp: 120,
  gatewayPerMinPerDevice: 90,
  licencePerMinPerIp: 20,
  supportTicketPerHourPerUser: 10,
};

export const DEFAULT_SECURITY_SETTINGS: SecuritySettings = {
  maxFailedAttempts: 5,
  lockoutMinutes: 15,
  merchantIdleTimeoutHours: 168, // 7 days
  adminIdleTimeoutHours: 24, // 24 hours
  rateLimits: { ...DEFAULT_RATE_LIMITS },
  captchaEnabled: false,
  captchaSiteKey: '',
  captchaSecretConfigured: false,
  captchaSecretMasked: '',
  backupReminderInterval: 'weekly',
  canonicalUrl: '',
  canonicalUrlLocked: false,
  checklistHiddenWhenComplete: false,
  updatedAt: null,
};

export const DEFAULT_MAINTENANCE_SETTINGS: MaintenanceSettings = {
  enabled: false,
  messageBn: 'সিস্টেম রক্ষণাবেক্ষণের কাজ চলছে। কিছুক্ষণ পর আবার চেষ্টা করুন।',
  messageEn: 'Scheduled system maintenance is in progress. Please try again shortly.',
  estimatedEndIso: null,
  plannedBannerActive: false,
  plannedBannerBn: '',
  plannedBannerEn: '',
  statusPagePublished: true,
  updatedAt: null,
};

// =============================================================================
// 1. Progressive Login Delay & Lockout Evaluation
// =============================================================================

export interface LoginGuardState {
  failedCount: number;
  lockedUntilMs: number | null;
  lastFailedAtMs: number | null;
}

export function computeProgressiveDelayMs(failedCount: number): number {
  if (failedCount <= 1) return 0;
  if (failedCount === 2) return 1000;
  if (failedCount === 3) return 2000;
  if (failedCount === 4) return 4000;
  return 5000;
}

export function sanitizeSecuritySettings(
  input: Partial<SecuritySettings> | null | undefined
): SecuritySettings {
  const clamp = (val: unknown, fallback: number, min: number, max: number): number => {
    const n = Number(val);
    if (!Number.isFinite(n)) return fallback;
    return Math.min(max, Math.max(min, Math.round(n)));
  };

  const rl = (input?.rateLimits ?? {}) as Partial<RateLimitConfig>;
  const rawInterval = input?.backupReminderInterval;
  const backupReminderInterval: BackupReminderInterval =
    rawInterval === 'monthly' || rawInterval === 'off' ? rawInterval : 'weekly';

  return {
    maxFailedAttempts: clamp(input?.maxFailedAttempts, DEFAULT_SECURITY_SETTINGS.maxFailedAttempts, 3, 20),
    lockoutMinutes: clamp(input?.lockoutMinutes, DEFAULT_SECURITY_SETTINGS.lockoutMinutes, 5, 120),
    merchantIdleTimeoutHours: clamp(
      input?.merchantIdleTimeoutHours,
      DEFAULT_SECURITY_SETTINGS.merchantIdleTimeoutHours,
      1,
      720
    ),
    adminIdleTimeoutHours: clamp(
      input?.adminIdleTimeoutHours,
      DEFAULT_SECURITY_SETTINGS.adminIdleTimeoutHours,
      1,
      168
    ),
    rateLimits: {
      authPerMinPerIp: clamp(rl.authPerMinPerIp, DEFAULT_RATE_LIMITS.authPerMinPerIp, 3, 200),
      rechargePerMinPerIp: clamp(rl.rechargePerMinPerIp, DEFAULT_RATE_LIMITS.rechargePerMinPerIp, 5, 300),
      sendApiPerMinPerKey: clamp(rl.sendApiPerMinPerKey, DEFAULT_RATE_LIMITS.sendApiPerMinPerKey, 10, 600),
      sandboxApiPerMinPerKey: clamp(
        rl.sandboxApiPerMinPerKey,
        DEFAULT_RATE_LIMITS.sandboxApiPerMinPerKey ?? 20,
        5,
        200
      ),
      sendApiPerMinPerIp: clamp(rl.sendApiPerMinPerIp, DEFAULT_RATE_LIMITS.sendApiPerMinPerIp, 10, 1200),
      gatewayPerMinPerDevice: clamp(
        rl.gatewayPerMinPerDevice,
        DEFAULT_RATE_LIMITS.gatewayPerMinPerDevice,
        15,
        600
      ),
      licencePerMinPerIp: clamp(rl.licencePerMinPerIp, DEFAULT_RATE_LIMITS.licencePerMinPerIp, 5, 200),
      supportTicketPerHourPerUser: clamp(
        rl.supportTicketPerHourPerUser,
        DEFAULT_RATE_LIMITS.supportTicketPerHourPerUser,
        1,
        100
      ),
    },
    captchaEnabled: Boolean(input?.captchaEnabled),
    captchaSiteKey: typeof input?.captchaSiteKey === 'string' ? input.captchaSiteKey.trim().slice(0, 200) : '',
    captchaSecretConfigured: Boolean(input?.captchaSecretConfigured),
    captchaSecretMasked:
      typeof input?.captchaSecretMasked === 'string' ? input.captchaSecretMasked.trim().slice(0, 40) : '',
    backupReminderInterval,
    canonicalUrl: normalizeCanonicalUrl(input?.canonicalUrl ?? ''),
    canonicalUrlLocked: Boolean(input?.canonicalUrlLocked && normalizeCanonicalUrl(input?.canonicalUrl ?? '')),
    checklistHiddenWhenComplete: Boolean(input?.checklistHiddenWhenComplete),
    updatedAt: input?.updatedAt ?? null,
  };
}

export function evaluateLoginLockout(params: {
  emailGuard: LoginGuardState | null;
  ipGuard: LoginGuardState | null;
  nowMs: number;
}): {
  allowed: boolean;
  lockedUntilMs: number | null;
  retryAfterSec: number;
  delayMs: number;
  messageBn: string | null;
  messageEn: string | null;
} {
  const { emailGuard, ipGuard, nowMs } = params;
  const emailLockedUntil =
    emailGuard?.lockedUntilMs && emailGuard.lockedUntilMs > nowMs ? emailGuard.lockedUntilMs : null;
  const ipLockedUntil =
    ipGuard?.lockedUntilMs && ipGuard.lockedUntilMs > nowMs ? ipGuard.lockedUntilMs : null;

  const lockedUntilMs =
    emailLockedUntil && ipLockedUntil
      ? Math.max(emailLockedUntil, ipLockedUntil)
      : emailLockedUntil ?? ipLockedUntil;

  if (lockedUntilMs) {
    const retryAfterSec = Math.max(1, Math.ceil((lockedUntilMs - nowMs) / 1000));
    const retryMin = Math.max(1, Math.ceil(retryAfterSec / 60));
    return {
      allowed: false,
      lockedUntilMs,
      retryAfterSec,
      delayMs: 0,
      // Calm message that NEVER reveals whether the email exists
      messageBn: `একাধিকবার ব্যর্থ লগইন চেষ্টার কারণে সাময়িকভাবে বিরতি দেওয়া হয়েছে। অনুগ্রহ করে ${retryMin} মিনিট পর আবার চেষ্টা করুন।`,
      messageEn: `Too many failed sign-in attempts. Please wait ${retryMin} minute(s) and try again.`,
    };
  }

  const maxFailures = Math.max(emailGuard?.failedCount ?? 0, ipGuard?.failedCount ?? 0);
  return {
    allowed: true,
    lockedUntilMs: null,
    retryAfterSec: 0,
    delayMs: computeProgressiveDelayMs(maxFailures),
    messageBn: null,
    messageEn: null,
  };
}

export function recordLoginFailureState(params: {
  prev: LoginGuardState | null;
  nowMs: number;
  maxFailedAttempts: number;
  lockoutMinutes: number;
}): {
  next: LoginGuardState;
  justLocked: boolean;
} {
  const { prev, nowMs, maxFailedAttempts, lockoutMinutes } = params;
  const windowMs = Math.max(lockoutMinutes, 15) * 60_000;
  // Reset counter cleanly if previous lockout expired or window elapsed
  const stale =
    !prev ||
    (prev.lockedUntilMs !== null && prev.lockedUntilMs <= nowMs) ||
    (prev.lastFailedAtMs !== null && nowMs - prev.lastFailedAtMs > windowMs);

  const failedCount = stale ? 1 : prev.failedCount + 1;
  const shouldLock = failedCount >= maxFailedAttempts;
  const lockedUntilMs = shouldLock ? nowMs + lockoutMinutes * 60_000 : null;

  return {
    next: {
      failedCount,
      lockedUntilMs,
      lastFailedAtMs: nowMs,
    },
    justLocked: shouldLock && !(prev?.lockedUntilMs && prev.lockedUntilMs > nowMs),
  };
}

// =============================================================================
// 2. Sessions, IP Masking & Idle Timeout
// =============================================================================

export function maskIpAddress(rawIp: string | null | undefined): string {
  const ip = (rawIp ?? '').trim().replace(/^::ffff:/i, '');
  if (!ip) return 'অজানা';
  if (ip === '::1' || ip === '127.0.0.1') return '127.0.x.x';
  const v4 = ip.split('.');
  if (v4.length === 4 && v4.every((part) => /^\d{1,3}$/.test(part))) {
    return `${v4[0]}.${v4[1]}.x.x`;
  }
  const v6 = ip.split(':').filter(Boolean);
  if (v6.length >= 2) {
    return `${v6[0]}:${v6[1]}:xxxx:xxxx`;
  }
  return 'মাস্কড';
}

export function parseDeviceBrowserSummary(userAgent: string | null | undefined): string {
  const ua = (userAgent ?? '').trim();
  if (!ua) return 'ওয়েব ব্রাউজার';
  const browser = /Edg\//i.test(ua)
    ? 'Edge'
    : /OPR\/|Opera/i.test(ua)
      ? 'Opera'
      : /Chrome\//i.test(ua) && !/Chromium/i.test(ua)
        ? 'Chrome'
        : /Firefox\//i.test(ua)
          ? 'Firefox'
          : /Safari\//i.test(ua) && !/Chrome/i.test(ua)
            ? 'Safari'
            : 'Browser';
  const os = /Android/i.test(ua)
    ? 'Android'
    : /iPhone|iPad|iPod/i.test(ua)
      ? 'iOS'
      : /Windows/i.test(ua)
        ? 'Windows'
        : /Mac OS X/i.test(ua)
          ? 'macOS'
          : /Linux/i.test(ua)
            ? 'Linux'
            : 'Device';
  return `${browser} · ${os}`;
}

export function isSessionIdleExpired(
  lastActiveAtMs: number | null | undefined,
  idleTimeoutHours: number,
  nowMs: number
): boolean {
  if (!lastActiveAtMs || !Number.isFinite(lastActiveAtMs)) return false;
  const maxIdleMs = Math.max(1, idleTimeoutHours) * 60 * 60 * 1000;
  return nowMs - lastActiveAtMs > maxIdleMs;
}

// =============================================================================
// 3. RFC 6238 Base32 Helpers & Pure TOTP Math (Crypto passed in for browser/Node)
// =============================================================================

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function encodeBase32(bytes: Uint8Array): string {
  let bits = 0;
  let value = 0;
  let output = '';
  for (let i = 0; i < bytes.length; i += 1) {
    value = (value << 8) | bytes[i];
    bits += 8;
    while (bits >= 5) {
      output += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) {
    output += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  }
  return output;
}

export function decodeBase32(input: string): Uint8Array {
  const clean = input.toUpperCase().replace(/[^A-Z2-7]/g, '');
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (let i = 0; i < clean.length; i += 1) {
    const idx = BASE32_ALPHABET.indexOf(clean[i]);
    if (idx === -1) continue;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return new Uint8Array(out);
}

export function buildOtpAuthUri(params: {
  issuer: string;
  accountEmail: string;
  secretBase32: string;
}): string {
  const issuer = params.issuer.trim().slice(0, 48) || 'SendX BD';
  const account = params.accountEmail.trim().toLowerCase();
  const label = encodeURIComponent(`${issuer}:${account}`);
  return `otpauth://totp/${label}?secret=${encodeURIComponent(params.secretBase32)}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=6&period=30`;
}

export function computeHotpFromHmacDigest(hmacDigest: Uint8Array, digits: number = 6): string {
  const offset = hmacDigest[hmacDigest.length - 1] & 0x0f;
  const code =
    ((hmacDigest[offset] & 0x7f) << 24) |
    ((hmacDigest[offset + 1] & 0xff) << 16) |
    ((hmacDigest[offset + 2] & 0xff) << 8) |
    (hmacDigest[offset + 3] & 0xff);
  const mod = 10 ** digits;
  return String(code % mod).padStart(digits, '0');
}

export function counterToEightByteBuffer(counter: number): Uint8Array {
  const buf = new Uint8Array(8);
  let val = Math.floor(counter);
  for (let i = 7; i >= 0; i -= 1) {
    buf[i] = val & 0xff;
    val = Math.floor(val / 256);
  }
  return buf;
}

export function verifyTotpWithHmac(params: {
  secretBase32: string;
  code: string;
  nowMs: number;
  hmacSha1: (key: Uint8Array, message: Uint8Array) => Uint8Array;
  windowSteps?: number;
}): boolean {
  const cleanCode = params.code.replace(/\s|-/g, '');
  if (!/^\d{6}$/.test(cleanCode)) return false;
  const key = decodeBase32(params.secretBase32);
  if (key.length < 10) return false;
  const step = Math.floor(params.nowMs / 30_000);
  const windowSteps = params.windowSteps ?? 1;

  for (let delta = -windowSteps; delta <= windowSteps; delta += 1) {
    const counterBuf = counterToEightByteBuffer(step + delta);
    const digest = params.hmacSha1(key, counterBuf);
    const expected = computeHotpFromHmacDigest(digest, 6);
    if (expected === cleanCode) {
      return true;
    }
  }
  return false;
}

export function normalizeRecoveryCodeInput(code: string): string {
  return code.toUpperCase().replace(/[^A-Z0-9]/g, '');
}

// =============================================================================
// 4. Bot Guard (Free & Privacy-Light: Honeypot + Timing)
// =============================================================================

export function evaluateBotGuard(params: {
  honeypotValue?: string | null;
  formLoadedAtMs?: number | null;
  nowMs: number;
  minFillMs?: number;
}): { ok: boolean; reason?: 'honeypot' | 'too_fast'; messageBn?: string; messageEn?: string } {
  const hp = typeof params.honeypotValue === 'string' ? params.honeypotValue.trim() : '';
  if (hp.length > 0) {
    return {
      ok: false,
      reason: 'honeypot',
      messageBn: 'অনুরোধটি যাচাই করা যায়নি। অনুগ্রহ করে আবার চেষ্টা করুন।',
      messageEn: 'Request could not be verified. Please try again.',
    };
  }
  const minFillMs = params.minFillMs ?? 1200;
  if (
    typeof params.formLoadedAtMs === 'number' &&
    Number.isFinite(params.formLoadedAtMs) &&
    params.formLoadedAtMs > 0
  ) {
    const elapsed = params.nowMs - params.formLoadedAtMs;
    if (elapsed >= 0 && elapsed < minFillMs) {
      return {
        ok: false,
        reason: 'too_fast',
        messageBn: 'অনুগ্রহ করে এক মুহূর্ত অপেক্ষা করে আবার জমা দিন।',
        messageEn: 'Please wait a moment before submitting.',
      };
    }
  }
  return { ok: true };
}

// =============================================================================
// 5. Security Headers & Dynamic CSP
// =============================================================================

export function buildSecurityHeadersMap(params: {
  pathname: string;
  isHttps: boolean;
  isProduction: boolean;
  allowedRechargeFrameOrigins: readonly string[];
}): Record<string, string> {
  const { pathname, isHttps, isProduction, allowedRechargeFrameOrigins } = params;
  const isRechargeEmbed = pathname.startsWith('/recharge/');

  const safeOrigins = Array.from(
    new Set(
      allowedRechargeFrameOrigins
        .map((d) => d.trim().toLowerCase())
        .filter((d) => /^[a-z0-9.-]+\.[a-z]{2,}$/.test(d))
        .map((d) => `https://${d}`)
    )
  ).slice(0, 50);

  const previewAncestors = isProduction
    ? []
    : ['https://aistudio.google.com', 'https://*.usercontent.goog', 'https://*.google.com'];

  const frameAncestors = isRechargeEmbed
    ? ["'self'", ...safeOrigins, ...previewAncestors].join(' ')
    : ["'self'", ...previewAncestors].join(' ');

  const csp = [
    "default-src 'self'",
    "script-src 'self' 'unsafe-inline' 'unsafe-eval' https://apis.google.com https://www.gstatic.com https://challenges.cloudflare.com https://www.google.com",
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "font-src 'self' data: https://fonts.gstatic.com",
    "img-src 'self' data: blob: https:",
    "connect-src 'self' https://*.googleapis.com https://*.firebaseio.com https://*.firebaseapp.com https://identitytoolkit.googleapis.com https://securetoken.googleapis.com https://challenges.cloudflare.com https://www.google.com wss://*.firebaseio.com",
    "frame-src 'self' https://*.firebaseapp.com https://accounts.google.com https://challenges.cloudflare.com https://www.google.com",
    "manifest-src 'self'",
    "worker-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    `frame-ancestors ${frameAncestors}`,
  ].join('; ');

  const headers: Record<string, string> = {
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
    'Content-Security-Policy': csp,
  };

  if (isHttps) {
    headers['Strict-Transport-Security'] = 'max-age=31536000; includeSubDomains';
  }

  // Only set X-Frame-Options when NOT a custom recharge embed and in production
  if (!isRechargeEmbed && isProduction) {
    headers['X-Frame-Options'] = 'SAMEORIGIN';
  }

  return headers;
}

// =============================================================================
// 6. Backup Secret Stripping, Validation & Restore Preview
// =============================================================================

export const BACKUP_COLLECTIONS = [
  'plans',
  'users',
  'ledger',
  'websites',
  'contacts',
  'contactGroups',
  'templates',
  'campaigns',
  'simStock',
  'gatewayDevices',
  'licences',
  'coupons',
  'referrals',
  'adminStaff',
  'adminAudits',
  'settings',
] as const;

export type BackupCollectionName = (typeof BACKUP_COLLECTIONS)[number];

export const PLAIN_SECRET_FIELD_DENYLIST = new Set<string>([
  'apiKey',
  'rawApiKey',
  'deviceKey',
  'rawDeviceKey',
  'webhookSecret',
  'payverifyApiKey',
  'payverifySecretKey',
  'payverifyWebhookSecret',
  'totpSecret',
  'pendingTotpSecret',
  'recoveryCodeHashes',
  'captchaSecretKey',
  'password',
  'passwordHash',
  'rawKey',
  'tokenHash',
]);

export const BACKUP_SECRETS_REENTRY_NOTICE_BN = [
  'PayVerify API Key, Secret Key ও Webhook Secret (পেমেন্ট সেটিংস পেজে পুনরায় দিন)',
  'গ্রাহকের API Key ও Delivery Webhook Secret (গ্রাহকরা নতুন কী তৈরি করবেন)',
  'গেটওয়ে ফোনের Device Key (রিস্টোরের পর ফোন নতুন করে পেয়ার করুন)',
  'CAPTCHA Secret Key (যদি চালু থাকে, নিরাপত্তা সেটিংসে পুনরায় দিন)',
  'অ্যাকাউন্টের পাসওয়ার্ড ও 2FA সিক্রেট (কখনও ব্যাকআপে সংরক্ষণ করা হয় না)',
];

export const BACKUP_SECRETS_REENTRY_NOTICE_EN = [
  'PayVerify API Key, Secret Key & Webhook Secret (re-enter in Payment Settings)',
  'Customer API Keys & Delivery Webhook Secrets (merchants regenerate keys)',
  'Gateway Phone Device Keys (re-pair gateway phones after restore)',
  'CAPTCHA Secret Key (re-enter in Security Settings if enabled)',
  'Account passwords & 2FA secrets (never exported in backups)',
];

export function stripSecretsFromBackupDoc(
  collectionName: string,
  rawDoc: Record<string, unknown>
): Record<string, unknown> {
  const clean: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(rawDoc)) {
    if (PLAIN_SECRET_FIELD_DENYLIST.has(k)) continue;
    // Strip keyHash from gatewayDevices/apiKeys, but KEEP hashed keyHash in licences per spec
    if (k === 'keyHash' && collectionName !== 'licences') continue;
    if (k === 'secretHash') continue;
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      const obj = v as Record<string, unknown>;
      // Preserve serialized timestamp objects cleanly
      if (typeof obj._tsMs === 'number') {
        clean[k] = { _tsMs: obj._tsMs };
      } else {
        clean[k] = stripSecretsFromBackupDoc(collectionName, obj);
      }
    } else {
      clean[k] = v;
    }
  }
  return clean;
}

export interface BackupDocumentItem {
  id: string;
  data: Record<string, unknown>;
}

export interface BackupFilePayload {
  schemaVersion: string;
  exportedAtIso: string;
  brandName: string;
  secretsReentryNoticeBn: string[];
  secretsReentryNoticeEn: string[];
  collections: Partial<Record<BackupCollectionName, BackupDocumentItem[]>>;
}

export function validateBackupPayload(raw: unknown):
  | { ok: true; payload: BackupFilePayload }
  | { ok: false; messageBn: string; messageEn: string } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {
      ok: false,
      messageBn: 'ব্যাকআপ ফাইলটি সঠিক JSON ফরম্যাটে নেই। কোনো ডেটা পরিবর্তন করা হয়নি।',
      messageEn: 'Backup file is not a valid JSON object. No data was modified.',
    };
  }
  const obj = raw as Record<string, unknown>;
  if (obj.schemaVersion !== BACKUP_SCHEMA_VERSION) {
    return {
      ok: false,
      messageBn: `অসমর্থিত ব্যাকআপ সংস্করণ (${String(obj.schemaVersion ?? 'অজানা')})। শুধুমাত্র ${BACKUP_SCHEMA_VERSION} ফাইল গ্রহণযোগ্য।`,
      messageEn: `Unsupported backup schema version (${String(obj.schemaVersion ?? 'unknown')}). Expected ${BACKUP_SCHEMA_VERSION}.`,
    };
  }
  if (!obj.collections || typeof obj.collections !== 'object' || Array.isArray(obj.collections)) {
    return {
      ok: false,
      messageBn: 'ব্যাকআপ ফাইলে কোনো কালেকশন ডেটা পাওয়া যায়নি।',
      messageEn: 'Backup file is missing collections data.',
    };
  }

  const rawCols = obj.collections as Record<string, unknown>;
  const collections: Partial<Record<BackupCollectionName, BackupDocumentItem[]>> = {};
  let totalDocs = 0;

  for (const colName of BACKUP_COLLECTIONS) {
    if (!(colName in rawCols)) continue;
    const arr = rawCols[colName];
    if (!Array.isArray(arr)) {
      return {
        ok: false,
        messageBn: `"${colName}" কালেকশনের ডেটা ত্রুটিপূর্ণ। কোনো কিছু রিস্টোর করা হয়নি।`,
        messageEn: `Collection "${colName}" is malformed. Nothing was restored.`,
      };
    }
    const items: BackupDocumentItem[] = [];
    for (const entry of arr) {
      if (
        !entry ||
        typeof entry !== 'object' ||
        typeof (entry as { id?: unknown }).id !== 'string' ||
        !(entry as { id: string }).id.trim() ||
        typeof (entry as { data?: unknown }).data !== 'object' ||
        !(entry as { data?: unknown }).data ||
        Array.isArray((entry as { data?: unknown }).data)
      ) {
        return {
          ok: false,
          messageBn: `"${colName}" কালেকশনে অবৈধ ডকুমেন্ট পাওয়া গেছে। কোনো কিছু রিস্টোর করা হয়নি।`,
          messageEn: `Invalid document entry inside "${colName}". Nothing was restored.`,
        };
      }
      const id = (entry as { id: string }).id.trim();
      const safeData = stripSecretsFromBackupDoc(
        colName,
        (entry as { data: Record<string, unknown> }).data
      );
      items.push({ id, data: safeData });
      totalDocs += 1;
    }
    collections[colName] = items;
  }

  if (totalDocs === 0) {
    return {
      ok: false,
      messageBn: 'ব্যাকআপ ফাইলটি খালি — রিস্টোর করার মতো কোনো রেকর্ড নেই।',
      messageEn: 'Backup file contains zero restorable records.',
    };
  }

  return {
    ok: true,
    payload: {
      schemaVersion: BACKUP_SCHEMA_VERSION,
      exportedAtIso: typeof obj.exportedAtIso === 'string' ? obj.exportedAtIso : '',
      brandName: typeof obj.brandName === 'string' ? obj.brandName : 'SendX BD',
      secretsReentryNoticeBn: Array.isArray(obj.secretsReentryNoticeBn)
        ? obj.secretsReentryNoticeBn.map(String)
        : BACKUP_SECRETS_REENTRY_NOTICE_BN,
      secretsReentryNoticeEn: Array.isArray(obj.secretsReentryNoticeEn)
        ? obj.secretsReentryNoticeEn.map(String)
        : BACKUP_SECRETS_REENTRY_NOTICE_EN,
      collections,
    },
  };
}

export interface RestoreCollectionPreview {
  collection: BackupCollectionName;
  incomingCount: number;
  existingCount: number;
  conflictCount: number;
  newCount: number;
  conflictSampleIds: string[];
}

export function computeRestorePreview(
  payload: BackupFilePayload,
  existingIdsByCollection: Partial<Record<BackupCollectionName, Set<string>>>
): RestoreCollectionPreview[] {
  const result: RestoreCollectionPreview[] = [];
  for (const colName of BACKUP_COLLECTIONS) {
    const incoming = payload.collections[colName];
    if (!incoming) continue;
    const existingSet = existingIdsByCollection[colName] ?? new Set<string>();
    const conflicts: string[] = [];
    let newCount = 0;
    for (const item of incoming) {
      if (existingSet.has(item.id)) {
        conflicts.push(item.id);
      } else {
        newCount += 1;
      }
    }
    result.push({
      collection: colName,
      incomingCount: incoming.length,
      existingCount: existingSet.size,
      conflictCount: conflicts.length,
      newCount,
      conflictSampleIds: conflicts.slice(0, 5),
    });
  }
  return result;
}

export function isBackupOverdue(
  lastBackupAtMs: number | null | undefined,
  interval: BackupReminderInterval,
  nowMs: number
): boolean {
  if (interval === 'off') return false;
  if (!lastBackupAtMs || !Number.isFinite(lastBackupAtMs)) return true;
  const maxAgeDays = interval === 'monthly' ? 30 : 7;
  return nowMs - lastBackupAtMs > maxAgeDays * 24 * 60 * 60 * 1000;
}

// =============================================================================
// 7. Public Status Queue Banding & Staleness
// =============================================================================

export type QueueWaitingBand = '0' | '1–50' | '50+';

export function getQueueWaitingBand(waitingCount: number): QueueWaitingBand {
  if (!Number.isFinite(waitingCount) || waitingCount <= 0) return '0';
  if (waitingCount <= 50) return '1–50';
  return '50+';
}

export function isStatusDataStale(
  checkedAtMs: number | null | undefined,
  nowMs: number,
  thresholdMs: number = 5 * 60 * 1000
): boolean {
  if (!checkedAtMs || !Number.isFinite(checkedAtMs)) return true;
  return nowMs - checkedAtMs > thresholdMs;
}

// =============================================================================
// 8. Canonical Custom Domain Normalization & Resolution
// =============================================================================

export interface CanonicalUrlValidationResult {
  valid: boolean;
  normalized: string;
  isWorkerOrGatewayUrl: boolean;
  reasonBn: string | null;
}

export function validateCanonicalShopUrl(
  raw: string | null | undefined,
  payVerifyBaseUrl?: string | null
): CanonicalUrlValidationResult {
  const trimmed = (raw ?? '').trim();
  if (!trimmed) {
    return {
      valid: true,
      normalized: '',
      isWorkerOrGatewayUrl: false,
      reasonBn: null,
    };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return {
      valid: false,
      normalized: '',
      isWorkerOrGatewayUrl: false,
      reasonBn: 'কাস্টম ডোমেইন অবশ্যই বৈধ https:// শপ URL হতে হবে (যেমন https://sendxbd.web.app)।',
    };
  }

  if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && parsed.hostname === 'localhost')) {
    return {
      valid: false,
      normalized: '',
      isWorkerOrGatewayUrl: false,
      reasonBn: 'কাস্টম ডোমেইন অবশ্যই বৈধ https:// শপ URL হতে হবে।',
    };
  }

  if (isWorkersDevHostname(parsed.hostname)) {
    return {
      valid: false,
      normalized: '',
      isWorkerOrGatewayUrl: true,
      reasonBn:
        'Cloudflare Worker (workers.dev) ঠিকানা শপের কাস্টম ডোমেইন হিসেবে ব্যবহার করা যাবে না — এটি ব্যাকএন্ড API ডোমেইন। শপের ফ্রন্টএন্ড ডোমেইন দিন।',
    };
  }

  if (isPayVerifyDomainHost(parsed.hostname, payVerifyBaseUrl)) {
    return {
      valid: false,
      normalized: '',
      isWorkerOrGatewayUrl: true,
      reasonBn:
        'PayVerify পেমেন্ট গেটওয়ে ডোমেইন শপের কাস্টম ডোমেইন হিসেবে ব্যবহার করা যাবে না। শপের নিজস্ব ফ্রন্টএন্ড ডোমেইন দিন।',
    };
  }

  return {
    valid: true,
    normalized: `${parsed.protocol}//${parsed.host}`.replace(/\/+$/, ''),
    isWorkerOrGatewayUrl: false,
    reasonBn: null,
  };
}

export function normalizeCanonicalUrl(
  raw: string,
  payVerifyBaseUrl?: string | null
): string {
  const check = validateCanonicalShopUrl(raw, payVerifyBaseUrl);
  return check.valid ? check.normalized : '';
}

export function resolveEffectiveBaseUrl(canonicalUrl: string | null | undefined, fallbackOrigin: string): string {
  const norm = normalizeCanonicalUrl(canonicalUrl ?? '');
  if (norm) return norm;
  return (fallbackOrigin || '').trim().replace(/\/+$/, '');
}

export function isCustomDomainHostConnected(canonicalUrl: string, requestHost: string): boolean {
  const norm = normalizeCanonicalUrl(canonicalUrl);
  if (!norm) return false;
  try {
    const canonicalHost = new URL(norm).host.toLowerCase();
    const reqHost = (requestHost || '').trim().toLowerCase();
    if (!reqHost) return false;
    // Reject default hosting / localhost hosts as "custom domain"
    if (
      canonicalHost.startsWith('localhost') ||
      canonicalHost.startsWith('127.0.0.1') ||
      canonicalHost.endsWith('.run.app')
    ) {
      return false;
    }
    return canonicalHost === reqHost;
  } catch {
    return false;
  }
}

// =============================================================================
// 9. Real-State Launch Checklist Evaluator (Zero Manual Ticks)
// =============================================================================

export interface LaunchChecklistSignals {
  brandingConfigured: boolean;
  hasPricedActivePlan: boolean;
  payverifyConfiguredAndVerified: boolean;
  gatewayPairedAndOnline: boolean;
  simStockEntered: boolean;
  testSmsDelivered: boolean;
  separateAdminVerified: boolean;
  backupTaken: boolean;
  statusPagePublished: boolean;
  legalAndFaqFilled: boolean;
  customDomainConnected: boolean;
  owner2faEnabled: boolean;
}

export function evaluateLaunchChecklist(signals: LaunchChecklistSignals): LaunchChecklistResult {
  const items: LaunchChecklistItem[] = [
    {
      id: 'branding_set',
      labelBn: 'ব্র্যান্ডিং ও সাপোর্ট তথ্য সেট করা হয়েছে',
      labelEn: 'Branding & support contact configured',
      done: Boolean(signals.brandingConfigured),
      targetTab: 'branding',
    },
    {
      id: 'plan_priced',
      labelBn: 'কমপক্ষে একটি সক্রিয় SMS প্ল্যানের মূল্য নির্ধারিত',
      labelEn: 'At least one active SMS plan priced',
      done: Boolean(signals.hasPricedActivePlan),
      targetTab: 'plans',
    },
    {
      id: 'payverify_verified',
      labelBn: 'PayVerify সেটআপ ও টেস্ট যাচাই সম্পন্ন',
      labelEn: 'PayVerify configured and test-verified',
      done: Boolean(signals.payverifyConfiguredAndVerified),
      targetTab: 'payments',
    },
    {
      id: 'gateway_online',
      labelBn: 'গেটওয়ে ফোন পেয়ার ও অনলাইন আছে',
      labelEn: 'Gateway phone paired and online',
      done: Boolean(signals.gatewayPairedAndOnline),
      targetTab: 'gateway',
    },
    {
      id: 'sim_stock_entered',
      labelBn: 'SIM স্টক এন্ট্রি যুক্ত করা হয়েছে',
      labelEn: 'SIM stock entered',
      done: Boolean(signals.simStockEntered),
      targetTab: 'simstock',
    },
    {
      id: 'test_sms_delivered',
      labelBn: 'কমপক্ষে একটি টেস্ট SMS সফলভাবে পাঠানো/ডেলিভার হয়েছে',
      labelEn: 'Test SMS delivered',
      done: Boolean(signals.testSmsDelivered),
      targetTab: 'gateway',
    },
    {
      id: 'separate_admin_verified',
      labelBn: 'আলাদা /admin পোর্টাল লগইন যাচাই হয়েছে',
      labelEn: 'Separate /admin portal login verified',
      done: Boolean(signals.separateAdminVerified),
      targetTab: 'audits',
    },
    {
      id: 'backup_taken',
      labelBn: 'প্রথম পূর্ণ ব্যাকআপ নেওয়া হয়েছে',
      labelEn: 'Initial owner backup taken',
      done: Boolean(signals.backupTaken),
      targetTab: 'backup',
    },
    {
      id: 'status_published',
      labelBn: 'পাবলিক স্ট্যাটাস পেজ (/status) প্রকাশিত',
      labelEn: 'Public status page (/status) published',
      done: Boolean(signals.statusPagePublished),
      targetTab: 'health',
    },
    {
      id: 'legal_faq_filled',
      labelBn: 'FAQ, শর্তাবলী, গোপনীয়তা ও রিফান্ড নীতি পূরণ করা হয়েছে',
      labelEn: 'FAQ, Terms, Privacy & Refund policies filled',
      done: Boolean(signals.legalAndFaqFilled),
      targetTab: 'branding',
    },
    {
      id: 'custom_domain_connected',
      labelBn: 'কাস্টম ডোমেইন যুক্ত ও সক্রিয় (ডিফল্ট হোস্ট নয়)',
      labelEn: 'Custom domain connected (non-default host)',
      done: Boolean(signals.customDomainConnected),
      targetTab: 'security',
    },
    {
      id: 'owner_2fa_enabled',
      labelBn: 'মালিক অ্যাকাউন্টে ২-ধাপ যাচাই (2FA) চালু আছে',
      labelEn: 'Owner two-step verification (2FA) enabled',
      done: Boolean(signals.owner2faEnabled),
      targetTab: 'security',
    },
  ];

  const completedCount = items.filter((i) => i.done).length;
  return {
    items,
    completedCount,
    totalCount: items.length,
    allComplete: completedCount === items.length,
  };
}

// =============================================================================
// 10. Plain Text Input Sanitizer (Strict Length & Control Char Cleanup)
// =============================================================================

export function sanitizePlainTextField(raw: unknown, maxLength: number): string {
  if (typeof raw !== 'string') return '';
  return raw
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .trim()
    .slice(0, maxLength);
}

// =============================================================================
// 11. Public Status Response Normalization (Cloudflare Worker + Express API)
// =============================================================================

export function normalizePublicStatusPayload(raw: unknown): PublicStatusPayload {
  const d = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const components =
    d.components && typeof d.components === 'object'
      ? (d.components as Record<string, unknown>)
      : null;

  const checkedAtIso =
    typeof d.checkedAtIso === 'string' && d.checkedAtIso
      ? d.checkedAtIso
      : typeof d.updatedAt === 'string' && d.updatedAt
        ? d.updatedAt
        : new Date().toISOString();
  const parsedCheckedMs = Date.parse(checkedAtIso);
  const checkedAtMs =
    typeof d.checkedAtMs === 'number' && Number.isFinite(d.checkedAtMs)
      ? d.checkedAtMs
      : Number.isFinite(parsedCheckedMs)
        ? parsedCheckedMs
        : Date.now();

  const apiComponent = typeof components?.api === 'string' ? components.api : '';
  const websiteApiStatus: 'operational' | 'degraded' =
    d.websiteApiStatus === 'degraded'
      ? 'degraded'
      : d.websiteApiStatus === 'operational'
        ? 'operational'
        : apiComponent && apiComponent !== 'operational'
          ? 'degraded'
          : 'operational';

  const hasDirectGatewayCount = typeof d.onlineGatewayCount === 'number';
  const hasWorkerGatewayCount = typeof components?.gatewayPhonesOnline === 'number';
  const gatewayCountKnown = hasDirectGatewayCount || hasWorkerGatewayCount;
  const onlineGatewayCount = hasDirectGatewayCount
    ? Number(d.onlineGatewayCount)
    : hasWorkerGatewayCount
      ? Number(components?.gatewayPhonesOnline)
      : 0;

  let queueWaitingBand: '0' | '1–50' | '50+' = '0';
  let queueBandKnown = false;
  if (
    d.queueWaitingBand === '0' ||
    d.queueWaitingBand === '1–50' ||
    d.queueWaitingBand === '50+'
  ) {
    queueWaitingBand = d.queueWaitingBand;
    queueBandKnown = true;
  } else if (typeof components?.queuePending === 'number') {
    const pending = Number(components.queuePending);
    queueWaitingBand = pending <= 0 ? '0' : pending <= 50 ? '1–50' : '50+';
    queueBandKnown = true;
  }

  const rawMaint =
    d.maintenance && typeof d.maintenance === 'object'
      ? (d.maintenance as Record<string, unknown>)
      : null;
  const rawPlanned =
    d.plannedMaintenance && typeof d.plannedMaintenance === 'object'
      ? (d.plannedMaintenance as Record<string, unknown>)
      : null;

  return {
    ok: d.ok !== false,
    statusPagePublished: d.statusPagePublished !== false,
    websiteApiStatus,
    onlineGatewayCount,
    gatewayCountKnown,
    queueWaitingBand,
    queueBandKnown,
    lastSmsSentAtIso: typeof d.lastSmsSentAtIso === 'string' ? d.lastSmsSentAtIso : null,
    maintenance: {
      enabled: Boolean(rawMaint?.enabled),
      messageBn:
        typeof rawMaint?.messageBn === 'string'
          ? rawMaint.messageBn
          : DEFAULT_MAINTENANCE_SETTINGS.messageBn,
      messageEn:
        typeof rawMaint?.messageEn === 'string'
          ? rawMaint.messageEn
          : DEFAULT_MAINTENANCE_SETTINGS.messageEn,
      estimatedEndIso:
        typeof rawMaint?.estimatedEndIso === 'string' ? rawMaint.estimatedEndIso : null,
    },
    plannedMaintenance: {
      active: Boolean(rawPlanned?.active),
      bannerBn: typeof rawPlanned?.bannerBn === 'string' ? rawPlanned.bannerBn : '',
      bannerEn: typeof rawPlanned?.bannerEn === 'string' ? rawPlanned.bannerEn : '',
    },
    checkedAtIso,
    checkedAtMs,
  };
}

