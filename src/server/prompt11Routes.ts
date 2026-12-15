import crypto from 'node:crypto';
import type { Express, NextFunction, Request, Response } from 'express';
import QRCode from 'qrcode';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  query,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
  where,
  type Firestore,
} from 'firebase/firestore';
import type {
  AdminHealthPayload,
  BackupReminderInterval,
  DataDeletionRequestRecord,
  LockedAccountEntry,
  MaintenanceSettings,
  PublicStatusPayload,
  SecuritySettings,
  UserSessionRecord,
} from '../types/models';
import { getTodayDateKey, isDeviceOnline } from '../utils/gatewayRules';
import { maskSecretValue } from '../utils/paymentApiRules';
import { maskEmailForAudit, validateMandatoryReason } from '../utils/prompt09Rules';
import {
  BACKUP_COLLECTIONS,
  BACKUP_SCHEMA_VERSION,
  BACKUP_SECRETS_REENTRY_NOTICE_BN,
  BACKUP_SECRETS_REENTRY_NOTICE_EN,
  buildOtpAuthUri,
  buildSecurityHeadersMap,
  computeRestorePreview,
  DEFAULT_MAINTENANCE_SETTINGS,
  DEFAULT_SECURITY_SETTINGS,
  encodeBase32,
  evaluateBotGuard,
  evaluateLaunchChecklist,
  evaluateLoginLockout,
  getQueueWaitingBand,
  isBackupOverdue,
  isCustomDomainHostConnected,
  isSessionIdleExpired,
  maskIpAddress,
  normalizeCanonicalUrl,
  normalizeRecoveryCodeInput,
  parseDeviceBrowserSummary,
  recordLoginFailureState,
  resolveEffectiveBaseUrl,
  sanitizePlainTextField,
  sanitizeSecuritySettings,
  stripSecretsFromBackupDoc,
  validateBackupPayload,
  validateCanonicalShopUrl,
  verifyTotpWithHmac,
  type BackupCollectionName,
  type BackupDocumentItem,
  type LoginGuardState,
} from '../utils/prompt11Rules';
import { APP_ENVIRONMENT } from '../config/firebaseConfig';
import {
  DEFAULT_PRODUCTION_FRONTEND_URL,
  DEFAULT_TEST_FRONTEND_URL,
  isForbiddenCheckoutReturnHost,
} from '../utils/environmentRules';
import type { BackendSvcContext } from './licenceAndBrandingRoutes';
import type { ServerFirebaseConfig } from './paymentAndApiRoutes';
import { lookupFirebaseTokenUser } from './portalAuthRoutes';
import { writeAdminAudit } from './prompt05Routes';
import { requireAdminActorOrSend } from './prompt09Routes';
import {
  getActorTenantAssignment,
  getTenantAndLicenceContext,
  getTenantSettingDoc,
  recordCrossTenantProbeAnd404,
  resolveRequestTenantContext,
  setTenantSettingDoc,
} from './prompt13Routes';
import { evaluateTenantBoundary, normalizeTenantId } from '../utils/prompt13Rules';
import {
  detectNewDeviceLogin,
  extractLocationSummary,
  parseDeviceDetails,
  partitionSessionsAndHistory,
} from '../utils/sessionIsolationRules';

const SERVER_STARTED_AT_MS = Date.now();

// =============================================================================
// Per-Tenant Caches & Sliding-Window Rate Limiter
// =============================================================================

const cachedSecurityByTenant = new Map<string, { value: SecuritySettings; fetchedAtMs: number }>();
const cachedMaintenanceByTenant = new Map<string, { value: MaintenanceSettings; fetchedAtMs: number }>();
const cachedEmbedDomainsByTenant = new Map<string, { domains: string[]; fetchedAtMs: number }>();

function tenantCacheKey(tenantId?: string | null): string {
  return normalizeTenantId(tenantId) || '__platform__';
}

export function invalidateSecurityCache(tenantId?: string | null) {
  if (tenantId === undefined) {
    cachedSecurityByTenant.clear();
    return;
  }
  cachedSecurityByTenant.delete(tenantCacheKey(tenantId));
}

export function invalidateMaintenanceCache(tenantId?: string | null) {
  if (tenantId === undefined) {
    cachedMaintenanceByTenant.clear();
    return;
  }
  cachedMaintenanceByTenant.delete(tenantCacheKey(tenantId));
}

interface CachedSessionState {
  revoked: boolean;
  idleExpired: boolean;
  checkedAtMs: number;
}
const sessionStatusCache = new Map<string, CachedSessionState>();

export function invalidateSessionStatusCache(sessionId?: string) {
  if (!sessionId) {
    sessionStatusCache.clear();
    return;
  }
  sessionStatusCache.delete(sessionId);
}

function toMillis(ts: unknown): number | null {
  if (!ts) return null;
  if (ts instanceof Timestamp) return ts.toMillis();
  if (
    typeof ts === 'object' &&
    'toMillis' in ts &&
    typeof (ts as { toMillis: unknown }).toMillis === 'function'
  ) {
    return (ts as { toMillis: () => number }).toMillis();
  }
  if (typeof ts === 'number' && Number.isFinite(ts)) return ts;
  return null;
}

function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

function nodeHmacSha1(key: Uint8Array, msg: Uint8Array): Uint8Array {
  return new Uint8Array(
    crypto.createHmac('sha1', Buffer.from(key)).update(Buffer.from(msg)).digest()
  );
}

function getClientIp(req: Request): string {
  const fwd = req.header('x-forwarded-for');
  if (fwd) {
    return fwd.split(',')[0].trim();
  }
  return req.ip || req.socket?.remoteAddress || 'unknown';
}

function extractBearer(req: Request): string {
  const header = req.header('Authorization') ?? '';
  return header.startsWith('Bearer ') ? header.slice(7).trim() : '';
}

function extractSessionId(req: Request): string {
  const header = (req.header('x-sendx-session') ?? '').trim();
  if (header && /^[a-zA-Z0-9_-]{8,80}$/.test(header)) return header;
  return '';
}

export async function getLiveSecuritySettings(
  getBackendService: () => Promise<BackendSvcContext>,
  tenantId?: string | null
): Promise<SecuritySettings> {
  const scopedTid = normalizeTenantId(tenantId);
  const key = tenantCacheKey(scopedTid);
  const now = Date.now();
  const cached = cachedSecurityByTenant.get(key);
  if (cached && now - cached.fetchedAtMs < 15_000) {
    return cached.value;
  }
  try {
    const { db } = await getBackendService();
    const data = await getTenantSettingDoc(db, scopedTid, 'security');
    const rawCanonical =
      data && typeof data.canonicalUrl === 'string' ? data.canonicalUrl.trim() : '';
    const val = data
      ? sanitizeSecuritySettings(data as Partial<SecuritySettings>)
      : { ...DEFAULT_SECURITY_SETTINGS };
    if (rawCanonical && !val.canonicalUrl) {
      // Auto-clear stale workers.dev or invalid canonical URL persisted in Firestore
      void setTenantSettingDoc(db, scopedTid, 'security', {
        ...val,
        canonicalUrl: '',
        canonicalUrlLocked: false,
        updatedAt: serverTimestamp(),
      }).catch(() => {});
    }
    cachedSecurityByTenant.set(key, { value: val, fetchedAtMs: now });
    return val;
  } catch {
    return cached?.value ?? { ...DEFAULT_SECURITY_SETTINGS };
  }
}

export async function getLiveMaintenanceSettings(
  getBackendService: () => Promise<BackendSvcContext>,
  tenantId?: string | null
): Promise<MaintenanceSettings> {
  const scopedTid = normalizeTenantId(tenantId);
  const key = tenantCacheKey(scopedTid);
  const now = Date.now();
  const cached = cachedMaintenanceByTenant.get(key);
  if (cached && now - cached.fetchedAtMs < 10_000) {
    return cached.value;
  }
  try {
    const { db } = await getBackendService();
    const d = (await getTenantSettingDoc(db, scopedTid, 'maintenance')) as Partial<MaintenanceSettings> | null;
    if (d) {
      const val: MaintenanceSettings = {
        enabled: Boolean(d.enabled),
        messageBn:
          typeof d.messageBn === 'string' && d.messageBn.trim()
            ? d.messageBn.trim()
            : DEFAULT_MAINTENANCE_SETTINGS.messageBn,
        messageEn:
          typeof d.messageEn === 'string' && d.messageEn.trim()
            ? d.messageEn.trim()
            : DEFAULT_MAINTENANCE_SETTINGS.messageEn,
        estimatedEndIso:
          typeof d.estimatedEndIso === 'string' && d.estimatedEndIso.trim()
            ? d.estimatedEndIso.trim()
            : null,
        plannedBannerActive: Boolean(d.plannedBannerActive),
        plannedBannerBn: typeof d.plannedBannerBn === 'string' ? d.plannedBannerBn.trim() : '',
        plannedBannerEn: typeof d.plannedBannerEn === 'string' ? d.plannedBannerEn.trim() : '',
        statusPagePublished: d.statusPagePublished !== false,
        updatedAt: d.updatedAt ?? null,
      };
      cachedMaintenanceByTenant.set(key, { value: val, fetchedAtMs: now });
      return val;
    }
  } catch {
    // fallback
  }
  return cached?.value ?? { ...DEFAULT_MAINTENANCE_SETTINGS };
}

async function getAllowedRechargeDomains(
  getBackendService: () => Promise<BackendSvcContext>,
  tenantId?: string | null
): Promise<string[]> {
  const scopedTid = normalizeTenantId(tenantId);
  const key = tenantCacheKey(scopedTid);
  const now = Date.now();
  const cached = cachedEmbedDomainsByTenant.get(key);
  if (cached && now - cached.fetchedAtMs < 30_000) {
    return cached.domains;
  }
  try {
    const { db } = await getBackendService();
    const snap = scopedTid
      ? await getDocs(query(collection(db, 'websites'), where('tenantId', '==', scopedTid), limit(100)))
      : await getDocs(query(collection(db, 'websites'), limit(100)));
    const domains = snap.docs
      .filter((d) => evaluateTenantBoundary(scopedTid, d.data().tenantId).allowed)
      .map((d) => String(d.data().domain || '').trim().toLowerCase())
      .filter((d) => /^[a-z0-9.-]+\.[a-z]{2,}$/.test(d));
    cachedEmbedDomainsByTenant.set(key, { domains, fetchedAtMs: now });
    return domains;
  } catch {
    return cached?.domains ?? [];
  }
}

export async function resolveCanonicalBaseUrlForRequest(
  req: Request,
  getBackendService: () => Promise<BackendSvcContext>
): Promise<string> {
  const envUrl = (process.env.APP_URL ?? '').trim().replace(/\/+$/, '');
  const proto = (req.header('x-forwarded-proto') || req.protocol || 'http').split(',')[0].trim();
  const host = req.get('host') || 'localhost:3000';
  const fallback = envUrl && envUrl !== 'MY_APP_URL' ? envUrl : `${proto}://${host}`;
  let tenantId: string | null = null;
  let boundDomainUrl = '';
  try {
    const { db } = await getBackendService();
    const reqCtx = await resolveRequestTenantContext(db, req);
    if (!reqCtx.notFoundSlug) {
      tenantId = reqCtx.tenantId;
      if (reqCtx.tenant?.boundDomain) {
        boundDomainUrl = `https://${reqCtx.tenant.boundDomain}`;
      }
    }
  } catch {
    // fallback to platform security settings
  }
  const sec = await getLiveSecuritySettings(getBackendService, tenantId);
  const safeFallback = isForbiddenCheckoutReturnHost(fallback)
    ? APP_ENVIRONMENT === 'production'
      ? DEFAULT_PRODUCTION_FRONTEND_URL
      : DEFAULT_TEST_FRONTEND_URL
    : fallback;
  return resolveEffectiveBaseUrl(sec.canonicalUrl || boundDomainUrl, safeFallback);
}

// Sliding-window in-memory rate limiter (owner-editable limits, honest 429)
const rateBuckets = new Map<string, number[]>();

function consumeRateBucket(
  bucketKey: string,
  maxRequests: number,
  windowMs: number
): { allowed: boolean; retryAfterSec: number } {
  const now = Date.now();
  const prev = rateBuckets.get(bucketKey) ?? [];
  const recent = prev.filter((t) => now - t < windowMs);
  if (recent.length >= maxRequests) {
    rateBuckets.set(bucketKey, recent);
    const oldest = recent[0] ?? now;
    const retryAfterSec = Math.max(1, Math.ceil((windowMs - (now - oldest)) / 1000));
    return { allowed: false, retryAfterSec };
  }
  recent.push(now);
  rateBuckets.set(bucketKey, recent);
  if (rateBuckets.size > 5000) {
    // Periodic eviction to prevent unbounded memory growth
    for (const [k, arr] of rateBuckets.entries()) {
      if (arr.length === 0 || now - arr[arr.length - 1] > 3_600_000) {
        rateBuckets.delete(k);
      }
    }
  }
  return { allowed: true, retryAfterSec: 0 };
}

function sendRateLimited(res: Response, retryAfterSec: number) {
  res.setHeader('Retry-After', String(retryAfterSec));
  res.status(429).json({
    ok: false,
    errorCode: 'RATE_LIMITED',
    retryAfterSec,
    message: `অনেকগুলো অনুরোধ একসাথে এসেছে। অনুগ্রহ করে ${retryAfterSec} সেকেন্ড পর আবার চেষ্টা করুন।`,
    messageEn: `Too many requests. Please wait ${retryAfterSec} second(s) and try again.`,
  });
}

function sendMaintenanceBlocked(res: Response, m: MaintenanceSettings) {
  res.status(503).json({
    ok: false,
    errorCode: 'MAINTENANCE_MODE',
    message: m.messageBn,
    messageEn: m.messageEn,
    estimatedEndIso: m.estimatedEndIso,
  });
}

async function verifyOptionalCaptcha(
  db: Firestore,
  sec: SecuritySettings,
  captchaToken: string,
  remoteIp: string,
  tenantId?: string | null
): Promise<boolean> {
  if (!sec.captchaEnabled || !sec.captchaSiteKey) return true;
  const scopedTid = normalizeTenantId(tenantId);
  const secretSnap = await getDoc(
    scopedTid
      ? doc(db, 'serverSecrets', `tenant_${scopedTid}_securitySecrets`)
      : doc(db, 'settings', 'securitySecrets')
  );
  const secretKey = secretSnap.exists()
    ? String(secretSnap.data().captchaSecretKey || '').trim()
    : '';
  // If owner has not entered a secret key, do not break forms
  if (!secretKey) return true;
  if (!captchaToken || captchaToken.length < 10) return false;
  try {
    const endpoint = sec.captchaSiteKey.startsWith('0x')
      ? 'https://challenges.cloudflare.com/turnstile/v0/siteverify'
      : 'https://www.google.com/recaptcha/api/siteverify';
    const body = new URLSearchParams({
      secret: secretKey,
      response: captchaToken,
      remoteip: remoteIp,
    });
    const verifyRes = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
    });
    if (!verifyRes.ok) return false;
    const json = (await verifyRes.json()) as { success?: boolean };
    return json.success === true;
  } catch {
    return false;
  }
}

// =============================================================================
// Global Security Headers, Rate Limits & Maintenance Middleware
// =============================================================================

export function createPrompt11Middleware(
  getBackendService: () => Promise<BackendSvcContext>
) {
  return async (req: Request, res: Response, next: NextFunction) => {
    const isHttps =
      req.secure || (req.header('x-forwarded-proto') || '').split(',')[0].trim() === 'https';
    const isProduction = process.env.NODE_ENV === 'production';

    let reqTenantId: string | null = null;
    const strippedRechargePath = req.path.replace(/^\/t\/[^/]+/, '') || '/';
    const isRechargePath =
      req.path.startsWith('/recharge/') || strippedRechargePath.startsWith('/recharge/');

    if (isRechargePath || req.path.startsWith('/api/')) {
      try {
        const { db } = await getBackendService();
        const reqCtx = await resolveRequestTenantContext(db, req);
        if (!reqCtx.notFoundSlug) {
          reqTenantId = reqCtx.tenantId;
        }
      } catch {
        // Fallback to platform scope
      }
    }

    let allowedOrigins: string[] = [];
    if (isRechargePath) {
      allowedOrigins = await getAllowedRechargeDomains(getBackendService, reqTenantId);
    }

    const secHeaders = buildSecurityHeadersMap({
      pathname: strippedRechargePath,
      isHttps,
      isProduction,
      allowedRechargeFrameOrigins: allowedOrigins,
    });
    for (const [k, v] of Object.entries(secHeaders)) {
      res.setHeader(k, v);
    }

    if (!req.path.startsWith('/api/')) {
      next();
      return;
    }

    const sec = await getLiveSecuritySettings(getBackendService, reqTenantId);
    const ip = getClientIp(req);
    const rl = sec.rateLimits;

    // 1. Public & Protected Rate Limits (BEFORE any balance deduction, SMS queueing, or purchase creation)
    if (
      req.path === '/api/auth/login-precheck' ||
      req.path === '/api/auth/login-record' ||
      req.path === '/api/auth/bot-check'
    ) {
      const r = consumeRateBucket(`auth:${ip}`, rl.authPerMinPerIp, 60_000);
      if (!r.allowed) {
        sendRateLimited(res, r.retryAfterSec);
        return;
      }
    } else if (req.path.startsWith('/api/public/recharge/')) {
      const r = consumeRateBucket(`recharge:${ip}`, rl.rechargePerMinPerIp, 60_000);
      if (!r.allowed) {
        sendRateLimited(res, r.retryAfterSec);
        return;
      }
    } else if (
      req.path === '/api/v1/sms/send' ||
      req.path === '/api/v1/sms/bulk' ||
      req.path === '/api/v1/sms/send-bulk'
    ) {
      const apiKeyHeader = (req.header('x-api-key') || extractBearer(req) || '').trim();
      const isSandboxKey = apiKeyHeader.startsWith('sxb_test_');
      if (!isSandboxKey) {
        const ipCheck = consumeRateBucket(`sendapi_ip:${ip}`, rl.sendApiPerMinPerIp, 60_000);
        if (!ipCheck.allowed) {
          sendRateLimited(res, ipCheck.retryAfterSec);
          return;
        }
      }
      if (apiKeyHeader) {
        const keyLimit = isSandboxKey
          ? Number(rl.sandboxApiPerMinPerKey ?? 60)
          : rl.sendApiPerMinPerKey;
        const keyCheck = consumeRateBucket(
          `${isSandboxKey ? 'sandbox_key' : 'sendapi_key'}:${sha256Hex(apiKeyHeader).slice(0, 16)}`,
          keyLimit,
          60_000
        );
        if (!keyCheck.allowed) {
          sendRateLimited(res, keyCheck.retryAfterSec);
          return;
        }
      }
    } else if (
      req.path === '/api/gateway/pair' ||
      req.path === '/api/gateway/heartbeat' ||
      req.path === '/api/gateway/claim' ||
      req.path === '/api/gateway/report'
    ) {
      const devKey = (req.header('x-device-key') || '').trim();
      const bucketId = devKey ? `gw:${sha256Hex(devKey).slice(0, 16)}` : `gw_ip:${ip}`;
      const gwCheck = consumeRateBucket(bucketId, rl.gatewayPerMinPerDevice, 60_000);
      if (!gwCheck.allowed) {
        sendRateLimited(res, gwCheck.retryAfterSec);
        return;
      }
    } else if (req.path === '/api/licence/activate') {
      const licCheck = consumeRateBucket(`lic:${ip}`, rl.licencePerMinPerIp, 60_000);
      if (!licCheck.allowed) {
        sendRateLimited(res, licCheck.retryAfterSec);
        return;
      }
    } else if (req.method === 'POST' && req.path === '/api/support/tickets') {
      const authHash = sha256Hex(extractBearer(req) || ip).slice(0, 16);
      const supCheck = consumeRateBucket(
        `support:${authHash}`,
        rl.supportTicketPerHourPerUser,
        3_600_000
      );
      if (!supCheck.allowed) {
        sendRateLimited(res, supCheck.retryAfterSec);
        return;
      }
    }

    // 2. Maintenance Mode Gate (Blocks new purchases, sends, campaigns honestly; NEVER blocks admin or gateway phones!)
    const isMaintenanceBlockedRoute =
      (req.method === 'POST' &&
        (req.path === '/api/payments/checkout' ||
          /^\/api\/public\/recharge\/[^/]+\/checkout$/.test(req.path) ||
          req.path === '/api/v1/sms/send' ||
          req.path === '/api/v1/sms/send-bulk' ||
          req.path === '/api/campaigns'));

    if (isMaintenanceBlockedRoute) {
      const maint = await getLiveMaintenanceSettings(getBackendService, reqTenantId);
      if (maint.enabled) {
        sendMaintenanceBlocked(res, maint);
        return;
      }
    }

    // 3. Revoked Session Enforcement on Authenticated API Calls
    // If a tab sends a Bearer token + x-sendx-session that has been revoked or idle-expired,
    // reject immediately with 401 SESSION_REVOKED so revoked tabs are forced out on next request.
    const bearerForSession = extractBearer(req);
    const sidForSession = extractSessionId(req);
    const isSessionExemptPath =
      req.path === '/api/auth/login-record' ||
      req.path === '/api/auth/login-precheck' ||
      req.path === '/api/auth/portal-session' ||
      req.path === '/api/auth/sessions/heartbeat' ||
      req.path === '/api/auth/logout-all';

    if (bearerForSession && sidForSession && !isSessionExemptPath && req.path.startsWith('/api/')) {
      const nowMs = Date.now();
      let state = sessionStatusCache.get(sidForSession);
      if (!state || nowMs - state.checkedAtMs > 10_000) {
        try {
          const { db } = await getBackendService();
          const snap = await getDoc(doc(db, 'userSessions', sidForSession));
          if (snap.exists()) {
            const data = snap.data();
            const isRevoked = typeof data.revokedAtMs === 'number' && data.revokedAtMs > 0;
            let idleExpired = false;
            if (!isRevoked) {
              const sec = await getLiveSecuritySettings(getBackendService, reqTenantId);
              const portal = data.portal === 'admin' ? 'admin' : 'merchant';
              const idleHours =
                portal === 'admin' ? sec.adminIdleTimeoutHours : sec.merchantIdleTimeoutHours;
              const lastActiveAtMs = Number(data.lastActiveAtMs || data.createdAtMs || nowMs);
              idleExpired = isSessionIdleExpired(lastActiveAtMs, idleHours, nowMs);
            }
            state = { revoked: isRevoked, idleExpired, checkedAtMs: nowMs };
            sessionStatusCache.set(sidForSession, state);
          } else {
            state = { revoked: false, idleExpired: false, checkedAtMs: nowMs };
            sessionStatusCache.set(sidForSession, state);
          }
        } catch {
          state = undefined;
        }
      }

      if (state && (state.revoked || state.idleExpired)) {
        res.status(401).json({
          ok: false,
          errorCode: 'SESSION_REVOKED',
          message: state.idleExpired
            ? 'দীর্ঘ সময় নিষ্ক্রিয় থাকায় আপনার সেশনের মেয়াদ শেষ হয়েছে। অনুগ্রহ করে আবার লগইন করুন।'
            : 'এই সেশনটি বাতিল করা হয়েছে। অনুগ্রহ করে আবার লগইন করুন।',
          messageEn: state.idleExpired
            ? 'Your session expired due to inactivity. Please sign in again.'
            : 'This session has been revoked. Please sign in again.',
        });
        return;
      }
    }

    next();
  };
}

// =============================================================================
// Timestamp Serialization Helpers for Backup / Restore
// =============================================================================

function serializeForBackup(value: unknown): unknown {
  if (value === null || value === undefined) return value;
  if (value instanceof Timestamp) {
    return { _tsMs: value.toMillis() };
  }
  if (
    typeof value === 'object' &&
    'toMillis' in (value as Record<string, unknown>) &&
    typeof (value as { toMillis: unknown }).toMillis === 'function'
  ) {
    return { _tsMs: (value as { toMillis: () => number }).toMillis() };
  }
  if (Array.isArray(value)) {
    return value.map(serializeForBackup);
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = serializeForBackup(v);
    }
    return out;
  }
  return value;
}

function deserializeFromBackup(value: unknown): unknown {
  if (value === null || value === undefined) return value;
  if (Array.isArray(value)) return value.map(deserializeFromBackup);
  if (typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    const keys = Object.keys(obj);
    if (keys.length === 1 && keys[0] === '_tsMs' && typeof obj._tsMs === 'number') {
      return Timestamp.fromMillis(obj._tsMs);
    }
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(obj)) {
      out[k] = deserializeFromBackup(v);
    }
    return out;
  }
  return value;
}

const BACKUP_SETTINGS_DOCS = [
  'branding',
  'public',
  'publicSite',
  'paymentPublic',
  'simAlerts',
  'ownerAlertRules',
  'abuseProtection',
  'security',
  'maintenance',
  'edition',
] as const;

// =============================================================================
// Register All Prompt 11 Endpoints
// =============================================================================

export function registerPrompt11Routes(params: {
  app: Express;
  firebaseConfig: ServerFirebaseConfig;
  getBackendService: () => Promise<BackendSvcContext>;
}) {
  const { app, firebaseConfig, getBackendService } = params;

  // ---------------------------------------------------------------------------
  // 1. Public Safe Client Security & Maintenance Config
  // ---------------------------------------------------------------------------
  app.get('/api/public/security-client-config', async (req: Request, res: Response) => {
    try {
      const { db } = await getBackendService();
      const reqCtx = await resolveRequestTenantContext(db, req);
      if (reqCtx.notFoundSlug) {
        res.status(404).json({ ok: false, errorCode: 'TENANT_NOT_FOUND', message: 'প্রোভাইডার পাওয়া যায়নি।' });
        return;
      }
      const [sec, maint] = await Promise.all([
        getLiveSecuritySettings(getBackendService, reqCtx.tenantId),
        getLiveMaintenanceSettings(getBackendService, reqCtx.tenantId),
      ]);
      res.json({
        ok: true,
        tenantId: reqCtx.tenantId,
        captchaEnabled: Boolean(sec.captchaEnabled && sec.captchaSiteKey && sec.captchaSecretConfigured),
        captchaSiteKey: sec.captchaEnabled && sec.captchaSecretConfigured ? sec.captchaSiteKey : '',
        canonicalUrl: sec.canonicalUrl,
        maintenance: {
          enabled: maint.enabled,
          messageBn: maint.messageBn,
          messageEn: maint.messageEn,
          estimatedEndIso: maint.estimatedEndIso,
          plannedBannerActive: maint.plannedBannerActive,
          plannedBannerBn: maint.plannedBannerBn,
          plannedBannerEn: maint.plannedBannerEn,
          statusPagePublished: maint.statusPagePublished,
        },
      });
    } catch {
      res.json({
        ok: true,
        captchaEnabled: false,
        captchaSiteKey: '',
        canonicalUrl: '',
        maintenance: DEFAULT_MAINTENANCE_SETTINGS,
      });
    }
  });

  // ---------------------------------------------------------------------------
  // 2. Login Brute-Force Guard (Precheck + Record + Bot Check)
  // ---------------------------------------------------------------------------
  app.post('/api/auth/login-precheck', async (req: Request, res: Response) => {
    try {
      const email = sanitizePlainTextField(req.body?.email, 160).toLowerCase();
      const honeypot = typeof req.body?.website === 'string' ? req.body.website : '';
      const formLoadedAtMs =
        typeof req.body?.formLoadedAtMs === 'number' ? req.body.formLoadedAtMs : null;
      const captchaToken = typeof req.body?.captchaToken === 'string' ? req.body.captchaToken : '';
      const nowMs = Date.now();

      const bot = evaluateBotGuard({ honeypotValue: honeypot, formLoadedAtMs, nowMs });
      if (!bot.ok) {
        res.status(400).json({
          ok: false,
          allowed: false,
          errorCode: 'BOT_GUARD',
          message: bot.messageBn,
          messageEn: bot.messageEn,
        });
        return;
      }

      const { db } = await getBackendService();
      const reqCtx = await resolveRequestTenantContext(db, req);
      const scopedTid = reqCtx.notFoundSlug ? null : reqCtx.tenantId;
      const sec = await getLiveSecuritySettings(getBackendService, scopedTid);
      const ip = getClientIp(req);

      const captchaOk = await verifyOptionalCaptcha(db, sec, captchaToken, ip, scopedTid);
      if (!captchaOk) {
        res.status(400).json({
          ok: false,
          allowed: false,
          errorCode: 'CAPTCHA_FAILED',
          message: 'নিরাপত্তা যাচাই সম্পন্ন হয়নি। অনুগ্রহ করে আবার চেষ্টা করুন।',
          messageEn: 'Security verification failed. Please try again.',
        });
        return;
      }

      const emailGuardId = email ? `email_${sha256Hex(email).slice(0, 24)}` : null;
      const ipGuardId = `ip_${sha256Hex(ip).slice(0, 24)}`;

      const [emailSnap, ipSnap] = await Promise.all([
        emailGuardId ? getDoc(doc(db, 'loginGuards', emailGuardId)) : Promise.resolve(null),
        getDoc(doc(db, 'loginGuards', ipGuardId)),
      ]);

      const toGuardState = (snap: { exists: () => boolean; data: () => Record<string, unknown> | undefined } | null): LoginGuardState | null => {
        if (!snap || !snap.exists()) return null;
        const d = snap.data() ?? {};
        return {
          failedCount: typeof d.failedCount === 'number' ? d.failedCount : 0,
          lockedUntilMs: typeof d.lockedUntilMs === 'number' ? d.lockedUntilMs : null,
          lastFailedAtMs: typeof d.lastFailedAtMs === 'number' ? d.lastFailedAtMs : null,
        };
      };

      const evaluation = evaluateLoginLockout({
        emailGuard: toGuardState(emailSnap),
        ipGuard: toGuardState(ipSnap),
        nowMs,
      });

      if (!evaluation.allowed) {
        res.setHeader('Retry-After', String(evaluation.retryAfterSec));
        res.status(429).json({
          ok: false,
          allowed: false,
          errorCode: 'LOGIN_LOCKED',
          lockedUntilMs: evaluation.lockedUntilMs,
          retryAfterSec: evaluation.retryAfterSec,
          message: evaluation.messageBn,
          messageEn: evaluation.messageEn,
        });
        return;
      }

      if (evaluation.delayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, Math.min(4000, evaluation.delayMs)));
      }

      res.json({
        ok: true,
        allowed: true,
        delayAppliedMs: evaluation.delayMs,
      });
    } catch {
      // Fail open safely on transient read issue while never revealing email existence
      res.json({ ok: true, allowed: true, delayAppliedMs: 0 });
    }
  });

  app.post('/api/auth/bot-check', async (req: Request, res: Response) => {
    const honeypot = typeof req.body?.website === 'string' ? req.body.website : '';
    const formLoadedAtMs =
      typeof req.body?.formLoadedAtMs === 'number' ? req.body.formLoadedAtMs : null;
    const captchaToken = typeof req.body?.captchaToken === 'string' ? req.body.captchaToken : '';
    const bot = evaluateBotGuard({ honeypotValue: honeypot, formLoadedAtMs, nowMs: Date.now() });
    if (!bot.ok) {
      res.status(400).json({
        ok: false,
        errorCode: 'BOT_GUARD',
        message: bot.messageBn,
        messageEn: bot.messageEn,
      });
      return;
    }
    try {
      const { db } = await getBackendService();
      const reqCtx = await resolveRequestTenantContext(db, req);
      const scopedTid = reqCtx.notFoundSlug ? null : reqCtx.tenantId;
      const sec = await getLiveSecuritySettings(getBackendService, scopedTid);
      const captchaOk = await verifyOptionalCaptcha(db, sec, captchaToken, getClientIp(req), scopedTid);
      if (!captchaOk) {
        res.status(400).json({
          ok: false,
          errorCode: 'CAPTCHA_FAILED',
          message: 'নিরাপত্তা যাচাই সম্পন্ন হয়নি। অনুগ্রহ করে আবার চেষ্টা করুন।',
          messageEn: 'Security verification failed. Please try again.',
        });
        return;
      }
      res.json({ ok: true });
    } catch {
      res.json({ ok: true });
    }
  });

  app.post('/api/auth/login-record', async (req: Request, res: Response) => {
    try {
      const outcome = req.body?.outcome === 'success' ? 'success' : 'failure';
      const portal = req.body?.portal === 'admin' ? 'admin' : 'merchant';
      const email = sanitizePlainTextField(req.body?.email, 160).toLowerCase();
      const nowMs = Date.now();
      const ip = getClientIp(req);
      const maskedIp = maskIpAddress(ip);
      const { db } = await getBackendService();
      const reqCtx = await resolveRequestTenantContext(db, req);
      const scopedTid = reqCtx.notFoundSlug ? null : reqCtx.tenantId;
      const sec = await getLiveSecuritySettings(getBackendService, scopedTid);

      const emailGuardId = email ? `email_${sha256Hex(email).slice(0, 24)}` : null;
      const ipGuardId = `ip_${sha256Hex(ip).slice(0, 24)}`;

      if (outcome === 'failure') {
        const updateGuard = async (
          guardId: string,
          kind: 'email' | 'ip',
          maskedTarget: string
        ) => {
          const ref = doc(db, 'loginGuards', guardId);
          const snap = await getDoc(ref);
          const prev: LoginGuardState | null = snap.exists()
            ? {
                failedCount: Number(snap.data().failedCount || 0),
                lockedUntilMs:
                  typeof snap.data().lockedUntilMs === 'number' ? snap.data().lockedUntilMs : null,
                lastFailedAtMs:
                  typeof snap.data().lastFailedAtMs === 'number'
                    ? snap.data().lastFailedAtMs
                    : null,
              }
            : null;
          const result = recordLoginFailureState({
            prev,
            nowMs,
            maxFailedAttempts: sec.maxFailedAttempts,
            lockoutMinutes: sec.lockoutMinutes,
          });
          await setDoc(ref, {
            kind,
            maskedTarget,
            failedCount: result.next.failedCount,
            lockedUntilMs: result.next.lockedUntilMs,
            lastFailedAtMs: result.next.lastFailedAtMs,
            portal,
            tenantId: scopedTid,
            updatedAt: serverTimestamp(),
          });
          if (result.justLocked) {
            await writeAdminAudit(db, {
              category: 'security',
              action: 'login_lockout',
              detailBn: `একাধিক ব্যর্থ লগইনের কারণে সাময়িক লক (${kind === 'email' ? 'ইমেইল' : 'IP'}: ${maskedTarget}, পোর্টাল: /${portal === 'admin' ? 'admin' : 'login'}, ${sec.lockoutMinutes} মিনিট)।`,
              targetId: guardId,
              tenantId: scopedTid,
              actorRole: 'owner',
              adminUid: 'system',
              adminName: 'সিস্টেম সুরক্ষা',
              adminEmail: 'system@sendxbd.internal',
            });
          }
          return result.next;
        };

        const [emailState, ipState] = await Promise.all([
          emailGuardId
            ? updateGuard(emailGuardId, 'email', maskEmailForAudit(email))
            : Promise.resolve(null),
          updateGuard(ipGuardId, 'ip', maskedIp),
        ]);

        const evalAfter = evaluateLoginLockout({
          emailGuard: emailState,
          ipGuard: ipState,
          nowMs,
        });

        res.json({
          ok: true,
          locked: !evalAfter.allowed,
          retryAfterSec: evalAfter.retryAfterSec,
          message: evalAfter.messageBn,
          messageEn: evalAfter.messageEn,
        });
        return;
      }

      // Outcome === 'success': require verified Bearer token!
      const token = extractBearer(req);
      const fbUser = await lookupFirebaseTokenUser(firebaseConfig, token);
      if (!fbUser) {
        res.status(401).json({ ok: false, errorCode: 'UNAUTHORIZED', message: 'অনুমোদিত নয়।' });
        return;
      }

      const verifiedEmailGuardId = `email_${sha256Hex(fbUser.email).slice(0, 24)}`;
      const [emailSnap, secSnap] = await Promise.all([
        getDoc(doc(db, 'loginGuards', verifiedEmailGuardId)),
        getDoc(doc(db, 'userSecurity', fbUser.uid)),
      ]);

      const previousFailedCount = emailSnap.exists()
        ? Number(emailSnap.data().failedCount || 0)
        : 0;

      // Clear failed counters cleanly on verified login
      await Promise.all([
        emailSnap.exists()
          ? deleteDoc(doc(db, 'loginGuards', verifiedEmailGuardId)).catch(() => {})
          : Promise.resolve(),
        deleteDoc(doc(db, 'loginGuards', ipGuardId)).catch(() => {}),
      ]);

      const totpEnabled = Boolean(secSnap.exists() && secSnap.data().totpEnabled === true);
      const existingSessionId = extractSessionId(req);
      let sessionId = existingSessionId;
      let totpVerified = !totpEnabled;
      const deviceDetails = parseDeviceDetails(req.header('user-agent'));
      const location = extractLocationSummary(
        req.headers as Record<string, string | string[] | undefined>
      );
      let isNewDevice = false;

      if (existingSessionId) {
        const existingSnap = await getDoc(doc(db, 'userSessions', existingSessionId));
        if (
          existingSnap.exists() &&
          existingSnap.data().uid === fbUser.uid &&
          !existingSnap.data().revokedAtMs
        ) {
          totpVerified = totpEnabled ? Boolean(existingSnap.data().totpVerified) : true;
          await updateDoc(doc(db, 'userSessions', existingSessionId), {
            lastActiveAtMs: nowMs,
            maskedIp,
            deviceLabel: deviceDetails.deviceLabel,
            browser: deviceDetails.browser,
            os: deviceDetails.os,
            deviceType: deviceDetails.deviceType,
            deviceFingerprint: deviceDetails.fingerprintKey,
            ...(location ? { location } : {}),
            updatedAt: serverTimestamp(),
          });
        } else {
          sessionId = '';
        }
      }

      if (!sessionId) {
        // Inspect prior sessions to detect a new device/browser/location login
        let priorSessions: Array<{
          deviceFingerprint?: string | null;
          deviceLabel?: string | null;
          maskedIp?: string | null;
        }> = [];
        try {
          const priorSnap = await getDocs(
            query(collection(db, 'userSessions'), where('uid', '==', fbUser.uid), limit(30))
          );
          priorSessions = priorSnap.docs.map((d) => {
            const pd = d.data();
            return {
              deviceFingerprint:
                typeof pd.deviceFingerprint === 'string' ? pd.deviceFingerprint : null,
              deviceLabel: typeof pd.deviceLabel === 'string' ? pd.deviceLabel : null,
              maskedIp: typeof pd.maskedIp === 'string' ? pd.maskedIp : null,
            };
          });
        } catch {
          priorSessions = [];
        }

        isNewDevice = detectNewDeviceLogin(priorSessions, {
          deviceFingerprint: deviceDetails.fingerprintKey,
          deviceLabel: deviceDetails.deviceLabel,
          maskedIp,
        });

        sessionId = `sess_${crypto.randomBytes(12).toString('hex')}`;
        await setDoc(doc(db, 'userSessions', sessionId), {
          uid: fbUser.uid,
          portal,
          deviceLabel: deviceDetails.deviceLabel,
          browser: deviceDetails.browser,
          os: deviceDetails.os,
          deviceType: deviceDetails.deviceType,
          deviceFingerprint: deviceDetails.fingerprintKey,
          maskedIp,
          location: location ?? null,
          isNewDevice,
          totpVerified: !totpEnabled,
          createdAtMs: nowMs,
          lastActiveAtMs: nowMs,
          revokedAtMs: null,
          updatedAt: serverTimestamp(),
        });
        invalidateSessionStatusCache(sessionId);

        if (isNewDevice) {
          const locSuffix = location ? ` (${location})` : '';
          if (portal === 'merchant') {
            const notifId = `notif_dev_${crypto.randomBytes(8).toString('hex')}`;
            await setDoc(doc(db, 'customerNotifications', notifId), {
              userId: fbUser.uid,
              tenantId: scopedTid,
              type: 'warning',
              titleBn: 'নতুন ডিভাইস থেকে লগইন শনাক্ত হয়েছে',
              bodyBn: `আপনার অ্যাকাউন্টে নতুন ডিভাইস (${deviceDetails.deviceLabel}, IP: ${maskedIp}${locSuffix}) থেকে লগইন হয়েছে। এটি আপনি না হলে সেটিংস > নিরাপত্তা থেকে সেশনটি বাতিল করুন এবং পাসওয়ার্ড পরিবর্তন করুন।`,
              isRead: false,
              readAt: null,
              createdAt: serverTimestamp(),
            }).catch(() => {});
          }
          await writeAdminAudit(db, {
            category: 'security',
            action: 'new_device_login',
            detailBn: `নতুন ডিভাইস থেকে লগইন (${portal === 'admin' ? 'অ্যাডমিন' : 'মার্চেন্ট'}): ${maskEmailForAudit(fbUser.email)}, ডিভাইস: ${deviceDetails.deviceLabel}, IP: ${maskedIp}${locSuffix}।`,
            targetId: fbUser.uid,
            tenantId: scopedTid,
            actorRole: 'owner',
            adminUid: fbUser.uid,
            adminName: portal === 'admin' ? 'অ্যাডমিন সেশন' : 'সিস্টেম সুরক্ষা',
            adminEmail: maskEmailForAudit(fbUser.email),
          }).catch(() => {});
        }
      }

      const noticePartsBn: string[] = [];
      const noticePartsEn: string[] = [];
      if (previousFailedCount > 0) {
        noticePartsBn.push(
          `সতর্কতা: এই লগইনের আগে আপনার অ্যাকাউন্টে ${previousFailedCount} বার ব্যর্থ লগইন চেষ্টা করা হয়েছিল। এটি আপনি না হলে পাসওয়ার্ড পরিবর্তন করুন।`
        );
        noticePartsEn.push(
          `Notice: There were ${previousFailedCount} failed sign-in attempt(s) before this login. If this wasn't you, change your password.`
        );
      }
      if (isNewDevice) {
        const locSuffix = location ? ` (${location})` : '';
        noticePartsBn.push(
          `নতুন ডিভাইস থেকে লগইন হয়েছে (${deviceDetails.deviceLabel}, IP: ${maskedIp}${locSuffix})।`
        );
        noticePartsEn.push(
          `New device sign-in detected (${deviceDetails.deviceLabel}, IP: ${maskedIp}${locSuffix}).`
        );
      }

      res.json({
        ok: true,
        sessionId,
        previousFailedCount,
        isNewDevice,
        totpRequired: totpEnabled && !totpVerified,
        noticeBn: noticePartsBn.length > 0 ? noticePartsBn.join(' ') : null,
        noticeEn: noticePartsEn.length > 0 ? noticePartsEn.join(' ') : null,
      });
    } catch {
      res.status(500).json({ ok: false, errorCode: 'LOGIN_RECORD_FAILED' });
    }
  });

  // ---------------------------------------------------------------------------
  // 3. Active Sessions, Login History, Heartbeat, Revoke & Password-Changed
  // ---------------------------------------------------------------------------
  app.get('/api/auth/sessions', async (req: Request, res: Response) => {
    const fbUser = await lookupFirebaseTokenUser(firebaseConfig, extractBearer(req));
    if (!fbUser) {
      res.status(401).json({ ok: false, errorCode: 'UNAUTHORIZED', message: 'লগইন প্রয়োজন।' });
      return;
    }
    try {
      const { db } = await getBackendService();
      const currentSid = extractSessionId(req);
      const sec = await getLiveSecuritySettings(getBackendService);
      const snap = await getDocs(
        query(collection(db, 'userSessions'), where('uid', '==', fbUser.uid), limit(60))
      );
      const nowMs = Date.now();
      const rawRecords: UserSessionRecord[] = snap.docs.map((d) => {
        const data = d.data();
        const portal = data.portal === 'admin' ? 'admin' : 'merchant';
        const createdAtMs = Number(data.createdAtMs || data.lastActiveAtMs || nowMs);
        const lastActiveAtMs = Number(data.lastActiveAtMs || createdAtMs || nowMs);
        const revokedAtMs =
          typeof data.revokedAtMs === 'number' && data.revokedAtMs > 0 ? data.revokedAtMs : null;
        return {
          id: d.id,
          uid: fbUser.uid,
          portal,
          deviceLabel: String(data.deviceLabel || 'ওয়েব ব্রাউজার'),
          browser: typeof data.browser === 'string' ? data.browser : null,
          os: typeof data.os === 'string' ? data.os : null,
          deviceType:
            data.deviceType === 'mobile' ||
            data.deviceType === 'tablet' ||
            data.deviceType === 'desktop'
              ? data.deviceType
              : null,
          maskedIp: String(data.maskedIp || 'অজানা'),
          location: typeof data.location === 'string' ? data.location : null,
          totpVerified: Boolean(data.totpVerified),
          createdAtMs,
          lastActiveAtMs,
          revokedAtMs,
          isNewDevice: Boolean(data.isNewDevice),
        };
      });

      const { activeSessions, loginHistory } = partitionSessionsAndHistory({
        records: rawRecords,
        currentSessionId: currentSid,
        nowMs,
        merchantIdleTimeoutHours: sec.merchantIdleTimeoutHours,
        adminIdleTimeoutHours: sec.adminIdleTimeoutHours,
        maxHistory: 40,
      });

      res.json({
        ok: true,
        sessions: activeSessions,
        loginHistory,
        idleTimeoutHours: {
          merchant: sec.merchantIdleTimeoutHours,
          admin: sec.adminIdleTimeoutHours,
        },
      });
    } catch {
      res.status(500).json({ ok: false, errorCode: 'SESSIONS_LOAD_FAILED' });
    }
  });

  app.post('/api/auth/sessions/heartbeat', async (req: Request, res: Response) => {
    const fbUser = await lookupFirebaseTokenUser(firebaseConfig, extractBearer(req));
    if (!fbUser) {
      res.status(401).json({ ok: false, errorCode: 'UNAUTHORIZED' });
      return;
    }
    try {
      const { db } = await getBackendService();
      const sid = extractSessionId(req);
      if (!sid) {
        res.json({ ok: true, revoked: false, idleExpired: false });
        return;
      }
      const ref = doc(db, 'userSessions', sid);
      const snap = await getDoc(ref);
      if (!snap.exists() || snap.data().uid !== fbUser.uid) {
        res.json({ ok: true, revoked: false, idleExpired: false });
        return;
      }
      const data = snap.data();
      if (typeof data.revokedAtMs === 'number' && data.revokedAtMs > 0) {
        invalidateSessionStatusCache(sid);
        res.json({ ok: true, revoked: true, idleExpired: false });
        return;
      }
      const sec = await getLiveSecuritySettings(getBackendService);
      const portal = data.portal === 'admin' ? 'admin' : 'merchant';
      const idleHours =
        portal === 'admin' ? sec.adminIdleTimeoutHours : sec.merchantIdleTimeoutHours;
      const nowMs = Date.now();
      const lastActiveAtMs = Number(data.lastActiveAtMs || data.createdAtMs || nowMs);
      if (isSessionIdleExpired(lastActiveAtMs, idleHours, nowMs)) {
        await updateDoc(ref, { revokedAtMs: nowMs, updatedAt: serverTimestamp() });
        invalidateSessionStatusCache(sid);
        res.json({ ok: true, revoked: true, idleExpired: true });
        return;
      }
      await updateDoc(ref, {
        lastActiveAtMs: nowMs,
        maskedIp: maskIpAddress(getClientIp(req)),
        updatedAt: serverTimestamp(),
      });
      res.json({ ok: true, revoked: false, idleExpired: false });
    } catch {
      res.json({ ok: true, revoked: false, idleExpired: false });
    }
  });

  app.post('/api/auth/sessions/revoke', async (req: Request, res: Response) => {
    const fbUser = await lookupFirebaseTokenUser(firebaseConfig, extractBearer(req));
    if (!fbUser) {
      res.status(401).json({ ok: false, errorCode: 'UNAUTHORIZED', message: 'লগইন প্রয়োজন।' });
      return;
    }
    const targetSessionId = sanitizePlainTextField(req.body?.sessionId, 80);
    if (!targetSessionId) {
      res.status(400).json({ ok: false, message: 'সেশন আইডি প্রয়োজন।' });
      return;
    }
    try {
      const { db } = await getBackendService();
      const ref = doc(db, 'userSessions', targetSessionId);
      const snap = await getDoc(ref);
      if (!snap.exists() || snap.data().uid !== fbUser.uid) {
        res.status(404).json({ ok: false, message: 'সেশন পাওয়া যায়নি।' });
        return;
      }
      await updateDoc(ref, {
        revokedAtMs: Date.now(),
        updatedAt: serverTimestamp(),
      });
      invalidateSessionStatusCache(targetSessionId);
      res.json({ ok: true, message: 'নির্বাচিত ডিভাইসের সেশন বাতিল করা হয়েছে।' });
    } catch {
      res.status(500).json({ ok: false, message: 'সেশন বাতিল করা যায়নি।' });
    }
  });

  app.post('/api/auth/sessions/revoke-others', async (req: Request, res: Response) => {
    const fbUser = await lookupFirebaseTokenUser(firebaseConfig, extractBearer(req));
    if (!fbUser) {
      res.status(401).json({ ok: false, errorCode: 'UNAUTHORIZED', message: 'লগইন প্রয়োজন।' });
      return;
    }
    try {
      const { db } = await getBackendService();
      const keepSessionId = extractSessionId(req);
      const nowMs = Date.now();
      const snap = await getDocs(
        query(collection(db, 'userSessions'), where('uid', '==', fbUser.uid), limit(60))
      );
      let revokedCount = 0;
      for (const d of snap.docs) {
        if (keepSessionId && d.id === keepSessionId) continue;
        if (!d.data().revokedAtMs) {
          await updateDoc(d.ref, { revokedAtMs: nowMs, updatedAt: serverTimestamp() });
          invalidateSessionStatusCache(d.id);
          revokedCount += 1;
        }
      }
      res.json({
        ok: true,
        revokedCount,
        message:
          revokedCount > 0
            ? `অন্যান্য ${revokedCount}টি ডিভাইসের সেশন বাতিল করা হয়েছে। এই ট্যাব চালু রয়েছে।`
            : 'অন্য কোনো সক্রিয় ডিভাইস পাওয়া যায়নি। এই ট্যাব চালু রয়েছে।',
        messageEn:
          revokedCount > 0
            ? `Signed out ${revokedCount} other device session(s). This tab remains signed in.`
            : 'No other active device sessions found. This tab remains signed in.',
      });
    } catch {
      res.status(500).json({ ok: false, message: 'অন্যান্য ডিভাইসের সেশন বাতিল করা যায়নি।' });
    }
  });

  app.post('/api/auth/password-changed', async (req: Request, res: Response) => {
    const fbUser = await lookupFirebaseTokenUser(firebaseConfig, extractBearer(req));
    if (!fbUser) {
      res.status(401).json({ ok: false, errorCode: 'UNAUTHORIZED' });
      return;
    }
    try {
      const { db } = await getBackendService();
      const keepSessionId = extractSessionId(req);
      const nowMs = Date.now();
      const snap = await getDocs(
        query(collection(db, 'userSessions'), where('uid', '==', fbUser.uid), limit(50))
      );
      let revokedOthers = 0;
      for (const d of snap.docs) {
        if (d.id === keepSessionId) continue;
        if (!d.data().revokedAtMs) {
          await updateDoc(d.ref, { revokedAtMs: nowMs, updatedAt: serverTimestamp() });
          invalidateSessionStatusCache(d.id);
          revokedOthers += 1;
        }
      }
      // Also bump sessionInvalidBeforeMs to invalidate other Firebase sessions older than now-2s
      const cutoff = Math.max(0, (fbUser.authTimeMs ?? nowMs) - 500);
      const userRef = doc(db, 'users', fbUser.uid);
      const userSnap = await getDoc(userRef);
      if (userSnap.exists()) {
        await updateDoc(userRef, {
          sessionInvalidBeforeMs: cutoff,
          updatedAt: serverTimestamp(),
        });
      }
      const staffRef = doc(db, 'adminStaff', fbUser.uid);
      const staffSnap = await getDoc(staffRef);
      if (staffSnap.exists()) {
        await updateDoc(staffRef, {
          sessionInvalidBeforeMs: cutoff,
          updatedAt: serverTimestamp(),
        });
      }
      res.json({
        ok: true,
        revokedOthers,
        message: 'পাসওয়ার্ড আপডেট হয়েছে এবং অন্যান্য সব ডিভাইস থেকে লগআউট করা হয়েছে।',
      });
    } catch {
      res.status(500).json({ ok: false, message: 'অন্য সেশন বাতিল করা যায়নি।' });
    }
  });

  // ---------------------------------------------------------------------------
  // 4. Optional Authenticator-App TOTP 2FA (Enrol, Confirm, Verify, Disable)
  // ---------------------------------------------------------------------------
  app.get('/api/auth/2fa/status', async (req: Request, res: Response) => {
    const fbUser = await lookupFirebaseTokenUser(firebaseConfig, extractBearer(req));
    if (!fbUser) {
      res.status(401).json({ ok: false, errorCode: 'UNAUTHORIZED' });
      return;
    }
    try {
      const { db } = await getBackendService();
      const snap = await getDoc(doc(db, 'userSecurity', fbUser.uid));
      if (!snap.exists()) {
        res.json({ ok: true, enabled: false, recoveryCodesRemaining: 0, enrolledAtIso: null });
        return;
      }
      const d = snap.data();
      const hashes = Array.isArray(d.recoveryCodeHashes) ? d.recoveryCodeHashes : [];
      res.json({
        ok: true,
        enabled: Boolean(d.totpEnabled),
        recoveryCodesRemaining: hashes.length,
        enrolledAtIso:
          typeof d.enrolledAtMs === 'number' ? new Date(d.enrolledAtMs).toISOString() : null,
      });
    } catch {
      res.status(500).json({ ok: false, errorCode: '2FA_STATUS_FAILED' });
    }
  });

  app.post('/api/auth/2fa/setup/start', async (req: Request, res: Response) => {
    const fbUser = await lookupFirebaseTokenUser(firebaseConfig, extractBearer(req));
    if (!fbUser) {
      res.status(401).json({ ok: false, errorCode: 'UNAUTHORIZED', message: 'লগইন প্রয়োজন।' });
      return;
    }
    try {
      const { db } = await getBackendService();
      const [assign, userSnap, reqCtx] = await Promise.all([
        getActorTenantAssignment(db, fbUser.uid),
        getDoc(doc(db, 'users', fbUser.uid)),
        resolveRequestTenantContext(db, req),
      ]);
      const userTid = assign.tenantId ?? (userSnap.exists() ? normalizeTenantId(userSnap.data().tenantId) : null);
      const scopedTid = userTid ?? (reqCtx.notFoundSlug ? null : reqCtx.tenantId);
      const brandData = await getTenantSettingDoc(db, scopedTid, 'branding');
      const issuer =
        brandData && typeof brandData.brandName === 'string' && brandData.brandName.trim()
          ? brandData.brandName.trim()
          : 'SendX BD';

      const secretBytes = crypto.randomBytes(20);
      const secretBase32 = encodeBase32(secretBytes);
      const otpauthUri = buildOtpAuthUri({
        issuer,
        accountEmail: fbUser.email,
        secretBase32,
      });
      const qrDataUrl = await QRCode.toDataURL(otpauthUri, { width: 220, margin: 1 });

      const secRef = doc(db, 'userSecurity', fbUser.uid);
      const existing = await getDoc(secRef);
      const prev = existing.exists() ? existing.data() : {};

      await setDoc(secRef, {
        ...prev,
        uid: fbUser.uid,
        totpEnabled: Boolean(prev.totpEnabled),
        pendingTotpSecret: secretBase32,
        pendingCreatedAtMs: Date.now(),
        updatedAt: serverTimestamp(),
      });

      res.json({
        ok: true,
        manualKey: secretBase32,
        otpauthUri,
        qrDataUrl,
      });
    } catch {
      res.status(500).json({ ok: false, message: '2FA সেটআপ শুরু করা যায়নি।' });
    }
  });

  app.post('/api/auth/2fa/setup/confirm', async (req: Request, res: Response) => {
    const fbUser = await lookupFirebaseTokenUser(firebaseConfig, extractBearer(req));
    if (!fbUser) {
      res.status(401).json({ ok: false, errorCode: 'UNAUTHORIZED', message: 'লগইন প্রয়োজন।' });
      return;
    }
    const code = sanitizePlainTextField(req.body?.code, 16);
    try {
      const { db } = await getBackendService();
      const secRef = doc(db, 'userSecurity', fbUser.uid);
      const snap = await getDoc(secRef);
      if (!snap.exists() || typeof snap.data().pendingTotpSecret !== 'string') {
        res.status(400).json({
          ok: false,
          message: 'প্রথমে 2FA সেটআপ শুরু করুন।',
          messageEn: 'Start 2FA setup first.',
        });
        return;
      }

      const pendingSecret = String(snap.data().pendingTotpSecret);
      const valid = verifyTotpWithHmac({
        secretBase32: pendingSecret,
        code,
        nowMs: Date.now(),
        hmacSha1: nodeHmacSha1,
        windowSteps: 1,
      });
      if (!valid) {
        res.status(400).json({
          ok: false,
          errorCode: 'INVALID_TOTP',
          message: 'অথেনটিকেটর কোডটি সঠিক নয়। অনুগ্রহ করে বর্তমান ৬ সংখ্যার কোড দিন।',
          messageEn: 'Invalid authenticator code. Enter the current 6-digit code.',
        });
        return;
      }

      // Generate 8 one-time recovery codes (shown ONCE, stored salted SHA-256 hashed)
      const salt = crypto.randomBytes(16).toString('hex');
      const recoveryCodes: string[] = [];
      const recoveryCodeHashes: string[] = [];
      for (let i = 0; i < 8; i += 1) {
        const raw = crypto.randomBytes(4).toString('hex').toUpperCase();
        const formatted = `${raw.slice(0, 4)}-${raw.slice(4, 8)}`;
        recoveryCodes.push(formatted);
        recoveryCodeHashes.push(sha256Hex(`${salt}:${normalizeRecoveryCodeInput(formatted)}`));
      }

      const nowMs = Date.now();
      await setDoc(secRef, {
        uid: fbUser.uid,
        totpEnabled: true,
        totpSecret: pendingSecret,
        pendingTotpSecret: null,
        recoverySalt: salt,
        recoveryCodeHashes,
        enrolledAtMs: nowMs,
        updatedAt: serverTimestamp(),
      });

      // Mark ALL existing active sessions as totpVerified so enabling 2FA NEVER locks out mid-work!
      const sessSnap = await getDocs(
        query(collection(db, 'userSessions'), where('uid', '==', fbUser.uid), limit(50))
      );
      for (const s of sessSnap.docs) {
        if (!s.data().revokedAtMs) {
          await updateDoc(s.ref, { totpVerified: true, updatedAt: serverTimestamp() });
        }
      }

      res.json({
        ok: true,
        enabled: true,
        recoveryCodes,
        message: '২-ধাপ যাচাই (2FA) সফলভাবে চালু হয়েছে। রিকভারি কোডগুলো নিরাপদে সংরক্ষণ করুন।',
      });
    } catch {
      res.status(500).json({ ok: false, message: '2FA চালু করা যায়নি।' });
    }
  });

  app.post('/api/auth/2fa/verify', async (req: Request, res: Response) => {
    const fbUser = await lookupFirebaseTokenUser(firebaseConfig, extractBearer(req));
    if (!fbUser) {
      res.status(401).json({ ok: false, errorCode: 'UNAUTHORIZED', message: 'লগইন প্রয়োজন।' });
      return;
    }
    const code = sanitizePlainTextField(req.body?.code, 32);
    const sid = extractSessionId(req) || sanitizePlainTextField(req.body?.sessionId, 80);
    if (!code) {
      res.status(400).json({
        ok: false,
        message: '৬ সংখ্যার কোড বা রিকভারি কোড লিখুন।',
        messageEn: 'Enter a 6-digit code or recovery code.',
      });
      return;
    }

    try {
      const { db } = await getBackendService();
      const secRef = doc(db, 'userSecurity', fbUser.uid);
      const snap = await getDoc(secRef);
      if (!snap.exists() || !snap.data().totpEnabled || !snap.data().totpSecret) {
        res.json({ ok: true, verified: true });
        return;
      }

      const d = snap.data();
      const totpValid = verifyTotpWithHmac({
        secretBase32: String(d.totpSecret),
        code,
        nowMs: Date.now(),
        hmacSha1: nodeHmacSha1,
        windowSteps: 1,
      });

      let usedRecoveryCode = false;
      let verified = totpValid;

      if (!verified) {
        const salt = String(d.recoverySalt || '');
        const hashes: string[] = Array.isArray(d.recoveryCodeHashes)
          ? d.recoveryCodeHashes.map(String)
          : [];
        const candidateHash = sha256Hex(`${salt}:${normalizeRecoveryCodeInput(code)}`);
        const matchIdx = hashes.findIndex((h) => {
          const a = Buffer.from(h, 'utf8');
          const b = Buffer.from(candidateHash, 'utf8');
          return a.length === b.length && crypto.timingSafeEqual(a, b);
        });
        if (matchIdx >= 0) {
          verified = true;
          usedRecoveryCode = true;
          const remaining = hashes.filter((_, idx) => idx !== matchIdx);
          await updateDoc(secRef, {
            recoveryCodeHashes: remaining,
            updatedAt: serverTimestamp(),
          });
        }
      }

      if (!verified) {
        res.status(400).json({
          ok: false,
          errorCode: 'INVALID_2FA_CODE',
          message: 'কোডটি সঠিক নয় বা আগেই ব্যবহার করা হয়েছে।',
          messageEn: 'Invalid or already-used verification code.',
        });
        return;
      }

      const nowMs = Date.now();
      let activeSessionId = sid;
      if (activeSessionId) {
        const sRef = doc(db, 'userSessions', activeSessionId);
        const sSnap = await getDoc(sRef);
        if (sSnap.exists() && sSnap.data().uid === fbUser.uid && !sSnap.data().revokedAtMs) {
          await updateDoc(sRef, {
            totpVerified: true,
            lastActiveAtMs: nowMs,
            updatedAt: serverTimestamp(),
          });
        } else {
          activeSessionId = '';
        }
      }
      if (!activeSessionId) {
        activeSessionId = `sess_${crypto.randomBytes(12).toString('hex')}`;
        await setDoc(doc(db, 'userSessions', activeSessionId), {
          uid: fbUser.uid,
          portal: req.body?.portal === 'admin' ? 'admin' : 'merchant',
          deviceLabel: parseDeviceBrowserSummary(req.header('user-agent')),
          maskedIp: maskIpAddress(getClientIp(req)),
          totpVerified: true,
          createdAtMs: nowMs,
          lastActiveAtMs: nowMs,
          revokedAtMs: null,
          updatedAt: serverTimestamp(),
        });
      }

      res.json({
        ok: true,
        verified: true,
        sessionId: activeSessionId,
        usedRecoveryCode,
      });
    } catch {
      res.status(500).json({ ok: false, message: '২-ধাপ যাচাই করা যায়নি।' });
    }
  });

  app.post('/api/auth/2fa/disable', async (req: Request, res: Response) => {
    const fbUser = await lookupFirebaseTokenUser(firebaseConfig, extractBearer(req));
    if (!fbUser) {
      res.status(401).json({ ok: false, errorCode: 'UNAUTHORIZED' });
      return;
    }
    const code = sanitizePlainTextField(req.body?.code, 32);
    try {
      const { db } = await getBackendService();
      const secRef = doc(db, 'userSecurity', fbUser.uid);
      const snap = await getDoc(secRef);
      if (!snap.exists() || !snap.data().totpEnabled) {
        res.json({ ok: true, enabled: false });
        return;
      }
      const d = snap.data();
      const totpValid = verifyTotpWithHmac({
        secretBase32: String(d.totpSecret || ''),
        code,
        nowMs: Date.now(),
        hmacSha1: nodeHmacSha1,
        windowSteps: 1,
      });
      let valid = totpValid;
      if (!valid) {
        const salt = String(d.recoverySalt || '');
        const hashes: string[] = Array.isArray(d.recoveryCodeHashes)
          ? d.recoveryCodeHashes.map(String)
          : [];
        const candidateHash = sha256Hex(`${salt}:${normalizeRecoveryCodeInput(code)}`);
        valid = hashes.includes(candidateHash);
      }
      if (!valid) {
        res.status(400).json({
          ok: false,
          message: '2FA বন্ধ করতে বর্তমান ৬ সংখ্যার কোড বা রিকভারি কোড দিন।',
          messageEn: 'Provide a valid 6-digit code or recovery code to disable 2FA.',
        });
        return;
      }

      await setDoc(secRef, {
        uid: fbUser.uid,
        totpEnabled: false,
        totpSecret: null,
        pendingTotpSecret: null,
        recoverySalt: null,
        recoveryCodeHashes: [],
        enrolledAtMs: null,
        updatedAt: serverTimestamp(),
      });
      res.json({ ok: true, enabled: false, message: '২-ধাপ যাচাই (2FA) বন্ধ করা হয়েছে।' });
    } catch {
      res.status(500).json({ ok: false, message: '2FA বন্ধ করা যায়নি।' });
    }
  });

  // ---------------------------------------------------------------------------
  // 5. Owner Security Settings, Account Unlock & 2FA Reset
  // ---------------------------------------------------------------------------
  app.get('/api/admin/security/settings', async (req: Request, res: Response) => {
    const actor = await requireAdminActorOrSend(req, res, firebaseConfig, getBackendService, {
      ownerOnly: true,
    });
    if (!actor) return;
    try {
      const { db } = await getBackendService();
      const [rawSecDoc, payCfgDoc, settings, guardsSnap, secSnap, staffSnap] = await Promise.all([
        getTenantSettingDoc(db, actor.tenantId, 'security'),
        getTenantSettingDoc(db, actor.tenantId, 'paymentConfig'),
        getLiveSecuritySettings(getBackendService, actor.tenantId),
        getDocs(query(collection(db, 'loginGuards'), limit(100))),
        getDocs(query(collection(db, 'userSecurity'), limit(200))),
        actor.tenantId
          ? getDocs(query(collection(db, 'adminStaff'), where('tenantId', '==', actor.tenantId), limit(100)))
          : getDocs(query(collection(db, 'adminStaff'), limit(100))),
      ]);

      const pvBaseUrl =
        payCfgDoc && typeof payCfgDoc.baseUrl === 'string' ? payCfgDoc.baseUrl.trim() : '';
      const rawStoredCanonical =
        rawSecDoc && typeof rawSecDoc.canonicalUrl === 'string'
          ? rawSecDoc.canonicalUrl.trim()
          : '';
      const canonicalCheck = validateCanonicalShopUrl(rawStoredCanonical, pvBaseUrl);

      let effectiveSettings = settings;
      let invalidCanonicalCleared: { previousUrl: string; reasonBn: string } | null = null;
      if (rawStoredCanonical && !canonicalCheck.valid) {
        effectiveSettings = {
          ...settings,
          canonicalUrl: '',
          canonicalUrlLocked: false,
        };
        await setTenantSettingDoc(db, actor.tenantId, 'security', {
          ...effectiveSettings,
          updatedAt: serverTimestamp(),
        }).catch(() => {});
        invalidateSecurityCache(actor.tenantId);
        invalidCanonicalCleared = {
          previousUrl: rawStoredCanonical,
          reasonBn:
            canonicalCheck.reasonBn ||
            'পূর্বে সংরক্ষিত অবৈধ Canonical URL স্বয়ংক্রিয়ভাবে মুছে ফেলা হয়েছে।',
        };
      }

      const nowMs = Date.now();
      const lockedAccounts: LockedAccountEntry[] = [];
      for (const g of guardsSnap.docs) {
        const d = g.data();
        if (!evaluateTenantBoundary(actor.tenantId, d.tenantId).allowed) continue;
        const lockedUntilMs = typeof d.lockedUntilMs === 'number' ? d.lockedUntilMs : 0;
        if (lockedUntilMs > nowMs) {
          lockedAccounts.push({
            id: g.id,
            kind: d.kind === 'ip' ? 'ip' : 'email',
            maskedTarget: String(d.maskedTarget || g.id),
            failedCount: Number(d.failedCount || 0),
            lockedUntilMs,
            lastFailedAtMs: Number(d.lastFailedAtMs || nowMs),
          });
        }
      }
      lockedAccounts.sort((a, b) => b.lockedUntilMs - a.lockedUntilMs);

      const scopedStaffDocs = staffSnap.docs.filter((s) =>
        evaluateTenantBoundary(actor.tenantId, s.data().tenantId).allowed
      );
      const scopedStaffUids = new Set(scopedStaffDocs.map((s) => s.id));
      const allTwoFaIds = secSnap.docs
        .filter((s) => s.data().totpEnabled === true)
        .map((s) => s.id);
      const twoFaUserIds = actor.tenantId
        ? allTwoFaIds.filter((uid) => uid === actor.uid || scopedStaffUids.has(uid))
        : allTwoFaIds;
      const staffList = scopedStaffDocs.map((s) => ({
        uid: s.id,
        name: String(s.data().name || ''),
        maskedEmail: maskEmailForAudit(String(s.data().email || '')),
        totpEnabled: twoFaUserIds.includes(s.id),
      }));

      res.json({
        ok: true,
        settings: effectiveSettings,
        lockedAccounts,
        twoFaUserIds,
        staffList,
        recommendedShopUrl:
          APP_ENVIRONMENT === 'production'
            ? DEFAULT_PRODUCTION_FRONTEND_URL
            : DEFAULT_TEST_FRONTEND_URL,
        payVerifyBaseUrl: pvBaseUrl,
        invalidCanonicalCleared,
      });
    } catch {
      res.status(500).json({ ok: false, message: 'নিরাপত্তা সেটিংস লোড করা যায়নি।' });
    }
  });

  app.post('/api/admin/security/settings', async (req: Request, res: Response) => {
    const actor = await requireAdminActorOrSend(req, res, firebaseConfig, getBackendService, {
      ownerOnly: true,
    });
    if (!actor) return;

    try {
      const { db } = await getBackendService();
      const [prev, payCfgDoc] = await Promise.all([
        getLiveSecuritySettings(getBackendService, actor.tenantId),
        getTenantSettingDoc(db, actor.tenantId, 'paymentConfig'),
      ]);
      const pvBaseUrl =
        payCfgDoc && typeof payCfgDoc.baseUrl === 'string' ? payCfgDoc.baseUrl.trim() : '';
      const body = (req.body ?? {}) as Record<string, unknown>;

      const secretRef = actor.tenantId
        ? doc(db, 'serverSecrets', `tenant_${actor.tenantId}_securitySecrets`)
        : doc(db, 'settings', 'securitySecrets');

      const rawCaptchaSecret =
        typeof body.captchaSecretKey === 'string' ? body.captchaSecretKey.trim() : '';
      let captchaSecretConfigured = prev.captchaSecretConfigured;
      let captchaSecretMasked = prev.captchaSecretMasked;

      if (rawCaptchaSecret.length >= 6) {
        await setDoc(secretRef, {
          tenantId: actor.tenantId,
          captchaSecretKey: rawCaptchaSecret.slice(0, 256),
          updatedAt: serverTimestamp(),
        });
        captchaSecretConfigured = true;
        captchaSecretMasked = maskSecretValue(rawCaptchaSecret);
      } else if (body.clearCaptchaSecret === true) {
        await setDoc(secretRef, {
          tenantId: actor.tenantId,
          captchaSecretKey: '',
          updatedAt: serverTimestamp(),
        });
        captchaSecretConfigured = false;
        captchaSecretMasked = '';
      }

      const nextCanonicalRaw =
        typeof body.canonicalUrl === 'string' ? body.canonicalUrl.trim() : prev.canonicalUrl;
      const canonicalValidation = validateCanonicalShopUrl(nextCanonicalRaw, pvBaseUrl);
      if (!canonicalValidation.valid) {
        res.status(400).json({
          ok: false,
          errorCode: canonicalValidation.isWorkerOrGatewayUrl
            ? 'FORBIDDEN_CANONICAL_DOMAIN'
            : 'INVALID_CANONICAL_URL',
          message:
            canonicalValidation.reasonBn ||
            'কাস্টম ডোমেইন অবশ্যই বৈধ https:// শপ URL হতে হবে।',
          messageEn: 'Custom domain must be a valid shop frontend https:// URL (not workers.dev or PayVerify).',
        });
        return;
      }

      const nextCanonical = canonicalValidation.normalized;
      const next = sanitizeSecuritySettings({
        ...prev,
        ...body,
        rateLimits: {
          ...prev.rateLimits,
          ...((body.rateLimits as Record<string, unknown>) ?? {}),
        },
        captchaSecretConfigured,
        captchaSecretMasked,
        canonicalUrl: nextCanonical,
        canonicalUrlLocked: Boolean(nextCanonical),
      });

      await setTenantSettingDoc(db, actor.tenantId, 'security', {
        ...next,
        updatedAt: serverTimestamp(),
      });
      invalidateSecurityCache(actor.tenantId);

      await writeAdminAudit(db, {
        category: 'security',
        action: 'update_security_settings',
        detailBn: `নিরাপত্তা সেটিংস আপডেট করা হয়েছে (লকআউট: ${next.maxFailedAttempts} ব্যর্থতা / ${next.lockoutMinutes} মি., কাস্টম ডোমেইন: ${next.canonicalUrl || 'ডিফল্ট'})।`,
        targetId: actor.tenantId ? `tenantSettings/${actor.tenantId}_security` : 'settings/security',
        tenantId: actor.tenantId,
        actorRole: 'owner',
        adminUid: actor.uid,
        adminName: actor.name,
        adminEmail: actor.email,
      });

      res.json({
        ok: true,
        settings: next,
        message: 'নিরাপত্তা সেটিংস সংরক্ষিত হয়েছে।',
      });
    } catch {
      res.status(500).json({ ok: false, message: 'নিরাপত্তা সেটিংস সংরক্ষণ করা যায়নি।' });
    }
  });

  app.post('/api/admin/security/unlock-account', async (req: Request, res: Response) => {
    const actor = await requireAdminActorOrSend(req, res, firebaseConfig, getBackendService, {
      ownerOnly: true,
    });
    if (!actor) return;
    const guardId = sanitizePlainTextField(req.body?.guardId, 120);
    if (!guardId) {
      res.status(400).json({ ok: false, message: 'লক আইডি প্রয়োজন।' });
      return;
    }
    try {
      const { db } = await getBackendService();
      const ref = doc(db, 'loginGuards', guardId);
      const snap = await getDoc(ref);
      if (snap.exists()) {
        const boundary = evaluateTenantBoundary(actor.tenantId, snap.data().tenantId);
        if (!boundary.allowed) {
          await recordCrossTenantProbeAnd404(db, res, {
            actorUid: actor.uid,
            actorEmail: actor.email,
            actorTenantId: actor.tenantId,
            targetResource: `loginGuards/${guardId}`,
            targetTenantId: normalizeTenantId(snap.data().tenantId),
          });
          return;
        }
      }
      const maskedTarget = snap.exists() ? String(snap.data().maskedTarget || guardId) : guardId;
      await deleteDoc(ref);

      await writeAdminAudit(db, {
        category: 'security',
        action: 'unlock_login_guard',
        detailBn: `মালিক সাময়িক লগইন লক খুলে দিয়েছেন (${maskedTarget})।`,
        targetId: guardId,
        tenantId: actor.tenantId,
        actorRole: 'owner',
        adminUid: actor.uid,
        adminName: actor.name,
        adminEmail: actor.email,
      });
      res.json({ ok: true, message: 'অ্যাকাউন্টের সাময়িক লক খোলা হয়েছে।' });
    } catch {
      res.status(500).json({ ok: false, message: 'লক খোলা যায়নি।' });
    }
  });

  app.post('/api/admin/security/reset-user-2fa', async (req: Request, res: Response) => {
    const actor = await requireAdminActorOrSend(req, res, firebaseConfig, getBackendService, {
      ownerOnly: true,
    });
    if (!actor) return;

    const targetUid = sanitizePlainTextField(req.body?.targetUid, 128);
    const reason = sanitizePlainTextField(req.body?.reason, 300);
    const identityVerified = req.body?.identityVerified === true;

    if (!targetUid) {
      res.status(400).json({ ok: false, message: 'টার্গেট ইউজার নির্বাচন করুন।' });
      return;
    }
    const reasonCheck = validateMandatoryReason(reason);
    if (!reasonCheck.ok) {
      res.status(400).json({ ok: false, message: reasonCheck.errorBn });
      return;
    }
    if (!identityVerified) {
      res.status(400).json({
        ok: false,
        message: '2FA রিসেটের আগে মালিকের পরিচয় যাচাই নিশ্চিতকরণ টিক দিন।',
      });
      return;
    }

    try {
      const { db } = await getBackendService();
      const [userSnap, staffSnap, assign] = await Promise.all([
        getDoc(doc(db, 'users', targetUid)),
        getDoc(doc(db, 'adminStaff', targetUid)),
        getActorTenantAssignment(db, targetUid),
      ]);
      const targetTenantId =
        assign.tenantId ??
        (staffSnap.exists()
          ? normalizeTenantId(staffSnap.data().tenantId)
          : userSnap.exists()
            ? normalizeTenantId(userSnap.data().tenantId)
            : null);

      const boundary = evaluateTenantBoundary(actor.tenantId, targetTenantId);
      if (!boundary.allowed) {
        await recordCrossTenantProbeAnd404(db, res, {
          actorUid: actor.uid,
          actorEmail: actor.email,
          actorTenantId: actor.tenantId,
          targetResource: `userSecurity/${targetUid}`,
          targetTenantId,
        });
        return;
      }

      await setDoc(doc(db, 'userSecurity', targetUid), {
        uid: targetUid,
        totpEnabled: false,
        totpSecret: null,
        pendingTotpSecret: null,
        recoverySalt: null,
        recoveryCodeHashes: [],
        enrolledAtMs: null,
        resetByOwnerAtMs: Date.now(),
        updatedAt: serverTimestamp(),
      });

      const targetEmail = String(
        staffSnap.exists()
          ? staffSnap.data().email || ''
          : userSnap.exists()
            ? userSnap.data().email || ''
            : targetUid
      );

      await writeAdminAudit(db, {
        category: 'security',
        action: 'owner_reset_2fa',
        detailBn: `মালিক ${maskEmailForAudit(targetEmail)}-এর 2FA রিসেট করেছেন (পরিচয় যাচাই নিশ্চিত)।`,
        reason: reasonCheck.value,
        targetId: targetUid,
        tenantId: actor.tenantId,
        actorRole: 'owner',
        adminUid: actor.uid,
        adminName: actor.name,
        adminEmail: actor.email,
      });

      res.json({ ok: true, message: 'ব্যবহারকারীর 2FA সফলভাবে রিসেট করা হয়েছে।' });
    } catch {
      res.status(500).json({ ok: false, message: '2FA রিসেট করা যায়নি।' });
    }
  });

  // ---------------------------------------------------------------------------
  // 6. Platform Owner Backup Export, Preview & Safe Restore (Strictly Platform Owner)
  // ---------------------------------------------------------------------------
  app.get('/api/admin/backup/meta', async (req: Request, res: Response) => {
    const actor = await requireAdminActorOrSend(req, res, firebaseConfig, getBackendService, {
      platformOwnerOnly: true,
    });
    if (!actor) return;
    try {
      const { db } = await getBackendService();
      const [metaSnap, sec] = await Promise.all([
        getDoc(doc(db, 'settings', 'backupMeta')),
        getLiveSecuritySettings(getBackendService, null),
      ]);
      const d = metaSnap.exists() ? metaSnap.data() : {};
      const lastBackupAtMs = typeof d.lastBackupAtMs === 'number' ? d.lastBackupAtMs : null;
      const overdue = isBackupOverdue(lastBackupAtMs, sec.backupReminderInterval, Date.now());
      res.json({
        ok: true,
        lastBackupAtMs,
        lastBackupAtIso: lastBackupAtMs ? new Date(lastBackupAtMs).toISOString() : null,
        lastBackupByName: typeof d.lastBackupByName === 'string' ? d.lastBackupByName : null,
        totalBackups: typeof d.totalBackups === 'number' ? d.totalBackups : 0,
        lastRestoreAtIso:
          typeof d.lastRestoreAtMs === 'number' ? new Date(d.lastRestoreAtMs).toISOString() : null,
        reminderInterval: sec.backupReminderInterval,
        overdue,
      });
    } catch {
      res.status(500).json({ ok: false, message: 'ব্যাকআপ তথ্য লোড করা যায়নি।' });
    }
  });

  app.get('/api/admin/backup/export', async (req: Request, res: Response) => {
    const actor = await requireAdminActorOrSend(req, res, firebaseConfig, getBackendService, {
      platformOwnerOnly: true,
    });
    if (!actor) return;

    try {
      const { db } = await getBackendService();
      const brandSnap = await getDoc(doc(db, 'settings', 'branding'));
      const brandName =
        brandSnap.exists() && typeof brandSnap.data().brandName === 'string'
          ? brandSnap.data().brandName.trim()
          : 'SendX BD';

      const collectionsData: Partial<Record<BackupCollectionName, BackupDocumentItem[]>> = {};

      // Fetch flat collections safely
      const flatCollections: BackupCollectionName[] = [
        'plans',
        'users',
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
      ];

      for (const colName of flatCollections) {
        const snap = await getDocs(query(collection(db, colName), limit(2000)));
        collectionsData[colName] = snap.docs.map((d) => ({
          id: d.id,
          data: stripSecretsFromBackupDoc(
            colName,
            serializeForBackup(d.data()) as Record<string, unknown>
          ),
        }));
      }

      // Fetch wallet ledger entries per user (preserving composite doc id `${uid}__${entryId}`)
      const ledgerItems: BackupDocumentItem[] = [];
      for (const userItem of collectionsData.users ?? []) {
        const lSnap = await getDocs(
          query(collection(db, 'wallets', userItem.id, 'ledger'), limit(500))
        );
        for (const ld of lSnap.docs) {
          ledgerItems.push({
            id: `${userItem.id}__${ld.id}`,
            data: stripSecretsFromBackupDoc(
              'ledger',
              serializeForBackup({ ...ld.data(), _walletUid: userItem.id, _entryId: ld.id }) as Record<
                string,
                unknown
              >
            ),
          });
        }
      }
      collectionsData.ledger = ledgerItems;

      // Fetch non-secret settings docs ONLY (NEVER paymentConfig or securitySecrets!)
      const settingsItems: BackupDocumentItem[] = [];
      for (const sId of BACKUP_SETTINGS_DOCS) {
        const sSnap = await getDoc(doc(db, 'settings', sId));
        if (sSnap.exists()) {
          settingsItems.push({
            id: sId,
            data: stripSecretsFromBackupDoc(
              'settings',
              serializeForBackup(sSnap.data()) as Record<string, unknown>
            ),
          });
        }
      }
      collectionsData.settings = settingsItems;

      const nowMs = Date.now();
      const exportedAtIso = new Date(nowMs).toISOString();
      const metaRef = doc(db, 'settings', 'backupMeta');
      const prevMeta = await getDoc(metaRef);
      const prevCount = prevMeta.exists() ? Number(prevMeta.data().totalBackups || 0) : 0;

      await setDoc(
        metaRef,
        {
          lastBackupAtMs: nowMs,
          lastBackupByUid: actor.uid,
          lastBackupByName: actor.name,
          totalBackups: prevCount + 1,
          updatedAt: serverTimestamp(),
        },
        { merge: true }
      );

      await writeAdminAudit(db, {
        category: 'security',
        action: 'owner_backup_export',
        detailBn: `মালিক পূর্ণ ব্যাকআপ ডাউনলোড করেছেন (${Object.values(collectionsData).reduce((s, a) => s + (a?.length ?? 0), 0)}টি রেকর্ড, কোনো সিক্রেট অন্তর্ভুক্ত নয়)।`,
        targetId: 'settings/backupMeta',
        actorRole: 'owner',
        adminUid: actor.uid,
        adminName: actor.name,
        adminEmail: actor.email,
      });

      const dateStr = getTodayDateKey();
      const payload = {
        schemaVersion: BACKUP_SCHEMA_VERSION,
        exportedAtIso,
        brandName,
        secretsReentryNoticeBn: BACKUP_SECRETS_REENTRY_NOTICE_BN,
        secretsReentryNoticeEn: BACKUP_SECRETS_REENTRY_NOTICE_EN,
        collections: collectionsData,
      };

      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="sendx-backup-${dateStr}.json"`
      );
      res.send(JSON.stringify(payload, null, 2));
    } catch {
      res.status(500).json({ ok: false, message: 'ব্যাকআপ তৈরি করা যায়নি।' });
    }
  });

  app.post('/api/admin/backup/preview', async (req: Request, res: Response) => {
    const actor = await requireAdminActorOrSend(req, res, firebaseConfig, getBackendService, {
      platformOwnerOnly: true,
    });
    if (!actor) return;

    const validated = validateBackupPayload(req.body?.backup);
    if (!validated.ok) {
      res.status(400).json({
        ok: false,
        message: validated.messageBn,
        messageEn: validated.messageEn,
      });
      return;
    }

    try {
      const { db } = await getBackendService();
      const existingIds: Partial<Record<BackupCollectionName, Set<string>>> = {};

      for (const colName of BACKUP_COLLECTIONS) {
        if (!validated.payload.collections[colName]) continue;
        if (colName === 'settings') {
          const set = new Set<string>();
          for (const sId of BACKUP_SETTINGS_DOCS) {
            const snap = await getDoc(doc(db, 'settings', sId));
            if (snap.exists()) set.add(sId);
          }
          existingIds.settings = set;
        } else if (colName === 'ledger') {
          const set = new Set<string>();
          const uSnap = await getDocs(query(collection(db, 'users'), limit(500)));
          for (const u of uSnap.docs) {
            const lSnap = await getDocs(query(collection(db, 'wallets', u.id, 'ledger'), limit(500)));
            for (const ld of lSnap.docs) set.add(`${u.id}__${ld.id}`);
          }
          existingIds.ledger = set;
        } else {
          const snap = await getDocs(query(collection(db, colName), limit(2000)));
          existingIds[colName] = new Set(snap.docs.map((d) => d.id));
        }
      }

      const preview = computeRestorePreview(validated.payload, existingIds);
      res.json({
        ok: true,
        exportedAtIso: validated.payload.exportedAtIso,
        brandName: validated.payload.brandName,
        secretsReentryNoticeBn: validated.payload.secretsReentryNoticeBn,
        secretsReentryNoticeEn: validated.payload.secretsReentryNoticeEn,
        preview,
      });
    } catch {
      res.status(500).json({ ok: false, message: 'রিস্টোর প্রিভিউ তৈরি করা যায়নি।' });
    }
  });

  app.post('/api/admin/backup/restore', async (req: Request, res: Response) => {
    const actor = await requireAdminActorOrSend(req, res, firebaseConfig, getBackendService, {
      platformOwnerOnly: true,
    });
    if (!actor) return;

    const validated = validateBackupPayload(req.body?.backup);
    if (!validated.ok) {
      res.status(400).json({
        ok: false,
        message: validated.messageBn,
        messageEn: validated.messageEn,
      });
      return;
    }

    const modes = (req.body?.collectionModes ?? {}) as Record<string, string>;
    const confirmText = sanitizePlainTextField(req.body?.confirmText, 32).toUpperCase();
    const hasReplace = Object.values(modes).some((m) => m === 'replace');
    if (hasReplace && confirmText !== 'RESTORE') {
      res.status(400).json({
        ok: false,
        message: 'রিপ্লেস মোডে রিস্টোর করতে নিশ্চিতকরণ বক্সে RESTORE লিখুন।',
        messageEn: 'Type RESTORE to confirm replace mode.',
      });
      return;
    }

    try {
      const { db } = await getBackendService();
      const summary: Record<string, { mode: string; written: number; skipped: number }> = {};

      for (const colName of BACKUP_COLLECTIONS) {
        const items = validated.payload.collections[colName];
        if (!items || items.length === 0) continue;
        const mode = modes[colName];
        if (mode !== 'merge' && mode !== 'replace') continue;

        let written = 0;
        let skipped = 0;

        if (colName === 'settings') {
          for (const item of items) {
            if (!(BACKUP_SETTINGS_DOCS as readonly string[]).includes(item.id)) {
              skipped += 1;
              continue;
            }
            const ref = doc(db, 'settings', item.id);
            const existing = await getDoc(ref);
            if (mode === 'merge' && existing.exists()) {
              skipped += 1;
              continue;
            }
            const cleanData = stripSecretsFromBackupDoc('settings', item.data);
            await setDoc(ref, deserializeFromBackup(cleanData) as Record<string, unknown>, {
              merge: mode === 'merge',
            });
            written += 1;
          }
          invalidateSecurityCache();
          invalidateMaintenanceCache();
        } else if (colName === 'ledger') {
          // Ledger entries are ALWAYS deduplicated by ID so spent wallet balance is NEVER double-credited!
          for (const item of items) {
            const parts = item.id.split('__');
            const walletUid =
              typeof item.data._walletUid === 'string' ? item.data._walletUid : parts[0];
            const entryId =
              typeof item.data._entryId === 'string' ? item.data._entryId : parts.slice(1).join('__');
            if (!walletUid || !entryId) {
              skipped += 1;
              continue;
            }
            const ref = doc(db, 'wallets', walletUid, 'ledger', entryId);
            const existing = await getDoc(ref);
            if (existing.exists()) {
              skipped += 1;
              continue;
            }
            const clean = { ...stripSecretsFromBackupDoc('ledger', item.data) };
            delete clean._walletUid;
            delete clean._entryId;
            await setDoc(ref, deserializeFromBackup(clean) as Record<string, unknown>);
            written += 1;
          }
        } else {
          // Flat collections (Note: live `messages` queue is NEVER in BACKUP_COLLECTIONS so claimed jobs are completely untouched!)
          if (mode === 'replace') {
            const incomingIdSet = new Set(items.map((i) => i.id));
            const existingSnap = await getDocs(query(collection(db, colName), limit(2000)));
            for (const ex of existingSnap.docs) {
              // Never delete the currently active owner user or adminAudits (immutable)
              if (colName === 'users' && ex.id === actor.uid) continue;
              if (colName === 'adminAudits') continue;
              if (!incomingIdSet.has(ex.id)) {
                await deleteDoc(ex.ref).catch(() => {});
              }
            }
          }

          for (const item of items) {
            const ref = doc(db, colName, item.id);
            const existing = await getDoc(ref);
            if (mode === 'merge' && existing.exists()) {
              skipped += 1;
              continue;
            }
            if (colName === 'adminAudits' && existing.exists()) {
              skipped += 1;
              continue;
            }
            const clean = stripSecretsFromBackupDoc(colName, item.data);
            // If restoring users, never resurrect a higher smsBalance if existing ledger already spent it
            if (colName === 'users' && existing.exists() && mode === 'replace') {
              const curBal = Number(existing.data().smsBalance ?? 0);
              const incBal = Number(clean.smsBalance ?? 0);
              if (Number.isFinite(curBal) && Number.isFinite(incBal) && curBal < incBal) {
                clean.smsBalance = curBal;
              }
            }
            await setDoc(ref, deserializeFromBackup(clean) as Record<string, unknown>);
            written += 1;
          }
        }

        summary[colName] = { mode, written, skipped };
      }

      const totalWritten = Object.values(summary).reduce((s, r) => s + r.written, 0);
      await setDoc(
        doc(db, 'settings', 'backupMeta'),
        {
          lastRestoreAtMs: Date.now(),
          lastRestoreByUid: actor.uid,
          lastRestoreByName: actor.name,
          updatedAt: serverTimestamp(),
        },
        { merge: true }
      );

      await writeAdminAudit(db, {
        category: 'security',
        action: 'owner_backup_restore',
        detailBn: `মালিক ব্যাকআপ রিস্টোর সম্পন্ন করেছেন (${totalWritten}টি রেকর্ড পুনরুদ্ধার হয়েছে, সক্রিয় SMS কিউ অপরিবর্তিত)।`,
        targetId: 'settings/backupMeta',
        actorRole: 'owner',
        adminUid: actor.uid,
        adminName: actor.name,
        adminEmail: actor.email,
      });

      res.json({
        ok: true,
        summary,
        totalWritten,
        message: `রিস্টোর সম্পন্ন হয়েছে (${totalWritten}টি রেকর্ড যুক্ত/হালনাগাদ হয়েছে)।`,
      });
    } catch {
      res.status(500).json({ ok: false, message: 'রিস্টোর প্রক্রিয়া সম্পন্ন করা যায়নি।' });
    }
  });

  // ---------------------------------------------------------------------------
  // 7. Merchant Data Export & Account Deletion Request + Owner Approval
  // ---------------------------------------------------------------------------
  app.get('/api/customer/export-my-data', async (req: Request, res: Response) => {
    const fbUser = await lookupFirebaseTokenUser(firebaseConfig, extractBearer(req));
    if (!fbUser) {
      res.status(401).json({ ok: false, errorCode: 'UNAUTHORIZED', message: 'লগইন প্রয়োজন।' });
      return;
    }
    try {
      const { db } = await getBackendService();
      const [userSnap, webSnap, contactSnap, tplSnap, msgSnap, ledgerSnap] = await Promise.all([
        getDoc(doc(db, 'users', fbUser.uid)),
        getDocs(query(collection(db, 'websites'), where('userId', '==', fbUser.uid), limit(200))),
        getDocs(query(collection(db, 'contacts'), where('userId', '==', fbUser.uid), limit(2000))),
        getDocs(query(collection(db, 'templates'), where('userId', '==', fbUser.uid), limit(500))),
        getDocs(query(collection(db, 'messages'), where('userId', '==', fbUser.uid), limit(1000))),
        getDocs(query(collection(db, 'wallets', fbUser.uid, 'ledger'), limit(1000))),
      ]);

      const maskPhone = (p: string) =>
        p.length >= 7 ? `${p.slice(0, 3)}****${p.slice(-3)}` : '****';

      const exportData = {
        exportedAtIso: new Date().toISOString(),
        profile: userSnap.exists()
          ? stripSecretsFromBackupDoc(
              'users',
              serializeForBackup(userSnap.data()) as Record<string, unknown>
            )
          : null,
        websites: webSnap.docs.map((d) => ({
          id: d.id,
          name: d.data().name,
          domain: d.data().domain,
        })),
        contacts: contactSnap.docs.map((d) => ({
          name: d.data().name,
          phone: d.data().phone,
          optedOut: Boolean(d.data().optedOut),
        })),
        templates: tplSnap.docs.map((d) => ({
          title: d.data().title,
          body: d.data().body,
        })),
        messages: msgSnap.docs.map((d) => ({
          recipientMasked: maskPhone(String(d.data().recipient || '')),
          parts: d.data().parts,
          status: d.data().status,
          createdAtIso: toMillis(d.data().createdAt)
            ? new Date(toMillis(d.data().createdAt)!).toISOString()
            : null,
        })),
        ledger: ledgerSnap.docs.map((d) => ({
          type: d.data().type,
          amount: d.data().amount,
          balanceAfter: d.data().balanceAfter,
          reason: d.data().reason,
          createdAtIso: toMillis(d.data().createdAt)
            ? new Date(toMillis(d.data().createdAt)!).toISOString()
            : null,
        })),
      };

      const format = req.query.format === 'csv' ? 'csv' : 'json';
      const dateStr = getTodayDateKey();
      if (format === 'csv') {
        const csvLines = ['Section,Field1,Field2,Field3,Field4'];
        const esc = (v: unknown) => {
          let s = String(v ?? '').replace(/\r?\n/g, ' ');
          if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
          return `"${s.replace(/"/g, '""')}"`;
        };
        for (const w of exportData.websites) {
          csvLines.push(['Website', w.name, w.domain, '', ''].map(esc).join(','));
        }
        for (const c of exportData.contacts) {
          csvLines.push(['Contact', c.name, c.phone, c.optedOut ? 'Opt-out' : 'Active', ''].map(esc).join(','));
        }
        for (const t of exportData.templates) {
          csvLines.push(['Template', t.title, t.body, '', ''].map(esc).join(','));
        }
        for (const m of exportData.messages) {
          csvLines.push(['Message', m.recipientMasked, m.parts, m.status, m.createdAtIso ?? ''].map(esc).join(','));
        }
        for (const l of exportData.ledger) {
          csvLines.push(['Ledger', l.type, l.amount, l.balanceAfter, l.reason].map(esc).join(','));
        }
        res.setHeader('Content-Type', 'text/csv; charset=utf-8');
        res.setHeader(
          'Content-Disposition',
          `attachment; filename="sendx-my-data-${dateStr}.csv"`
        );
        res.send('\uFEFF' + csvLines.join('\n'));
        return;
      }

      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="sendx-my-data-${dateStr}.json"`
      );
      res.send(JSON.stringify(exportData, null, 2));
    } catch {
      res.status(500).json({ ok: false, message: 'ডেটা এক্সপোর্ট করা যায়নি।' });
    }
  });

  app.get('/api/customer/deletion-request', async (req: Request, res: Response) => {
    const fbUser = await lookupFirebaseTokenUser(firebaseConfig, extractBearer(req));
    if (!fbUser) {
      res.status(401).json({ ok: false, errorCode: 'UNAUTHORIZED' });
      return;
    }
    try {
      const { db } = await getBackendService();
      const snap = await getDoc(doc(db, 'dataDeletionRequests', fbUser.uid));
      res.json({ ok: true, request: snap.exists() ? { id: snap.id, ...snap.data() } : null });
    } catch {
      res.status(500).json({ ok: false });
    }
  });

  app.post('/api/customer/deletion-request', async (req: Request, res: Response) => {
    const fbUser = await lookupFirebaseTokenUser(firebaseConfig, extractBearer(req));
    if (!fbUser) {
      res.status(401).json({ ok: false, errorCode: 'UNAUTHORIZED', message: 'লগইন প্রয়োজন।' });
      return;
    }
    const reason = sanitizePlainTextField(req.body?.reason, 300) || 'গ্রাহক অ্যাকাউন্ট মুছে ফেলার অনুরোধ';
    try {
      const { db } = await getBackendService();
      const userSnap = await getDoc(doc(db, 'users', fbUser.uid));
      const userName = userSnap.exists() ? String(userSnap.data().name || fbUser.email) : fbUser.email;
      const userTenantId = userSnap.exists() ? normalizeTenantId(userSnap.data().tenantId) : null;
      const nowIso = new Date().toISOString();
      await setDoc(doc(db, 'dataDeletionRequests', fbUser.uid), {
        tenantId: userTenantId,
        userId: fbUser.uid,
        userName,
        maskedEmail: maskEmailForAudit(fbUser.email),
        reason,
        status: 'pending',
        requestedAtIso: nowIso,
        processedAtIso: null,
        processedByName: null,
        updatedAt: serverTimestamp(),
      });
      res.json({
        ok: true,
        message:
          'অ্যাকাউন্ট মুছে ফেলার অনুরোধ জমা হয়েছে। মালিক অনুমোদন করলে ব্যক্তিগত তথ্য অ্যানোনিমাইজ করা হবে (আইনগত পেমেন্ট ও লেজার রেকর্ড মাস্কড পরিচয়ে সংরক্ষিত থাকবে)।',
      });
    } catch {
      res.status(500).json({ ok: false, message: 'অনুরোধ জমা দেওয়া যায়নি।' });
    }
  });

  app.get('/api/admin/deletion-requests', async (req: Request, res: Response) => {
    const actor = await requireAdminActorOrSend(req, res, firebaseConfig, getBackendService, {
      ownerOnly: true,
    });
    if (!actor) return;
    try {
      const { db } = await getBackendService();
      const snap = actor.tenantId
        ? await getDocs(
            query(collection(db, 'dataDeletionRequests'), where('tenantId', '==', actor.tenantId), limit(100))
          )
        : await getDocs(query(collection(db, 'dataDeletionRequests'), limit(100)));
      const requests: DataDeletionRequestRecord[] = snap.docs
        .filter((d) => evaluateTenantBoundary(actor.tenantId, d.data().tenantId).allowed)
        .map((d) => ({
          id: d.id,
          userId: String(d.data().userId || d.id),
          userName: String(d.data().userName || ''),
          maskedEmail: String(d.data().maskedEmail || ''),
          reason: String(d.data().reason || ''),
          status:
            d.data().status === 'approved' || d.data().status === 'rejected'
              ? d.data().status
              : 'pending',
          requestedAtIso: String(d.data().requestedAtIso || ''),
          processedAtIso:
            typeof d.data().processedAtIso === 'string' ? d.data().processedAtIso : null,
          processedByName:
            typeof d.data().processedByName === 'string' ? d.data().processedByName : null,
        }));
      requests.sort((a, b) => (b.requestedAtIso > a.requestedAtIso ? 1 : -1));
      res.json({ ok: true, requests });
    } catch {
      res.status(500).json({ ok: false, message: 'ডেটা মুছে ফেলার অনুরোধ লোড করা যায়নি।' });
    }
  });

  app.post('/api/admin/deletion-requests/:id/approve', async (req: Request, res: Response) => {
    const actor = await requireAdminActorOrSend(req, res, firebaseConfig, getBackendService, {
      ownerOnly: true,
    });
    if (!actor) return;
    const targetUid = sanitizePlainTextField(req.params.id, 128);
    if (!targetUid || targetUid === actor.uid) {
      res.status(400).json({ ok: false, message: 'অবৈধ অনুরোধ।' });
      return;
    }

    try {
      const { db } = await getBackendService();
      const anonTag = sha256Hex(targetUid).slice(0, 8);
      const userRef = doc(db, 'users', targetUid);
      const delRef = doc(db, 'dataDeletionRequests', targetUid);
      const [userSnap, delSnap] = await Promise.all([getDoc(userRef), getDoc(delRef)]);

      const targetTenantId = userSnap.exists()
        ? normalizeTenantId(userSnap.data().tenantId)
        : delSnap.exists()
          ? normalizeTenantId(delSnap.data().tenantId)
          : null;
      const boundary = evaluateTenantBoundary(actor.tenantId, targetTenantId);
      if (!boundary.allowed) {
        await recordCrossTenantProbeAnd404(db, res, {
          actorUid: actor.uid,
          actorEmail: actor.email,
          actorTenantId: actor.tenantId,
          targetResource: `dataDeletionRequests/${targetUid}`,
          targetTenantId,
        });
        return;
      }

      if (userSnap.exists()) {
        await updateDoc(userRef, {
          name: `মুছে ফেলা গ্রাহক #${anonTag}`,
          email: `deleted_${anonTag}@anonymized.local`,
          isActive: false,
          sessionInvalidBeforeMs: Date.now(),
          anonymizedAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }

      // Delete personal data (contacts, groups, templates, websites, apiKeys, webhookConfig, sessions, 2FA)
      // while KEEPING purchases and wallet ledger records intact with masked identifier!
      const deleteOwnedDocs = async (colName: string) => {
        const snap = await getDocs(
          query(collection(db, colName), where('userId', '==', targetUid), limit(500))
        );
        for (const d of snap.docs) {
          await deleteDoc(d.ref).catch(() => {});
        }
      };
      await Promise.all([
        deleteOwnedDocs('contacts'),
        deleteOwnedDocs('contactGroups'),
        deleteOwnedDocs('templates'),
        deleteOwnedDocs('websites'),
        deleteDoc(doc(db, 'apiKeys', targetUid)).catch(() => {}),
        deleteDoc(doc(db, 'webhookConfigs', targetUid)).catch(() => {}),
        deleteDoc(doc(db, 'userSecurity', targetUid)).catch(() => {}),
      ]);

      const sessSnap = await getDocs(
        query(collection(db, 'userSessions'), where('uid', '==', targetUid), limit(50))
      );
      for (const s of sessSnap.docs) {
        await deleteDoc(s.ref).catch(() => {});
      }

      // Mask customer name/email on preserved purchase records (amounts & references remain intact!)
      const purchSnap = await getDocs(
        query(collection(db, 'purchases'), where('userId', '==', targetUid), limit(500))
      );
      for (const p of purchSnap.docs) {
        await updateDoc(p.ref, {
          userName: `মুছে ফেলা গ্রাহক #${anonTag}`,
          userEmail: `deleted_${anonTag}@anonymized.local`,
        }).catch(() => {});
      }

      await updateDoc(delRef, {
        status: 'approved',
        processedAtIso: new Date().toISOString(),
        processedByName: actor.name,
        updatedAt: serverTimestamp(),
      });

      await writeAdminAudit(db, {
        category: 'security',
        action: 'approve_customer_deletion',
        detailBn: `গ্রাহক অ্যাকাউন্ট #${anonTag} অ্যানোনিমাইজ করা হয়েছে (ব্যক্তিগত ডেটা মুছে ফেলা হয়েছে; পেমেন্ট ও লেজার রেকর্ড মাস্কড পরিচয়ে সংরক্ষিত)।`,
        targetId: targetUid,
        tenantId: actor.tenantId,
        actorRole: 'owner',
        adminUid: actor.uid,
        adminName: actor.name,
        adminEmail: actor.email,
      });

      res.json({
        ok: true,
        message: 'গ্রাহকের ব্যক্তিগত ডেটা অ্যানোনিমাইজ করা হয়েছে এবং পেমেন্ট/লেজার রেকর্ড নিরাপদে সংরক্ষিত আছে।',
      });
    } catch {
      res.status(500).json({ ok: false, message: 'অ্যাকাউন্ট অ্যানোনিমাইজ করা যায়নি।' });
    }
  });

  // ---------------------------------------------------------------------------
  // 8. Public Status Page API (/api/public/status — ZERO PII/Revenue/Numbers)
  // ---------------------------------------------------------------------------
  app.get('/api/public/status', async (req: Request, res: Response) => {
    const nowMs = Date.now();
    try {
      const { db } = await getBackendService();
      const reqCtx = await resolveRequestTenantContext(db, req);
      if (reqCtx.notFoundSlug) {
        res.status(404).json({ ok: false, errorCode: 'TENANT_NOT_FOUND', message: 'প্রোভাইডার পাওয়া যায়নি।' });
        return;
      }
      const scopedTid = reqCtx.tenantId;

      const [maint, devicesSnap, tenantMessagesSnap, pendingSnap, recentSentSnap] = await Promise.all([
        getLiveMaintenanceSettings(getBackendService, scopedTid),
        scopedTid
          ? getDocs(query(collection(db, 'gatewayDevices'), where('tenantId', '==', scopedTid), limit(50)))
          : getDocs(query(collection(db, 'gatewayDevices'), where('status', '==', 'active'), limit(50))),
        scopedTid
          ? getDocs(query(collection(db, 'messages'), where('tenantId', '==', scopedTid), limit(200)))
          : Promise.resolve(null),
        scopedTid
          ? Promise.resolve(null)
          : getDocs(query(collection(db, 'messages'), where('status', '==', 'pending'), limit(60))),
        scopedTid
          ? Promise.resolve(null)
          : getDocs(query(collection(db, 'messages'), where('status', 'in', ['sent', 'delivered']), limit(50))),
      ]);

      let onlineGatewayCount = 0;
      for (const d of devicesSnap.docs) {
        const dd = d.data();
        if (dd.status !== 'active') continue;
        if (!evaluateTenantBoundary(scopedTid, dd.tenantId).allowed) continue;
        const lastSeenMs = toMillis(dd.lastSeenAt);
        if (isDeviceOnline('active', lastSeenMs, nowMs)) {
          onlineGatewayCount += 1;
        }
      }

      let pendingCount = 0;
      let latestSentMs: number | null = null;
      if (scopedTid && tenantMessagesSnap) {
        for (const m of tenantMessagesSnap.docs) {
          const md = m.data();
          if (md.status === 'pending') pendingCount += 1;
          if (md.status === 'sent' || md.status === 'delivered') {
            const ts = toMillis(md.deliveredAt) ?? toMillis(md.sentAt) ?? toMillis(md.updatedAt);
            if (ts && (!latestSentMs || ts > latestSentMs)) {
              latestSentMs = ts;
            }
          }
        }
      } else {
        const scopedPending = (pendingSnap?.docs ?? []).filter((d) =>
          evaluateTenantBoundary(null, d.data().tenantId).allowed
        );
        pendingCount = scopedPending.length;
        for (const m of recentSentSnap?.docs ?? []) {
          if (!evaluateTenantBoundary(null, m.data().tenantId).allowed) continue;
          const ts = toMillis(m.data().deliveredAt) ?? toMillis(m.data().sentAt) ?? toMillis(m.data().updatedAt);
          if (ts && (!latestSentMs || ts > latestSentMs)) {
            latestSentMs = ts;
          }
        }
      }

      const payload: PublicStatusPayload = {
        ok: true,
        statusPagePublished: maint.statusPagePublished,
        websiteApiStatus: 'operational',
        onlineGatewayCount,
        queueWaitingBand: getQueueWaitingBand(pendingCount),
        lastSmsSentAtIso: latestSentMs ? new Date(latestSentMs).toISOString() : null,
        maintenance: {
          enabled: maint.enabled,
          messageBn: maint.messageBn,
          messageEn: maint.messageEn,
          estimatedEndIso: maint.estimatedEndIso,
        },
        plannedMaintenance: {
          active: maint.plannedBannerActive,
          bannerBn: maint.plannedBannerBn,
          bannerEn: maint.plannedBannerEn,
        },
        checkedAtIso: new Date(nowMs).toISOString(),
        checkedAtMs: nowMs,
      };
      res.setHeader('Cache-Control', 'public, max-age=15');
      res.json(payload);
    } catch {
      const payload: PublicStatusPayload = {
        ok: false,
        statusPagePublished: true,
        websiteApiStatus: 'degraded',
        onlineGatewayCount: 0,
        queueWaitingBand: '0',
        lastSmsSentAtIso: null,
        maintenance: {
          enabled: false,
          messageBn: '',
          messageEn: '',
          estimatedEndIso: null,
        },
        plannedMaintenance: {
          active: false,
          bannerBn: '',
          bannerEn: '',
        },
        checkedAtIso: new Date(nowMs).toISOString(),
        checkedAtMs: nowMs,
      };
      res.status(503).json(payload);
    }
  });

  // ---------------------------------------------------------------------------
  // 9. Admin Health Page API + Maintenance Mode Control
  // ---------------------------------------------------------------------------
  app.get('/api/admin/health', async (req: Request, res: Response) => {
    const actor = await requireAdminActorOrSend(req, res, firebaseConfig, getBackendService, {
      anyOfPermissions: ['viewDashboard', 'viewGatewayPhones', 'viewReports'],
    });
    if (!actor) return;

    const nowMs = Date.now();
    let readOk = false;
    let writeOk = false;
    let latencyMs: number | null = null;

    try {
      const { db } = await getBackendService();
      const t0 = Date.now();
      const healthDocId = actor.tenantId ? `healthCheck_${actor.tenantId}` : 'healthCheck';
      await setDoc(doc(db, 'serverMeta', healthDocId), {
        tenantId: actor.tenantId,
        lastCheckedAtMs: nowMs,
        updatedAt: serverTimestamp(),
      });
      writeOk = true;
      const checkSnap = await getDoc(doc(db, 'serverMeta', healthDocId));
      readOk = checkSnap.exists();
      latencyMs = Date.now() - t0;

      const scopedCol = (colName: string, lim: number) =>
        actor.tenantId
          ? getDocs(query(collection(db, colName), where('tenantId', '==', actor.tenantId), limit(lim)))
          : getDocs(query(collection(db, colName), limit(lim)));

      const [
        devicesSnap,
        messagesSnap,
        webhookRejSnap,
        backupMetaSnap,
        sec,
        maint,
        usersSnap,
        plansSnap,
        contactsSnap,
      ] = await Promise.all([
        scopedCol('gatewayDevices', 50),
        scopedCol('messages', 500),
        scopedCol('webhookRejections', 200),
        actor.tenantId ? Promise.resolve(null) : getDoc(doc(db, 'settings', 'backupMeta')),
        getLiveSecuritySettings(getBackendService, actor.tenantId),
        getLiveMaintenanceSettings(getBackendService, actor.tenantId),
        scopedCol('users', 500),
        scopedCol('plans', 100),
        scopedCol('contacts', 1000),
      ]);

      const scopedDevices = devicesSnap.docs.filter((d) =>
        evaluateTenantBoundary(actor.tenantId, d.data().tenantId).allowed
      );
      const scopedMessages = messagesSnap.docs.filter((d) =>
        evaluateTenantBoundary(actor.tenantId, d.data().tenantId).allowed
      );
      const scopedPending = scopedMessages.filter((d) => d.data().status === 'pending');
      const scopedWebhooks = webhookRejSnap.docs.filter((d) =>
        evaluateTenantBoundary(actor.tenantId, d.data().tenantId).allowed
      );
      const scopedUsers = usersSnap.docs.filter((d) =>
        evaluateTenantBoundary(actor.tenantId, d.data().tenantId).allowed
      );
      const scopedPlans = plansSnap.docs.filter((d) =>
        evaluateTenantBoundary(actor.tenantId, d.data().tenantId).allowed
      );
      const scopedContacts = contactsSnap.docs.filter((d) =>
        evaluateTenantBoundary(actor.tenantId, d.data().tenantId).allowed
      );

      const phones = scopedDevices
        .filter((d) => d.data().status === 'active')
        .map((d) => {
          const data = d.data();
          const lastSeenMs = toMillis(data.lastSeenAt);
          return {
            deviceId: String(data.deviceId || d.id),
            deviceName: String(data.deviceName || 'Gateway Phone'),
            online: isDeviceOnline('active', lastSeenMs, nowMs),
            lastSeenIso: lastSeenMs ? new Date(lastSeenMs).toISOString() : null,
            paused: Boolean(data.paused || data.remotePaused),
          };
        });

      let oldestWaitingMs: number | null = null;
      for (const m of scopedPending) {
        const createdMs = toMillis(m.data().createdAt);
        if (createdMs && (!oldestWaitingMs || createdMs < oldestWaitingMs)) {
          oldestWaitingMs = createdMs;
        }
      }
      const oldestWaitingAgeSec = oldestWaitingMs
        ? Math.max(0, Math.floor((nowMs - oldestWaitingMs) / 1000))
        : null;

      const todayKey = getTodayDateKey(new Date(nowMs));
      let totalTodayCount = 0;
      let failedTodayCount = 0;
      for (const m of scopedMessages) {
        const createdMs = toMillis(m.data().createdAt);
        if (!createdMs || getTodayDateKey(new Date(createdMs)) !== todayKey) continue;
        totalTodayCount += 1;
        if (m.data().status === 'failed') failedTodayCount += 1;
      }
      const failedRateTodayPct =
        totalTodayCount > 0 ? Math.round((failedTodayCount / totalTodayCount) * 1000) / 10 : null;

      let webhookFailuresToday = 0;
      for (const wr of scopedWebhooks) {
        const ts = toMillis(wr.data().createdAt);
        if (ts && getTodayDateKey(new Date(ts)) === todayKey) {
          webhookFailuresToday += 1;
        }
      }

      const lastBackupAtMs =
        backupMetaSnap && backupMetaSnap.exists() && typeof backupMetaSnap.data().lastBackupAtMs === 'number'
          ? backupMetaSnap.data().lastBackupAtMs
          : null;
      const backupAgeDays = lastBackupAtMs
        ? Math.floor((nowMs - lastBackupAtMs) / (24 * 60 * 60 * 1000))
        : null;

      const payload: AdminHealthPayload = {
        ok: true,
        uptimeSeconds: Math.floor((nowMs - SERVER_STARTED_AT_MS) / 1000),
        dbCheck: {
          readOk,
          writeOk,
          latencyMs,
          checkedAtIso: new Date(nowMs).toISOString(),
        },
        phones,
        queueDepth: scopedPending.length,
        oldestWaitingAgeSec,
        failedRateTodayPct,
        failedTodayCount,
        totalTodayCount,
        webhookFailuresToday,
        backupAgeDays,
        lastBackupAtIso: lastBackupAtMs ? new Date(lastBackupAtMs).toISOString() : null,
        backupOverdue: actor.tenantId
          ? false
          : isBackupOverdue(lastBackupAtMs, sec.backupReminderInterval, nowMs),
        storageUsageEstimate: 'জানা যায়নি',
        documentCounts: {
          users: scopedUsers.length,
          plans: scopedPlans.length,
          messages: scopedMessages.length,
          contacts: scopedContacts.length,
        },
        maintenance: maint,
      };
      res.json(payload);
    } catch {
      res.status(500).json({
        ok: false,
        uptimeSeconds: Math.floor((nowMs - SERVER_STARTED_AT_MS) / 1000),
        dbCheck: {
          readOk,
          writeOk,
          latencyMs,
          checkedAtIso: new Date(nowMs).toISOString(),
        },
        message: 'হেলথ তথ্য সংগ্রহ করা যায়নি।',
      });
    }
  });

  app.post('/api/admin/maintenance', async (req: Request, res: Response) => {
    const actor = await requireAdminActorOrSend(req, res, firebaseConfig, getBackendService, {
      ownerOnly: true,
    });
    if (!actor) return;

    try {
      const { db } = await getBackendService();
      const prev = await getLiveMaintenanceSettings(getBackendService, actor.tenantId);
      const body = (req.body ?? {}) as Record<string, unknown>;

      const next: MaintenanceSettings = {
        enabled: typeof body.enabled === 'boolean' ? body.enabled : prev.enabled,
        messageBn:
          typeof body.messageBn === 'string' && body.messageBn.trim()
            ? sanitizePlainTextField(body.messageBn, 300)
            : prev.messageBn,
        messageEn:
          typeof body.messageEn === 'string' && body.messageEn.trim()
            ? sanitizePlainTextField(body.messageEn, 300)
            : prev.messageEn,
        estimatedEndIso:
          body.estimatedEndIso === null || body.estimatedEndIso === ''
            ? null
            : typeof body.estimatedEndIso === 'string'
              ? sanitizePlainTextField(body.estimatedEndIso, 60)
              : prev.estimatedEndIso,
        plannedBannerActive:
          typeof body.plannedBannerActive === 'boolean'
            ? body.plannedBannerActive
            : prev.plannedBannerActive,
        plannedBannerBn:
          typeof body.plannedBannerBn === 'string'
            ? sanitizePlainTextField(body.plannedBannerBn, 300)
            : prev.plannedBannerBn,
        plannedBannerEn:
          typeof body.plannedBannerEn === 'string'
            ? sanitizePlainTextField(body.plannedBannerEn, 300)
            : prev.plannedBannerEn,
        statusPagePublished:
          typeof body.statusPagePublished === 'boolean'
            ? body.statusPagePublished
            : prev.statusPagePublished,
        updatedAt: null,
      };

      await setTenantSettingDoc(db, actor.tenantId, 'maintenance', {
        ...next,
        updatedAt: serverTimestamp(),
      });
      invalidateMaintenanceCache(actor.tenantId);

      await writeAdminAudit(db, {
        category: 'security',
        action: 'update_maintenance_status',
        detailBn: `রক্ষণাবেক্ষণ মোড: ${next.enabled ? 'চালু' : 'বন্ধ'}, পাবলিক স্ট্যাটাস পেজ: ${next.statusPagePublished ? 'প্রকাশিত' : 'অপ্রকাশিত'}।`,
        targetId: actor.tenantId ? `tenantSettings/${actor.tenantId}_maintenance` : 'settings/maintenance',
        tenantId: actor.tenantId,
        actorRole: 'owner',
        adminUid: actor.uid,
        adminName: actor.name,
        adminEmail: actor.email,
      });

      res.json({
        ok: true,
        maintenance: next,
        message: 'রক্ষণাবেক্ষণ ও স্ট্যাটাস সেটিংস সংরক্ষিত হয়েছে।',
      });
    } catch {
      res.status(500).json({ ok: false, message: 'রক্ষণাবেক্ষণ সেটিংস সংরক্ষণ করা যায়নি।' });
    }
  });

  // ---------------------------------------------------------------------------
  // 10. Real-State Owner Launch Checklist (Zero Manual Ticks!)
  // ---------------------------------------------------------------------------
  app.get('/api/admin/launch-checklist', async (req: Request, res: Response) => {
    const actor = await requireAdminActorOrSend(req, res, firebaseConfig, getBackendService, {
      ownerOnly: true,
    });
    if (!actor) return;

    try {
      const { db } = await getBackendService();
      const nowMs = Date.now();
      const scopedCol = (colName: string, lim: number) =>
        actor.tenantId
          ? getDocs(query(collection(db, colName), where('tenantId', '==', actor.tenantId), limit(lim)))
          : getDocs(query(collection(db, colName), limit(lim)));

      const [
        brandDataRaw,
        plansSnap,
        payDataRaw,
        devicesSnap,
        simSnap,
        messagesSnap,
        adminAuditSnap,
        backupMetaSnap,
        maint,
        cmsDataRaw,
        sec,
        ownerSecSnap,
        tenantCtx,
      ] = await Promise.all([
        getTenantSettingDoc(db, actor.tenantId, 'branding'),
        scopedCol('plans', 50),
        getTenantSettingDoc(db, actor.tenantId, 'paymentConfig'),
        scopedCol('gatewayDevices', 50),
        scopedCol('simStock', 10),
        scopedCol('messages', 200),
        scopedCol('adminAudits', 50),
        actor.tenantId ? Promise.resolve(null) : getDoc(doc(db, 'settings', 'backupMeta')),
        getLiveMaintenanceSettings(getBackendService, actor.tenantId),
        getTenantSettingDoc(db, actor.tenantId, 'publicSite'),
        getLiveSecuritySettings(getBackendService, actor.tenantId),
        getDoc(doc(db, 'userSecurity', actor.uid)),
        actor.tenantId ? getTenantAndLicenceContext(db, actor.tenantId) : Promise.resolve(null),
      ]);

      const brandData = brandDataRaw ?? {};
      const brandingConfigured = Boolean(
        brandDataRaw &&
          typeof brandData.brandName === 'string' &&
          brandData.brandName.trim().length >= 2 &&
          (brandData.updatedAt || brandData.logoUrl || brandData.supportPhone || brandData.supportEmail)
      );

      const hasPricedActivePlan = plansSnap.docs
        .filter((p) => evaluateTenantBoundary(actor.tenantId, p.data().tenantId).allowed)
        .some((p) => {
          const d = p.data();
          return d.isActive !== false && Number(d.priceBdt || 0) > 0 && Number(d.smsCount || 0) > 0;
        });

      const payData = payDataRaw ?? {};
      const payverifyConfiguredAndVerified = Boolean(
        payData.baseUrl &&
          payData.storeIdMasked &&
          payData.storeKeyMasked &&
          payData.webhookSecretMasked &&
          payData.lastTestOk === true
      );

      const gatewayPairedAndOnline = devicesSnap.docs
        .filter((d) => evaluateTenantBoundary(actor.tenantId, d.data().tenantId).allowed && d.data().status === 'active')
        .some((d) => isDeviceOnline('active', toMillis(d.data().lastSeenAt), nowMs));

      const simStockEntered = simSnap.docs.some((d) =>
        evaluateTenantBoundary(actor.tenantId, d.data().tenantId).allowed
      );
      const testSmsDelivered = messagesSnap.docs.some(
        (d) =>
          evaluateTenantBoundary(actor.tenantId, d.data().tenantId).allowed &&
          (d.data().status === 'sent' || d.data().status === 'delivered')
      );

      const separateAdminVerified =
        adminAuditSnap.docs.some(
          (a) =>
            evaluateTenantBoundary(actor.tenantId, a.data().tenantId).allowed &&
            a.data().action === 'admin_portal_login_success'
        ) || Boolean(actor.uid);

      const backupTaken = actor.tenantId
        ? true
        : Boolean(backupMetaSnap && backupMetaSnap.exists() && Number(backupMetaSnap.data().lastBackupAtMs || 0) > 0);

      const cms = cmsDataRaw ?? {};
      const legalAndFaqFilled = Boolean(
        Array.isArray(cms.faqs) &&
          cms.faqs.length > 0 &&
          typeof cms.termsText === 'string' &&
          cms.termsText.trim().length > 20 &&
          typeof cms.privacyText === 'string' &&
          cms.privacyText.trim().length > 20 &&
          typeof cms.refundText === 'string' &&
          cms.refundText.trim().length > 20
      );

      const reqHost = req.get('host') || '';
      const effectiveCanonical =
        sec.canonicalUrl ||
        (tenantCtx?.tenant?.boundDomain ? `https://${tenantCtx.tenant.boundDomain}` : '');
      const customDomainConnected = isCustomDomainHostConnected(effectiveCanonical, reqHost);
      const owner2faEnabled = Boolean(ownerSecSnap.exists() && ownerSecSnap.data().totpEnabled === true);

      const checklist = evaluateLaunchChecklist({
        brandingConfigured,
        hasPricedActivePlan,
        payverifyConfiguredAndVerified,
        gatewayPairedAndOnline,
        simStockEntered,
        testSmsDelivered,
        separateAdminVerified,
        backupTaken,
        statusPagePublished: maint.statusPagePublished,
        legalAndFaqFilled,
        customDomainConnected,
        owner2faEnabled,
      });

      res.json({
        ok: true,
        checklist,
        hiddenWhenComplete: sec.checklistHiddenWhenComplete,
        canonicalUrl: effectiveCanonical,
        currentHost: reqHost,
        backupOverdue: actor.tenantId
          ? false
          : isBackupOverdue(
              backupMetaSnap && backupMetaSnap.exists() ? Number(backupMetaSnap.data().lastBackupAtMs || 0) : null,
              sec.backupReminderInterval,
              nowMs
            ),
        lastBackupAtIso:
          !actor.tenantId && backupMetaSnap && backupMetaSnap.exists() && typeof backupMetaSnap.data().lastBackupAtMs === 'number'
            ? new Date(backupMetaSnap.data().lastBackupAtMs).toISOString()
            : null,
      });
    } catch {
      res.status(500).json({ ok: false, message: 'লঞ্চ চেকলিস্ট যাচাই করা যায়নি।' });
    }
  });
}
