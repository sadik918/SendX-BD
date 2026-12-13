import crypto from 'node:crypto';
import type { Express, Request, Response } from 'express';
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
import {
  DEFAULT_PUBLIC_SETTINGS,
  DEFAULT_SIM_ALERT_SETTINGS,
  INITIAL_SEED_PLANS,
} from '../config/appConfig';
import type {
  GlobalAbuseSettings,
  LicenceLimitsConfig,
  LicencePaymentRecord,
  TenantOwnerAggregateRow,
  TenantRecord,
  TenantSetupStepState,
} from '../types/models';
import {
  DEFAULT_BRAND_NAME,
  isValidLicenceDomain,
  maskLicenceKey,
  normalizeLicenceDomain,
  resolveAccentPreset,
  validateBrandLogoValue,
  type LicenceEdition,
} from '../utils/prompt04Rules';
import { DEFAULT_PUBLIC_SITE_CONTENT } from '../utils/prompt05Rules';
import { DEFAULT_GLOBAL_ABUSE_SETTINGS } from '../utils/prompt08Rules';
import { getDhakaYmd, maskEmailForAudit, validateMandatoryReason } from '../utils/prompt09Rules';
import { DEFAULT_DEVELOPER_DOCS_CMS } from '../utils/prompt12Rules';
import {
  enforcePlatformAbuseFloor,
  evaluateCustomerLimit,
  evaluateEditionMigrationEligibility,
  evaluateLicenceExpiryAndGrace,
  evaluateMonthlySmsCap,
  evaluatePhoneLimit,
  evaluateSupportAccessWindow,
  evaluateTenantBoundary,
  evaluateTenantSoftDeleteWindow,
  evaluateWebsiteLimit,
  extractLicenceLimits,
  isValidTenantSlug,
  normalizeTenantId,
  sanitizeAllowedDomainsList,
  sanitizePositiveOrZeroInt,
  slugifyTenantBrand,
  SUPPORT_ACCESS_MAX_HOURS,
  TENANT_SOFT_DELETE_MS,
  type LicenceLifecycleState,
} from '../utils/prompt13Rules';
import type { BackendSvcContext } from './licenceAndBrandingRoutes';
import type { ServerFirebaseConfig } from './paymentAndApiRoutes';
import { lookupFirebaseTokenUser } from './portalAuthRoutes';
import { writeAdminAudit } from './prompt05Routes';
import { requireAdminActorOrSend } from './prompt09Routes';
import { resolveCanonicalBaseUrlForRequest } from './prompt11Routes';

function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

function randomDocId(prefix: string): string {
  return `${prefix}_${crypto.randomBytes(10).toString('hex')}`;
}

function generateStrongLicenceKey(): string {
  const raw = crypto.randomBytes(20).toString('hex').toUpperCase();
  return `SXBLIC-${raw.slice(0, 8)}-${raw.slice(8, 16)}-${raw.slice(16, 24)}-${raw.slice(24, 32)}-${raw.slice(32, 40)}`;
}

function toMillisSafe(ts: unknown): number | null {
  if (!ts) return null;
  if (typeof ts === 'number' && Number.isFinite(ts)) return ts;
  if (ts instanceof Timestamp) return ts.toMillis();
  if (
    typeof ts === 'object' &&
    'toMillis' in ts &&
    typeof (ts as { toMillis: unknown }).toMillis === 'function'
  ) {
    return (ts as { toMillis: () => number }).toMillis();
  }
  return null;
}

function parseExpiryDateEndOfDayMs(dateStr: string): number | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr.trim())) return null;
  const [y, m, d] = dateStr.trim().split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d, 23, 59, 59, 999));
  if (Number.isNaN(dt.getTime())) return null;
  return dt.getTime();
}

function maskPhone(phone: string): string {
  const clean = phone.trim();
  if (clean.length < 7) return '***';
  return `${clean.slice(0, 5)}****${clean.slice(-2)}`;
}

function maskSecretPreview(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.length <= 6) return '***';
  return `${trimmed.slice(0, 4)}****${trimmed.slice(-4)}`;
}

function extractBearer(req: Request): string {
  const h = req.header('Authorization') ?? '';
  return h.startsWith('Bearer ') ? h.slice(7).trim() : '';
}

function defaultSetupSteps(): TenantSetupStepState {
  return {
    accountClaimed: false,
    brandingConfigured: false,
    domainConfigured: false,
    payverifyConfigured: false,
    firstPlanCreated: false,
    phonePaired: false,
    testSmsVerified: false,
    launchConfirmed: false,
  };
}

// =============================================================================
// Shared Multi-Tenant Helpers (Exported for All Route Modules)
// =============================================================================

export async function recordCrossTenantProbeAnd404(
  db: Firestore,
  res: Response,
  info: {
    actorUid?: string | null;
    actorEmail?: string | null;
    actorTenantId?: string | null;
    targetResource: string;
    targetTenantId?: string | null;
  }
): Promise<void> {
  await writeAdminAudit(db, {
    category: 'security',
    action: 'cross_tenant_probe_blocked',
    detailBn: `ক্রস-টেন্যান্ট অনুরোধ ব্লক করা হয়েছে (${info.targetResource})।`,
    targetId: info.targetResource.slice(0, 120),
    tenantId: normalizeTenantId(info.actorTenantId),
    actorRole: 'owner',
    adminUid: info.actorUid || 'anonymous',
    adminName: 'নিরাপত্তা ব্যবস্থা',
    adminEmail: info.actorEmail ? maskEmailForAudit(info.actorEmail) : 'system',
  }).catch(() => {});

  res.status(404).json({
    ok: false,
    errorCode: 'NOT_FOUND',
    message: 'তথ্য পাওয়া যায়নি।',
  });
}

export async function getActorTenantAssignment(
  db: Firestore,
  uid: string
): Promise<{
  tenantId: string | null;
  isTenantOwner: boolean;
  staffDoc: Record<string, unknown> | null;
}> {
  try {
    const [taSnap, staffSnap] = await Promise.all([
      getDoc(doc(db, 'tenantAdmins', uid)),
      getDoc(doc(db, 'adminStaff', uid)),
    ]);

    if (taSnap.exists()) {
      const tid = normalizeTenantId(taSnap.data().tenantId);
      if (tid) {
        return { tenantId: tid, isTenantOwner: true, staffDoc: null };
      }
    }

    if (staffSnap.exists()) {
      const sd = staffSnap.data();
      const tid = normalizeTenantId(sd.tenantId);
      return { tenantId: tid, isTenantOwner: false, staffDoc: sd };
    }
  } catch {
    // Default safely to no tenant
  }
  return { tenantId: null, isTenantOwner: false, staffDoc: null };
}

export async function getTenantAndLicenceContext(
  db: Firestore,
  rawTenantId: unknown
): Promise<{
  tenantId: string | null;
  tenant: TenantRecord | null;
  licence: Record<string, unknown> | null;
  limits: LicenceLimitsConfig;
  lifecycle: LicenceLifecycleState;
}> {
  const tenantId = normalizeTenantId(rawTenantId);
  if (!tenantId) {
    return {
      tenantId: null,
      tenant: null,
      licence: null,
      limits: extractLicenceLimits(null),
      lifecycle: evaluateLicenceExpiryAndGrace({ isPlatformOwner: true, licence: null }),
    };
  }

  const tSnap = await getDoc(doc(db, 'tenants', tenantId));
  if (!tSnap.exists()) {
    return {
      tenantId,
      tenant: null,
      licence: null,
      limits: extractLicenceLimits(null),
      lifecycle: evaluateLicenceExpiryAndGrace({ licence: null }),
    };
  }

  const tenant = { id: tSnap.id, ...(tSnap.data() as Omit<TenantRecord, 'id'>) };
  let licence: Record<string, unknown> | null = null;
  if (tenant.licenceId) {
    const lSnap = await getDoc(doc(db, 'licences', tenant.licenceId));
    if (lSnap.exists()) {
      licence = { id: lSnap.id, ...lSnap.data() };
    }
  }

  const limits = extractLicenceLimits(licence as Record<string, unknown> | null);
  const lifecycle = evaluateLicenceExpiryAndGrace({
    tenantStatus: tenant.status,
    suspendedReasonBn: tenant.suspendedReasonBn,
    licence: licence
      ? {
          status: licence.status === 'revoked' ? 'revoked' : 'active',
          isLifetime: Boolean(licence.isLifetime),
          expiresAtMs: toMillisSafe(licence.expiresAt),
        }
      : null,
  });

  return { tenantId, tenant, licence, limits, lifecycle };
}

export async function resolveRequestTenantContext(
  db: Firestore,
  req: Request
): Promise<{
  notFoundSlug: boolean;
  tenantId: string | null;
  tenantSlug: string | null;
  tenant: TenantRecord | null;
  licence: Record<string, unknown> | null;
  limits: LicenceLimitsConfig;
  lifecycle: LicenceLifecycleState;
}> {
  const headerTid = normalizeTenantId(req.header('x-sendx-tenant'));
  const queryTid = normalizeTenantId(req.query?.tenantId ?? req.query?.tenant);
  const explicitTid = headerTid || queryTid;

  if (explicitTid) {
    const ctx = await getTenantAndLicenceContext(db, explicitTid);
    if (!ctx.tenant) {
      return {
        notFoundSlug: true,
        tenantId: explicitTid,
        tenantSlug: null,
        tenant: null,
        licence: null,
        limits: ctx.limits,
        lifecycle: ctx.lifecycle,
      };
    }
    return {
      notFoundSlug: false,
      tenantId: ctx.tenantId,
      tenantSlug: ctx.tenant.slug,
      tenant: ctx.tenant,
      licence: ctx.licence,
      limits: ctx.limits,
      lifecycle: ctx.lifecycle,
    };
  }

  const rawSlug =
    typeof req.header('x-sendx-tenant-slug') === 'string' && req.header('x-sendx-tenant-slug')?.trim()
      ? req.header('x-sendx-tenant-slug')!.trim().toLowerCase()
      : typeof req.query?.tenantSlug === 'string' && req.query.tenantSlug.trim()
        ? req.query.tenantSlug.trim().toLowerCase()
        : '';

  if (rawSlug) {
    const snap = await getDocs(
      query(collection(db, 'tenants'), where('slug', '==', rawSlug), limit(1))
    );
    if (snap.empty) {
      const emptyCtx = await getTenantAndLicenceContext(db, '__missing__');
      return {
        notFoundSlug: true,
        tenantId: null,
        tenantSlug: rawSlug,
        tenant: null,
        licence: null,
        limits: emptyCtx.limits,
        lifecycle: emptyCtx.lifecycle,
      };
    }
    const tid = snap.docs[0].id;
    const ctx = await getTenantAndLicenceContext(db, tid);
    return {
      notFoundSlug: false,
      tenantId: tid,
      tenantSlug: rawSlug,
      tenant: ctx.tenant,
      licence: ctx.licence,
      limits: ctx.limits,
      lifecycle: ctx.lifecycle,
    };
  }

  // Hostname matching against tenant boundDomain / allowedDomains
  const hostHeader = String(req.header('x-forwarded-host') || req.header('host') || '');
  const cleanHost = normalizeLicenceDomain(hostHeader.split(',')[0] || '');
  if (cleanHost && cleanHost !== 'localhost' && !cleanHost.endsWith('.run.app')) {
    const byAllowed = await getDocs(
      query(collection(db, 'tenants'), where('allowedDomains', 'array-contains', cleanHost), limit(1))
    );
    if (!byAllowed.empty) {
      const tid = byAllowed.docs[0].id;
      const ctx = await getTenantAndLicenceContext(db, tid);
      return {
        notFoundSlug: false,
        tenantId: tid,
        tenantSlug: ctx.tenant?.slug ?? null,
        tenant: ctx.tenant,
        licence: ctx.licence,
        limits: ctx.limits,
        lifecycle: ctx.lifecycle,
      };
    }
  }

  const platformCtx = await getTenantAndLicenceContext(db, null);
  return {
    notFoundSlug: false,
    tenantId: null,
    tenantSlug: null,
    tenant: null,
    licence: null,
    limits: platformCtx.limits,
    lifecycle: platformCtx.lifecycle,
  };
}

export async function getTenantSettingDoc(
  db: Firestore,
  tenantId: string | null,
  settingKey: string
): Promise<Record<string, unknown> | null> {
  const tid = normalizeTenantId(tenantId);
  if (tid) {
    const snap = await getDoc(doc(db, 'tenantSettings', `${tid}_${settingKey}`));
    return snap.exists() ? (snap.data() as Record<string, unknown>) : null;
  }
  const snap = await getDoc(doc(db, 'settings', settingKey));
  return snap.exists() ? (snap.data() as Record<string, unknown>) : null;
}

export async function setTenantSettingDoc(
  db: Firestore,
  tenantId: string | null,
  settingKey: string,
  payload: Record<string, unknown>
): Promise<void> {
  const tid = normalizeTenantId(tenantId);
  if (tid) {
    await setDoc(
      doc(db, 'tenantSettings', `${tid}_${settingKey}`),
      { ...payload, tenantId: tid, settingKey },
      { merge: true }
    );
    return;
  }
  await setDoc(doc(db, 'settings', settingKey), payload, { merge: true });
}

export async function getEffectiveAbuseSettingsForTenant(
  db: Firestore,
  tenantId: string | null
): Promise<GlobalAbuseSettings> {
  let platformSettings: GlobalAbuseSettings = { ...DEFAULT_GLOBAL_ABUSE_SETTINGS, updatedAt: null };
  try {
    const pSnap = await getDoc(doc(db, 'settings', 'abuseProtection'));
    if (pSnap.exists()) {
      const d = pSnap.data();
      platformSettings = {
        ...DEFAULT_GLOBAL_ABUSE_SETTINGS,
        ...(d as Partial<GlobalAbuseSettings>),
        blockedWords: Array.isArray(d.blockedWords)
          ? d.blockedWords.filter((w): w is string => typeof w === 'string')
          : DEFAULT_GLOBAL_ABUSE_SETTINGS.blockedWords,
        updatedAt: null,
      };
    }
  } catch {
    // Use defaults
  }

  const tid = normalizeTenantId(tenantId);
  if (!tid) return platformSettings;

  try {
    const tData = await getTenantSettingDoc(db, tid, 'abuseProtection');
    return enforcePlatformAbuseFloor(platformSettings, (tData || {}) as Partial<GlobalAbuseSettings>);
  } catch {
    return platformSettings;
  }
}

export async function countTenantMonthlySmsParts(
  db: Firestore,
  tenantId: string,
  nowMs: number = Date.now()
): Promise<number> {
  const todayDhaka = getDhakaYmd(nowMs);
  const monthPrefix = todayDhaka.slice(0, 7); // YYYY-MM
  const monthStartMs = Date.parse(`${monthPrefix}-01T00:00:00.000+06:00`);
  const snap = await getDocs(
    query(collection(db, 'messages'), where('tenantId', '==', tenantId), limit(1500))
  );
  let totalParts = 0;
  for (const d of snap.docs) {
    const m = d.data();
    if (m.status === 'failed') continue;
    const createdMs = toMillisSafe(m.createdAt);
    if (createdMs !== null && createdMs >= monthStartMs) {
      totalParts += Math.max(1, Number(m.parts) || 1);
    }
  }
  return totalParts;
}

export async function checkTenantOperationalSendGate(
  db: Firestore,
  rawTenantId: unknown,
  smsType: 'otp' | 'alert' | 'campaign',
  incomingParts: number
): Promise<{
  allowed: boolean;
  errorCode?: string;
  messageBn?: string;
  messageEn?: string;
}> {
  const tenantId = normalizeTenantId(rawTenantId);
  if (!tenantId) return { allowed: true };

  const ctx = await getTenantAndLicenceContext(db, tenantId);
  if (!ctx.tenant) {
    return {
      allowed: false,
      errorCode: 'TENANT_NOT_FOUND',
      messageBn: 'প্রোভাইডার অ্যাকাউন্ট পাওয়া যায়নি।',
    };
  }

  const supportContact = ctx.tenant.contactPhone || ctx.limits.supportLevelNote || null;

  if (ctx.lifecycle.phase === 'tenant_deleted') {
    return {
      allowed: false,
      errorCode: 'TENANT_DELETED',
      messageBn: ctx.lifecycle.bannerBn || 'প্রোভাইডার অ্যাকাউন্ট বন্ধ আছে।',
      messageEn: ctx.lifecycle.bannerEn || undefined,
    };
  }
  if (ctx.lifecycle.phase === 'tenant_suspended') {
    return {
      allowed: false,
      errorCode: 'TENANT_SUSPENDED',
      messageBn: ctx.lifecycle.bannerBn || 'প্রোভাইডার অ্যাকাউন্ট স্থগিত আছে।',
      messageEn: ctx.lifecycle.bannerEn || undefined,
    };
  }
  if (ctx.lifecycle.phase === 'revoked' || ctx.lifecycle.phase === 'expired_paused') {
    return {
      allowed: false,
      errorCode: 'LICENCE_PAUSED',
      messageBn: ctx.lifecycle.bannerBn || 'লাইসেন্সের মেয়াদ শেষ হওয়ায় SMS প্রেরণ বন্ধ আছে।',
      messageEn: ctx.lifecycle.bannerEn || undefined,
    };
  }
  if (ctx.lifecycle.phase === 'grace_window' && smsType === 'campaign') {
    return {
      allowed: false,
      errorCode: 'LICENCE_GRACE_CAMPAIGN_PAUSED',
      messageBn:
        ctx.lifecycle.bannerBn ||
        'গ্রেস পিরিয়ডে নতুন ক্যাম্পেইন স্থগিত আছে; শুধুমাত্র OTP ও সতর্কতা SMS সচল রয়েছে।',
      messageEn: ctx.lifecycle.bannerEn || undefined,
    };
  }

  if (ctx.limits.monthlySmsCap > 0) {
    const used = await countTenantMonthlySmsParts(db, tenantId);
    const capCheck = evaluateMonthlySmsCap({
      monthlySmsCap: ctx.limits.monthlySmsCap,
      currentMonthSentOrQueuedParts: used,
      incomingParts,
      supportContact,
    });
    if (!capCheck.allowed) {
      return {
        allowed: false,
        errorCode: capCheck.errorCode,
        messageBn: capCheck.messageBn,
        messageEn: capCheck.messageEn,
      };
    }
  }

  return { allowed: true };
}

export async function checkTenantCustomerRegistrationGate(
  db: Firestore,
  rawTenantId: unknown
): Promise<{ allowed: boolean; errorCode?: string; messageBn?: string }> {
  const tenantId = normalizeTenantId(rawTenantId);
  if (!tenantId) return { allowed: true };

  const ctx = await getTenantAndLicenceContext(db, tenantId);
  if (!ctx.tenant) {
    return { allowed: false, errorCode: 'TENANT_NOT_FOUND', messageBn: 'প্রোভাইডার পাওয়া যায়নি।' };
  }
  if (!ctx.tenant.setupCompleted) {
    return {
      allowed: false,
      errorCode: 'TENANT_COMING_SOON',
      messageBn: 'এই সেবাটি শীঘ্রই চালু হবে।',
    };
  }
  if (ctx.tenant.edition === 'single_user') {
    return {
      allowed: false,
      errorCode: 'SINGLE_USER_MODE',
      messageBn: 'এই প্রোভাইডার Single-User এডিশনে রয়েছে — পাবলিক নিবন্ধন বন্ধ।',
    };
  }
  if (!ctx.lifecycle.allowNewRegistrations) {
    return {
      allowed: false,
      errorCode: 'LICENCE_REGISTRATION_PAUSED',
      messageBn:
        ctx.lifecycle.bannerBn ||
        'লাইসেন্স নবায়ন বা সক্রিয় না হওয়া পর্যন্ত নতুন নিবন্ধন সাময়িকভাবে স্থগিত আছে।',
    };
  }
  if (ctx.limits.maxCustomers > 0) {
    const usersSnap = await getDocs(
      query(collection(db, 'users'), where('tenantId', '==', tenantId), limit(500))
    );
    const custCount = usersSnap.docs.filter((d) => d.data().role === 'customer').length;
    const limCheck = evaluateCustomerLimit({
      maxCustomers: ctx.limits.maxCustomers,
      currentCustomerCount: custCount,
      supportContact: ctx.tenant.contactPhone,
    });
    if (!limCheck.allowed) {
      return {
        allowed: false,
        errorCode: limCheck.errorCode,
        messageBn: limCheck.messageBn,
      };
    }
  }
  return { allowed: true };
}

export async function checkTenantPhoneLimitGate(
  db: Firestore,
  rawTenantId: unknown
): Promise<{ allowed: boolean; errorCode?: string; messageBn?: string }> {
  const tenantId = normalizeTenantId(rawTenantId);
  if (!tenantId) return { allowed: true };

  const ctx = await getTenantAndLicenceContext(db, tenantId);
  if (!ctx.tenant) {
    return { allowed: false, errorCode: 'TENANT_NOT_FOUND', messageBn: 'প্রোভাইডার পাওয়া যায়নি।' };
  }
  if (ctx.lifecycle.phase === 'tenant_suspended' || ctx.lifecycle.phase === 'tenant_deleted' || ctx.lifecycle.phase === 'revoked') {
    return {
      allowed: false,
      errorCode: 'LICENCE_PAUSED',
      messageBn: ctx.lifecycle.bannerBn || 'প্রোভাইডার সক্রিয় নয়।',
    };
  }

  const devSnap = await getDocs(
    query(collection(db, 'gatewayDevices'), where('tenantId', '==', tenantId), limit(100))
  );
  const activeCount = devSnap.docs.filter((d) => d.data().status === 'active').length;
  const check = evaluatePhoneLimit({
    allowedPhones: ctx.limits.allowedPhones,
    currentPhoneCount: activeCount,
    supportContact: ctx.tenant.contactPhone,
  });
  if (!check.allowed) {
    return { allowed: false, errorCode: check.errorCode, messageBn: check.messageBn };
  }
  return { allowed: true };
}

export async function checkTenantWebsiteLimitGate(
  db: Firestore,
  rawTenantId: unknown,
  userId: string
): Promise<{ allowed: boolean; errorCode?: string; messageBn?: string }> {
  const tenantId = normalizeTenantId(rawTenantId);
  if (!tenantId) return { allowed: true };

  const ctx = await getTenantAndLicenceContext(db, tenantId);
  if (ctx.limits.maxWebsitesPerCustomer <= 0) return { allowed: true };

  const webSnap = await getDocs(
    query(collection(db, 'websites'), where('userId', '==', userId), limit(200))
  );
  const check = evaluateWebsiteLimit({
    maxWebsitesPerCustomer: ctx.limits.maxWebsitesPerCustomer,
    currentWebsiteCount: webSnap.size,
    supportContact: ctx.tenant?.contactPhone,
  });
  if (!check.allowed) {
    return { allowed: false, errorCode: check.errorCode, messageBn: check.messageBn };
  }
  return { allowed: true };
}

async function computeTenantOwnerRow(
  db: Firestore,
  tDoc: { id: string; data: () => Record<string, unknown> }
): Promise<TenantOwnerAggregateRow> {
  const raw = tDoc.data();
  const tenant: TenantRecord = {
    id: tDoc.id,
    slug: String(raw.slug || ''),
    brandName: String(raw.brandName || DEFAULT_BRAND_NAME),
    ownerUid: typeof raw.ownerUid === 'string' ? raw.ownerUid : null,
    ownerEmail: typeof raw.ownerEmail === 'string' ? raw.ownerEmail : null,
    ownerName: typeof raw.ownerName === 'string' ? raw.ownerName : null,
    contactPhone: typeof raw.contactPhone === 'string' ? raw.contactPhone : null,
    licenceId: String(raw.licenceId || ''),
    edition: raw.edition === 'single_user' ? 'single_user' : 'provider',
    boundDomain: String(raw.boundDomain || ''),
    allowedDomains: Array.isArray(raw.allowedDomains)
      ? raw.allowedDomains.filter((d): d is string => typeof d === 'string')
      : [],
    status: (raw.status as TenantRecord['status']) || 'pending_setup',
    suspendedReasonBn: typeof raw.suspendedReasonBn === 'string' ? raw.suspendedReasonBn : null,
    suspendedAtMs: typeof raw.suspendedAtMs === 'number' ? raw.suspendedAtMs : null,
    deletedAtMs: typeof raw.deletedAtMs === 'number' ? raw.deletedAtMs : null,
    purgeAfterMs: typeof raw.purgeAfterMs === 'number' ? raw.purgeAfterMs : null,
    deletedByEmailMasked:
      typeof raw.deletedByEmailMasked === 'string' ? raw.deletedByEmailMasked : null,
    setupCompleted: Boolean(raw.setupCompleted),
    setupSteps: (raw.setupSteps as TenantSetupStepState) || defaultSetupSteps(),
    setupTokenMasked: typeof raw.setupTokenMasked === 'string' ? raw.setupTokenMasked : null,
    supportAccess: (raw.supportAccess as TenantRecord['supportAccess']) || null,
    lastActivityAtMs: typeof raw.lastActivityAtMs === 'number' ? raw.lastActivityAtMs : null,
    createdBy: String(raw.createdBy || ''),
    createdAtMs: Number(raw.createdAtMs || 0),
    updatedAtMs: Number(raw.updatedAtMs || 0),
  };

  // Aggregate counts ONLY (zero customer message bodies, phones, or wallets)
  const [licSnap, usersSnap, devSnap, monthlySmsUsed, paySnap] = await Promise.all([
    tenant.licenceId ? getDoc(doc(db, 'licences', tenant.licenceId)) : Promise.resolve(null),
    getDocs(query(collection(db, 'users'), where('tenantId', '==', tenant.id), limit(500))),
    getDocs(query(collection(db, 'gatewayDevices'), where('tenantId', '==', tenant.id), limit(100))),
    countTenantMonthlySmsParts(db, tenant.id),
    getDocs(query(collection(db, 'licencePayments'), where('tenantId', '==', tenant.id), limit(100))),
  ]);

  const licData = licSnap && licSnap.exists() ? licSnap.data() : null;
  const limits = extractLicenceLimits(licData as Record<string, unknown> | null);
  const expiresAtMs = licData ? toMillisSafe(licData.expiresAt) : null;
  const isLifetime = Boolean(licData?.isLifetime);
  const licStatus = licData?.status === 'revoked' ? 'revoked' : 'active';

  const lifecycle = evaluateLicenceExpiryAndGrace({
    tenantStatus: tenant.status,
    suspendedReasonBn: tenant.suspendedReasonBn,
    licence: licData
      ? {
          status: licStatus,
          isLifetime,
          expiresAtMs,
        }
      : null,
  });

  const customerCount = usersSnap.docs.filter((d) => d.data().role === 'customer').length;
  const nowMs = Date.now();
  let onlinePhonesCount = 0;
  let totalPhonesCount = 0;
  let latestDeviceActivity = tenant.lastActivityAtMs || 0;

  for (const d of devSnap.docs) {
    const dv = d.data();
    if (dv.status !== 'disconnected') totalPhonesCount += 1;
    const seen = toMillisSafe(dv.lastSeenAt);
    if (seen && seen > latestDeviceActivity) latestDeviceActivity = seen;
    if (dv.status === 'active' && seen && nowMs - seen <= 90_000) {
      onlinePhonesCount += 1;
    }
  }

  let totalLicencePaidBdt = 0;
  for (const p of paySnap.docs) {
    totalLicencePaidBdt += Number(p.data().amountBdt || 0);
  }

  const supportWindow = evaluateSupportAccessWindow(tenant.supportAccess, nowMs);
  const softDeleteState = evaluateTenantSoftDeleteWindow(tenant, nowMs);

  return {
    tenant: {
      ...tenant,
      ownerEmail: tenant.ownerEmail ? maskEmailForAudit(tenant.ownerEmail) : null,
      setupTokenHash: undefined,
    },
    licence: licData
      ? {
          id: licSnap!.id,
          maskedKey: String(licData.maskedKey || ''),
          edition: licData.edition === 'single_user' ? 'single_user' : 'provider',
          status: licStatus,
          isLifetime,
          expiresAtMs,
          limits,
        }
      : null,
    lifecycle: {
      phase: lifecycle.phase,
      warningTier: lifecycle.warningTier,
      daysRemainingBeforeExpiry: lifecycle.daysRemainingBeforeExpiry,
      graceDaysRemaining: lifecycle.graceDaysRemaining,
      bannerBn: lifecycle.bannerBn,
    },
    aggregates: {
      customerCount,
      maxCustomers: limits.maxCustomers,
      onlinePhonesCount,
      totalPhonesCount,
      allowedPhones: limits.allowedPhones,
      monthlySmsUsed,
      monthlySmsCap: limits.monthlySmsCap,
      totalLicencePaidBdt,
      lastActivityAtMs: latestDeviceActivity > 0 ? latestDeviceActivity : tenant.updatedAtMs || null,
    },
    supportAccessActive: supportWindow.active,
    softDeleteState,
  };
}

// =============================================================================
// Route Registration
// =============================================================================

export function registerPrompt13Routes(params: {
  app: Express;
  firebaseConfig: ServerFirebaseConfig;
  getBackendService: () => Promise<BackendSvcContext>;
}): void {
  const { app, firebaseConfig, getBackendService } = params;

  const requirePlatformOwner = async (req: Request, res: Response) => {
    const actor = await requireAdminActorOrSend(req, res, firebaseConfig, getBackendService, {
      ownerOnly: true,
    });
    if (!actor) return null;
    if (actor.tenantId) {
      res.status(403).json({
        ok: false,
        errorCode: 'PLATFORM_OWNER_ONLY',
        message: 'এই অংশটি শুধুমাত্র মূল প্ল্যাটফর্ম মালিকের জন্য।',
      });
      return null;
    }
    return actor;
  };

  // ---------------------------------------------------------------------------
  // 1. PUBLIC TENANT CONTEXT (/api/public/tenant-context)
  // ---------------------------------------------------------------------------
  app.get('/api/public/tenant-context', async (req, res) => {
    try {
      const { db } = await getBackendService();
      const ctx = await resolveRequestTenantContext(db, req);

      if (ctx.notFoundSlug) {
        res.status(404).json({
          ok: false,
          errorCode: 'TENANT_NOT_FOUND',
          message: 'এই প্রোভাইডার লিংকটি খুঁজে পাওয়া যায়নি।',
        });
        return;
      }

      if (!ctx.tenantId || !ctx.tenant) {
        res.json({
          ok: true,
          isTenant: false,
          tenantId: null,
          tenantSlug: null,
        });
        return;
      }

      const [brandDoc, pubDoc, siteDoc, payPubDoc, maintDoc, plansSnap] = await Promise.all([
        getTenantSettingDoc(db, ctx.tenantId, 'branding'),
        getTenantSettingDoc(db, ctx.tenantId, 'public'),
        getTenantSettingDoc(db, ctx.tenantId, 'publicSite'),
        getTenantSettingDoc(db, ctx.tenantId, 'paymentPublic'),
        getTenantSettingDoc(db, ctx.tenantId, 'maintenance'),
        getDocs(query(collection(db, 'plans'), where('tenantId', '==', ctx.tenantId), limit(30))),
      ]);

      const brand = brandDoc || {};
      const preset = resolveAccentPreset(
        typeof brand.accentColor === 'string' ? brand.accentColor : undefined
      );
      const branding = {
        brandName:
          typeof brand.brandName === 'string' && brand.brandName.trim()
            ? brand.brandName.trim()
            : ctx.tenant.brandName || DEFAULT_BRAND_NAME,
        logoUrl:
          typeof brand.logoUrl === 'string' && validateBrandLogoValue(brand.logoUrl).valid
            ? brand.logoUrl.trim()
            : null,
        accentColor: preset.primary,
        accentHover: preset.hover,
        accentSoft: preset.soft,
        supportPhone:
          typeof brand.supportPhone === 'string'
            ? brand.supportPhone
            : ctx.tenant.contactPhone || '',
        supportEmail:
          typeof brand.supportEmail === 'string' ? brand.supportEmail : '',
        minAppVersion: typeof brand.minAppVersion === 'string' ? brand.minAppVersion : '1.0.0',
        latestVersion: typeof brand.latestVersion === 'string' ? brand.latestVersion : '1.0.0',
        seoTitle: typeof brand.seoTitle === 'string' ? brand.seoTitle : null,
        seoDescription: typeof brand.seoDescription === 'string' ? brand.seoDescription : null,
        ogImageUrl: typeof brand.ogImageUrl === 'string' ? brand.ogImageUrl : null,
      };

      const plans = plansSnap.docs
        .map((d) => ({ id: d.id, ...d.data() }))
        .sort((a: Record<string, unknown>, b: Record<string, unknown>) =>
          Number(a.sortOrder || 0) - Number(b.sortOrder || 0)
        );

      res.json({
        ok: true,
        isTenant: true,
        tenantId: ctx.tenantId,
        tenantSlug: ctx.tenant.slug,
        brandName: branding.brandName,
        edition: ctx.tenant.edition,
        status: ctx.tenant.status,
        setupCompleted: ctx.tenant.setupCompleted,
        comingSoon: !ctx.tenant.setupCompleted,
        setupSteps: ctx.tenant.setupSteps,
        branding,
        publicSettings: pubDoc || {
          contactPhone: branding.supportPhone || DEFAULT_PUBLIC_SETTINGS.contactPhone,
          contactEmail: branding.supportEmail || DEFAULT_PUBLIC_SETTINGS.contactEmail,
          contactAddress: 'বাংলাদেশ',
        },
        publicSite: siteDoc || DEFAULT_PUBLIC_SITE_CONTENT,
        paymentPublic: payPubDoc || {
          topUpRateBdt: 0.45,
          minTopUpSms: 100,
          payverifyConfigured: false,
        },
        maintenance: maintDoc || {
          enabled: false,
          messageBn: '',
          messageEn: '',
          estimatedEndIso: null,
          plannedBannerActive: false,
          plannedBannerBn: '',
          plannedBannerEn: '',
          statusPagePublished: true,
        },
        plans,
        lifecycle: {
          phase: ctx.lifecycle.phase,
          allowNewRegistrations: ctx.lifecycle.allowNewRegistrations,
          allowNewPurchases: ctx.lifecycle.allowNewPurchases,
          bannerBn: ctx.lifecycle.bannerBn,
          bannerEn: ctx.lifecycle.bannerEn,
        },
      });
    } catch {
      res.status(500).json({
        ok: false,
        errorCode: 'TENANT_CONTEXT_FAILED',
        message: 'টেন্যান্ট তথ্য লোড করা যায়নি।',
      });
    }
  });

  // ---------------------------------------------------------------------------
  // 2. GUIDED PROVIDER ONBOARDING (/api/public/tenant-setup/:token*)
  // ---------------------------------------------------------------------------
  app.get('/api/public/tenant-setup/:token', async (req, res) => {
    const rawToken = String(req.params.token || '').trim();
    if (!rawToken || rawToken.length < 16 || rawToken.length > 160) {
      res.status(404).json({ ok: false, errorCode: 'SETUP_TOKEN_INVALID', message: 'সেটআপ লিংকটি সঠিক নয়।' });
      return;
    }

    try {
      const { db } = await getBackendService();
      const tokenHash = sha256Hex(rawToken);
      const tSnap = await getDocs(
        query(collection(db, 'tenants'), where('setupTokenHash', '==', tokenHash), limit(1))
      );
      if (tSnap.empty) {
        res.status(404).json({ ok: false, errorCode: 'SETUP_NOT_FOUND', message: 'সেটআপ লিংকটি পাওয়া যায়নি বা বাতিল হয়েছে।' });
        return;
      }

      const tDoc = tSnap.docs[0];
      const td = tDoc.data();
      const tid = tDoc.id;

      const [brandDoc, payConfigDoc, plansSnap, devSnap, msgSnap] = await Promise.all([
        getTenantSettingDoc(db, tid, 'branding'),
        getTenantSettingDoc(db, tid, 'paymentConfig'),
        getDocs(query(collection(db, 'plans'), where('tenantId', '==', tid), limit(5))),
        getDocs(query(collection(db, 'gatewayDevices'), where('tenantId', '==', tid), limit(10))),
        getDocs(query(collection(db, 'messages'), where('tenantId', '==', tid), limit(5))),
      ]);

      const activePhones = devSnap.docs.filter((d) => d.data().status === 'active').length;
      const steps: TenantSetupStepState = {
        ...defaultSetupSteps(),
        ...(td.setupSteps || {}),
        accountClaimed: Boolean(td.ownerUid),
        firstPlanCreated: Boolean(td.setupSteps?.firstPlanCreated || !plansSnap.empty),
        phonePaired: Boolean(td.setupSteps?.phonePaired || activePhones > 0),
        testSmsVerified: Boolean(
          td.setupSteps?.testSmsVerified ||
            msgSnap.docs.some((m) => m.data().status === 'sent' || m.data().status === 'delivered')
        ),
      };

      res.json({
        ok: true,
        tenantId: tid,
        slug: String(td.slug || ''),
        brandName: String(td.brandName || ''),
        edition: td.edition === 'single_user' ? 'single_user' : 'provider',
        boundDomain: String(td.boundDomain || ''),
        allowedDomains: Array.isArray(td.allowedDomains) ? td.allowedDomains : [],
        ownerClaimed: Boolean(td.ownerUid),
        ownerEmailMasked: td.ownerEmail ? maskEmailForAudit(String(td.ownerEmail)) : null,
        setupCompleted: Boolean(td.setupCompleted),
        setupSteps: steps,
        branding: brandDoc || {
          brandName: String(td.brandName || ''),
          accentColor: '#0E6B5C',
          supportPhone: String(td.contactPhone || ''),
          supportEmail: '',
        },
        payverifyStatus: {
          configured: Boolean(payConfigDoc?.storeKeyMasked && payConfigDoc?.webhookSecretMasked),
          baseUrl: String(payConfigDoc?.baseUrl || ''),
          storeKeyMasked: payConfigDoc?.storeKeyMasked || null,
          webhookSecretMasked: payConfigDoc?.webhookSecretMasked || null,
        },
        activePhonesCount: activePhones,
        plansCount: plansSnap.size,
      });
    } catch {
      res.status(500).json({ ok: false, errorCode: 'SETUP_LOOKUP_FAILED', message: 'সেটআপ তথ্য লোড করা যায়নি।' });
    }
  });

  app.post('/api/public/tenant-setup/:token/step', async (req, res) => {
    const rawToken = String(req.params.token || '').trim();
    const idToken = extractBearer(req);
    const step = String(req.body?.step || '').trim();

    if (!rawToken || !idToken) {
      res.status(401).json({ ok: false, errorCode: 'AUTH_REQUIRED', message: 'অনুগ্রহ করে আগে আপনার প্রোভাইডার অ্যাকাউন্টে লগইন বা সাইন-আপ করুন।' });
      return;
    }

    const fbUser = await lookupFirebaseTokenUser(firebaseConfig, idToken);
    if (!fbUser) {
      res.status(401).json({ ok: false, errorCode: 'UNAUTHORIZED', message: 'সেশন যাচাই করা যায়নি।' });
      return;
    }

    try {
      const { db } = await getBackendService();
      const tokenHash = sha256Hex(rawToken);
      const tSnap = await getDocs(
        query(collection(db, 'tenants'), where('setupTokenHash', '==', tokenHash), limit(1))
      );
      if (tSnap.empty) {
        res.status(404).json({ ok: false, errorCode: 'SETUP_NOT_FOUND', message: 'সেটআপ লিংকটি পাওয়া যায়নি।' });
        return;
      }

      const tRef = tSnap.docs[0].ref;
      const tid = tSnap.docs[0].id;
      const td = tSnap.docs[0].data();

      if (td.status === 'deleted' || td.status === 'suspended') {
        res.status(403).json({ ok: false, errorCode: 'TENANT_BLOCKED', message: 'এই প্রোভাইডার অ্যাকাউন্টটি সক্রিয় নয়।' });
        return;
      }

      // If tenant already has an ownerUid, only that ownerUid can modify setup steps
      if (td.ownerUid && td.ownerUid !== fbUser.uid) {
        await recordCrossTenantProbeAnd404(db, res, {
          actorUid: fbUser.uid,
          actorEmail: fbUser.email,
          targetResource: `tenant_setup:${tid}`,
        });
        return;
      }

      // Ensure platform user cannot silently hijack another tenant if they already own another tenant
      const existingAssignment = await getActorTenantAssignment(db, fbUser.uid);
      if (existingAssignment.tenantId && existingAssignment.tenantId !== tid) {
        res.status(403).json({
          ok: false,
          errorCode: 'ALREADY_ASSIGNED_ANOTHER_TENANT',
          message: 'এই ইমেইলটি ইতিমধ্যেই অন্য একটি প্রোভাইডার প্যানেলের মালিক হিসেবে যুক্ত রয়েছে।',
        });
        return;
      }

      const currentSteps: TenantSetupStepState = {
        ...defaultSetupSteps(),
        ...(td.setupSteps || {}),
      };

      if (step === 'claim_account') {
        const displayName =
          typeof req.body?.ownerName === 'string' && req.body.ownerName.trim()
            ? req.body.ownerName.trim().slice(0, 80)
            : fbUser.email.split('@')[0];
        const userSnap = await getDoc(doc(db, 'users', fbUser.uid));
        if (!userSnap.exists()) {
          await setDoc(doc(db, 'users', fbUser.uid), {
            uid: fbUser.uid,
            name: displayName,
            email: fbUser.email,
            role: 'customer', // Strictly NEVER super_admin
            isActive: true,
            planId: null,
            planName: null,
            smsBalance: 0,
            totalCreditsGiven: 0,
            totalSent: 0,
            totalPending: 0,
            tenantId: tid,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        } else {
          await updateDoc(doc(db, 'users', fbUser.uid), {
            tenantId: tid,
            updatedAt: serverTimestamp(),
          });
        }

        await setDoc(doc(db, 'tenantAdmins', fbUser.uid), {
          uid: fbUser.uid,
          tenantId: tid,
          email: fbUser.email,
          name: displayName,
          isOwner: true,
          createdAt: serverTimestamp(),
        });

        currentSteps.accountClaimed = true;
        await updateDoc(tRef, {
          ownerUid: fbUser.uid,
          ownerEmail: fbUser.email,
          ownerName: displayName,
          setupSteps: currentSteps,
          updatedAtMs: Date.now(),
        });

        res.json({ ok: true, setupSteps: currentSteps, message: 'প্রোভাইডার মালিক অ্যাকাউন্ট সংযুক্ত হয়েছে।' });
        return;
      }

      if (!td.ownerUid) {
        res.status(400).json({ ok: false, errorCode: 'CLAIM_FIRST', message: 'অনুগ্রহ করে প্রথমে ধাপ ১-এ অ্যাকাউন্ট সংযুক্ত করুন।' });
        return;
      }

      if (step === 'branding') {
        const brandName =
          typeof req.body?.brandName === 'string' && req.body.brandName.trim()
            ? req.body.brandName.trim().slice(0, 60)
            : String(td.brandName || DEFAULT_BRAND_NAME);
        const preset = resolveAccentPreset(req.body?.accentColor);
        const supportPhone = typeof req.body?.supportPhone === 'string' ? req.body.supportPhone.trim().slice(0, 40) : '';
        const supportEmail = typeof req.body?.supportEmail === 'string' ? req.body.supportEmail.trim().slice(0, 120) : fbUser.email;
        const logoUrl = typeof req.body?.logoUrl === 'string' && validateBrandLogoValue(req.body.logoUrl).valid
          ? req.body.logoUrl.trim()
          : null;

        await setTenantSettingDoc(db, tid, 'branding', {
          brandName,
          logoUrl,
          logoSavedAt: logoUrl ? serverTimestamp() : null,
          accentColor: preset.primary,
          accentHover: preset.hover,
          accentSoft: preset.soft,
          supportPhone,
          supportEmail,
          minAppVersion: '1.0.0',
          latestVersion: '1.0.0',
          updatedAt: serverTimestamp(),
        });
        await setTenantSettingDoc(db, tid, 'public', {
          contactPhone: supportPhone || DEFAULT_PUBLIC_SETTINGS.contactPhone,
          contactEmail: supportEmail || DEFAULT_PUBLIC_SETTINGS.contactEmail,
          contactAddress: 'বাংলাদেশ',
          updatedAt: serverTimestamp(),
        });
        currentSteps.brandingConfigured = true;
        await updateDoc(tRef, {
          brandName,
          contactPhone: supportPhone || td.contactPhone || null,
          setupSteps: currentSteps,
          updatedAtMs: Date.now(),
        });

        res.json({ ok: true, setupSteps: currentSteps, message: 'ব্র্যান্ডিং ও যোগাযোগ তথ্য সংরক্ষিত হয়েছে।' });
        return;
      }

      if (step === 'domain') {
        const extraDomains = sanitizeAllowedDomainsList(String(td.boundDomain || ''), req.body?.allowedDomains);
        currentSteps.domainConfigured = true;
        await updateDoc(tRef, {
          allowedDomains: extraDomains,
          setupSteps: currentSteps,
          updatedAtMs: Date.now(),
        });
        res.json({ ok: true, setupSteps: currentSteps, allowedDomains: extraDomains, message: 'ডোমেইন কনফিগারেশন সংরক্ষিত হয়েছে।' });
        return;
      }

      if (step === 'payverify') {
        const baseUrl = typeof req.body?.baseUrl === 'string' ? req.body.baseUrl.trim().slice(0, 200) : 'https://payverify.bd';
        const storeKey = typeof req.body?.storeKey === 'string' ? req.body.storeKey.trim() : '';
        const webhookSecret = typeof req.body?.webhookSecret === 'string' ? req.body.webhookSecret.trim() : '';
        const topUpRateBdt = Math.max(0.1, Number(req.body?.topUpRateBdt || 0.45));
        const minTopUpSms = Math.max(10, Math.floor(Number(req.body?.minTopUpSms || 100)));

        const prevSecretSnap = await getDoc(doc(db, 'serverSecrets', `tenant_${tid}_payverify`));
        const prevSec = prevSecretSnap.exists() ? prevSecretSnap.data() : {};
        const finalStoreKey = storeKey || String(prevSec.storeKey || '');
        const finalWebhookSecret = webhookSecret || String(prevSec.webhookSecret || '');

        if (!finalStoreKey || !finalWebhookSecret) {
          res.status(400).json({ ok: false, errorCode: 'KEYS_REQUIRED', message: 'Store Key এবং Webhook Secret দিন।' });
          return;
        }

        await setDoc(doc(db, 'serverSecrets', `tenant_${tid}_payverify`), {
          tenantId: tid,
          baseUrl,
          storeKey: finalStoreKey,
          webhookSecret: finalWebhookSecret,
          updatedAt: serverTimestamp(),
        });
        await setTenantSettingDoc(db, tid, 'paymentConfig', {
          baseUrl,
          storeKeyMasked: maskSecretPreview(finalStoreKey),
          storeKeySavedAt: serverTimestamp(),
          webhookSecretMasked: maskSecretPreview(finalWebhookSecret),
          webhookSecretSavedAt: serverTimestamp(),
          topUpRateBdt,
          minTopUpSms,
          updatedAt: serverTimestamp(),
        });
        await setTenantSettingDoc(db, tid, 'paymentPublic', {
          topUpRateBdt,
          minTopUpSms,
          payverifyConfigured: true,
          updatedAt: serverTimestamp(),
        });
        currentSteps.payverifyConfigured = true;
        await updateDoc(tRef, { setupSteps: currentSteps, updatedAtMs: Date.now() });
        res.json({ ok: true, setupSteps: currentSteps, message: 'PayVerify তথ্য নিরাপদভাবে সংরক্ষিত হয়েছে।' });
        return;
      }

      if (step === 'first_plan') {
        const name = typeof req.body?.name === 'string' && req.body.name.trim() ? req.body.name.trim().slice(0, 60) : 'স্টার্টার প্যাক';
        const smsCount = Math.max(10, Math.floor(Number(req.body?.smsCount || 500)));
        const priceBdt = Math.max(10, Math.floor(Number(req.body?.priceBdt || 250)));
        const planId = `tplan_${tid.slice(-6)}_${crypto.randomBytes(3).toString('hex')}`;
        await setDoc(doc(db, 'plans', planId), {
          id: planId,
          name,
          smsCount,
          priceBdt,
          isPopular: true,
          sortOrder: 1,
          tenantId: tid,
          updatedAt: serverTimestamp(),
        });
        currentSteps.firstPlanCreated = true;
        await updateDoc(tRef, { setupSteps: currentSteps, updatedAtMs: Date.now() });
        res.json({ ok: true, planId, setupSteps: currentSteps, message: 'প্রথম SMS প্যাকেজ তৈরি হয়েছে।' });
        return;
      }

      if (step === 'check_phone_and_test') {
        const [devSnap, msgSnap] = await Promise.all([
          getDocs(query(collection(db, 'gatewayDevices'), where('tenantId', '==', tid), limit(10))),
          getDocs(query(collection(db, 'messages'), where('tenantId', '==', tid), limit(20))),
        ]);
        const hasPhone = devSnap.docs.some((d) => d.data().status === 'active');
        const hasTestSent = msgSnap.docs.some((d) => d.data().status === 'sent' || d.data().status === 'delivered');
        if (hasPhone) currentSteps.phonePaired = true;
        if (hasTestSent || Boolean(req.body?.markTestVerified)) currentSteps.testSmsVerified = true;
        await updateDoc(tRef, { setupSteps: currentSteps, updatedAtMs: Date.now() });
        res.json({ ok: true, setupSteps: currentSteps, hasPhone, hasTestSent });
        return;
      }

      if (step === 'complete') {
        currentSteps.launchConfirmed = true;
        await updateDoc(tRef, {
          setupSteps: currentSteps,
          setupCompleted: true,
          status: 'active',
          updatedAtMs: Date.now(),
        });
        await writeAdminAudit(db, {
          category: 'provider',
          action: 'tenant_onboarding_completed',
          detailBn: `${String(td.brandName || tid)} প্রোভাইডার প্যানেল সফলভাবে চালু হয়েছে।`,
          targetId: tid,
          tenantId: tid,
          adminUid: fbUser.uid,
          adminName: String(td.ownerName || fbUser.email),
          adminEmail: fbUser.email,
        });
        res.json({
          ok: true,
          setupCompleted: true,
          setupSteps: currentSteps,
          message: 'অভিনন্দন! আপনার প্রোভাইডার প্যানেল এখন সবার জন্য উন্মুক্ত।',
        });
        return;
      }

      res.status(400).json({ ok: false, errorCode: 'UNKNOWN_STEP', message: 'সঠিক সেটআপ ধাপ নয়।' });
    } catch {
      res.status(500).json({ ok: false, errorCode: 'SETUP_STEP_FAILED', message: 'সেটআপ ধাপ সম্পন্ন করা যায়নি।' });
    }
  });

  // ---------------------------------------------------------------------------
  // 3. TENANT ADMIN SELF-SERVICE LICENCE STATUS & SUPPORT-ACCESS TOGGLE
  // ---------------------------------------------------------------------------
  app.get('/api/admin/tenant-licence-status', async (req, res) => {
    const actor = await requireAdminActorOrSend(req, res, firebaseConfig, getBackendService, {
      anyOfPermissions: ['viewDashboard'],
    });
    if (!actor) return;

    try {
      const { db } = await getBackendService();
      if (!actor.tenantId) {
        res.json({
          ok: true,
          isPlatform: true,
          lifecycle: evaluateLicenceExpiryAndGrace({ isPlatformOwner: true, licence: null }),
        });
        return;
      }

      const ctx = await getTenantAndLicenceContext(db, actor.tenantId);
      if (!ctx.tenant) {
        res.status(404).json({ ok: false, errorCode: 'NOT_FOUND', message: 'টেন্যান্ট পাওয়া যায়নি।' });
        return;
      }

      const [usersSnap, devSnap, monthlySmsUsed, auditsSnap] = await Promise.all([
        getDocs(query(collection(db, 'users'), where('tenantId', '==', actor.tenantId), limit(500))),
        getDocs(query(collection(db, 'gatewayDevices'), where('tenantId', '==', actor.tenantId), limit(100))),
        countTenantMonthlySmsParts(db, actor.tenantId),
        getDocs(query(collection(db, 'adminAudits'), where('tenantId', '==', actor.tenantId), limit(50))),
      ]);

      const customerCount = usersSnap.docs.filter((d) => d.data().role === 'customer').length;
      const nowMs = Date.now();
      const totalPhonesCount = devSnap.docs.filter((d) => d.data().status !== 'disconnected').length;
      const onlinePhonesCount = devSnap.docs.filter((d) => {
        const seen = toMillisSafe(d.data().lastSeenAt);
        return d.data().status === 'active' && seen !== null && nowMs - seen <= 90_000;
      }).length;

      const supportWindow = evaluateSupportAccessWindow(ctx.tenant.supportAccess, nowMs);
      const ownerAccessLogs = auditsSnap.docs
        .map((d) => ({ id: d.id, ...d.data(), createdAtMs: toMillisSafe(d.data().createdAt) }))
        .filter((a: Record<string, unknown>) =>
          a.action === 'owner_support_inspection' ||
          a.action === 'support_access_enabled' ||
          a.action === 'support_access_disabled'
        )
        .sort((a, b) => (b.createdAtMs || 0) - (a.createdAtMs || 0))
        .slice(0, 15);

      res.json({
        ok: true,
        isPlatform: false,
        tenantId: actor.tenantId,
        slug: ctx.tenant.slug,
        brandName: ctx.tenant.brandName,
        edition: ctx.tenant.edition,
        status: ctx.tenant.status,
        setupCompleted: ctx.tenant.setupCompleted,
        maskedLicenceKey: ctx.licence?.maskedKey || null,
        isLifetime: Boolean(ctx.licence?.isLifetime),
        expiresAtMs: ctx.licence ? toMillisSafe(ctx.licence.expiresAt) : null,
        limits: ctx.limits,
        usage: {
          customerCount,
          onlinePhonesCount,
          totalPhonesCount,
          monthlySmsUsed,
        },
        lifecycle: ctx.lifecycle,
        supportAccess: {
          enabled: supportWindow.active,
          expiresAtMs: supportWindow.expiresAtMs,
          remainingHours: supportWindow.remainingHours,
          lastOwnerInspectionAtMs: ctx.tenant.supportAccess?.lastOwnerInspectionAtMs ?? null,
          lastOwnerEmailMasked: ctx.tenant.supportAccess?.lastOwnerEmailMasked ?? null,
        },
        ownerAccessLogs,
      });
    } catch {
      res.status(500).json({ ok: false, errorCode: 'TENANT_STATUS_FAILED', message: 'লাইসেন্স ও সীমা তথ্য লোড করা যায়নি।' });
    }
  });

  app.post('/api/admin/support-access', async (req, res) => {
    const actor = await requireAdminActorOrSend(req, res, firebaseConfig, getBackendService, {
      ownerOnly: true,
    });
    if (!actor) return;

    if (!actor.tenantId) {
      res.status(400).json({
        ok: false,
        errorCode: 'TENANT_ONLY',
        message: 'সাপোর্ট-অ্যাক্সেস শুধুমাত্র প্রোভাইডার টেন্যান্ট অ্যাডমিনের জন্য প্রযোজ্য।',
      });
      return;
    }

    const enabled = Boolean(req.body?.enabled);
    const hoursRaw = Number(req.body?.durationHours ?? 24);
    const durationHours = Math.max(1, Math.min(SUPPORT_ACCESS_MAX_HOURS, Math.floor(Number.isFinite(hoursRaw) ? hoursRaw : 24)));

    try {
      const { db } = await getBackendService();
      const nowMs = Date.now();
      const expiresAtMs = enabled ? nowMs + durationHours * 60 * 60 * 1000 : null;

      const tRef = doc(db, 'tenants', actor.tenantId);
      const tSnap = await getDoc(tRef);
      if (!tSnap.exists()) {
        res.status(404).json({ ok: false, errorCode: 'NOT_FOUND', message: 'টেন্যান্ট পাওয়া যায়নি।' });
        return;
      }

      const prevGrant = tSnap.data().supportAccess || {};
      await updateDoc(tRef, {
        supportAccess: {
          ...prevGrant,
          enabled,
          grantedByUid: enabled ? actor.uid : null,
          grantedByEmailMasked: enabled ? maskEmailForAudit(actor.email) : null,
          grantedAtMs: enabled ? nowMs : null,
          expiresAtMs,
        },
        updatedAtMs: nowMs,
      });

      await writeAdminAudit(db, {
        category: 'provider',
        action: enabled ? 'support_access_enabled' : 'support_access_disabled',
        detailBn: enabled
          ? `মালিককে ${durationHours} ঘণ্টার জন্য সাপোর্ট-অ্যাক্সেস অনুমতি দেওয়া হয়েছে।`
          : 'মালিকের সাপোর্ট-অ্যাক্সেস অনুমতি বন্ধ করা হয়েছে।',
        targetId: actor.tenantId,
        tenantId: actor.tenantId,
        adminUid: actor.uid,
        adminName: actor.name,
        adminEmail: actor.email,
      });

      res.json({
        ok: true,
        enabled,
        expiresAtMs,
        message: enabled
          ? `সাপোর্ট-অ্যাক্সেস ${durationHours} ঘণ্টার জন্য চালু হয়েছে।`
          : 'সাপোর্ট-অ্যাক্সেস বন্ধ করা হয়েছে।',
      });
    } catch {
      res.status(500).json({ ok: false, errorCode: 'SUPPORT_ACCESS_FAILED', message: 'সাপোর্ট-অ্যাক্সেস পরিবর্তন করা যায়নি।' });
    }
  });

  app.post('/api/admin/tenant-plans/seed', async (req, res) => {
    const actor = await requireAdminActorOrSend(req, res, firebaseConfig, getBackendService, {
      permission: 'managePlans',
    });
    if (!actor) return;

    try {
      const { db } = await getBackendService();
      const tid = actor.tenantId;
      const existing = tid
        ? await getDocs(query(collection(db, 'plans'), where('tenantId', '==', tid), limit(5)))
        : await getDocs(query(collection(db, 'plans'), limit(10)));
      const scopedExisting = tid
        ? existing.docs
        : existing.docs.filter((d) => !d.data().tenantId);

      if (scopedExisting.length > 0) {
        res.json({ ok: true, seeded: false, message: 'প্ল্যান ইতিমধ্যেই রয়েছে।' });
        return;
      }

      for (const p of INITIAL_SEED_PLANS) {
        const planId = tid ? `${tid.slice(0, 10)}_${p.id}` : p.id;
        await setDoc(doc(db, 'plans', planId), {
          id: planId,
          name: p.name,
          smsCount: p.smsCount,
          priceBdt: p.priceBdt,
          isPopular: p.isPopular,
          sortOrder: p.sortOrder,
          ...(tid ? { tenantId: tid } : {}),
          updatedAt: serverTimestamp(),
        });
      }

      res.json({ ok: true, seeded: true, message: 'প্রাথমিক SMS প্যাকেজ যোগ করা হয়েছে।' });
    } catch {
      res.status(500).json({ ok: false, errorCode: 'SEED_FAILED', message: 'প্ল্যান তৈরি করা যায়নি।' });
    }
  });

  // ---------------------------------------------------------------------------
  // 4. PLATFORM OWNER "প্রোভাইডার" OVERSIGHT APIs (Strictly Platform Owner ONLY)
  // ---------------------------------------------------------------------------
  app.get('/api/admin/providers', async (req, res) => {
    const actor = await requirePlatformOwner(req, res);
    if (!actor) return;

    try {
      const { db } = await getBackendService();
      const [tSnap, lpSnap] = await Promise.all([
        getDocs(query(collection(db, 'tenants'), limit(200))),
        getDocs(query(collection(db, 'licencePayments'), limit(200))),
      ]);

      const rows = await Promise.all(tSnap.docs.map((d) => computeTenantOwnerRow(db, d)));
      rows.sort((a, b) => b.tenant.createdAtMs - a.tenant.createdAtMs);

      const totalLicenceRevenueBdt = lpSnap.docs.reduce(
        (sum, d) => sum + Number(d.data().amountBdt || 0),
        0
      );

      res.json({
        ok: true,
        providers: rows,
        licenceRevenueSummary: {
          totalLicenceRevenueBdt,
          paymentCount: lpSnap.size,
        },
      });
    } catch {
      res.status(500).json({ ok: false, errorCode: 'PROVIDERS_LOAD_FAILED', message: 'প্রোভাইডার তালিকা লোড করা যায়নি।' });
    }
  });

  app.post('/api/admin/providers', async (req, res) => {
    const actor = await requirePlatformOwner(req, res);
    if (!actor) return;

    const brandName = typeof req.body?.brandName === 'string' ? req.body.brandName.trim().slice(0, 60) : '';
    const buyerName =
      typeof req.body?.buyerName === 'string' && req.body.buyerName.trim()
        ? req.body.buyerName.trim().slice(0, 100)
        : brandName;
    const buyerContact =
      typeof req.body?.buyerContact === 'string' && req.body.buyerContact.trim()
        ? req.body.buyerContact.trim().slice(0, 120)
        : null;
    const rawSlug = typeof req.body?.slug === 'string' && req.body.slug.trim()
      ? req.body.slug.trim().toLowerCase()
      : slugifyTenantBrand(brandName || 'partner');
    const edition: LicenceEdition = req.body?.edition === 'single_user' ? 'single_user' : 'provider';
    const rawDomain = typeof req.body?.boundDomain === 'string' ? req.body.boundDomain.trim() : '';
    const isLifetime = Boolean(req.body?.isLifetime);
    const expiryDateStr = typeof req.body?.expiryDate === 'string' ? req.body.expiryDate.trim() : '';

    const allowedPhones = Math.max(1, Math.min(200, Math.floor(Number(req.body?.allowedPhones ?? 2))));
    const maxCustomers = sanitizePositiveOrZeroInt(req.body?.maxCustomers, 1_000_000);
    const maxWebsitesPerCustomer = sanitizePositiveOrZeroInt(req.body?.maxWebsitesPerCustomer, 10_000);
    const monthlySmsCap = sanitizePositiveOrZeroInt(req.body?.monthlySmsCap, 100_000_000);
    const supportLevelNote =
      typeof req.body?.supportLevelNote === 'string' && req.body.supportLevelNote.trim()
        ? req.body.supportLevelNote.trim().slice(0, 300)
        : null;
    const initialPaymentBdt =
      req.body?.pricePaidBdt !== undefined && req.body?.pricePaidBdt !== null && String(req.body.pricePaidBdt).trim() !== ''
        ? Math.max(0, Math.round(Number(req.body.pricePaidBdt)))
        : null;

    if (!brandName || brandName.length < 2) {
      res.status(400).json({ ok: false, errorCode: 'INVALID_BRAND', message: 'প্রোভাইডার ব্র্যান্ডের নাম লিখুন।' });
      return;
    }
    if (!isValidTenantSlug(rawSlug)) {
      res.status(400).json({ ok: false, errorCode: 'INVALID_SLUG', message: 'সঠিক স্লাগ লিখুন (৩–৪৮ অক্ষর, শুধু ইংরেজি ছোট হাতের অক্ষর, সংখ্যা ও হাইফেন)।' });
      return;
    }
    if (!isValidLicenceDomain(rawDomain)) {
      res.status(400).json({ ok: false, errorCode: 'INVALID_DOMAIN', message: 'সঠিক প্রাইমারি ডোমেইন লিখুন (যেমন: sms.partner.bd)।' });
      return;
    }

    let expiresAtMs: number | null = null;
    if (!isLifetime) {
      expiresAtMs = parseExpiryDateEndOfDayMs(expiryDateStr);
      if (!expiresAtMs) {
        res.status(400).json({ ok: false, errorCode: 'INVALID_EXPIRY', message: 'মেয়াদোত্তীর্ণের সঠিক তারিখ দিন অথবা আজীবন নির্বাচন করুন।' });
        return;
      }
    }

    try {
      const { db } = await getBackendService();
      const dupSlug = await getDocs(query(collection(db, 'tenants'), where('slug', '==', rawSlug), limit(1)));
      if (!dupSlug.empty) {
        res.status(409).json({ ok: false, errorCode: 'SLUG_EXISTS', message: 'এই স্লাগটি ইতিমধ্যেই ব্যবহৃত হচ্ছে। অন্য স্লাগ দিন।' });
        return;
      }

      const tenantId = randomDocId('tnt');
      const licenceId = randomDocId('lic');
      const rawKey = generateStrongLicenceKey();
      const keyHash = sha256Hex(rawKey);
      const maskedKey = maskLicenceKey(rawKey);
      const boundDomain = normalizeLicenceDomain(rawDomain);
      const allowedDomains = sanitizeAllowedDomainsList(boundDomain, req.body?.allowedDomains);

      const rawSetupToken = crypto.randomBytes(24).toString('base64url');
      const setupTokenHash = sha256Hex(rawSetupToken);
      const setupTokenMasked = maskSecretPreview(rawSetupToken);
      const nowMs = Date.now();

      await setDoc(doc(db, 'licences', licenceId), {
        id: licenceId,
        buyerName,
        buyerContact,
        edition,
        boundDomain,
        allowedDomains,
        isLifetime,
        expiresAt: expiresAtMs ? Timestamp.fromMillis(expiresAtMs) : null,
        allowedPhones,
        maxCustomers,
        maxWebsitesPerCustomer,
        monthlySmsCap,
        supportLevelNote,
        tenantId,
        pricePaidBdt: initialPaymentBdt,
        note: `Provider Tenant: ${brandName} (${rawSlug})`,
        maskedKey,
        keyHash,
        status: 'active',
        boundPhones: [],
        createdBy: actor.uid,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });

      await setDoc(doc(db, 'tenants', tenantId), {
        id: tenantId,
        slug: rawSlug,
        brandName,
        ownerUid: null,
        ownerEmail: null,
        ownerName: buyerName,
        contactPhone: buyerContact,
        licenceId,
        edition,
        boundDomain,
        allowedDomains,
        status: 'pending_setup',
        suspendedReasonBn: null,
        suspendedAtMs: null,
        deletedAtMs: null,
        purgeAfterMs: null,
        setupCompleted: false,
        setupSteps: defaultSetupSteps(),
        setupTokenHash,
        setupTokenMasked,
        supportAccess: { enabled: false, expiresAtMs: null },
        lastActivityAtMs: nowMs,
        createdBy: actor.uid,
        createdAtMs: nowMs,
        updatedAtMs: nowMs,
      });

      // Initialize strictly isolated tenant branding & public defaults (no platform info)
      await setTenantSettingDoc(db, tenantId, 'branding', {
        brandName,
        logoUrl: null,
        logoSavedAt: null,
        accentColor: '#0E6B5C',
        accentHover: '#095246',
        accentSoft: '#E3F2EE',
        supportPhone: buyerContact || '',
        supportEmail: '',
        minAppVersion: '1.0.0',
        latestVersion: '1.0.0',
        updatedAt: serverTimestamp(),
      });
      await setTenantSettingDoc(db, tenantId, 'public', {
        contactPhone: buyerContact || '',
        contactEmail: '',
        contactAddress: 'বাংলাদেশ',
        updatedAt: serverTimestamp(),
      });
      await setTenantSettingDoc(db, tenantId, 'publicSite', {
        ...DEFAULT_PUBLIC_SITE_CONTENT,
        updatedAt: serverTimestamp(),
      });
      await setTenantSettingDoc(db, tenantId, 'simAlerts', {
        ...DEFAULT_SIM_ALERT_SETTINGS,
        updatedAt: serverTimestamp(),
      });
      await setTenantSettingDoc(db, tenantId, 'developerDocs', {
        ...DEFAULT_DEVELOPER_DOCS_CMS,
        updatedAt: serverTimestamp(),
      });

      if (initialPaymentBdt !== null && initialPaymentBdt > 0) {
        const lpId = randomDocId('licpay');
        await setDoc(doc(db, 'licencePayments', lpId), {
          id: lpId,
          tenantId,
          tenantSlug: rawSlug,
          tenantBrandName: brandName,
          licenceId,
          amountBdt: initialPaymentBdt,
          paymentMethod: 'ম্যানুয়াল/প্রাথমিক লাইসেন্স ফি',
          reference: `INIT-${licenceId.slice(-6).toUpperCase()}`,
          note: 'প্রোভাইডার তৈরির সময় রেকর্ডকৃত লাইসেন্স ফি',
          paidAtMs: nowMs,
          recordedByUid: actor.uid,
          recordedByName: actor.name,
          createdAtMs: nowMs,
        });
      }

      await setDoc(doc(db, 'licenceAudits', randomDocId('laud')), {
        licenceId,
        action: 'created',
        actorType: 'admin',
        actorId: actor.uid,
        actorName: actor.name,
        reason: null,
        detailBn: `প্রোভাইডার "${brandName}" (${rawSlug}) তৈরি এবং লাইসেন্স ইস্যু হয়েছে।`,
        createdAt: serverTimestamp(),
      });

      await writeAdminAudit(db, {
        category: 'provider',
        action: 'provider_created',
        detailBn: `নতুন প্রোভাইডার "${brandName}" (${rawSlug}, ${boundDomain}) তৈরি হয়েছে।`,
        targetId: tenantId,
        adminUid: actor.uid,
        adminName: actor.name,
        adminEmail: actor.email,
      });

      const baseUrl = await resolveCanonicalBaseUrlForRequest(req, getBackendService);
      const setupUrl = `${baseUrl}/setup/${rawSetupToken}`;

      res.status(201).json({
        ok: true,
        tenantId,
        slug: rawSlug,
        licenceId,
        licenceKey: rawKey,
        maskedKey,
        setupUrl,
        message: 'নতুন প্রোভাইডার ও লাইসেন্স তৈরি হয়েছে। নিচের সেটআপ লিংক ও কী ক্রেতাকে পাঠান।',
      });
    } catch {
      res.status(500).json({ ok: false, errorCode: 'PROVIDER_CREATE_FAILED', message: 'প্রোভাইডার তৈরি করা যায়নি।' });
    }
  });

  app.post('/api/admin/providers/:tenantId/limits', async (req, res) => {
    const actor = await requirePlatformOwner(req, res);
    if (!actor) return;

    const tid = String(req.params.tenantId || '').trim();
    const reasonCheck = validateMandatoryReason(req.body?.reason, 3);
    if (!reasonCheck.ok) {
      res.status(400).json({ ok: false, errorCode: 'REASON_REQUIRED', message: reasonCheck.errorBn });
      return;
    }

    try {
      const { db } = await getBackendService();
      const ctx = await getTenantAndLicenceContext(db, tid);
      if (!ctx.tenant || !ctx.licence) {
        res.status(404).json({ ok: false, errorCode: 'NOT_FOUND', message: 'প্রোভাইডার বা লাইসেন্স পাওয়া যায়নি।' });
        return;
      }

      const nextEdition: LicenceEdition =
        req.body?.edition === 'single_user' ? 'single_user' : 'provider';

      const usersSnap = await getDocs(
        query(collection(db, 'users'), where('tenantId', '==', tid), limit(500))
      );
      const existingCustomerCount = usersSnap.docs.filter((d) => d.data().role === 'customer').length;

      const migrationCheck = evaluateEditionMigrationEligibility({
        fromEdition: ctx.tenant.edition,
        toEdition: nextEdition,
        existingCustomerCount,
      });
      if (!migrationCheck.ok) {
        res.status(400).json({
          ok: false,
          errorCode: migrationCheck.errorCode,
          message: migrationCheck.messageBn,
        });
        return;
      }

      const allowedPhones = Math.max(1, Math.min(200, Math.floor(Number(req.body?.allowedPhones ?? ctx.limits.allowedPhones))));
      const maxCustomers = sanitizePositiveOrZeroInt(req.body?.maxCustomers ?? ctx.limits.maxCustomers, 1_000_000);
      const maxWebsitesPerCustomer = sanitizePositiveOrZeroInt(
        req.body?.maxWebsitesPerCustomer ?? ctx.limits.maxWebsitesPerCustomer,
        10_000
      );
      const monthlySmsCap = sanitizePositiveOrZeroInt(
        req.body?.monthlySmsCap ?? ctx.limits.monthlySmsCap,
        100_000_000
      );
      const boundDomain =
        typeof req.body?.boundDomain === 'string' && isValidLicenceDomain(req.body.boundDomain)
          ? normalizeLicenceDomain(req.body.boundDomain)
          : ctx.tenant.boundDomain;
      const allowedDomains = sanitizeAllowedDomainsList(boundDomain, req.body?.allowedDomains ?? ctx.limits.allowedDomains);
      const supportLevelNote =
        typeof req.body?.supportLevelNote === 'string' && req.body.supportLevelNote.trim()
          ? req.body.supportLevelNote.trim().slice(0, 300)
          : null;

      const isLifetime =
        req.body?.isLifetime !== undefined ? Boolean(req.body.isLifetime) : Boolean(ctx.licence.isLifetime);
      let expiresAtMs: number | null = isLifetime ? null : toMillisSafe(ctx.licence.expiresAt);
      if (!isLifetime && typeof req.body?.expiryDate === 'string' && req.body.expiryDate.trim()) {
        const parsed = parseExpiryDateEndOfDayMs(req.body.expiryDate.trim());
        if (!parsed) {
          res.status(400).json({ ok: false, errorCode: 'INVALID_EXPIRY', message: 'সঠিক মেয়াদোত্তীর্ণের তারিখ দিন।' });
          return;
        }
        expiresAtMs = parsed;
      }
      if (!isLifetime && !expiresAtMs) {
        res.status(400).json({ ok: false, errorCode: 'INVALID_EXPIRY', message: 'মেয়াদোত্তীর্ণের তারিখ দিন।' });
        return;
      }

      await updateDoc(doc(db, 'licences', ctx.tenant.licenceId), {
        edition: nextEdition,
        boundDomain,
        allowedDomains,
        isLifetime,
        expiresAt: expiresAtMs ? Timestamp.fromMillis(expiresAtMs) : null,
        allowedPhones,
        maxCustomers,
        maxWebsitesPerCustomer,
        monthlySmsCap,
        supportLevelNote,
        status: 'active',
        updatedAt: serverTimestamp(),
      });

      await updateDoc(doc(db, 'tenants', tid), {
        edition: nextEdition,
        boundDomain,
        allowedDomains,
        updatedAtMs: Date.now(),
      });

      await setDoc(doc(db, 'licenceAudits', randomDocId('laud')), {
        licenceId: ctx.tenant.licenceId,
        action: 'extended',
        actorType: 'admin',
        actorId: actor.uid,
        actorName: actor.name,
        reason: reasonCheck.value,
        detailBn: `সীমা ও মেয়াদ হালনাগাদ (${nextEdition}, গ্রাহক: ${maxCustomers || 'সীমাহীন'}, ফোন: ${allowedPhones}, মাসিক SMS: ${monthlySmsCap || 'সীমাহীন'})।`,
        createdAt: serverTimestamp(),
      });

      await writeAdminAudit(db, {
        category: 'provider',
        action: 'provider_limits_updated',
        detailBn: `প্রোভাইডার "${ctx.tenant.brandName}"-এর সীমা/মেয়াদ আপডেট হয়েছে (পুরোনো কোনো ডেটা মুছে ফেলা হয়নি)।`,
        reason: reasonCheck.value,
        targetId: tid,
        adminUid: actor.uid,
        adminName: actor.name,
        adminEmail: actor.email,
      });

      res.json({ ok: true, message: 'প্রোভাইডার সীমা ও মেয়াদ সংরক্ষিত হয়েছে (বিদ্যমান ডেটা সম্পূর্ণ সুরক্ষিত)।' });
    } catch {
      res.status(500).json({ ok: false, errorCode: 'LIMITS_UPDATE_FAILED', message: 'সীমা আপডেট করা যায়নি।' });
    }
  });

  app.post('/api/admin/providers/:tenantId/suspend', async (req, res) => {
    const actor = await requirePlatformOwner(req, res);
    if (!actor) return;

    const tid = String(req.params.tenantId || '').trim();
    const reasonCheck = validateMandatoryReason(req.body?.reason, 4);
    if (!reasonCheck.ok) {
      res.status(400).json({ ok: false, errorCode: 'REASON_REQUIRED', message: reasonCheck.errorBn });
      return;
    }

    try {
      const { db } = await getBackendService();
      const tRef = doc(db, 'tenants', tid);
      const tSnap = await getDoc(tRef);
      if (!tSnap.exists()) {
        res.status(404).json({ ok: false, errorCode: 'NOT_FOUND', message: 'প্রোভাইডার পাওয়া যায়নি।' });
        return;
      }

      const nowMs = Date.now();
      await updateDoc(tRef, {
        status: 'suspended',
        suspendedReasonBn: reasonCheck.value,
        suspendedAtMs: nowMs,
        updatedAtMs: nowMs,
      });

      await writeAdminAudit(db, {
        category: 'provider',
        action: 'provider_suspended',
        detailBn: `প্রোভাইডার "${String(tSnap.data().brandName || tid)}" স্থগিত করা হয়েছে।`,
        reason: reasonCheck.value,
        targetId: tid,
        adminUid: actor.uid,
        adminName: actor.name,
        adminEmail: actor.email,
      });

      res.json({ ok: true, message: 'প্রোভাইডার সাময়িকভাবে স্থগিত করা হয়েছে।' });
    } catch {
      res.status(500).json({ ok: false, errorCode: 'SUSPEND_FAILED', message: 'স্থগিত করা যায়নি।' });
    }
  });

  app.post('/api/admin/providers/:tenantId/reactivate', async (req, res) => {
    const actor = await requirePlatformOwner(req, res);
    if (!actor) return;

    const tid = String(req.params.tenantId || '').trim();
    const reason = typeof req.body?.reason === 'string' && req.body.reason.trim() ? req.body.reason.trim().slice(0, 240) : null;

    try {
      const { db } = await getBackendService();
      const tRef = doc(db, 'tenants', tid);
      const tSnap = await getDoc(tRef);
      if (!tSnap.exists()) {
        res.status(404).json({ ok: false, errorCode: 'NOT_FOUND', message: 'প্রোভাইডার পাওয়া যায়নি।' });
        return;
      }

      const td = tSnap.data();
      const nextStatus = td.setupCompleted ? 'active' : 'pending_setup';
      await updateDoc(tRef, {
        status: nextStatus,
        suspendedReasonBn: null,
        suspendedAtMs: null,
        updatedAtMs: Date.now(),
      });

      if (td.licenceId) {
        await updateDoc(doc(db, 'licences', String(td.licenceId)), {
          status: 'active',
          updatedAt: serverTimestamp(),
        }).catch(() => {});
      }

      await writeAdminAudit(db, {
        category: 'provider',
        action: 'provider_reactivated',
        detailBn: `প্রোভাইডার "${String(td.brandName || tid)}" পুনরায় চালু করা হয়েছে।`,
        reason,
        targetId: tid,
        adminUid: actor.uid,
        adminName: actor.name,
        adminEmail: actor.email,
      });

      res.json({ ok: true, message: 'প্রোভাইডার পুনরায় চালু করা হয়েছে।' });
    } catch {
      res.status(500).json({ ok: false, errorCode: 'REACTIVATE_FAILED', message: 'পুনরায় চালু করা যায়নি।' });
    }
  });

  app.post('/api/admin/providers/:tenantId/reset-binding', async (req, res) => {
    const actor = await requirePlatformOwner(req, res);
    if (!actor) return;

    const tid = String(req.params.tenantId || '').trim();
    const reasonCheck = validateMandatoryReason(req.body?.reason, 3);
    if (!reasonCheck.ok) {
      res.status(400).json({ ok: false, errorCode: 'REASON_REQUIRED', message: reasonCheck.errorBn });
      return;
    }

    try {
      const { db } = await getBackendService();
      const ctx = await getTenantAndLicenceContext(db, tid);
      if (!ctx.tenant || !ctx.licence) {
        res.status(404).json({ ok: false, errorCode: 'NOT_FOUND', message: 'প্রোভাইডার বা লাইসেন্স পাওয়া যায়নি।' });
        return;
      }

      const prevPhones = Array.isArray(ctx.licence.boundPhones) ? ctx.licence.boundPhones : [];
      await updateDoc(doc(db, 'licences', ctx.tenant.licenceId), {
        boundPhones: [],
        updatedAt: serverTimestamp(),
      });

      for (const p of prevPhones) {
        if (p && typeof p === 'object' && 'deviceUid' in p && typeof p.deviceUid === 'string') {
          await updateDoc(doc(db, 'gatewayDevices', p.deviceUid), {
            licenceStatus: 'revoked',
            updatedAt: serverTimestamp(),
          }).catch(() => {});
        }
      }

      await writeAdminAudit(db, {
        category: 'provider',
        action: 'provider_binding_reset',
        detailBn: `প্রোভাইডার "${ctx.tenant.brandName}"-এর ফোন বাইন্ডিং রিসেট হয়েছে।`,
        reason: reasonCheck.value,
        targetId: tid,
        adminUid: actor.uid,
        adminName: actor.name,
        adminEmail: actor.email,
      });

      res.json({ ok: true, message: 'ফোন বাইন্ডিং রিসেট হয়েছে।' });
    } catch {
      res.status(500).json({ ok: false, errorCode: 'RESET_FAILED', message: 'ফোন বাইন্ডিং রিসেট করা যায়নি।' });
    }
  });

  // Owner-side Licence Fee Payments (Strictly separated from SMS revenue)
  app.get('/api/admin/licence-payments', async (req, res) => {
    const actor = await requirePlatformOwner(req, res);
    if (!actor) return;

    try {
      const { db } = await getBackendService();
      const snap = await getDocs(query(collection(db, 'licencePayments'), limit(300)));
      const items = snap.docs
        .map((d) => d.data() as LicencePaymentRecord)
        .sort((a, b) => b.paidAtMs - a.paidAtMs);
      res.json({ ok: true, items });
    } catch {
      res.status(500).json({ ok: false, errorCode: 'PAYMENTS_LOAD_FAILED', message: 'লাইসেন্স পেমেন্ট লোড করা যায়নি।' });
    }
  });

  app.post('/api/admin/providers/:tenantId/payments', async (req, res) => {
    const actor = await requirePlatformOwner(req, res);
    if (!actor) return;

    const tid = String(req.params.tenantId || '').trim();
    const amountBdt = Math.round(Number(req.body?.amountBdt || 0));
    const paymentMethod =
      typeof req.body?.paymentMethod === 'string' && req.body.paymentMethod.trim()
        ? req.body.paymentMethod.trim().slice(0, 60)
        : 'বিকাশ / ব্যাংক ট্রান্সফার';
    const reference =
      typeof req.body?.reference === 'string' && req.body.reference.trim()
        ? req.body.reference.trim().slice(0, 80)
        : `LIC-${Date.now().toString().slice(-6)}`;
    const note = typeof req.body?.note === 'string' && req.body.note.trim() ? req.body.note.trim().slice(0, 200) : null;

    if (!Number.isFinite(amountBdt) || amountBdt <= 0 || amountBdt > 10_000_000) {
      res.status(400).json({ ok: false, errorCode: 'INVALID_AMOUNT', message: 'সঠিক টাকার পরিমাণ লিখুন।' });
      return;
    }

    try {
      const { db } = await getBackendService();
      const tSnap = await getDoc(doc(db, 'tenants', tid));
      if (!tSnap.exists()) {
        res.status(404).json({ ok: false, errorCode: 'NOT_FOUND', message: 'প্রোভাইডার পাওয়া যায়নি।' });
        return;
      }

      const td = tSnap.data();
      const nowMs = Date.now();
      const lpId = randomDocId('licpay');
      const record: LicencePaymentRecord = {
        id: lpId,
        tenantId: tid,
        tenantSlug: String(td.slug || ''),
        tenantBrandName: String(td.brandName || ''),
        licenceId: String(td.licenceId || ''),
        amountBdt,
        paymentMethod,
        reference,
        note,
        paidAtMs: nowMs,
        recordedByUid: actor.uid,
        recordedByName: actor.name,
        createdAtMs: nowMs,
      };
      await setDoc(doc(db, 'licencePayments', lpId), record);

      await writeAdminAudit(db, {
        category: 'provider',
        action: 'licence_payment_recorded',
        detailBn: `প্রোভাইডার "${record.tenantBrandName}" থেকে ৳${amountBdt.toLocaleString('en-US')} লাইসেন্স ফি রেকর্ড হয়েছে (${reference})।`,
        targetId: tid,
        adminUid: actor.uid,
        adminName: actor.name,
        adminEmail: actor.email,
      });

      res.status(201).json({ ok: true, payment: record, message: 'লাইসেন্স ফি পেমেন্ট রেকর্ড হয়েছে।' });
    } catch {
      res.status(500).json({ ok: false, errorCode: 'PAYMENT_SAVE_FAILED', message: 'পেমেন্ট রেকর্ড করা যায়নি।' });
    }
  });

  app.get('/api/admin/providers/:tenantId/export', async (req, res) => {
    const actor = await requirePlatformOwner(req, res);
    if (!actor) return;

    const tid = String(req.params.tenantId || '').trim();
    try {
      const { db } = await getBackendService();
      const tDoc = await getDoc(doc(db, 'tenants', tid));
      if (!tDoc.exists()) {
        res.status(404).json({ ok: false, errorCode: 'NOT_FOUND', message: 'প্রোভাইডার পাওয়া যায়নি।' });
        return;
      }

      const row = await computeTenantOwnerRow(db, tDoc);
      const [plansSnap, paySnap] = await Promise.all([
        getDocs(query(collection(db, 'plans'), where('tenantId', '==', tid), limit(50))),
        getDocs(query(collection(db, 'licencePayments'), where('tenantId', '==', tid), limit(100))),
      ]);

      // Strictly export metadata, aggregates & licence payments (no customer message bodies/phones/secrets)
      res.json({
        ok: true,
        exportData: {
          exportedAtIso: new Date().toISOString(),
          tenant: row.tenant,
          licence: row.licence,
          aggregates: row.aggregates,
          plansCount: plansSnap.size,
          licencePayments: paySnap.docs.map((d) => d.data()),
        },
      });
    } catch {
      res.status(500).json({ ok: false, errorCode: 'EXPORT_FAILED', message: 'টেন্যান্ট এক্সপোর্ট তৈরি করা যায়নি।' });
    }
  });

  app.post('/api/admin/providers/:tenantId/soft-delete', async (req, res) => {
    const actor = await requirePlatformOwner(req, res);
    if (!actor) return;

    const tid = String(req.params.tenantId || '').trim();
    const typedConfirm = typeof req.body?.confirmText === 'string' ? req.body.confirmText.trim() : '';
    const reasonCheck = validateMandatoryReason(req.body?.reason, 4);
    if (!reasonCheck.ok) {
      res.status(400).json({ ok: false, errorCode: 'REASON_REQUIRED', message: reasonCheck.errorBn });
      return;
    }

    try {
      const { db } = await getBackendService();
      const tRef = doc(db, 'tenants', tid);
      const tSnap = await getDoc(tRef);
      if (!tSnap.exists()) {
        res.status(404).json({ ok: false, errorCode: 'NOT_FOUND', message: 'প্রোভাইডার পাওয়া যায়নি।' });
        return;
      }
      const td = tSnap.data();
      const slug = String(td.slug || '');
      const brand = String(td.brandName || '');
      if (typedConfirm !== slug && typedConfirm !== brand) {
        res.status(400).json({
          ok: false,
          errorCode: 'TYPED_CONFIRM_MISMATCH',
          message: `নিশ্চিত করতে "${slug}" অথবা "${brand}" টাইপ করুন।`,
        });
        return;
      }

      const nowMs = Date.now();
      const purgeAfterMs = nowMs + TENANT_SOFT_DELETE_MS;
      await updateDoc(tRef, {
        status: 'deleted',
        deletedAtMs: nowMs,
        purgeAfterMs,
        deletedByEmailMasked: maskEmailForAudit(actor.email),
        updatedAtMs: nowMs,
      });

      await writeAdminAudit(db, {
        category: 'provider',
        action: 'provider_soft_deleted',
        detailBn: `প্রোভাইডার "${brand}" (${slug}) সফট-ডিলিট করা হয়েছে (৩০ দিনের মধ্যে পুনরুদ্ধারযোগ্য)।`,
        reason: reasonCheck.value,
        targetId: tid,
        adminUid: actor.uid,
        adminName: actor.name,
        adminEmail: actor.email,
      });

      res.json({
        ok: true,
        purgeAfterMs,
        message: 'প্রোভাইডারটি ৩০ দিনের সফট-ডিলিট তালিকায় স্থানান্তর করা হয়েছে।',
      });
    } catch {
      res.status(500).json({ ok: false, errorCode: 'SOFT_DELETE_FAILED', message: 'সফট-ডিলিট করা যায়নি।' });
    }
  });

  app.post('/api/admin/providers/:tenantId/restore', async (req, res) => {
    const actor = await requirePlatformOwner(req, res);
    if (!actor) return;

    const tid = String(req.params.tenantId || '').trim();
    try {
      const { db } = await getBackendService();
      const tRef = doc(db, 'tenants', tid);
      const tSnap = await getDoc(tRef);
      if (!tSnap.exists()) {
        res.status(404).json({ ok: false, errorCode: 'NOT_FOUND', message: 'প্রোভাইডার পাওয়া যায়নি।' });
        return;
      }
      const td = tSnap.data();
      const softDel = evaluateTenantSoftDeleteWindow({
        status: td.status,
        deletedAtMs: td.deletedAtMs,
        purgeAfterMs: td.purgeAfterMs,
      });
      if (!softDel.canRestore) {
        res.status(400).json({
          ok: false,
          errorCode: 'RESTORE_WINDOW_CLOSED',
          message: '৩০ দিনের পুনরুদ্ধারের সময়সীমা শেষ হয়েছে অথবা এটি ডিলিট অবস্থায় নেই।',
        });
        return;
      }

      await updateDoc(tRef, {
        status: td.setupCompleted ? 'active' : 'pending_setup',
        deletedAtMs: null,
        purgeAfterMs: null,
        updatedAtMs: Date.now(),
      });

      await writeAdminAudit(db, {
        category: 'provider',
        action: 'provider_restored',
        detailBn: `সফট-ডিলিট থাকা প্রোভাইডার "${String(td.brandName || tid)}" পুনরুদ্ধার করা হয়েছে।`,
        targetId: tid,
        adminUid: actor.uid,
        adminName: actor.name,
        adminEmail: actor.email,
      });

      res.json({ ok: true, message: 'প্রোভাইডার পুনরুদ্ধার হয়েছে।' });
    } catch {
      res.status(500).json({ ok: false, errorCode: 'RESTORE_FAILED', message: 'পুনরুদ্ধার করা যায়নি।' });
    }
  });

  app.post('/api/admin/providers/:tenantId/purge', async (req, res) => {
    const actor = await requirePlatformOwner(req, res);
    if (!actor) return;

    const tid = String(req.params.tenantId || '').trim();
    try {
      const { db } = await getBackendService();
      const tRef = doc(db, 'tenants', tid);
      const tSnap = await getDoc(tRef);
      if (!tSnap.exists()) {
        res.status(404).json({ ok: false, errorCode: 'NOT_FOUND', message: 'প্রোভাইডার পাওয়া যায়নি।' });
        return;
      }
      const td = tSnap.data();
      const softDel = evaluateTenantSoftDeleteWindow({
        status: td.status,
        deletedAtMs: td.deletedAtMs,
        purgeAfterMs: td.purgeAfterMs,
      });
      if (!softDel.canPurgePermanently) {
        res.status(400).json({
          ok: false,
          errorCode: 'PURGE_WAIT_30_DAYS',
          message: `স্থায়ীভাবে মুছে ফেলার আগে আরও ${softDel.daysUntilPurge ?? 30} দিন অপেক্ষা করতে হবে।`,
        });
        return;
      }

      // Clean up tenant settings, PayVerify secret, tenantAdmin mapping, plans, and tenant doc (audit trail retained!)
      const [plansSnap, settingsSnap, taSnap] = await Promise.all([
        getDocs(query(collection(db, 'plans'), where('tenantId', '==', tid), limit(100))),
        getDocs(query(collection(db, 'tenantSettings'), where('tenantId', '==', tid), limit(50))),
        getDocs(query(collection(db, 'tenantAdmins'), where('tenantId', '==', tid), limit(20))),
      ]);
      for (const p of plansSnap.docs) await deleteDoc(p.ref).catch(() => {});
      for (const s of settingsSnap.docs) await deleteDoc(s.ref).catch(() => {});
      for (const ta of taSnap.docs) await deleteDoc(ta.ref).catch(() => {});
      await deleteDoc(doc(db, 'serverSecrets', `tenant_${tid}_payverify`)).catch(() => {});
      await deleteDoc(tRef);

      await writeAdminAudit(db, {
        category: 'provider',
        action: 'provider_permanently_purged',
        detailBn: `৩০ দিন অতিক্রান্ত হওয়ায় প্রোভাইডার "${String(td.brandName || tid)}" স্থায়ীভাবে মুছে ফেলা হয়েছে (অডিট সংরক্ষিত)।`,
        targetId: tid,
        adminUid: actor.uid,
        adminName: actor.name,
        adminEmail: actor.email,
      });

      res.json({ ok: true, message: 'প্রোভাইডারটি স্থায়ীভাবে মুছে ফেলা হয়েছে।' });
    } catch {
      res.status(500).json({ ok: false, errorCode: 'PURGE_FAILED', message: 'স্থায়ীভাবে মুছে ফেলা যায়নি।' });
    }
  });

  // Buyer-Authorized Support-Access Inspection
  app.get('/api/admin/providers/:tenantId/support-inspect', async (req, res) => {
    const actor = await requirePlatformOwner(req, res);
    if (!actor) return;

    const tid = String(req.params.tenantId || '').trim();
    try {
      const { db } = await getBackendService();
      const ctx = await getTenantAndLicenceContext(db, tid);
      if (!ctx.tenant) {
        res.status(404).json({ ok: false, errorCode: 'NOT_FOUND', message: 'প্রোভাইডার পাওয়া যায়নি।' });
        return;
      }

      const nowMs = Date.now();
      const grant = evaluateSupportAccessWindow(ctx.tenant.supportAccess, nowMs);
      if (!grant.active) {
        res.status(403).json({
          ok: false,
          errorCode: 'SUPPORT_ACCESS_NOT_GRANTED',
          message: 'প্রোভাইডার অ্যাডমিন এখনো সাপোর্ট-অ্যাক্সেস চালু করেননি অথবা সময়সীমা শেষ হয়েছে।',
        });
        return;
      }

      const [devSnap, msgSnap] = await Promise.all([
        getDocs(query(collection(db, 'gatewayDevices'), where('tenantId', '==', tid), limit(30))),
        getDocs(query(collection(db, 'messages'), where('tenantId', '==', tid), limit(100))),
      ]);

      const devices = devSnap.docs.map((d) => ({
        deviceId: String(d.data().deviceId || d.id),
        deviceName: String(d.data().deviceName || ''),
        status: String(d.data().status || ''),
        paused: Boolean(d.data().paused),
        lastSeenMs: toMillisSafe(d.data().lastSeenAt),
      }));

      const recentFailures = msgSnap.docs
        .filter((d) => d.data().status === 'failed')
        .slice(0, 15)
        .map((d) => ({
          id: d.id,
          maskedRecipient: maskPhone(String(d.data().recipient || '')),
          failureReason: String(d.data().failureReason || 'ব্যর্থ'),
          smsType: String(d.data().smsType || 'alert'),
          createdAtMs: toMillisSafe(d.data().createdAt),
        }));

      const queueDepth = msgSnap.docs.filter((d) => d.data().status === 'pending').length;

      // Record inspection visibly to buyer!
      await updateDoc(doc(db, 'tenants', tid), {
        supportAccess: {
          ...ctx.tenant.supportAccess,
          lastOwnerInspectionAtMs: nowMs,
          lastOwnerEmailMasked: maskEmailForAudit(actor.email),
        },
      });
      await writeAdminAudit(db, {
        category: 'provider',
        action: 'owner_support_inspection',
        detailBn: `প্ল্যাটফর্ম মালিক (${maskEmailForAudit(actor.email)}) অনুমোদিত সাপোর্ট-অ্যাক্সেসের মাধ্যমে ডায়াগনস্টিকস পরিদর্শন করেছেন।`,
        targetId: tid,
        tenantId: tid,
        adminUid: actor.uid,
        adminName: actor.name,
        adminEmail: actor.email,
      });

      res.json({
        ok: true,
        inspection: {
          tenantId: tid,
          brandName: ctx.tenant.brandName,
          remainingHours: grant.remainingHours,
          queueDepth,
          devices,
          recentFailures,
        },
      });
    } catch {
      res.status(500).json({ ok: false, errorCode: 'INSPECT_FAILED', message: 'ডায়াগনস্টিকস লোড করা যায়নি।' });
    }
  });

  // ---------------------------------------------------------------------------
  // 16. TENANT-SCOPED PUBLIC FOOTER CONTACT SETTINGS (/api/admin/public-contact)
  // ---------------------------------------------------------------------------
  app.post('/api/admin/public-contact', async (req, res) => {
    const actor = await requireAdminActorOrSend(req, res, firebaseConfig, getBackendService, {
      ownerOnly: true,
    });
    if (!actor) return;

    const contactPhone =
      typeof req.body?.contactPhone === 'string' ? req.body.contactPhone.trim().slice(0, 40) : '';
    const contactWhatsapp =
      typeof req.body?.contactWhatsapp === 'string'
        ? req.body.contactWhatsapp.trim().slice(0, 40)
        : '';
    const contactEmail =
      typeof req.body?.contactEmail === 'string' ? req.body.contactEmail.trim().slice(0, 120) : '';
    const contactAddress =
      typeof req.body?.contactAddress === 'string'
        ? req.body.contactAddress.trim().slice(0, 200)
        : '';

    try {
      const { db } = await getBackendService();
      await setTenantSettingDoc(db, actor.tenantId, 'public', {
        contactPhone,
        contactWhatsapp,
        contactEmail,
        contactAddress,
      });

      await writeAdminAudit(db, {
        category: 'branding',
        action: 'public_contact_updated',
        detailBn: 'পাবলিক ফুটার যোগাযোগ তথ্য হালনাগাদ করা হয়েছে।',
        tenantId: actor.tenantId,
        adminUid: actor.uid,
        adminName: actor.name,
        adminEmail: actor.email,
      });

      res.json({ ok: true, message: 'যোগাযোগের তথ্য সংরক্ষিত হয়েছে।' });
    } catch {
      res.status(500).json({
        ok: false,
        errorCode: 'CONTACT_SAVE_FAILED',
        message: 'যোগাযোগের তথ্য সংরক্ষণ করা যায়নি।',
      });
    }
  });
}
