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
  runTransaction,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
  where,
  type Firestore,
} from 'firebase/firestore';
import {
  BD_OPERATORS,
  PROJECT_OWNER_GOOGLE_EMAIL,
  type BdOperator,
} from '../config/appConfig';
import type {
  AdminAuditCategory,
  StaffPermissionKey,
  StaffPermissionsMap,
  StaffRolePreset,
} from '../types/models';
import {
  evaluateServerAdminEligibility,
  isEmailInSuperAdminList,
  isSessionRevokedByTimestamp,
} from '../utils/portalRules';
import {
  canStaffViewAuditCategory,
  createAllStaffPermissions,
  getDhakaYmd,
  getPresetPermissions,
  maskEmailForAudit,
  sanitizeStaffPermissions,
  STAFF_ROLE_LABELS_BN,
  summarizePermissionsBn,
  validateMandatoryReason,
} from '../utils/prompt09Rules';
import type { BackendSvcContext } from './licenceAndBrandingRoutes';
import type { ServerFirebaseConfig } from './paymentAndApiRoutes';
import { getEffectiveSuperAdminEmails, lookupFirebaseTokenUser } from './portalAuthRoutes';
import { writeAdminAudit } from './prompt05Routes';
import { resolveCanonicalBaseUrlForRequest } from './prompt11Routes';
import {
  getActorTenantAssignment,
  getTenantSettingDoc,
  recordCrossTenantProbeAnd404,
  setTenantSettingDoc,
} from './prompt13Routes';
import { evaluateTenantBoundary, normalizeTenantId } from '../utils/prompt13Rules';
import { validateCouponInput } from '../utils/adminTabHelpers';
import {
  appendGatewayConnectionLog,
  planGatewayDeviceCleanup,
  sanitizeGatewayConnectionLog,
  type DedupeGatewayDeviceCandidate,
} from '../utils/gatewayRules';

const STAFF_INVITE_TTL_MS = 72 * 60 * 60 * 1000; // 72 hours

function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

function randomDocId(prefix: string): string {
  return `${prefix}_${crypto.randomBytes(10).toString('hex')}`;
}

function extractBearer(req: Request): string {
  const h = req.header('Authorization') ?? '';
  return h.startsWith('Bearer ') ? h.slice(7).trim() : '';
}

function resolvePublicOrigin(req: Request): string {
  const envUrl = (process.env.APP_URL ?? '').trim().replace(/\/+$/, '');
  if (envUrl && envUrl !== 'MY_APP_URL') return envUrl;
  const proto = (req.header('x-forwarded-proto') || req.protocol || 'http').split(',')[0].trim();
  const host = req.get('host') || 'localhost:3000';
  return `${proto}://${host}`;
}

function toMillisSafe(ts: unknown): number | null {
  if (!ts) return null;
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

// =============================================================================
// Unified Server-Side Admin / Staff RBAC Verifier
// =============================================================================

export interface AdminActorContext {
  uid: string;
  email: string;
  name: string;
  isOwner: boolean;
  isStaff: boolean;
  staffId: string | null;
  staffRole: StaffRolePreset | null;
  permissions: StaffPermissionsMap;
  tenantId: string | null;
  isTenantOwner: boolean;
}

export interface AdminAccessRequirement {
  ownerOnly?: boolean;
  platformOwnerOnly?: boolean;
  permission?: StaffPermissionKey;
  anyOfPermissions?: readonly StaffPermissionKey[];
}

export type VerifyAdminActorResult =
  | { ok: true; actor: AdminActorContext }
  | { ok: false; httpStatus: 401 | 403; errorCode: string; messageBn: string };

export async function verifyAdminActor(
  firebaseConfig: ServerFirebaseConfig,
  getBackendService: () => Promise<BackendSvcContext>,
  idToken: string,
  reqSpec: AdminAccessRequirement = {}
): Promise<VerifyAdminActorResult> {
  if (!idToken) {
    return {
      ok: false,
      httpStatus: 401,
      errorCode: 'ADMIN_UNAUTHORIZED',
      messageBn: 'অনুগ্রহ করে আগে অ্যাডমিন পোর্টালে লগইন করুন।',
    };
  }

  const fbUser = await lookupFirebaseTokenUser(firebaseConfig, idToken);
  if (!fbUser) {
    return {
      ok: false,
      httpStatus: 401,
      errorCode: 'ADMIN_UNAUTHORIZED',
      messageBn: 'লগইন সেশন সঠিক নয়। অনুগ্রহ করে আবার লগইন করুন।',
    };
  }

  try {
    const { db } = await getBackendService();
    const [userSnap, staffSnap] = await Promise.all([
      getDoc(doc(db, 'users', fbUser.uid)),
      getDoc(doc(db, 'adminStaff', fbUser.uid)),
    ]);

    const userData = userSnap.exists() ? userSnap.data() : null;
    const storedRole = userData && typeof userData.role === 'string' ? userData.role : null;
    const userInvalidBefore =
      userData && typeof userData.sessionInvalidBeforeMs === 'number'
        ? userData.sessionInvalidBeforeMs
        : null;

    const ownerEval = evaluateServerAdminEligibility({
      email: fbUser.email,
      emailVerified: fbUser.emailVerified,
      storedRole,
      superAdminEmails: getEffectiveSuperAdminEmails(),
      verifiedProjectOwnerEmail: PROJECT_OWNER_GOOGLE_EMAIL,
      sessionInvalidBeforeMs: userInvalidBefore,
      tokenAuthTimeMs: fbUser.authTimeMs,
    });

    if (ownerEval.sessionRevoked) {
      return {
        ok: false,
        httpStatus: 401,
        errorCode: 'SESSION_REVOKED',
        messageBn:
          ownerEval.messageBn ||
          'আপনার সেশন সব ডিভাইস থেকে লগআউট করা হয়েছে। অনুগ্রহ করে আবার লগইন করুন।',
      };
    }

    if (ownerEval.allowed) {
      const ownerName =
        userData && typeof userData.name === 'string' && userData.name.trim()
          ? userData.name.trim()
          : fbUser.email;
      return {
        ok: true,
        actor: {
          uid: fbUser.uid,
          email: fbUser.email,
          name: ownerName,
          isOwner: true,
          isStaff: false,
          staffId: null,
          staffRole: null,
          permissions: createAllStaffPermissions(),
          tenantId: null,
          isTenantOwner: false,
        },
      };
    }

    // Check Tenant Owner assignment via tenantAdmins/{uid}
    const assignment = await getActorTenantAssignment(db, fbUser.uid);
    if (assignment.isTenantOwner && assignment.tenantId) {
      if (isSessionRevokedByTimestamp(fbUser.authTimeMs, userInvalidBefore)) {
        return {
          ok: false,
          httpStatus: 401,
          errorCode: 'SESSION_REVOKED',
          messageBn: 'আপনার সেশন সব ডিভাইস থেকে লগআউট করা হয়েছে। অনুগ্রহ করে আবার লগইন করুন।',
        };
      }

      const tSnap = await getDoc(doc(db, 'tenants', assignment.tenantId));
      if (!tSnap.exists() || tSnap.data().status === 'deleted') {
        return {
          ok: false,
          httpStatus: 403,
          errorCode: 'TENANT_UNAVAILABLE',
          messageBn: 'এই প্রোভাইডার অ্যাকাউন্টটি আর সক্রিয় নেই।',
        };
      }

      if (reqSpec.platformOwnerOnly) {
        return {
          ok: false,
          httpStatus: 403,
          errorCode: 'PLATFORM_OWNER_ONLY',
          messageBn: 'এই কাজটি শুধুমাত্র মূল প্ল্যাটফর্ম মালিক করতে পারবেন।',
        };
      }

      const ownerName =
        userData && typeof userData.name === 'string' && userData.name.trim()
          ? userData.name.trim()
          : fbUser.email;

      return {
        ok: true,
        actor: {
          uid: fbUser.uid,
          email: fbUser.email,
          name: ownerName,
          isOwner: true,
          isStaff: false,
          staffId: null,
          staffRole: null,
          permissions: createAllStaffPermissions(),
          tenantId: assignment.tenantId,
          isTenantOwner: true,
        },
      };
    }

    // Check active staff record by uid
    if (staffSnap.exists()) {
      const sd = staffSnap.data();
      const staffEmail = typeof sd.email === 'string' ? sd.email.trim().toLowerCase() : '';
      const staffStatus = String(sd.status || '');
      const staffInvalidBefore =
        typeof sd.sessionInvalidBeforeMs === 'number' ? sd.sessionInvalidBeforeMs : null;
      const staffTenantId = normalizeTenantId(sd.tenantId);

      if (
        isSessionRevokedByTimestamp(fbUser.authTimeMs, staffInvalidBefore) ||
        isSessionRevokedByTimestamp(fbUser.authTimeMs, userInvalidBefore)
      ) {
        return {
          ok: false,
          httpStatus: 401,
          errorCode: 'SESSION_REVOKED',
          messageBn: 'আপনার সেশন সব ডিভাইস থেকে লগআউট করা হয়েছে। অনুগ্রহ করে আবার লগইন করুন।',
        };
      }

      if (staffStatus !== 'active' || (staffEmail && staffEmail !== fbUser.email)) {
        return {
          ok: false,
          httpStatus: 403,
          errorCode: 'STAFF_DISABLED',
          messageBn: 'আপনার স্টাফ অ্যাকাউন্টটি নিষ্ক্রিয় করা হয়েছে। মালিকের সাথে যোগাযোগ করুন।',
        };
      }

      if (staffTenantId) {
        const tSnap = await getDoc(doc(db, 'tenants', staffTenantId));
        if (!tSnap.exists() || tSnap.data().status === 'deleted') {
          return {
            ok: false,
            httpStatus: 403,
            errorCode: 'TENANT_UNAVAILABLE',
            messageBn: 'এই প্রোভাইডার অ্যাকাউন্টটি আর সক্রিয় নেই।',
          };
        }
      }

      if (reqSpec.platformOwnerOnly) {
        return {
          ok: false,
          httpStatus: 403,
          errorCode: 'PLATFORM_OWNER_ONLY',
          messageBn: 'এই কাজটি শুধুমাত্র মূল প্ল্যাটফর্ম মালিক করতে পারবেন।',
        };
      }

      if (reqSpec.ownerOnly) {
        return {
          ok: false,
          httpStatus: 403,
          errorCode: 'OWNER_ONLY',
          messageBn: 'এই কাজটি শুধুমাত্র মালিক করতে পারবেন।',
        };
      }

      const perms = sanitizeStaffPermissions(sd.permissions);

      if (reqSpec.permission && perms[reqSpec.permission] !== true) {
        return {
          ok: false,
          httpStatus: 403,
          errorCode: 'PERMISSION_DENIED',
          messageBn: 'এই কাজটির জন্য আপনার অনুমতি নেই।',
        };
      }

      if (
        reqSpec.anyOfPermissions &&
        reqSpec.anyOfPermissions.length > 0 &&
        !reqSpec.anyOfPermissions.some((p) => perms[p] === true)
      ) {
        return {
          ok: false,
          httpStatus: 403,
          errorCode: 'PERMISSION_DENIED',
          messageBn: 'এই কাজটির জন্য আপনার অনুমতি নেই।',
        };
      }

      const rawPreset = String(sd.rolePreset || 'custom');
      const rolePreset: StaffRolePreset =
        rawPreset === 'support' || rawPreset === 'operations' || rawPreset === 'accounts'
          ? rawPreset
          : 'custom';

      return {
        ok: true,
        actor: {
          uid: fbUser.uid,
          email: fbUser.email,
          name:
            typeof sd.name === 'string' && sd.name.trim()
              ? sd.name.trim()
              : fbUser.email,
          isOwner: false,
          isStaff: true,
          staffId: staffSnap.id,
          staffRole: rolePreset,
          permissions: perms,
          tenantId: staffTenantId,
          isTenantOwner: false,
        },
      };
    }

    return {
      ok: false,
      httpStatus: 403,
      errorCode: 'ADMIN_FORBIDDEN',
      messageBn: 'এই অ্যাকাউন্টের অ্যাডমিন অনুমতি নেই',
    };
  } catch {
    return {
      ok: false,
      httpStatus: 401,
      errorCode: 'ADMIN_CHECK_FAILED',
      messageBn: 'অনুমতি যাচাই করা সম্ভব হয়নি।',
    };
  }
}

export async function requireAdminActorOrSend(
  req: Request,
  res: Response,
  firebaseConfig: ServerFirebaseConfig,
  getBackendService: () => Promise<BackendSvcContext>,
  reqSpec: AdminAccessRequirement = {}
): Promise<AdminActorContext | null> {
  const result = await verifyAdminActor(
    firebaseConfig,
    getBackendService,
    extractBearer(req),
    reqSpec
  );
  if (!result.ok) {
    res.status(result.httpStatus).json({
      ok: false,
      errorCode: result.errorCode,
      message: result.messageBn,
    });
    return null;
  }
  return result.actor;
}

// =============================================================================
// Gateway Phone Reported Bundles -> Pending Confirmation Queue (NEVER Auto-Money)
// =============================================================================

export async function recordPendingPhoneBundlesFromHeartbeat(
  db: Firestore,
  deviceInfo: { deviceUid: string; deviceId: string; deviceName: string; tenantId?: string | null },
  reportedBundlesRaw: unknown
): Promise<void> {
  if (!Array.isArray(reportedBundlesRaw) || reportedBundlesRaw.length === 0) return;

  const todayYmd = getDhakaYmd();
  const validOps = new Set<string>(BD_OPERATORS);
  const devTenantId = normalizeTenantId(deviceInfo.tenantId);

  for (const raw of reportedBundlesRaw.slice(0, 10)) {
    if (!raw || typeof raw !== 'object') continue;
    const item = raw as Record<string, unknown>;
    const simNumber =
      typeof item.simNumber === 'string' ? item.simNumber.trim().slice(0, 24) : '';
    const totalSmsBought = Math.floor(Number(item.totalSmsBought || 0));
    if (!simNumber || !Number.isFinite(totalSmsBought) || totalSmsBought <= 0) continue;

    const opRaw = typeof item.operator === 'string' ? item.operator.trim() : 'Grameenphone';
    const mappedOp = opRaw.toUpperCase() === 'GP' ? 'Grameenphone' : opRaw;
    const operator: BdOperator = validOps.has(mappedOp) ? (mappedOp as BdOperator) : 'Grameenphone';
    const boughtDate =
      typeof item.boughtDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(item.boughtDate.trim())
        ? item.boughtDate.trim()
        : todayYmd;
    const expiryDate =
      typeof item.expiryDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(item.expiryDate.trim())
        ? item.expiryDate.trim()
        : todayYmd;

    const priceNum = Number(item.pricePaidBdt);
    const pricePaidBdt =
      item.pricePaidBdt !== null &&
      item.pricePaidBdt !== undefined &&
      String(item.pricePaidBdt).trim() !== '' &&
      Number.isFinite(priceNum) &&
      priceNum >= 0
        ? Math.round(priceNum * 100) / 100
        : null;

    const note =
      typeof item.note === 'string' && item.note.trim()
        ? item.note.trim().slice(0, 200)
        : null;

    // Deterministic dedup key by SIM + boughtDate + SMS count + device so repeated heartbeats don't spam duplicates
    const dedupKey = sha256Hex(
      `${deviceInfo.deviceUid}:${simNumber}:${boughtDate}:${totalSmsBought}`
    ).slice(0, 24);
    const docId = `pb_${dedupKey}`;

    try {
      const ref = doc(db, 'pendingPhoneBundles', docId);
      const existing = await getDoc(ref);
      if (existing.exists()) continue; // Already pending, confirmed, or dismissed

      await setDoc(ref, {
        tenantId: devTenantId,
        deviceUid: deviceInfo.deviceUid,
        deviceId: deviceInfo.deviceId,
        deviceName: deviceInfo.deviceName,
        simNumber,
        operator,
        totalSmsBought,
        pricePaidBdt,
        boughtDate,
        expiryDate,
        note,
        status: 'pending',
        confirmedSimStockId: null,
        reportedAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } catch {
      // Non-fatal
    }
  }
}

// =============================================================================
// Rate Limiter for Public Login Audit Logging
// =============================================================================

const loginAuditRateMap = new Map<string, { count: number; windowStart: number }>();

function allowLoginAuditLog(ip: string): boolean {
  const now = Date.now();
  const entry = loginAuditRateMap.get(ip);
  if (!entry || now - entry.windowStart > 60_000) {
    loginAuditRateMap.set(ip, { count: 1, windowStart: now });
    return true;
  }
  if (entry.count >= 25) return false;
  entry.count += 1;
  return true;
}

// =============================================================================
// Route Registration
// =============================================================================

export function registerPrompt09Routes(params: {
  app: Express;
  firebaseConfig: ServerFirebaseConfig;
  getBackendService: () => Promise<BackendSvcContext>;
}): void {
  const { app, firebaseConfig, getBackendService } = params;

  const authGate = (req: Request, res: Response, spec: AdminAccessRequirement) =>
    requireAdminActorOrSend(req, res, firebaseConfig, getBackendService, spec);

  // ---------------------------------------------------------------------------
  // 1. /admin LOGIN SUCCESS / FAILURE AUDIT (Masked email, zero passwords)
  // ---------------------------------------------------------------------------
  app.post('/api/auth/admin-login-audit', async (req, res) => {
    const ip = req.ip || 'unknown';
    if (!allowLoginAuditLog(ip)) {
      res.status(429).json({ ok: false });
      return;
    }

    const success = Boolean(req.body?.success);
    const rawEmail = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    const reason =
      typeof req.body?.reason === 'string' && req.body.reason.trim()
        ? req.body.reason.trim().slice(0, 180)
        : null;

    try {
      const { db } = await getBackendService();
      const token = extractBearer(req);
      let actorUid = 'anonymous';
      let actorName = 'অ্যাডমিন পোর্টাল';
      let actorEmail = rawEmail || 'unknown';
      let actorRole: 'owner' | 'staff' = 'owner';
      let actorTenantId: string | null = null;

      if (token) {
        const verified = await verifyAdminActor(firebaseConfig, getBackendService, token, {});
        if (verified.ok) {
          actorUid = verified.actor.uid;
          actorName = verified.actor.name;
          actorEmail = verified.actor.email;
          actorRole = verified.actor.isOwner ? 'owner' : 'staff';
          actorTenantId = verified.actor.tenantId;
        }
      } else if (rawEmail) {
        const isOwnerEmail = isEmailInSuperAdminList(rawEmail, getEffectiveSuperAdminEmails());
        actorRole = isOwnerEmail ? 'owner' : 'staff';
      }

      const masked = maskEmailForAudit(actorEmail);
      await writeAdminAudit(db, {
        tenantId: actorTenantId,
        category: 'auth',
        action: success ? 'admin_login_success' : 'admin_login_failed',
        detailBn: success
          ? `${actorRole === 'owner' ? 'মালিক' : 'স্টাফ'} (${masked}) /admin পোর্টালে সফলভাবে লগইন করেছেন।`
          : `/admin পোর্টালে ব্যর্থ লগইন চেষ্টা (${masked})।`,
        reason: success ? null : reason || 'ভুল তথ্য বা অনুমতি নেই',
        targetId: actorUid !== 'anonymous' ? actorUid : null,
        targetLabel: masked,
        actorRole,
        adminUid: actorUid,
        adminName: actorName,
        adminEmail: masked,
      });

      res.json({ ok: true });
    } catch {
      res.json({ ok: false });
    }
  });

  // ---------------------------------------------------------------------------
  // 2. OWNER-ONLY STAFF MANAGEMENT (/api/admin/staff*)
  // ---------------------------------------------------------------------------
  app.get('/api/admin/staff', async (req, res) => {
    const actor = await authGate(req, res, { ownerOnly: true });
    if (!actor) return;

    try {
      const { db } = await getBackendService();
      const snap = actor.tenantId
        ? await getDocs(
            query(collection(db, 'adminStaff'), where('tenantId', '==', actor.tenantId), limit(200))
          )
        : await getDocs(query(collection(db, 'adminStaff'), limit(200)));
      const ownerEmails = getEffectiveSuperAdminEmails();

      const items = snap.docs
        .filter((d) => evaluateTenantBoundary(actor.tenantId, d.data().tenantId).allowed)
        .map((d) => {
          const data = d.data();
          const email = String(data.email || '').trim().toLowerCase();
          return {
            id: d.id,
            uid: typeof data.uid === 'string' ? data.uid : null,
            tenantId: normalizeTenantId(data.tenantId),
            name: String(data.name || ''),
            email,
            rolePreset: (data.rolePreset || 'custom') as StaffRolePreset,
            permissions: sanitizeStaffPermissions(data.permissions),
            status: (data.status || 'invited') as 'invited' | 'active' | 'disabled',
            inviteExpiresAtMs:
              typeof data.inviteExpiresAtMs === 'number' ? data.inviteExpiresAtMs : null,
            lastLoginAtMs: toMillisSafe(data.lastLoginAt),
            invitedAtMs: toMillisSafe(data.invitedAt),
            activatedAtMs: toMillisSafe(data.activatedAt),
            createdAtMs: toMillisSafe(data.createdAt),
            createdByName: String(data.createdByName || 'মালিক'),
          };
        })
        // Owner account NEVER appears as editable staff
        .filter((s) => !isEmailInSuperAdminList(s.email, ownerEmails))
        .sort((a, b) => (b.createdAtMs ?? 0) - (a.createdAtMs ?? 0));

      res.json({ ok: true, items });
    } catch {
      res.status(500).json({ ok: false, errorCode: 'STAFF_LOAD_FAILED', message: 'স্টাফ তালিকা লোড করা যায়নি।' });
    }
  });

  app.post('/api/admin/staff/invite', async (req, res) => {
    const actor = await authGate(req, res, { ownerOnly: true });
    if (!actor) return;

    const name = typeof req.body?.name === 'string' ? req.body.name.trim().slice(0, 80) : '';
    const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase().slice(0, 160) : '';
    const roleRaw = String(req.body?.rolePreset || 'support');
    const rolePreset: StaffRolePreset =
      roleRaw === 'support' || roleRaw === 'operations' || roleRaw === 'accounts'
        ? roleRaw
        : 'custom';

    if (!name || name.length < 2) {
      res.status(400).json({ ok: false, errorCode: 'INVALID_NAME', message: 'স্টাফের নাম লিখুন।' });
      return;
    }
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      res.status(400).json({ ok: false, errorCode: 'INVALID_EMAIL', message: 'সঠিক ইমেইল ঠিকানা লিখুন।' });
      return;
    }
    if (isEmailInSuperAdminList(email, getEffectiveSuperAdminEmails())) {
      res.status(400).json({
        ok: false,
        errorCode: 'OWNER_EMAIL_PROTECTED',
        message: 'মালিকের ইমেইল স্টাফ হিসেবে যোগ করা যাবে না।',
      });
      return;
    }

    const permissions: StaffPermissionsMap =
      req.body?.permissions && typeof req.body.permissions === 'object'
        ? sanitizeStaffPermissions(req.body.permissions)
        : getPresetPermissions(rolePreset);

    try {
      const { db } = await getBackendService();

      // Prevent duplicate email in adminStaff
      const existingSnap = await getDocs(
        query(collection(db, 'adminStaff'), where('email', '==', email), limit(1))
      );
      if (!existingSnap.empty) {
        res.status(409).json({
          ok: false,
          errorCode: 'STAFF_EMAIL_EXISTS',
          message: 'এই ইমেইলে ইতিমধ্যেই একজন স্টাফ যুক্ত বা আমন্ত্রিত আছেন।',
        });
        return;
      }

      const staffId = randomDocId('stf');
      const rawToken = crypto.randomBytes(24).toString('base64url');
      const tokenHash = sha256Hex(rawToken);
      const expiresAtMs = Date.now() + STAFF_INVITE_TTL_MS;

      await setDoc(doc(db, 'adminStaff', staffId), {
        uid: null,
        tenantId: actor.tenantId,
        name,
        email,
        rolePreset,
        permissions,
        status: 'invited',
        sessionInvalidBeforeMs: null,
        lastLoginAt: null,
        invitedAt: serverTimestamp(),
        activatedAt: null,
        inviteExpiresAtMs: expiresAtMs,
        createdBy: actor.uid,
        createdByName: actor.name,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });

      await setDoc(doc(db, 'staffInvites', tokenHash), {
        tokenHash,
        staffId,
        tenantId: actor.tenantId,
        name,
        email,
        rolePreset,
        status: 'pending',
        expiresAtMs,
        createdBy: actor.uid,
        createdByName: actor.name,
        createdAt: serverTimestamp(),
        usedAt: null,
      });

      await writeAdminAudit(db, {
        tenantId: actor.tenantId,
        category: 'staff',
        action: 'staff_invited',
        detailBn: `${name} (${maskEmailForAudit(email)})-কে "${STAFF_ROLE_LABELS_BN[rolePreset]}" হিসেবে আমন্ত্রণ পাঠানো হয়েছে।`,
        targetId: staffId,
        targetLabel: `${name} (${maskEmailForAudit(email)})`,
        afterValue: summarizePermissionsBn(permissions),
        actorRole: 'owner',
        adminUid: actor.uid,
        adminName: actor.name,
        adminEmail: actor.email,
      });

      const inviteUrl = `${await resolveCanonicalBaseUrlForRequest(req, getBackendService)}/admin/invite/${rawToken}`;
      res.status(201).json({
        ok: true,
        staffId,
        inviteUrl,
        expiresAtMs,
        message: 'আমন্ত্রণ লিংক তৈরি হয়েছে। এটি কপি করে স্টাফকে পাঠান (একবার ব্যবহারযোগ্য, ৭২ ঘণ্টা মেয়াদ)।',
      });
    } catch {
      res.status(500).json({ ok: false, errorCode: 'INVITE_FAILED', message: 'স্টাফ আমন্ত্রণ তৈরি করা যায়নি।' });
    }
  });

  app.post('/api/admin/staff/:id/permissions', async (req, res) => {
    const actor = await authGate(req, res, { ownerOnly: true });
    if (!actor) return;

    const staffId = String(req.params.id || '').trim();
    if (!/^[a-zA-Z0-9_-]{1,128}$/.test(staffId)) {
      res.status(400).json({ ok: false, errorCode: 'INVALID_ID', message: 'সঠিক স্টাফ ID নয়।' });
      return;
    }

    const roleRaw = String(req.body?.rolePreset || 'custom');
    const rolePreset: StaffRolePreset =
      roleRaw === 'support' || roleRaw === 'operations' || roleRaw === 'accounts'
        ? roleRaw
        : 'custom';
    const nextPermissions = sanitizeStaffPermissions(req.body?.permissions);

    try {
      const { db } = await getBackendService();
      const ref = doc(db, 'adminStaff', staffId);
      const snap = await getDoc(ref);
      if (!snap.exists()) {
        res.status(404).json({ ok: false, errorCode: 'NOT_FOUND', message: 'স্টাফ পাওয়া যায়নি।' });
        return;
      }

      const prev = snap.data();
      if (!evaluateTenantBoundary(actor.tenantId, prev.tenantId).allowed) {
        await recordCrossTenantProbeAnd404(db, res, {
          actorUid: actor.uid,
          actorEmail: actor.email,
          actorTenantId: actor.tenantId,
          targetResource: `adminStaff/${staffId}`,
          targetTenantId: normalizeTenantId(prev.tenantId),
        });
        return;
      }
      if (isEmailInSuperAdminList(String(prev.email || ''), getEffectiveSuperAdminEmails())) {
        res.status(403).json({ ok: false, errorCode: 'OWNER_PROTECTED', message: 'মালিকের অ্যাকাউন্ট পরিবর্তন করা যাবে না।' });
        return;
      }

      const beforeSummary = `${STAFF_ROLE_LABELS_BN[(prev.rolePreset as StaffRolePreset) || 'custom']}: ${summarizePermissionsBn(sanitizeStaffPermissions(prev.permissions))}`;
      const afterSummary = `${STAFF_ROLE_LABELS_BN[rolePreset]}: ${summarizePermissionsBn(nextPermissions)}`;

      await updateDoc(ref, {
        rolePreset,
        permissions: nextPermissions,
        updatedAt: serverTimestamp(),
      });

      await writeAdminAudit(db, {
        tenantId: actor.tenantId,
        category: 'staff',
        action: 'staff_permissions_updated',
        detailBn: `${String(prev.name || '')}-এর স্টাফ অনুমতি আপডেট করা হয়েছে।`,
        targetId: staffId,
        targetLabel: `${String(prev.name || '')} (${maskEmailForAudit(String(prev.email || ''))})`,
        beforeValue: beforeSummary,
        afterValue: afterSummary,
        actorRole: 'owner',
        adminUid: actor.uid,
        adminName: actor.name,
        adminEmail: actor.email,
      });

      res.json({ ok: true, message: 'স্টাফের অনুমতি সংরক্ষিত হয়েছে।' });
    } catch {
      res.status(500).json({ ok: false, errorCode: 'UPDATE_FAILED', message: 'অনুমতি আপডেট করা যায়নি।' });
    }
  });

  app.post('/api/admin/staff/:id/status', async (req, res) => {
    const actor = await authGate(req, res, { ownerOnly: true });
    if (!actor) return;

    const staffId = String(req.params.id || '').trim();
    const active = Boolean(req.body?.active);
    const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim().slice(0, 240) : null;

    if (!/^[a-zA-Z0-9_-]{1,128}$/.test(staffId)) {
      res.status(400).json({ ok: false, errorCode: 'INVALID_ID', message: 'সঠিক স্টাফ ID নয়।' });
      return;
    }

    try {
      const { db } = await getBackendService();
      const ref = doc(db, 'adminStaff', staffId);
      const snap = await getDoc(ref);
      if (!snap.exists()) {
        res.status(404).json({ ok: false, errorCode: 'NOT_FOUND', message: 'স্টাফ পাওয়া যায়নি।' });
        return;
      }

      const prev = snap.data();
      if (!evaluateTenantBoundary(actor.tenantId, prev.tenantId).allowed) {
        await recordCrossTenantProbeAnd404(db, res, {
          actorUid: actor.uid,
          actorEmail: actor.email,
          actorTenantId: actor.tenantId,
          targetResource: `adminStaff/${staffId}`,
          targetTenantId: normalizeTenantId(prev.tenantId),
        });
        return;
      }
      if (isEmailInSuperAdminList(String(prev.email || ''), getEffectiveSuperAdminEmails())) {
        res.status(403).json({ ok: false, errorCode: 'OWNER_PROTECTED', message: 'মালিকের অ্যাকাউন্ট নিষ্ক্রিয় করা যাবে না।' });
        return;
      }

      if (active && !prev.uid) {
        res.status(400).json({
          ok: false,
          errorCode: 'NOT_ACTIVATED_YET',
          message: 'এই স্টাফ এখনো আমন্ত্রণ গ্রহণ করেননি। প্রয়োজনে পুনরায় আমন্ত্রণ লিংক পাঠান।',
        });
        return;
      }

      const prevStatus = String(prev.status || 'invited');
      const nextStatus = active ? 'active' : 'disabled';
      const nowMs = Date.now();

      await updateDoc(ref, {
        status: nextStatus,
        ...(active ? {} : { sessionInvalidBeforeMs: nowMs }),
        updatedAt: serverTimestamp(),
      });

      await writeAdminAudit(db, {
        tenantId: actor.tenantId,
        category: 'staff',
        action: active ? 'staff_reactivated' : 'staff_deactivated',
        detailBn: active
          ? `${String(prev.name || '')}-এর স্টাফ অ্যাকাউন্ট পুনরায় চালু করা হয়েছে।`
          : `${String(prev.name || '')}-এর স্টাফ অ্যাকাউন্ট বন্ধ করা হয়েছে এবং চলমান সেশন বাতিল হয়েছে।`,
        reason,
        targetId: staffId,
        targetLabel: `${String(prev.name || '')} (${maskEmailForAudit(String(prev.email || ''))})`,
        beforeValue: prevStatus,
        afterValue: nextStatus,
        actorRole: 'owner',
        adminUid: actor.uid,
        adminName: actor.name,
        adminEmail: actor.email,
      });

      res.json({
        ok: true,
        status: nextStatus,
        message: active
          ? 'স্টাফ অ্যাকাউন্ট পুনরায় চালু করা হয়েছে।'
          : 'স্টাফ অ্যাকাউন্ট বন্ধ করা হয়েছে এবং সব সেশন সাথে সাথে বাতিল হয়েছে।',
      });
    } catch {
      res.status(500).json({ ok: false, errorCode: 'STATUS_FAILED', message: 'অবস্থা পরিবর্তন করা যায়নি।' });
    }
  });

  app.post('/api/admin/staff/:id/resend-invite', async (req, res) => {
    const actor = await authGate(req, res, { ownerOnly: true });
    if (!actor) return;

    const staffId = String(req.params.id || '').trim();
    if (!/^[a-zA-Z0-9_-]{1,128}$/.test(staffId)) {
      res.status(400).json({ ok: false, errorCode: 'INVALID_ID', message: 'সঠিক স্টাফ ID নয়।' });
      return;
    }

    try {
      const { db } = await getBackendService();
      const ref = doc(db, 'adminStaff', staffId);
      const snap = await getDoc(ref);
      if (!snap.exists()) {
        res.status(404).json({ ok: false, errorCode: 'NOT_FOUND', message: 'স্টাফ পাওয়া যায়নি।' });
        return;
      }

      const sd = snap.data();
      if (!evaluateTenantBoundary(actor.tenantId, sd.tenantId).allowed) {
        await recordCrossTenantProbeAnd404(db, res, {
          actorUid: actor.uid,
          actorEmail: actor.email,
          actorTenantId: actor.tenantId,
          targetResource: `adminStaff/${staffId}`,
          targetTenantId: normalizeTenantId(sd.tenantId),
        });
        return;
      }
      if (sd.status !== 'invited') {
        res.status(400).json({
          ok: false,
          errorCode: 'ALREADY_ACTIVATED',
          message: 'শুধুমাত্র আমন্ত্রণ বাকি থাকা স্টাফকে নতুন আমন্ত্রণ লিংক পাঠানো যাবে।',
        });
        return;
      }

      // Revoke old pending invites for this staffId
      const oldInvites = await getDocs(
        query(collection(db, 'staffInvites'), where('staffId', '==', staffId), limit(20))
      );
      for (const oldDoc of oldInvites.docs) {
        if (oldDoc.data().status === 'pending') {
          await updateDoc(oldDoc.ref, { status: 'revoked' }).catch(() => {});
        }
      }

      const rawToken = crypto.randomBytes(24).toString('base64url');
      const tokenHash = sha256Hex(rawToken);
      const expiresAtMs = Date.now() + STAFF_INVITE_TTL_MS;

      await setDoc(doc(db, 'staffInvites', tokenHash), {
        tokenHash,
        staffId,
        tenantId: actor.tenantId,
        name: String(sd.name || ''),
        email: String(sd.email || '').trim().toLowerCase(),
        rolePreset: String(sd.rolePreset || 'custom'),
        status: 'pending',
        expiresAtMs,
        createdBy: actor.uid,
        createdByName: actor.name,
        createdAt: serverTimestamp(),
        usedAt: null,
      });

      await updateDoc(ref, {
        invitedAt: serverTimestamp(),
        inviteExpiresAtMs: expiresAtMs,
        updatedAt: serverTimestamp(),
      });

      await writeAdminAudit(db, {
        tenantId: actor.tenantId,
        category: 'staff',
        action: 'staff_invite_resent',
        detailBn: `${String(sd.name || '')} (${maskEmailForAudit(String(sd.email || ''))})-এর জন্য নতুন আমন্ত্রণ লিংক তৈরি করা হয়েছে।`,
        targetId: staffId,
        actorRole: 'owner',
        adminUid: actor.uid,
        adminName: actor.name,
        adminEmail: actor.email,
      });

      const inviteUrl = `${await resolveCanonicalBaseUrlForRequest(req, getBackendService)}/admin/invite/${rawToken}`;
      res.json({
        ok: true,
        inviteUrl,
        expiresAtMs,
        message: 'নতুন এক-ব্যবহারের আমন্ত্রণ লিংক তৈরি হয়েছে (পূর্বের লিংক বাতিল হয়েছে)।',
      });
    } catch {
      res.status(500).json({ ok: false, errorCode: 'RESEND_FAILED', message: 'নতুন আমন্ত্রণ লিংক তৈরি করা যায়নি।' });
    }
  });

  const handleRevokeStaffInvite = async (req: Request, res: Response) => {
    const actor = await authGate(req, res, { ownerOnly: true });
    if (!actor) return;

    const staffId = String(req.params.id || '').trim();
    if (!/^[a-zA-Z0-9_-]{1,128}$/.test(staffId)) {
      res.status(400).json({ ok: false, errorCode: 'INVALID_ID', message: 'সঠিক স্টাফ ID নয়।' });
      return;
    }

    try {
      const { db } = await getBackendService();
      const ref = doc(db, 'adminStaff', staffId);
      const snap = await getDoc(ref);
      if (!snap.exists()) {
        res.status(404).json({ ok: false, errorCode: 'NOT_FOUND', message: 'আমন্ত্রণটি পাওয়া যায়নি।' });
        return;
      }

      const sd = snap.data();
      if (!evaluateTenantBoundary(actor.tenantId, sd.tenantId).allowed) {
        await recordCrossTenantProbeAnd404(db, res, {
          actorUid: actor.uid,
          actorEmail: actor.email,
          actorTenantId: actor.tenantId,
          targetResource: `adminStaff/${staffId}`,
          targetTenantId: normalizeTenantId(sd.tenantId),
        });
        return;
      }
      if (sd.status !== 'invited') {
        res.status(400).json({
          ok: false,
          errorCode: 'NOT_PENDING_INVITE',
          message: 'শুধুমাত্র অপেক্ষমাণ আমন্ত্রণ বাতিল করা যাবে। সক্রিয় স্টাফ বন্ধ করতে "বন্ধ করুন" ব্যবহার করুন।',
        });
        return;
      }

      // Immediately revoke & delete all invite tokens belonging to this pending staff invite
      const oldInvites = await getDocs(
        query(collection(db, 'staffInvites'), where('staffId', '==', staffId), limit(25))
      );
      for (const invDoc of oldInvites.docs) {
        await updateDoc(invDoc.ref, { status: 'revoked', expiresAtMs: 0 }).catch(() => {});
        await deleteDoc(invDoc.ref).catch(() => {});
      }

      await deleteDoc(ref);

      await writeAdminAudit(db, {
        tenantId: actor.tenantId,
        category: 'staff',
        action: 'staff_invite_revoked',
        detailBn: `${String(sd.name || '')} (${maskEmailForAudit(String(sd.email || ''))})-এর অপেক্ষমাণ স্টাফ আমন্ত্রণ বাতিল করা হয়েছে।`,
        targetId: staffId,
        targetLabel: `${String(sd.name || '')} (${maskEmailForAudit(String(sd.email || ''))})`,
        beforeValue: 'invited',
        afterValue: 'revoked',
        actorRole: 'owner',
        adminUid: actor.uid,
        adminName: actor.name,
        adminEmail: actor.email,
      });

      res.json({
        ok: true,
        message: 'আমন্ত্রণ বাতিল করা হয়েছে এবং লিংকটি নিষ্ক্রিয় হয়েছে।',
      });
    } catch {
      res.status(500).json({
        ok: false,
        errorCode: 'REVOKE_FAILED',
        message: 'আমন্ত্রণ বাতিল করা যায়নি। অনুগ্রহ করে আবার চেষ্টা করুন।',
      });
    }
  };

  app.delete('/api/admin/staff/:id/invite', handleRevokeStaffInvite);
  app.post('/api/admin/staff/:id/revoke-invite', handleRevokeStaffInvite);

  app.post('/api/admin/staff/:id/logout-all', async (req, res) => {
    const actor = await authGate(req, res, { ownerOnly: true });
    if (!actor) return;

    const staffId = String(req.params.id || '').trim();
    if (!/^[a-zA-Z0-9_-]{1,128}$/.test(staffId)) {
      res.status(400).json({ ok: false, errorCode: 'INVALID_ID', message: 'সঠিক স্টাফ ID নয়।' });
      return;
    }

    try {
      const { db } = await getBackendService();
      const ref = doc(db, 'adminStaff', staffId);
      const snap = await getDoc(ref);
      if (!snap.exists()) {
        res.status(404).json({ ok: false, errorCode: 'NOT_FOUND', message: 'স্টাফ পাওয়া যায়নি।' });
        return;
      }

      const sd = snap.data();
      if (!evaluateTenantBoundary(actor.tenantId, sd.tenantId).allowed) {
        await recordCrossTenantProbeAnd404(db, res, {
          actorUid: actor.uid,
          actorEmail: actor.email,
          actorTenantId: actor.tenantId,
          targetResource: `adminStaff/${staffId}`,
          targetTenantId: normalizeTenantId(sd.tenantId),
        });
        return;
      }
      const nowMs = Date.now();
      await updateDoc(ref, {
        sessionInvalidBeforeMs: nowMs,
        updatedAt: serverTimestamp(),
      });

      await writeAdminAudit(db, {
        tenantId: actor.tenantId,
        category: 'staff',
        action: 'staff_force_logout',
        detailBn: `${String(sd.name || '')} (${maskEmailForAudit(String(sd.email || ''))})-কে সব ডিভাইস থেকে লগআউট করা হয়েছে।`,
        targetId: staffId,
        actorRole: 'owner',
        adminUid: actor.uid,
        adminName: actor.name,
        adminEmail: actor.email,
      });

      res.json({ ok: true, message: 'স্টাফকে সব ডিভাইস থেকে লগআউট করা হয়েছে।' });
    } catch {
      res.status(500).json({ ok: false, errorCode: 'FORCE_LOGOUT_FAILED', message: 'লগআউট করা সম্ভব হয়নি।' });
    }
  });

  // ---------------------------------------------------------------------------
  // 3. SINGLE-USE STAFF INVITATION ACCEPTANCE (/admin/invite/:token)
  // ---------------------------------------------------------------------------
  app.get('/api/admin/invite/:token', async (req, res) => {
    const rawToken = String(req.params.token || '').trim();
    if (!rawToken || rawToken.length < 16 || rawToken.length > 160) {
      res.status(404).json({
        ok: false,
        errorCode: 'INVITE_INVALID',
        message: 'এই আমন্ত্রণ লিংকটি সঠিক নয় অথবা মেয়াদ শেষ হয়ে গেছে।',
      });
      return;
    }

    try {
      const { db } = await getBackendService();
      const tokenHash = sha256Hex(rawToken);
      const invSnap = await getDoc(doc(db, 'staffInvites', tokenHash));

      if (!invSnap.exists()) {
        res.status(404).json({
          ok: false,
          errorCode: 'INVITE_NOT_FOUND',
          message: 'এই আমন্ত্রণ লিংকটি পাওয়া যায়নি বা ইতিমধ্যেই বাতিল হয়েছে।',
        });
        return;
      }

      const inv = invSnap.data();
      if (inv.status !== 'pending') {
        res.status(410).json({
          ok: false,
          errorCode: 'INVITE_USED',
          message: 'এই আমন্ত্রণ লিংকটি ইতিমধ্যেই ব্যবহৃত বা বাতিল হয়ে গেছে।',
        });
        return;
      }

      const expiresAtMs = typeof inv.expiresAtMs === 'number' ? inv.expiresAtMs : 0;
      if (expiresAtMs <= Date.now()) {
        res.status(410).json({
          ok: false,
          errorCode: 'INVITE_EXPIRED',
          message: 'এই আমন্ত্রণ লিংকের মেয়াদ শেষ হয়ে গেছে। মালিকের কাছে নতুন লিংক চান।',
        });
        return;
      }

      // Ensure the pending adminStaff record still exists and was not revoked
      const staffId = String(inv.staffId || '').trim();
      if (!staffId) {
        res.status(410).json({
          ok: false,
          errorCode: 'INVITE_REVOKED',
          message: 'এই আমন্ত্রণ লিংকটি বাতিল হয়ে গেছে।',
        });
        return;
      }
      const staffSnap = await getDoc(doc(db, 'adminStaff', staffId));
      if (!staffSnap.exists() || staffSnap.data().status !== 'invited') {
        res.status(410).json({
          ok: false,
          errorCode: 'INVITE_REVOKED',
          message: 'এই আমন্ত্রণ লিংকটি বাতিল হয়ে গেছে অথবা ইতিমধ্যেই ব্যবহৃত হয়েছে।',
        });
        return;
      }

      const roleRaw = String(inv.rolePreset || 'custom');
      const rolePreset: StaffRolePreset =
        roleRaw === 'support' || roleRaw === 'operations' || roleRaw === 'accounts'
          ? roleRaw
          : 'custom';

      res.json({
        ok: true,
        name: String(inv.name || ''),
        email: String(inv.email || ''),
        rolePreset,
        roleLabelBn: STAFF_ROLE_LABELS_BN[rolePreset],
        expiresAtMs,
      });
    } catch {
      res.status(500).json({
        ok: false,
        errorCode: 'INVITE_LOOKUP_FAILED',
        message: 'আমন্ত্রণ তথ্য যাচাই করা যায়নি।',
      });
    }
  });

  app.post('/api/admin/invite/accept', async (req, res) => {
    const rawToken = typeof req.body?.token === 'string' ? req.body.token.trim() : '';
    const idToken = extractBearer(req);
    if (!rawToken || !idToken) {
      res.status(400).json({ ok: false, errorCode: 'MISSING_PARAMS', message: 'আমন্ত্রণ তথ্য অসম্পূর্ণ।' });
      return;
    }

    const fbUser = await lookupFirebaseTokenUser(firebaseConfig, idToken);
    if (!fbUser) {
      res.status(401).json({
        ok: false,
        errorCode: 'UNAUTHORIZED',
        message: 'লগইন সেশন যাচাই করা যায়নি। অনুগ্রহ করে আবার চেষ্টা করুন।',
      });
      return;
    }

    try {
      const { db } = await getBackendService();
      const tokenHash = sha256Hex(rawToken);
      const inviteRef = doc(db, 'staffInvites', tokenHash);

      const txRes = await runTransaction(db, async (tx) => {
        const invSnap = await tx.get(inviteRef);
        if (!invSnap.exists()) {
          return { ok: false as const, status: 404, message: 'আমন্ত্রণ লিংকটি সঠিক নয়।' };
        }
        const inv = invSnap.data();
        if (inv.status !== 'pending') {
          return { ok: false as const, status: 410, message: 'এই আমন্ত্রণ লিংকটি ইতিমধ্যেই ব্যবহৃত হয়েছে।' };
        }
        if (typeof inv.expiresAtMs !== 'number' || inv.expiresAtMs <= Date.now()) {
          return { ok: false as const, status: 410, message: 'আমন্ত্রণ লিংকের মেয়াদ শেষ হয়ে গেছে।' };
        }

        const expectedEmail = String(inv.email || '').trim().toLowerCase();
        if (expectedEmail !== fbUser.email) {
          return {
            ok: false as const,
            status: 403,
            message: `এই আমন্ত্রণটি শুধুমাত্র ${expectedEmail} ইমেইলের জন্য প্রযোজ্য।`,
          };
        }

        const oldStaffId = String(inv.staffId || '');
        const oldStaffRef = doc(db, 'adminStaff', oldStaffId);
        const oldStaffSnap = await tx.get(oldStaffRef);
        if (!oldStaffSnap.exists()) {
          return { ok: false as const, status: 404, message: 'স্টাফ রেকর্ড পাওয়া যায়নি।' };
        }
        const sd = oldStaffSnap.data();
        const staffTenantId = normalizeTenantId(inv.tenantId ?? sd.tenantId);

        // Store active staff record keyed directly by Firebase Auth UID for O(1) Firestore rule checks!
        const finalStaffRef = doc(db, 'adminStaff', fbUser.uid);
        tx.set(finalStaffRef, {
          uid: fbUser.uid,
          tenantId: staffTenantId,
          name: String(sd.name || inv.name || fbUser.email),
          email: expectedEmail,
          rolePreset: sd.rolePreset || inv.rolePreset || 'custom',
          permissions: sanitizeStaffPermissions(sd.permissions),
          status: 'active',
          sessionInvalidBeforeMs: null,
          lastLoginAt: serverTimestamp(),
          invitedAt: sd.invitedAt ?? serverTimestamp(),
          activatedAt: serverTimestamp(),
          inviteExpiresAtMs: null,
          createdBy: String(sd.createdBy || inv.createdBy || ''),
          createdByName: String(sd.createdByName || inv.createdByName || 'মালিক'),
          createdAt: sd.createdAt ?? serverTimestamp(),
          updatedAt: serverTimestamp(),
        });

        if (oldStaffId && oldStaffId !== fbUser.uid) {
          tx.delete(oldStaffRef);
        }

        tx.update(inviteRef, {
          status: 'used',
          usedByUid: fbUser.uid,
          usedAt: serverTimestamp(),
        });

        return {
          ok: true as const,
          staffName: String(sd.name || inv.name || fbUser.email),
          rolePreset: String(sd.rolePreset || 'custom') as StaffRolePreset,
          tenantId: staffTenantId,
        };
      });

      if (!txRes.ok) {
        res.status(txRes.status).json({ ok: false, errorCode: 'ACCEPT_FAILED', message: txRes.message });
        return;
      }

      await writeAdminAudit(db, {
        tenantId: txRes.tenantId,
        category: 'staff',
        action: 'staff_invite_accepted',
        detailBn: `${txRes.staffName} (${maskEmailForAudit(fbUser.email)}) আমন্ত্রণ গ্রহণ করে স্টাফ অ্যাকাউন্ট সক্রিয় করেছেন।`,
        targetId: fbUser.uid,
        targetLabel: txRes.staffName,
        actorRole: 'staff',
        adminUid: fbUser.uid,
        adminName: txRes.staffName,
        adminEmail: fbUser.email,
      });

      res.json({
        ok: true,
        message: 'আপনার স্টাফ অ্যাকাউন্ট সক্রিয় হয়েছে। এখন /admin প্যানেলে প্রবেশ করা হচ্ছে।',
      });
    } catch {
      res.status(500).json({ ok: false, errorCode: 'ACCEPT_ERROR', message: 'আমন্ত্রণ গ্রহণ করা সম্ভব হয়নি।' });
    }
  });

  // ---------------------------------------------------------------------------
  // 4. AUDITED ADMIN CUSTOMER MUTATIONS (Balance Adjust + Activate/Deactivate)
  // ---------------------------------------------------------------------------
  app.post('/api/admin/customers/:uid/balance', async (req, res) => {
    const actor = await authGate(req, res, { permission: 'adjustCustomerBalance' });
    if (!actor) return;

    const targetUid = String(req.params.uid || '').trim();
    const type = req.body?.type === 'debit' ? 'debit' : 'credit';
    const amount = Math.floor(Number(req.body?.amount || 0));
    const reasonCheck = validateMandatoryReason(req.body?.reason, 4);
    const assignPlanRaw = req.body?.assignPlan;
    const assignPlan =
      assignPlanRaw &&
      typeof assignPlanRaw === 'object' &&
      typeof assignPlanRaw.id === 'string' &&
      assignPlanRaw.id.trim() &&
      typeof assignPlanRaw.name === 'string' &&
      assignPlanRaw.name.trim()
        ? {
            id: assignPlanRaw.id.trim().slice(0, 64),
            name: assignPlanRaw.name.trim().slice(0, 80),
          }
        : null;

    if (!/^[a-zA-Z0-9_-]{1,128}$/.test(targetUid)) {
      res.status(400).json({ ok: false, errorCode: 'INVALID_UID', message: 'সঠিক কাস্টমার ID নয়।' });
      return;
    }
    if (!Number.isFinite(amount) || amount <= 0 || amount > 10_000_000) {
      res.status(400).json({ ok: false, errorCode: 'INVALID_AMOUNT', message: 'সঠিক SMS পরিমাণ লিখুন।' });
      return;
    }
    if (!reasonCheck.ok) {
      res.status(400).json({ ok: false, errorCode: 'REASON_REQUIRED', message: reasonCheck.errorBn });
      return;
    }

    try {
      const { db } = await getBackendService();
      const userRef = doc(db, 'users', targetUid);
      const ledgerRef = doc(db, 'wallets', targetUid, 'ledger', randomDocId('adj'));

      const txRes = await runTransaction(db, async (tx) => {
        const snap = await tx.get(userRef);
        if (!snap.exists()) {
          return { ok: false as const, status: 404, message: 'কাস্টমার পাওয়া যায়নি।' };
        }
        const u = snap.data();
        if (!evaluateTenantBoundary(actor.tenantId, u.tenantId).allowed) {
          return {
            ok: false as const,
            crossTenant: true as const,
            targetTenantId: normalizeTenantId(u.tenantId),
            status: 404,
            message: 'তথ্য পাওয়া যায়নি।',
          };
        }
        const curBalance = Number(u.smsBalance || 0);
        const curGiven = Number(u.totalCreditsGiven || 0);
        const nextBalance = type === 'credit' ? curBalance + amount : Math.max(0, curBalance - amount);
        const nextGiven = type === 'credit' ? curGiven + amount : curGiven;

        tx.update(userRef, {
          smsBalance: nextBalance,
          totalCreditsGiven: nextGiven,
          ...(assignPlan ? { planId: assignPlan.id, planName: assignPlan.name } : {}),
          updatedAt: serverTimestamp(),
        });

        tx.set(ledgerRef, {
          tenantId: actor.tenantId,
          userId: targetUid,
          type,
          amount,
          balanceAfter: nextBalance,
          // Keep customer ledger notice neutral Bangla
          reason:
            type === 'credit'
              ? assignPlan
                ? `প্ল্যান বরাদ্দ (${assignPlan.name}) · +${amount} SMS`
                : `অ্যাডমিন ক্রেডিট সমন্বয় (+${amount} SMS)`
              : `অ্যাডমিন ডেবিট সমন্বয় (-${amount} SMS)`,
          createdBy: actor.uid,
          createdAt: serverTimestamp(),
        });

        return {
          ok: true as const,
          customerName: String(u.name || u.email || 'কাস্টমার'),
          beforeBalance: curBalance,
          afterBalance: nextBalance,
        };
      });

      if (!txRes.ok) {
        if ('crossTenant' in txRes && txRes.crossTenant) {
          await recordCrossTenantProbeAnd404(db, res, {
            actorUid: actor.uid,
            actorEmail: actor.email,
            actorTenantId: actor.tenantId,
            targetResource: `users/${targetUid}`,
            targetTenantId: txRes.targetTenantId,
          });
          return;
        }
        res.status(txRes.status).json({ ok: false, errorCode: 'BALANCE_FAILED', message: txRes.message });
        return;
      }

      await writeAdminAudit(db, {
        tenantId: actor.tenantId,
        category: 'money',
        action: type === 'credit' ? 'balance_credit' : 'balance_debit',
        detailBn: `${txRes.customerName}-এর ব্যালেন্স ${type === 'credit' ? `+${amount}` : `-${amount}`} SMS সমন্বয় করা হয়েছে${assignPlan ? ` (প্ল্যান: ${assignPlan.name})` : ''}।`,
        reason: reasonCheck.value,
        targetId: targetUid,
        targetLabel: txRes.customerName,
        beforeValue: `${txRes.beforeBalance} SMS`,
        afterValue: `${txRes.afterBalance} SMS`,
        actorRole: actor.isOwner ? 'owner' : 'staff',
        adminUid: actor.uid,
        adminName: actor.name,
        adminEmail: actor.email,
      });

      res.json({
        ok: true,
        balanceAfter: txRes.afterBalance,
        message: `${txRes.customerName}-এর ব্যালেন্স আপডেট হয়েছে (বর্তমান: ${txRes.afterBalance} SMS)।`,
      });
    } catch {
      res.status(500).json({ ok: false, errorCode: 'BALANCE_ERROR', message: 'ব্যালেন্স আপডেট করা যায়নি।' });
    }
  });

  app.post('/api/admin/customers/:uid/status', async (req, res) => {
    const actor = await authGate(req, res, { permission: 'toggleCustomerStatus' });
    if (!actor) return;

    const targetUid = String(req.params.uid || '').trim();
    const nextActive = Boolean(req.body?.isActive);
    const rawReason = typeof req.body?.reason === 'string' ? req.body.reason.trim() : '';

    if (!/^[a-zA-Z0-9_-]{1,128}$/.test(targetUid)) {
      res.status(400).json({ ok: false, errorCode: 'INVALID_UID', message: 'সঠিক কাস্টমার ID নয়।' });
      return;
    }

    // Mandatory written reason when deactivating customer
    let auditReason: string | null = rawReason ? rawReason.slice(0, 300) : null;
    if (!nextActive) {
      const reasonCheck = validateMandatoryReason(rawReason, 4);
      if (!reasonCheck.ok) {
        res.status(400).json({ ok: false, errorCode: 'REASON_REQUIRED', message: reasonCheck.errorBn });
        return;
      }
      auditReason = reasonCheck.value;
    }

    try {
      const { db } = await getBackendService();
      const userRef = doc(db, 'users', targetUid);
      const snap = await getDoc(userRef);
      if (!snap.exists()) {
        res.status(404).json({ ok: false, errorCode: 'NOT_FOUND', message: 'কাস্টমার পাওয়া যায়নি।' });
        return;
      }

      const u = snap.data();
      if (!evaluateTenantBoundary(actor.tenantId, u.tenantId).allowed) {
        await recordCrossTenantProbeAnd404(db, res, {
          actorUid: actor.uid,
          actorEmail: actor.email,
          actorTenantId: actor.tenantId,
          targetResource: `users/${targetUid}`,
          targetTenantId: normalizeTenantId(u.tenantId),
        });
        return;
      }
      if (isEmailInSuperAdminList(String(u.email || ''), getEffectiveSuperAdminEmails())) {
        res.status(403).json({ ok: false, errorCode: 'OWNER_PROTECTED', message: 'মালিকের অ্যাকাউন্ট নিষ্ক্রিয় করা যাবে না।' });
        return;
      }

      const prevActive = u.isActive !== false;
      await updateDoc(userRef, {
        isActive: nextActive,
        updatedAt: serverTimestamp(),
      });

      // Neutral Bangla notice to customer (never exposes internal admin/staff notes)
      await setDoc(doc(db, 'customerNotifications', randomDocId('cn')), {
        tenantId: actor.tenantId,
        userId: targetUid,
        type: 'account_status',
        titleBn: nextActive ? 'অ্যাকাউন্ট সক্রিয় করা হয়েছে' : 'অ্যাকাউন্ট সাময়িকভাবে বন্ধ করা হয়েছে',
        messageBn: nextActive
          ? 'আপনার অ্যাকাউন্ট পুনরায় সক্রিয় করা হয়েছে। এখন স্বাভাবিকভাবে সেবা ব্যবহার করতে পারবেন।'
          : 'আপনার অ্যাকাউন্টটি সাময়িকভাবে বন্ধ করা হয়েছে। বিস্তারিত জানতে সাপোর্টে যোগাযোগ করুন।',
        targetTab: 'dashboard',
        isRead: false,
        createdAt: serverTimestamp(),
        readAt: null,
      }).catch(() => {});

      await writeAdminAudit(db, {
        tenantId: actor.tenantId,
        category: 'customer',
        action: nextActive ? 'customer_activated' : 'customer_deactivated',
        detailBn: `${String(u.name || u.email || 'কাস্টমার')}-এর অ্যাকাউন্ট ${nextActive ? 'সক্রিয়' : 'নিষ্ক্রিয়'} করা হয়েছে।`,
        reason: auditReason,
        targetId: targetUid,
        targetLabel: String(u.name || maskEmailForAudit(String(u.email || ''))),
        beforeValue: prevActive ? 'সক্রিয়' : 'নিষ্ক্রিয়',
        afterValue: nextActive ? 'সক্রিয়' : 'নিষ্ক্রিয়',
        actorRole: actor.isOwner ? 'owner' : 'staff',
        adminUid: actor.uid,
        adminName: actor.name,
        adminEmail: actor.email,
      });

      res.json({
        ok: true,
        isActive: nextActive,
        message: nextActive ? 'কাস্টমার অ্যাকাউন্ট সক্রিয় করা হয়েছে।' : 'কাস্টমার অ্যাকাউন্ট নিষ্ক্রিয় করা হয়েছে।',
      });
    } catch {
      res.status(500).json({ ok: false, errorCode: 'STATUS_ERROR', message: 'অবস্থা পরিবর্তন করা যায়নি।' });
    }
  });

  // ---------------------------------------------------------------------------
  // 5. AUDITED PLAN CRUD (/api/admin/plans & /api/admin/plans/:planId)
  // ---------------------------------------------------------------------------
  app.post('/api/admin/plans', async (req, res) => {
    const actor = await authGate(req, res, { permission: 'managePlans' });
    if (!actor) return;

    const requestedId = typeof req.body?.id === 'string' ? req.body.id.trim() : '';
    const planId = /^[a-zA-Z0-9_-]{1,64}$/.test(requestedId)
      ? requestedId
      : randomDocId('plan');
    const name = typeof req.body?.name === 'string' ? req.body.name.trim().slice(0, 60) : '';
    const smsCount = Math.floor(Number(req.body?.smsCount || 0));
    const priceBdt = Math.floor(Number(req.body?.priceBdt || 0));
    const isPopular = Boolean(req.body?.isPopular);
    const isActive = req.body?.isActive === undefined ? true : Boolean(req.body?.isActive);
    const sortOrder = Math.max(1, Math.min(100, Math.floor(Number(req.body?.sortOrder || 1))));

    if (!name || smsCount <= 0 || priceBdt <= 0) {
      res.status(400).json({ ok: false, errorCode: 'INVALID_PLAN', message: 'প্ল্যানের নাম, SMS সংখ্যা ও মূল্য সঠিকভাবে লিখুন।' });
      return;
    }

    try {
      const { db } = await getBackendService();
      const ref = doc(db, 'plans', planId);
      await setDoc(ref, {
        id: planId,
        tenantId: actor.tenantId,
        name,
        smsCount,
        priceBdt,
        isPopular,
        isActive,
        sortOrder,
        updatedAt: serverTimestamp(),
      });

      await writeAdminAudit(db, {
        tenantId: actor.tenantId,
        category: 'plans',
        action: 'plan_created',
        detailBn: `"${name}" নতুন প্ল্যান তৈরি করা হয়েছে (${smsCount} SMS, ৳${priceBdt})।`,
        targetId: planId,
        targetLabel: name,
        beforeValue: null,
        afterValue: `${name} · ${smsCount} SMS · ৳${priceBdt}`,
        actorRole: actor.isOwner ? 'owner' : 'staff',
        adminUid: actor.uid,
        adminName: actor.name,
        adminEmail: actor.email,
      });

      res.status(201).json({ ok: true, id: planId, message: `"${name}" নতুন প্ল্যান তৈরি হয়েছে।` });
    } catch {
      res.status(500).json({ ok: false, errorCode: 'PLAN_CREATE_FAILED', message: 'নতুন প্ল্যান তৈরি করা যায়নি।' });
    }
  });

  app.post('/api/admin/plans/:planId', async (req, res) => {
    const actor = await authGate(req, res, { permission: 'managePlans' });
    if (!actor) return;

    const planId = String(req.params.planId || '').trim();
    const name = typeof req.body?.name === 'string' ? req.body.name.trim().slice(0, 60) : '';
    const smsCount = Math.floor(Number(req.body?.smsCount || 0));
    const priceBdt = Math.floor(Number(req.body?.priceBdt || 0));
    const isPopular = Boolean(req.body?.isPopular);
    const hasIsActive = typeof req.body?.isActive === 'boolean';

    if (!/^[a-zA-Z0-9_-]{1,64}$/.test(planId) || !name || smsCount <= 0 || priceBdt <= 0) {
      res.status(400).json({ ok: false, errorCode: 'INVALID_PLAN', message: 'প্ল্যানের নাম, SMS সংখ্যা ও মূল্য সঠিকভাবে লিখুন।' });
      return;
    }

    try {
      const { db } = await getBackendService();
      const ref = doc(db, 'plans', planId);
      const snap = await getDoc(ref);
      const prev = snap.exists() ? snap.data() : null;
      if (prev && !evaluateTenantBoundary(actor.tenantId, prev.tenantId).allowed) {
        await recordCrossTenantProbeAnd404(db, res, {
          actorUid: actor.uid,
          actorEmail: actor.email,
          actorTenantId: actor.tenantId,
          targetResource: `plans/${planId}`,
          targetTenantId: normalizeTenantId(prev.tenantId),
        });
        return;
      }

      const nextActive = hasIsActive
        ? Boolean(req.body.isActive)
        : prev && typeof prev.isActive === 'boolean'
          ? prev.isActive
          : true;

      await setDoc(
        ref,
        {
          id: planId,
          tenantId: actor.tenantId,
          name,
          smsCount,
          priceBdt,
          isPopular,
          isActive: nextActive,
          sortOrder:
            typeof req.body?.sortOrder === 'number' && Number.isFinite(req.body.sortOrder)
              ? Math.max(1, Math.min(100, Math.floor(req.body.sortOrder)))
              : prev && typeof prev.sortOrder === 'number'
                ? prev.sortOrder
                : 1,
          updatedAt: serverTimestamp(),
        },
        { merge: true }
      );

      await writeAdminAudit(db, {
        tenantId: actor.tenantId,
        category: 'plans',
        action: 'plan_updated',
        detailBn: `"${name}" প্ল্যান আপডেট করা হয়েছে (${smsCount} SMS, ৳${priceBdt}, ${nextActive ? 'সক্রিয়' : 'নিষ্ক্রিয়'})।`,
        targetId: planId,
        targetLabel: name,
        beforeValue: prev ? `${String(prev.name || '')} · ${Number(prev.smsCount || 0)} SMS · ৳${Number(prev.priceBdt || 0)}` : null,
        afterValue: `${name} · ${smsCount} SMS · ৳${priceBdt} · ${nextActive ? 'সক্রিয়' : 'নিষ্ক্রিয়'}`,
        actorRole: actor.isOwner ? 'owner' : 'staff',
        adminUid: actor.uid,
        adminName: actor.name,
        adminEmail: actor.email,
      });

      res.json({ ok: true, message: `"${name}" প্ল্যান সংরক্ষিত হয়েছে।` });
    } catch {
      res.status(500).json({ ok: false, errorCode: 'PLAN_SAVE_FAILED', message: 'প্ল্যান সংরক্ষণ করা যায়নি।' });
    }
  });

  app.delete('/api/admin/plans/:planId', async (req, res) => {
    const actor = await authGate(req, res, { permission: 'managePlans' });
    if (!actor) return;

    const planId = String(req.params.planId || '').trim();
    if (!/^[a-zA-Z0-9_-]{1,64}$/.test(planId)) {
      res.status(400).json({ ok: false, errorCode: 'INVALID_PLAN_ID', message: 'সঠিক প্ল্যান আইডি পাওয়া যায়নি।' });
      return;
    }

    try {
      const { db } = await getBackendService();
      const ref = doc(db, 'plans', planId);
      const snap = await getDoc(ref);
      if (!snap.exists()) {
        res.status(404).json({ ok: false, errorCode: 'PLAN_NOT_FOUND', message: 'প্ল্যানটি পাওয়া যায়নি।' });
        return;
      }
      const prev = snap.data();
      if (!evaluateTenantBoundary(actor.tenantId, prev.tenantId).allowed) {
        await recordCrossTenantProbeAnd404(db, res, {
          actorUid: actor.uid,
          actorEmail: actor.email,
          actorTenantId: actor.tenantId,
          targetResource: `plans/${planId}`,
          targetTenantId: normalizeTenantId(prev.tenantId),
        });
        return;
      }

      await deleteDoc(ref);

      await writeAdminAudit(db, {
        tenantId: actor.tenantId,
        category: 'plans',
        action: 'plan_deleted',
        detailBn: `"${String(prev.name || planId)}" প্ল্যান মুছে ফেলা হয়েছে।`,
        targetId: planId,
        targetLabel: String(prev.name || planId),
        beforeValue: `${String(prev.name || '')} · ${Number(prev.smsCount || 0)} SMS · ৳${Number(prev.priceBdt || 0)}`,
        afterValue: 'deleted',
        actorRole: actor.isOwner ? 'owner' : 'staff',
        adminUid: actor.uid,
        adminName: actor.name,
        adminEmail: actor.email,
      });

      res.json({ ok: true, message: `"${String(prev.name || planId)}" প্ল্যান মুছে ফেলা হয়েছে।` });
    } catch {
      res.status(500).json({ ok: false, errorCode: 'PLAN_DELETE_FAILED', message: 'প্ল্যান মুছে ফেলা যায়নি।' });
    }
  });

  // ---------------------------------------------------------------------------
  // 5B. COUPONS CRUD (/api/admin/coupons)
  // ---------------------------------------------------------------------------
  app.get('/api/admin/coupons', async (req, res) => {
    const actor = await authGate(req, res, { permission: 'manageCoupons' });
    if (!actor) return;

    try {
      const { db } = await getBackendService();
      const q = actor.tenantId
        ? query(collection(db, 'coupons'), where('tenantId', '==', actor.tenantId), limit(200))
        : query(collection(db, 'coupons'), limit(200));
      const snap = await getDocs(q);
      const items = snap.docs
        .map((d): Record<string, unknown> => ({ id: d.id, ...(d.data() as Record<string, unknown>) }))
        .filter((item) => evaluateTenantBoundary(actor.tenantId, item.tenantId).allowed);
      res.json({ ok: true, items });
    } catch {
      res.status(500).json({ ok: false, errorCode: 'COUPON_LIST_FAILED', message: 'কুপন তালিকা লোড করা যায়নি।' });
    }
  });

  app.post('/api/admin/coupons', async (req, res) => {
    const actor = await authGate(req, res, { permission: 'manageCoupons' });
    if (!actor) return;

    const discountType = req.body?.discountType === 'flat' ? 'flat' : 'percent';
    const discountValue = Number(req.body?.discountValue);
    const maxUsesRaw = req.body?.maxUses;
    const maxUses =
      maxUsesRaw === null || maxUsesRaw === undefined || String(maxUsesRaw).trim() === ''
        ? null
        : Math.floor(Number(maxUsesRaw));
    const expiresAt =
      typeof req.body?.expiresAt === 'string' && req.body.expiresAt.trim()
        ? req.body.expiresAt.trim()
        : null;
    const note =
      typeof req.body?.note === 'string' && req.body.note.trim()
        ? req.body.note.trim().slice(0, 120)
        : null;
    const isActive = req.body?.isActive === undefined ? true : Boolean(req.body.isActive);

    const check = validateCouponInput({
      code: String(req.body?.code || ''),
      discountType,
      discountValue,
      maxUses,
      expiresAt,
    });
    if (!check.ok) {
      res.status(400).json({ ok: false, errorCode: 'INVALID_COUPON', message: check.errorBn });
      return;
    }

    const couponId = actor.tenantId
      ? `cpn_${actor.tenantId}_${check.normalizedCode.toLowerCase()}`
      : `cpn_${check.normalizedCode.toLowerCase()}`;

    try {
      const { db } = await getBackendService();
      const ref = doc(db, 'coupons', couponId);
      const existing = await getDoc(ref);
      if (existing.exists()) {
        res.status(409).json({
          ok: false,
          errorCode: 'COUPON_EXISTS',
          message: `"${check.normalizedCode}" কোডটি আগেই তৈরি করা আছে। অন্য কোড দিন।`,
        });
        return;
      }

      await setDoc(ref, {
        id: couponId,
        tenantId: actor.tenantId,
        code: check.normalizedCode,
        discountType,
        discountValue,
        maxUses,
        usedCount: 0,
        expiresAt,
        isActive,
        note,
        createdBy: actor.uid,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });

      await writeAdminAudit(db, {
        tenantId: actor.tenantId,
        category: 'plans',
        action: 'coupon_created',
        detailBn: `"${check.normalizedCode}" কুপন তৈরি করা হয়েছে (${discountType === 'percent' ? `${discountValue}%` : `৳${discountValue}`})।`,
        targetId: couponId,
        targetLabel: check.normalizedCode,
        beforeValue: null,
        afterValue: `${check.normalizedCode} · ${discountType} ${discountValue}`,
        actorRole: actor.isOwner ? 'owner' : 'staff',
        adminUid: actor.uid,
        adminName: actor.name,
        adminEmail: actor.email,
      });

      res.status(201).json({ ok: true, id: couponId, message: `"${check.normalizedCode}" কুপন তৈরি হয়েছে।` });
    } catch {
      res.status(500).json({ ok: false, errorCode: 'COUPON_CREATE_FAILED', message: 'কুপন তৈরি করা যায়নি।' });
    }
  });

  app.patch('/api/admin/coupons/:couponId', async (req, res) => {
    const actor = await authGate(req, res, { permission: 'manageCoupons' });
    if (!actor) return;

    const couponId = String(req.params.couponId || '').trim();
    if (!/^[a-zA-Z0-9_-]{1,64}$/.test(couponId) || typeof req.body?.isActive !== 'boolean') {
      res.status(400).json({ ok: false, errorCode: 'INVALID_COUPON_PATCH', message: 'সঠিক তথ্য দিন।' });
      return;
    }

    try {
      const { db } = await getBackendService();
      const ref = doc(db, 'coupons', couponId);
      const snap = await getDoc(ref);
      if (!snap.exists()) {
        res.status(404).json({ ok: false, errorCode: 'COUPON_NOT_FOUND', message: 'কুপনটি পাওয়া যায়নি।' });
        return;
      }
      const prev = snap.data();
      if (!evaluateTenantBoundary(actor.tenantId, prev.tenantId).allowed) {
        await recordCrossTenantProbeAnd404(db, res, {
          actorUid: actor.uid,
          actorEmail: actor.email,
          actorTenantId: actor.tenantId,
          targetResource: `coupons/${couponId}`,
          targetTenantId: normalizeTenantId(prev.tenantId),
        });
        return;
      }

      const nextActive = Boolean(req.body.isActive);
      await updateDoc(ref, {
        isActive: nextActive,
        updatedAt: serverTimestamp(),
      });

      await writeAdminAudit(db, {
        tenantId: actor.tenantId,
        category: 'plans',
        action: nextActive ? 'coupon_activated' : 'coupon_deactivated',
        detailBn: `"${String(prev.code || couponId)}" কুপন ${nextActive ? 'সক্রিয়' : 'নিষ্ক্রিয়'} করা হয়েছে।`,
        targetId: couponId,
        targetLabel: String(prev.code || couponId),
        beforeValue: prev.isActive ? 'সক্রিয়' : 'নিষ্ক্রিয়',
        afterValue: nextActive ? 'সক্রিয়' : 'নিষ্ক্রিয়',
        actorRole: actor.isOwner ? 'owner' : 'staff',
        adminUid: actor.uid,
        adminName: actor.name,
        adminEmail: actor.email,
      });

      res.json({
        ok: true,
        isActive: nextActive,
        message: nextActive
          ? `"${String(prev.code || couponId)}" কুপন সক্রিয় হয়েছে।`
          : `"${String(prev.code || couponId)}" কুপন নিষ্ক্রিয় হয়েছে।`,
      });
    } catch {
      res.status(500).json({ ok: false, errorCode: 'COUPON_UPDATE_FAILED', message: 'কুপন আপডেট করা যায়নি।' });
    }
  });

  app.delete('/api/admin/coupons/:couponId', async (req, res) => {
    const actor = await authGate(req, res, { permission: 'manageCoupons' });
    if (!actor) return;

    const couponId = String(req.params.couponId || '').trim();
    if (!/^[a-zA-Z0-9_-]{1,64}$/.test(couponId)) {
      res.status(400).json({ ok: false, errorCode: 'INVALID_COUPON_ID', message: 'সঠিক কুপন আইডি দিন।' });
      return;
    }

    try {
      const { db } = await getBackendService();
      const ref = doc(db, 'coupons', couponId);
      const snap = await getDoc(ref);
      if (!snap.exists()) {
        res.status(404).json({ ok: false, errorCode: 'COUPON_NOT_FOUND', message: 'কুপনটি পাওয়া যায়নি।' });
        return;
      }
      const prev = snap.data();
      if (!evaluateTenantBoundary(actor.tenantId, prev.tenantId).allowed) {
        await recordCrossTenantProbeAnd404(db, res, {
          actorUid: actor.uid,
          actorEmail: actor.email,
          actorTenantId: actor.tenantId,
          targetResource: `coupons/${couponId}`,
          targetTenantId: normalizeTenantId(prev.tenantId),
        });
        return;
      }

      await deleteDoc(ref);

      await writeAdminAudit(db, {
        tenantId: actor.tenantId,
        category: 'plans',
        action: 'coupon_deleted',
        detailBn: `"${String(prev.code || couponId)}" কুপন মুছে ফেলা হয়েছে।`,
        targetId: couponId,
        targetLabel: String(prev.code || couponId),
        beforeValue: String(prev.code || couponId),
        afterValue: 'deleted',
        actorRole: actor.isOwner ? 'owner' : 'staff',
        adminUid: actor.uid,
        adminName: actor.name,
        adminEmail: actor.email,
      });

      res.json({ ok: true, message: `"${String(prev.code || couponId)}" কুপন মুছে ফেলা হয়েছে।` });
    } catch {
      res.status(500).json({ ok: false, errorCode: 'COUPON_DELETE_FAILED', message: 'কুপন মুছে ফেলা যায়নি।' });
    }
  });

  // ---------------------------------------------------------------------------
  // 6. SIM STOCK + BUNDLE COST + PENDING PHONE BUNDLES + SIM ALERTS
  // ---------------------------------------------------------------------------
  const parseSimCostFields = (body: Record<string, unknown>) => {
    const rawPrice = body?.pricePaidBdt;
    let pricePaidBdt: number | null = null;
    if (rawPrice !== undefined && rawPrice !== null && String(rawPrice).trim() !== '') {
      const parsed = Number(rawPrice);
      if (!Number.isFinite(parsed) || parsed < 0 || parsed > 100_000_000) {
        return { error: 'সঠিক বান্ডেল মূল্য (৳) লিখুন।' };
      }
      pricePaidBdt = Math.round(parsed * 100) / 100;
    }
    const boughtDateRaw = typeof body?.boughtDate === 'string' ? body.boughtDate.trim() : '';
    const boughtDate = /^\d{4}-\d{2}-\d{2}$/.test(boughtDateRaw) ? boughtDateRaw : null;
    const boughtFromNote =
      typeof body?.boughtFromNote === 'string' && body.boughtFromNote.trim()
        ? body.boughtFromNote.trim().slice(0, 200)
        : null;
    return { pricePaidBdt, boughtDate, boughtFromNote };
  };

  app.post('/api/admin/simstock', async (req, res) => {
    const actor = await authGate(req, res, {
      anyOfPermissions: ['viewGatewayPhones', 'viewProfitCost'],
    });
    if (!actor) return;

    const simNumber = typeof req.body?.simNumber === 'string' ? req.body.simNumber.trim().slice(0, 24) : '';
    const operatorRaw = typeof req.body?.operator === 'string' ? req.body.operator.trim() : 'Grameenphone';
    const mappedOp = operatorRaw.toUpperCase() === 'GP' ? 'Grameenphone' : operatorRaw;
    const operator: BdOperator = (BD_OPERATORS as readonly string[]).includes(mappedOp)
      ? (mappedOp as BdOperator)
      : 'Grameenphone';
    const totalSmsBought = Math.floor(Number(req.body?.totalSmsBought || 0));
    const expiryDate = typeof req.body?.expiryDate === 'string' ? req.body.expiryDate.trim() : '';

    if (!simNumber || totalSmsBought <= 0 || !/^\d{4}-\d{2}-\d{2}$/.test(expiryDate)) {
      res.status(400).json({ ok: false, errorCode: 'INVALID_SIM_STOCK', message: 'SIM নম্বর, মোট SMS এবং মেয়াদের তারিখ সঠিকভাবে দিন।' });
      return;
    }

    const cost = parseSimCostFields(req.body ?? {});
    if ('error' in cost) {
      res.status(400).json({ ok: false, errorCode: 'INVALID_COST', message: cost.error });
      return;
    }

    try {
      const { db } = await getBackendService();
      const entryId = randomDocId('sim');
      await setDoc(doc(db, 'simStock', entryId), {
        tenantId: actor.tenantId,
        simNumber,
        operator,
        totalSmsBought,
        sentSmsCount: 0,
        expiryDate,
        pricePaidBdt: cost.pricePaidBdt,
        boughtDate: cost.boughtDate || getDhakaYmd(),
        boughtFromNote: cost.boughtFromNote,
        costUpdatedAt: cost.pricePaidBdt !== null ? serverTimestamp() : null,
        createdBy: actor.uid,
        createdAt: serverTimestamp(),
      });

      await writeAdminAudit(db, {
        tenantId: actor.tenantId,
        category: 'simstock',
        action: 'sim_stock_added',
        detailBn: `${operator} (${simNumber}) SIM-এ ${totalSmsBought} SMS বান্ডেল যোগ করা হয়েছে${cost.pricePaidBdt !== null ? ` (মূল্য: ৳${cost.pricePaidBdt})` : ' (দাম দেওয়া হয়নি)'}।`,
        targetId: entryId,
        targetLabel: `${operator} ${simNumber}`,
        afterValue: `${totalSmsBought} SMS${cost.pricePaidBdt !== null ? ` · ৳${cost.pricePaidBdt}` : ''}`,
        actorRole: actor.isOwner ? 'owner' : 'staff',
        adminUid: actor.uid,
        adminName: actor.name,
        adminEmail: actor.email,
      });

      res.status(201).json({ ok: true, id: entryId, message: 'SIM স্টক সংরক্ষিত হয়েছে।' });
    } catch {
      res.status(500).json({ ok: false, errorCode: 'SIM_SAVE_FAILED', message: 'SIM স্টক সংরক্ষণ করা যায়নি।' });
    }
  });

  app.put('/api/admin/simstock/:id', async (req, res) => {
    const actor = await authGate(req, res, {
      anyOfPermissions: ['viewGatewayPhones', 'viewProfitCost'],
    });
    if (!actor) return;

    const entryId = String(req.params.id || '').trim();
    if (!/^[a-zA-Z0-9_-]{1,128}$/.test(entryId)) {
      res.status(400).json({ ok: false, errorCode: 'INVALID_ID', message: 'সঠিক ID নয়।' });
      return;
    }

    const cost = parseSimCostFields(req.body ?? {});
    if ('error' in cost) {
      res.status(400).json({ ok: false, errorCode: 'INVALID_COST', message: cost.error });
      return;
    }

    try {
      const { db } = await getBackendService();
      const ref = doc(db, 'simStock', entryId);
      const snap = await getDoc(ref);
      if (!snap.exists()) {
        res.status(404).json({ ok: false, errorCode: 'NOT_FOUND', message: 'SIM স্টক এন্ট্রি পাওয়া যায়নি।' });
        return;
      }

      const prev = snap.data();
      if (!evaluateTenantBoundary(actor.tenantId, prev.tenantId).allowed) {
        await recordCrossTenantProbeAnd404(db, res, {
          actorUid: actor.uid,
          actorEmail: actor.email,
          actorTenantId: actor.tenantId,
          targetResource: `simStock/${entryId}`,
          targetTenantId: normalizeTenantId(prev.tenantId),
        });
        return;
      }
      const nextBought =
        req.body?.totalSmsBought !== undefined
          ? Math.max(1, Math.floor(Number(req.body.totalSmsBought)))
          : Number(prev.totalSmsBought || 0);
      const nextExpiry =
        typeof req.body?.expiryDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.body.expiryDate.trim())
          ? req.body.expiryDate.trim()
          : String(prev.expiryDate || '');

      const prevPriceStr =
        typeof prev.pricePaidBdt === 'number' ? `৳${prev.pricePaidBdt}` : 'দাম দেওয়া হয়নি';
      const nextPriceStr =
        cost.pricePaidBdt !== null ? `৳${cost.pricePaidBdt}` : 'দাম দেওয়া হয়নি';

      await updateDoc(ref, {
        totalSmsBought: nextBought,
        expiryDate: nextExpiry,
        pricePaidBdt: cost.pricePaidBdt,
        boughtDate: cost.boughtDate ?? prev.boughtDate ?? null,
        boughtFromNote: cost.boughtFromNote,
        costUpdatedAt: serverTimestamp(),
      });

      await writeAdminAudit(db, {
        tenantId: actor.tenantId,
        category: 'simstock',
        action: 'sim_stock_cost_updated',
        detailBn: `${String(prev.operator || '')} (${String(prev.simNumber || '')}) বান্ডেলের খরচ/তথ্য আপডেট করা হয়েছে।`,
        targetId: entryId,
        targetLabel: `${String(prev.operator || '')} ${String(prev.simNumber || '')}`,
        beforeValue: `${Number(prev.totalSmsBought || 0)} SMS · ${prevPriceStr}`,
        afterValue: `${nextBought} SMS · ${nextPriceStr}`,
        actorRole: actor.isOwner ? 'owner' : 'staff',
        adminUid: actor.uid,
        adminName: actor.name,
        adminEmail: actor.email,
      });

      res.json({ ok: true, message: 'SIM বান্ডেলের তথ্য ও খরচ আপডেট হয়েছে।' });
    } catch {
      res.status(500).json({ ok: false, errorCode: 'SIM_UPDATE_FAILED', message: 'আপডেট করা যায়নি।' });
    }
  });

  app.delete('/api/admin/simstock/:id', async (req, res) => {
    const actor = await authGate(req, res, {
      anyOfPermissions: ['viewGatewayPhones', 'viewProfitCost'],
    });
    if (!actor) return;

    const entryId = String(req.params.id || '').trim();
    if (!/^[a-zA-Z0-9_-]{1,128}$/.test(entryId)) {
      res.status(400).json({ ok: false, errorCode: 'INVALID_ID', message: 'সঠিক ID নয়।' });
      return;
    }

    try {
      const { db } = await getBackendService();
      const ref = doc(db, 'simStock', entryId);
      const snap = await getDoc(ref);
      if (!snap.exists()) {
        res.status(404).json({ ok: false, errorCode: 'NOT_FOUND', message: 'এন্ট্রি পাওয়া যায়নি।' });
        return;
      }
      const prev = snap.data();
      if (!evaluateTenantBoundary(actor.tenantId, prev.tenantId).allowed) {
        await recordCrossTenantProbeAnd404(db, res, {
          actorUid: actor.uid,
          actorEmail: actor.email,
          actorTenantId: actor.tenantId,
          targetResource: `simStock/${entryId}`,
          targetTenantId: normalizeTenantId(prev.tenantId),
        });
        return;
      }
      await deleteDoc(ref);

      await writeAdminAudit(db, {
        tenantId: actor.tenantId,
        category: 'simstock',
        action: 'sim_stock_deleted',
        detailBn: `${String(prev.operator || '')} (${String(prev.simNumber || '')}) SIM স্টক এন্ট্রি মুছে ফেলা হয়েছে।`,
        targetId: entryId,
        beforeValue: `${Number(prev.totalSmsBought || 0)} SMS${typeof prev.pricePaidBdt === 'number' ? ` · ৳${prev.pricePaidBdt}` : ''}`,
        actorRole: actor.isOwner ? 'owner' : 'staff',
        adminUid: actor.uid,
        adminName: actor.name,
        adminEmail: actor.email,
      });

      res.json({ ok: true, message: 'SIM স্টক এন্ট্রি মুছে ফেলা হয়েছে।' });
    } catch {
      res.status(500).json({ ok: false, errorCode: 'SIM_DELETE_FAILED', message: 'মুছে ফেলা যায়নি।' });
    }
  });

  app.post('/api/admin/simstock/pending-phone/:id/confirm', async (req, res) => {
    const actor = await authGate(req, res, {
      anyOfPermissions: ['viewGatewayPhones', 'viewProfitCost'],
    });
    if (!actor) return;

    const pendingId = String(req.params.id || '').trim();
    if (!/^[a-zA-Z0-9_-]{1,128}$/.test(pendingId)) {
      res.status(400).json({ ok: false, errorCode: 'INVALID_ID', message: 'সঠিক ID নয়।' });
      return;
    }

    try {
      const { db } = await getBackendService();
      const pendRef = doc(db, 'pendingPhoneBundles', pendingId);
      const pendSnap = await getDoc(pendRef);
      if (!pendSnap.exists()) {
        res.status(404).json({ ok: false, errorCode: 'NOT_FOUND', message: 'পেন্ডিং বান্ডেল পাওয়া যায়নি।' });
        return;
      }

      const pd = pendSnap.data();
      if (!evaluateTenantBoundary(actor.tenantId, pd.tenantId).allowed) {
        await recordCrossTenantProbeAnd404(db, res, {
          actorUid: actor.uid,
          actorEmail: actor.email,
          actorTenantId: actor.tenantId,
          targetResource: `pendingPhoneBundles/${pendingId}`,
          targetTenantId: normalizeTenantId(pd.tenantId),
        });
        return;
      }
      if (pd.status !== 'pending') {
        res.status(409).json({ ok: false, errorCode: 'ALREADY_HANDLED', message: 'এই বান্ডেলটি ইতিমধ্যেই প্রক্রিয়াকরণ হয়েছে।' });
        return;
      }

      const cost = parseSimCostFields({
        pricePaidBdt: req.body?.pricePaidBdt ?? pd.pricePaidBdt,
        boughtDate: req.body?.boughtDate ?? pd.boughtDate,
        boughtFromNote: req.body?.boughtFromNote ?? pd.note,
      });
      if ('error' in cost) {
        res.status(400).json({ ok: false, errorCode: 'INVALID_COST', message: cost.error });
        return;
      }

      const totalSmsBought =
        req.body?.totalSmsBought !== undefined
          ? Math.max(1, Math.floor(Number(req.body.totalSmsBought)))
          : Math.max(1, Number(pd.totalSmsBought || 0));
      const expiryDate =
        typeof req.body?.expiryDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.body.expiryDate.trim())
          ? req.body.expiryDate.trim()
          : String(pd.expiryDate || getDhakaYmd());

      const simStockId = randomDocId('sim');
      await setDoc(doc(db, 'simStock', simStockId), {
        tenantId: actor.tenantId,
        simNumber: String(pd.simNumber || ''),
        operator: String(pd.operator || 'Grameenphone'),
        totalSmsBought,
        sentSmsCount: 0,
        expiryDate,
        pricePaidBdt: cost.pricePaidBdt,
        boughtDate: cost.boughtDate || getDhakaYmd(),
        boughtFromNote: cost.boughtFromNote || `ফোন রিপোর্ট (${String(pd.deviceName || '')})`,
        costUpdatedAt: cost.pricePaidBdt !== null ? serverTimestamp() : null,
        createdBy: actor.uid,
        createdAt: serverTimestamp(),
      });

      await updateDoc(pendRef, {
        status: 'confirmed',
        confirmedSimStockId: simStockId,
        updatedAt: serverTimestamp(),
      });

      await writeAdminAudit(db, {
        tenantId: actor.tenantId,
        category: 'simstock',
        action: 'phone_bundle_confirmed',
        detailBn: `${String(pd.deviceName || 'ফোন')} থেকে রিপোর্ট করা ${String(pd.operator || '')} (${String(pd.simNumber || '')}) বান্ডেল (${totalSmsBought} SMS) নিশ্চিত করে SIM স্টকে যোগ করা হয়েছে।`,
        targetId: simStockId,
        afterValue: `${totalSmsBought} SMS${cost.pricePaidBdt !== null ? ` · ৳${cost.pricePaidBdt}` : ''}`,
        actorRole: actor.isOwner ? 'owner' : 'staff',
        adminUid: actor.uid,
        adminName: actor.name,
        adminEmail: actor.email,
      });

      res.json({ ok: true, simStockId, message: 'ফোন থেকে পাওয়া বান্ডেলটি নিশ্চিত হয়ে SIM স্টকে যুক্ত হয়েছে।' });
    } catch {
      res.status(500).json({ ok: false, errorCode: 'CONFIRM_FAILED', message: 'নিশ্চিত করা যায়নি।' });
    }
  });

  app.post('/api/admin/simstock/pending-phone/:id/dismiss', async (req, res) => {
    const actor = await authGate(req, res, {
      anyOfPermissions: ['viewGatewayPhones', 'viewProfitCost'],
    });
    if (!actor) return;

    const pendingId = String(req.params.id || '').trim();
    if (!/^[a-zA-Z0-9_-]{1,128}$/.test(pendingId)) {
      res.status(400).json({ ok: false, errorCode: 'INVALID_ID', message: 'সঠিক ID নয়।' });
      return;
    }

    try {
      const { db } = await getBackendService();
      const pendRef = doc(db, 'pendingPhoneBundles', pendingId);
      const snap = await getDoc(pendRef);
      if (!snap.exists()) {
        res.status(404).json({ ok: false, errorCode: 'NOT_FOUND', message: 'এন্ট্রি পাওয়া যায়নি।' });
        return;
      }
      if (!evaluateTenantBoundary(actor.tenantId, snap.data().tenantId).allowed) {
        await recordCrossTenantProbeAnd404(db, res, {
          actorUid: actor.uid,
          actorEmail: actor.email,
          actorTenantId: actor.tenantId,
          targetResource: `pendingPhoneBundles/${pendingId}`,
          targetTenantId: normalizeTenantId(snap.data().tenantId),
        });
        return;
      }

      await updateDoc(pendRef, { status: 'dismissed', updatedAt: serverTimestamp() });
      await writeAdminAudit(db, {
        tenantId: actor.tenantId,
        category: 'simstock',
        action: 'phone_bundle_dismissed',
        detailBn: `ফোন থেকে রিপোর্ট করা বান্ডেল (${String(snap.data().simNumber || '')}) বাতিল করা হয়েছে।`,
        targetId: pendingId,
        actorRole: actor.isOwner ? 'owner' : 'staff',
        adminUid: actor.uid,
        adminName: actor.name,
        adminEmail: actor.email,
      });

      res.json({ ok: true, message: 'পেন্ডিং বান্ডেলটি বাতিল করা হয়েছে।' });
    } catch {
      res.status(500).json({ ok: false, errorCode: 'DISMISS_FAILED', message: 'বাতিল করা যায়নি।' });
    }
  });

  app.post('/api/admin/sim-alerts', async (req, res) => {
    const actor = await authGate(req, res, {
      anyOfPermissions: ['viewGatewayPhones', 'pairDisconnectPhone'],
    });
    if (!actor) return;

    const thresholdHigh = Math.max(0, Math.floor(Number(req.body?.thresholdHigh ?? 500)));
    const thresholdMedium = Math.max(0, Math.floor(Number(req.body?.thresholdMedium ?? 200)));
    const thresholdLow = Math.max(0, Math.floor(Number(req.body?.thresholdLow ?? 50)));
    const hardStopOnEmptyStock = Boolean(req.body?.hardStopOnEmptyStock);

    try {
      const { db } = await getBackendService();
      const prev = await getTenantSettingDoc(db, actor.tenantId, 'simAlerts');

      await setTenantSettingDoc(db, actor.tenantId, 'simAlerts', {
        thresholdHigh,
        thresholdMedium,
        thresholdLow,
        hardStopOnEmptyStock,
        updatedAt: serverTimestamp(),
      });

      await writeAdminAudit(db, {
        tenantId: actor.tenantId,
        category: 'simstock',
        action: 'sim_alert_thresholds_updated',
        detailBn: `SIM বান্ডেল সতর্কতা সীমা আপডেট করা হয়েছে (${thresholdHigh}/${thresholdMedium}/${thresholdLow}, হার্ড-স্টপ: ${hardStopOnEmptyStock ? 'চালু' : 'বন্ধ'})।`,
        beforeValue: prev
          ? `${Number(prev.thresholdHigh ?? 0)}/${Number(prev.thresholdMedium ?? 0)}/${Number(prev.thresholdLow ?? 0)}`
          : null,
        afterValue: `${thresholdHigh}/${thresholdMedium}/${thresholdLow}`,
        actorRole: actor.isOwner ? 'owner' : 'staff',
        adminUid: actor.uid,
        adminName: actor.name,
        adminEmail: actor.email,
      });

      res.json({ ok: true, message: 'সতর্কতা সেটিংস সংরক্ষিত হয়েছে।' });
    } catch {
      res.status(500).json({ ok: false, errorCode: 'SIM_ALERTS_FAILED', message: 'সেটিংস সংরক্ষণ করা যায়নি।' });
    }
  });

  // ---------------------------------------------------------------------------
  // 7. GATEWAY PHONE PAUSE / RESUME / DISCONNECT / BLOCK / ALERT DISMISS (RBAC + Audited)
  // ---------------------------------------------------------------------------
  app.post('/api/admin/gateway/:deviceUid/pause', async (req, res) => {
    const actor = await authGate(req, res, { permission: 'remotePhoneCommands' });
    if (!actor) return;

    const deviceUid = String(req.params.deviceUid || '').trim();
    const paused = Boolean(req.body?.paused);
    if (!/^[a-zA-Z0-9_-]{1,128}$/.test(deviceUid)) {
      res.status(400).json({ ok: false, errorCode: 'INVALID_ID', message: 'সঠিক ডিভাইস ID নয়।' });
      return;
    }

    try {
      const { db } = await getBackendService();
      const ref = doc(db, 'gatewayDevices', deviceUid);
      const snap = await getDoc(ref);
      if (!snap.exists()) {
        res.status(404).json({ ok: false, errorCode: 'NOT_FOUND', message: 'গেটওয়ে ফোন পাওয়া যায়নি।' });
        return;
      }

      const d = snap.data();
      if (!evaluateTenantBoundary(actor.tenantId, d.tenantId).allowed) {
        await recordCrossTenantProbeAnd404(db, res, {
          actorUid: actor.uid,
          actorEmail: actor.email,
          actorTenantId: actor.tenantId,
          targetResource: `gatewayDevices/${deviceUid}`,
          targetTenantId: normalizeTenantId(d.tenantId),
        });
        return;
      }

      const isBlocked = d.status === 'blocked' || d.blocked === true;
      if (isBlocked) {
        res.status(400).json({
          ok: false,
          errorCode: 'DEVICE_BLOCKED',
          message: 'এই ফোনটি ব্লক করা আছে। চালু করার আগে আনব্লক করুন।',
        });
        return;
      }

      const existingLog = sanitizeGatewayConnectionLog(d.connectionLog);
      const nowMs = Date.now();
      if (paused) {
        // Temporary pause: keep phone active/paired without disconnecting
        const nextStatus = d.status === 'disconnected' ? 'disconnected' : 'active';
        const nextLog = d.paused
          ? existingLog
          : appendGatewayConnectionLog(existingLog, { event: 'paused', timestampMs: nowMs });
        await updateDoc(ref, {
          status: nextStatus,
          paused: true,
          connectionLog: nextLog,
          updatedAt: serverTimestamp(),
        });
      } else {
        // Resume: also reactivate previously disconnected phone so it reconnects automatically without new QR
        const nextLog =
          !d.paused && d.status === 'active'
            ? existingLog
            : appendGatewayConnectionLog(existingLog, { event: 'resumed', timestampMs: nowMs });
        await updateDoc(ref, {
          status: 'active',
          paused: false,
          remotePaused: false,
          connectionLog: nextLog,
          updatedAt: serverTimestamp(),
        });
      }

      await writeAdminAudit(db, {
        tenantId: actor.tenantId,
        category: 'gateway',
        action: paused ? 'gateway_paused' : 'gateway_resumed',
        detailBn: `${String(d.deviceName || 'গেটওয়ে ফোন')} ${paused ? 'সাময়িকভাবে বন্ধ করা হয়েছে' : 'আবার চালু করা হয়েছে'}।`,
        targetId: deviceUid,
        targetLabel: String(d.deviceName || deviceUid),
        beforeValue: d.status === 'disconnected' ? 'বিচ্ছিন্ন' : d.paused ? 'সাময়িক বন্ধ' : 'চালু',
        afterValue: paused ? 'সাময়িক বন্ধ' : 'চালু',
        actorRole: actor.isOwner ? 'owner' : 'staff',
        adminUid: actor.uid,
        adminName: actor.name,
        adminEmail: actor.email,
      });

      res.json({
        ok: true,
        paused,
        status: paused ? (d.status === 'disconnected' ? 'disconnected' : 'active') : 'active',
        message: paused ? 'ফোন সাময়িকভাবে বন্ধ করা হয়েছে।' : 'ফোন আবার চালু করা হয়েছে',
      });
    } catch {
      res.status(500).json({ ok: false, errorCode: 'PAUSE_FAILED', message: 'ফোনের অবস্থা আপডেট করা যায়নি।' });
    }
  });

  app.post('/api/admin/gateway/:deviceUid/disconnect', async (req, res) => {
    const actor = await authGate(req, res, { permission: 'pairDisconnectPhone' });
    if (!actor) return;

    const deviceUid = String(req.params.deviceUid || '').trim();
    if (!/^[a-zA-Z0-9_-]{1,128}$/.test(deviceUid)) {
      res.status(400).json({ ok: false, errorCode: 'INVALID_ID', message: 'সঠিক ডিভাইস ID নয়।' });
      return;
    }

    try {
      const { db } = await getBackendService();
      const ref = doc(db, 'gatewayDevices', deviceUid);
      const snap = await getDoc(ref);
      if (!snap.exists()) {
        res.status(404).json({ ok: false, errorCode: 'NOT_FOUND', message: 'গেটওয়ে ফোন পাওয়া যায়নি।' });
        return;
      }

      const d = snap.data();
      if (!evaluateTenantBoundary(actor.tenantId, d.tenantId).allowed) {
        await recordCrossTenantProbeAnd404(db, res, {
          actorUid: actor.uid,
          actorEmail: actor.email,
          actorTenantId: actor.tenantId,
          targetResource: `gatewayDevices/${deviceUid}`,
          targetTenantId: normalizeTenantId(d.tenantId),
        });
        return;
      }
      const existingLog = sanitizeGatewayConnectionLog(d.connectionLog);
      const nextLog =
        d.status === 'disconnected'
          ? existingLog
          : appendGatewayConnectionLog(existingLog, {
              event: 'disconnected',
              timestampMs: Date.now(),
            });
      await updateDoc(ref, {
        status: 'disconnected',
        paused: true,
        connectionLog: nextLog,
        updatedAt: serverTimestamp(),
      });

      await writeAdminAudit(db, {
        tenantId: actor.tenantId,
        category: 'gateway',
        action: 'gateway_disconnected',
        detailBn: `${String(d.deviceName || 'গেটওয়ে ফোন')} স্থায়ীভাবে বিচ্ছিন্ন করা হয়েছে।`,
        targetId: deviceUid,
        targetLabel: String(d.deviceName || deviceUid),
        actorRole: actor.isOwner ? 'owner' : 'staff',
        adminUid: actor.uid,
        adminName: actor.name,
        adminEmail: actor.email,
      });

      res.json({
        ok: true,
        status: 'disconnected',
        message: 'ফোন স্থায়ীভাবে বিচ্ছিন্ন করা হয়েছে। পুনরায় যুক্ত করতে নতুন QR স্ক্যান করতে হবে।',
      });
    } catch {
      res.status(500).json({ ok: false, errorCode: 'DISCONNECT_FAILED', message: 'ফোন বিচ্ছিন্ন করা যায়নি।' });
    }
  });

  app.post('/api/admin/gateway/:deviceUid/block', async (req, res) => {
    const actor = await authGate(req, res, { permission: 'pairDisconnectPhone' });
    if (!actor) return;

    const deviceUid = String(req.params.deviceUid || '').trim();
    if (!/^[a-zA-Z0-9_-]{1,128}$/.test(deviceUid)) {
      res.status(400).json({ ok: false, errorCode: 'INVALID_ID', message: 'সঠিক ডিভাইস ID নয়।' });
      return;
    }
    if (typeof req.body?.blocked !== 'boolean') {
      res.status(400).json({ ok: false, errorCode: 'INVALID_PAYLOAD', message: 'সঠিক ব্লক নির্দেশনা প্রদান করুন।' });
      return;
    }
    const blocked = req.body.blocked;

    try {
      const { db } = await getBackendService();
      const ref = doc(db, 'gatewayDevices', deviceUid);
      const snap = await getDoc(ref);
      if (!snap.exists()) {
        res.status(404).json({ ok: false, errorCode: 'NOT_FOUND', message: 'গেটওয়ে ফোন পাওয়া যায়নি।' });
        return;
      }

      const d = snap.data();
      if (!evaluateTenantBoundary(actor.tenantId, d.tenantId).allowed) {
        await recordCrossTenantProbeAnd404(db, res, {
          actorUid: actor.uid,
          actorEmail: actor.email,
          actorTenantId: actor.tenantId,
          targetResource: `gatewayDevices/${deviceUid}`,
          targetTenantId: normalizeTenantId(d.tenantId),
        });
        return;
      }

      const existingLog = sanitizeGatewayConnectionLog(d.connectionLog);
      const nowMs = Date.now();
      if (blocked) {
        const nextLog = appendGatewayConnectionLog(existingLog, {
          event: 'blocked',
          timestampMs: nowMs,
        });
        await updateDoc(ref, {
          status: 'blocked',
          blocked: true,
          blockedAt: serverTimestamp(),
          paused: true,
          connectionLog: nextLog,
          updatedAt: serverTimestamp(),
        });
      } else {
        const nextLog = appendGatewayConnectionLog(existingLog, {
          event: 'unblocked',
          timestampMs: nowMs,
        });
        await updateDoc(ref, {
          status: 'disconnected',
          blocked: false,
          blockedAt: null,
          paused: false,
          connectionLog: nextLog,
          updatedAt: serverTimestamp(),
        });
      }

      await writeAdminAudit(db, {
        tenantId: actor.tenantId,
        category: 'gateway',
        action: blocked ? 'gateway_blocked' : 'gateway_unblocked',
        detailBn: blocked
          ? `${String(d.deviceName || 'গেটওয়ে ফোন')} ব্লক ও বিচ্ছিন্ন করা হয়েছে।`
          : `${String(d.deviceName || 'গেটওয়ে ফোন')} আনব্লক করা হয়েছে (পুনরায় QR দিয়ে পেয়ার করা যাবে)।`,
        targetId: deviceUid,
        targetLabel: String(d.deviceName || deviceUid),
        beforeValue: d.status === 'blocked' || d.blocked ? 'ব্লক করা' : String(d.status || 'active'),
        afterValue: blocked ? 'ব্লক করা' : 'আনব্লক (বিচ্ছিন্ন)',
        actorRole: actor.isOwner ? 'owner' : 'staff',
        adminUid: actor.uid,
        adminName: actor.name,
        adminEmail: actor.email,
      });

      res.json({
        ok: true,
        blocked,
        status: blocked ? 'blocked' : 'disconnected',
        message: blocked
          ? 'ফোন ব্লক করা হয়েছে। আনব্লক না করা পর্যন্ত এটি আর সংযোগ করতে পারবে না।'
          : 'ফোন আনব্লক করা হয়েছে। এখন নতুন QR দিয়ে পুনরায় যুক্ত করা যাবে।',
      });
    } catch {
      res.status(500).json({
        ok: false,
        errorCode: 'BLOCK_FAILED',
        message: blocked ? 'ফোন ব্লক করা যায়নি।' : 'ফোন আনব্লক করা যায়নি।',
      });
    }
  });

  app.delete('/api/admin/gateway/alerts/:alertId', async (req, res) => {
    const actor = await authGate(req, res, {
      anyOfPermissions: ['viewGatewayPhones', 'remotePhoneCommands', 'pairDisconnectPhone'],
    });
    if (!actor) return;

    const alertId = String(req.params.alertId || '').trim();
    if (!/^[a-zA-Z0-9_-]{1,128}$/.test(alertId)) {
      res.status(400).json({ ok: false, errorCode: 'INVALID_ID', message: 'সঠিক ID নয়।' });
      return;
    }

    try {
      const { db } = await getBackendService();
      const ref = doc(db, 'gatewayAlerts', alertId);
      const snap = await getDoc(ref);
      if (snap.exists() && !evaluateTenantBoundary(actor.tenantId, snap.data().tenantId).allowed) {
        await recordCrossTenantProbeAnd404(db, res, {
          actorUid: actor.uid,
          actorEmail: actor.email,
          actorTenantId: actor.tenantId,
          targetResource: `gatewayAlerts/${alertId}`,
          targetTenantId: normalizeTenantId(snap.data().tenantId),
        });
        return;
      }
      await deleteDoc(ref);
      res.json({ ok: true });
    } catch {
      res.status(500).json({ ok: false, errorCode: 'DELETE_FAILED', message: 'মুছে ফেলা যায়নি।' });
    }
  });

  app.post('/api/admin/gateway/cleanup', async (req, res) => {
    const actor = await authGate(req, res, { ownerOnly: true });
    if (!actor) return;

    try {
      const { db } = await getBackendService();
      const snap = actor.tenantId
        ? await getDocs(
            query(collection(db, 'gatewayDevices'), where('tenantId', '==', actor.tenantId), limit(250))
          )
        : await getDocs(query(collection(db, 'gatewayDevices'), limit(250)));

      const scopedDocs: DedupeGatewayDeviceCandidate[] = snap.docs
        .filter((d) => evaluateTenantBoundary(actor.tenantId, d.data().tenantId).allowed)
        .map((d) => {
          const data = d.data() as Record<string, unknown>;
          return {
            ...(data as unknown as DedupeGatewayDeviceCandidate),
            id: d.id,
            uid: typeof data.uid === 'string' && data.uid ? data.uid : d.id,
          };
        });

      const plan = planGatewayDeviceCleanup(scopedDocs, Date.now());
      if (plan.removableCount === 0) {
        res.json({
          ok: true,
          deletedCount: 0,
          keptCount: plan.keepUids.length,
          message: 'পরিষ্কার করার মতো কোনো পুরনো বা ডুপ্লিকেট ফোনের রেকর্ড নেই।',
        });
        return;
      }

      let deletedCount = 0;
      for (const removeUid of plan.removeUids) {
        await deleteDoc(doc(db, 'gatewayDevices', removeUid));
        deletedCount += 1;
      }

      await writeAdminAudit(db, {
        tenantId: actor.tenantId,
        category: 'gateway',
        action: 'gateway_cleanup',
        detailBn: `পুরনো ও ডুপ্লিকেট ${deletedCount}টি গেটওয়ে ফোনের রেকর্ড পরিষ্কার করা হয়েছে (${plan.keepUids.length}টি আসল ফোন রাখা হয়েছে)।`,
        targetId: 'gateway_cleanup',
        targetLabel: `${deletedCount}টি পুরনো রেকর্ড`,
        beforeValue: `${plan.totalRawCount}টি রেকর্ড`,
        afterValue: `${plan.keepUids.length}টি ফোন`,
        actorRole: actor.isOwner ? 'owner' : 'staff',
        adminUid: actor.uid,
        adminName: actor.name,
        adminEmail: actor.email,
      });

      res.json({
        ok: true,
        deletedCount,
        keptCount: plan.keepUids.length,
        message: `${deletedCount}টি পুরনো ও ডুপ্লিকেট ফোনের রেকর্ড পরিষ্কার করা হয়েছে।`,
      });
    } catch {
      res.status(500).json({
        ok: false,
        errorCode: 'CLEANUP_FAILED',
        message: 'পুরনো ফোনের ডেটা পরিষ্কার করা যায়নি।',
      });
    }
  });

  // ---------------------------------------------------------------------------
  // 8. SERVER-SIDE FILTERED AUDIT LOG READER + EXPORT AUDIT LOGGING
  // ---------------------------------------------------------------------------
  app.get('/api/admin/audits', async (req, res) => {
    const actor = await authGate(req, res, { permission: 'viewAudits' });
    if (!actor) return;

    try {
      const { db } = await getBackendService();
      const snap = actor.tenantId
        ? await getDocs(
            query(collection(db, 'adminAudits'), where('tenantId', '==', actor.tenantId), limit(400))
          )
        : await getDocs(query(collection(db, 'adminAudits'), limit(400)));
      const items = snap.docs
        .filter((d) => evaluateTenantBoundary(actor.tenantId, d.data().tenantId).allowed)
        .map((d) => {
          const data = d.data();
          const category = String(data.category || 'customer') as AdminAuditCategory;
          const rawEmail = String(data.adminEmail || '');
          const maskedEmail =
            typeof data.actorEmailMasked === 'string' && data.actorEmailMasked
              ? data.actorEmailMasked
              : maskEmailForAudit(rawEmail);
          return {
            id: d.id,
            tenantId: normalizeTenantId(data.tenantId),
            category,
            action: String(data.action || ''),
            detailBn: String(data.detailBn || ''),
            reason: typeof data.reason === 'string' ? data.reason : null,
            targetId: typeof data.targetId === 'string' ? data.targetId : null,
            targetLabel: typeof data.targetLabel === 'string' ? data.targetLabel : null,
            beforeValue: typeof data.beforeValue === 'string' ? data.beforeValue : null,
            afterValue: typeof data.afterValue === 'string' ? data.afterValue : null,
            actorRole: (data.actorRole === 'staff' ? 'staff' : 'owner') as 'owner' | 'staff',
            actorEmailMasked: maskedEmail,
            adminUid: String(data.adminUid || ''),
            adminName: String(data.adminName || ''),
            adminEmail: maskedEmail,
            createdAtMs: toMillisSafe(data.createdAt) ?? 0,
          };
        })
        // Staff with viewAudits NEVER see owner-only audit categories (staff, licence, edition, branding, security)
        .filter((e) => actor.isOwner || canStaffViewAuditCategory(e.category))
        .sort((a, b) => b.createdAtMs - a.createdAtMs);

      res.json({ ok: true, items });
    } catch {
      res.status(500).json({ ok: false, errorCode: 'AUDITS_LOAD_FAILED', message: 'অডিট লগ লোড করা যায়নি।' });
    }
  });

  app.post('/api/admin/audits/export-log', async (req, res) => {
    const actor = await authGate(req, res, { permission: 'exportData' });
    if (!actor) return;

    const exportType = typeof req.body?.exportType === 'string' ? req.body.exportType.trim().slice(0, 60) : 'csv';
    const detailBn =
      typeof req.body?.detailBn === 'string' && req.body.detailBn.trim()
        ? req.body.detailBn.trim().slice(0, 260)
        : `ডেটা এক্সপোর্ট (${exportType})`;

    try {
      const { db } = await getBackendService();
      await writeAdminAudit(db, {
        tenantId: actor.tenantId,
        category: 'export',
        action: `export_${exportType}`,
        detailBn,
        actorRole: actor.isOwner ? 'owner' : 'staff',
        adminUid: actor.uid,
        adminName: actor.name,
        adminEmail: actor.email,
      });
      res.json({ ok: true });
    } catch {
      res.status(500).json({ ok: false });
    }
  });
}
