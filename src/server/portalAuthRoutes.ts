import type { Express, Request, Response } from 'express';
import { collection, doc, getDoc, getDocs, limit, query, serverTimestamp, setDoc, updateDoc, where } from 'firebase/firestore';
import {
  PROJECT_OWNER_GOOGLE_EMAIL,
  SUPER_ADMIN_EMAILS,
} from '../config/appConfig';
import {
  evaluateServerAdminEligibility,
  evaluateServerMerchantEligibility,
  isSessionRevokedByTimestamp,
} from '../utils/portalRules';
import {
  createAllStaffPermissions,
  createEmptyStaffPermissions,
  maskEmailForAudit,
  sanitizeStaffPermissions,
} from '../utils/prompt09Rules';
import { isSessionIdleExpired } from '../utils/prompt11Rules';
import { normalizeTenantId } from '../utils/prompt13Rules';
import type { StaffRolePreset } from '../types/models';
import { getEditionModeAndOwner, type BackendSvcContext } from './licenceAndBrandingRoutes';
import type { ServerFirebaseConfig } from './paymentAndApiRoutes';
import { writeAdminAudit } from './prompt05Routes';
import { getLiveSecuritySettings, invalidateSessionStatusCache } from './prompt11Routes';
import {
  checkTenantCustomerRegistrationGate,
  getActorTenantAssignment,
  resolveRequestTenantContext,
} from './prompt13Routes';

export function getEffectiveSuperAdminEmails(): string[] {
  const fromEnv = (process.env.SUPER_ADMIN_EMAILS ?? '')
    .split(',')
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);
  const seeded = SUPER_ADMIN_EMAILS.map((e) => e.trim().toLowerCase()).filter(Boolean);
  return Array.from(new Set([...seeded, ...fromEnv]));
}

/**
 * Extracts `auth_time` (in ms) from a Firebase ID token ONLY AFTER Google Identity Toolkit
 * has verified the token signature.
 */
export function extractJwtAuthTimeMs(idToken: string): number | null {
  try {
    const parts = idToken.split('.');
    if (parts.length !== 3) return null;
    const payloadJson = Buffer.from(parts[1], 'base64url').toString('utf8');
    const payload = JSON.parse(payloadJson) as { auth_time?: unknown; iat?: unknown };
    if (typeof payload.auth_time === 'number' && Number.isFinite(payload.auth_time)) {
      return payload.auth_time * 1000;
    }
    if (typeof payload.iat === 'number' && Number.isFinite(payload.iat)) {
      return payload.iat * 1000;
    }
    return null;
  } catch {
    return null;
  }
}

export async function lookupFirebaseTokenUser(
  firebaseConfig: ServerFirebaseConfig,
  idToken: string
): Promise<{
  uid: string;
  email: string;
  emailVerified: boolean;
  authTimeMs: number | null;
  linkedProviders: string[];
  googleEmail: string | null;
} | null> {
  if (!idToken || idToken.length < 20 || idToken.length > 4096) return null;
  try {
    const authRes = await fetch(
      `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${encodeURIComponent(firebaseConfig.apiKey)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ idToken }),
      }
    );
    if (!authRes.ok) return null;

    const authJson = (await authRes.json()) as {
      users?: Array<{
        localId?: string;
        email?: string;
        emailVerified?: boolean;
        providerUserInfo?: Array<{ providerId?: string; email?: string }>;
      }>;
    };
    const fbUser = authJson.users?.[0];
    if (!fbUser?.localId || !fbUser.email) return null;

    const providersSet = new Set<string>();
    let googleEmail: string | null = null;
    if (Array.isArray(fbUser.providerUserInfo)) {
      for (const info of fbUser.providerUserInfo) {
        if (typeof info?.providerId === 'string' && info.providerId.trim()) {
          const pid = info.providerId.trim();
          providersSet.add(pid);
          if (pid === 'google.com' && typeof info.email === 'string' && info.email.trim()) {
            googleEmail = info.email.trim().toLowerCase();
          }
        }
      }
    }

    return {
      uid: fbUser.localId,
      email: fbUser.email.trim().toLowerCase(),
      emailVerified: Boolean(fbUser.emailVerified),
      authTimeMs: extractJwtAuthTimeMs(idToken),
      linkedProviders: Array.from(providersSet),
      googleEmail,
    };
  } catch {
    return null;
  }
}

function extractBearer(req: Request): string {
  const header = req.header('Authorization') ?? '';
  return header.startsWith('Bearer ') ? header.slice(7).trim() : '';
}

export function registerPortalAuthRoutes(params: {
  app: Express;
  firebaseConfig: ServerFirebaseConfig;
  getBackendService: () => Promise<BackendSvcContext>;
}) {
  const { app, firebaseConfig, getBackendService } = params;

  app.get('/api/auth/portal-session', async (req: Request, res: Response) => {
    const token = extractBearer(req);
    const fbUser = await lookupFirebaseTokenUser(firebaseConfig, token);
    if (!fbUser) {
      res.status(401).json({
        ok: false,
        errorCode: 'UNAUTHORIZED',
        message: 'সেশন যাচাই করা যায়নি। অনুগ্রহ করে আবার লগইন করুন।',
      });
      return;
    }

    try {
      const { db } = await getBackendService();
      const rawSessionId = (req.header('x-sendx-session') ?? '').trim();
      const validSessionId =
        rawSessionId && /^[a-zA-Z0-9_-]{8,80}$/.test(rawSessionId) ? rawSessionId : '';

      const [userSnap, staffSnap, assignment, reqTenantCtx, userSecSnap, sessionSnap, secSettings] =
        await Promise.all([
          getDoc(doc(db, 'users', fbUser.uid)),
          getDoc(doc(db, 'adminStaff', fbUser.uid)),
          getActorTenantAssignment(db, fbUser.uid),
          resolveRequestTenantContext(db, req),
          getDoc(doc(db, 'userSecurity', fbUser.uid)),
          validSessionId ? getDoc(doc(db, 'userSessions', validSessionId)) : Promise.resolve(null),
          getLiveSecuritySettings(getBackendService),
        ]);

      const userData = userSnap.exists() ? userSnap.data() : null;
      const storedRole = userData && typeof userData.role === 'string' ? userData.role : null;
      const userTenantId = normalizeTenantId(userData?.tenantId);
      const effectivePortalTid = reqTenantCtx.tenantId ?? assignment.tenantId ?? userTenantId;
      const edition = await getEditionModeAndOwner(db, effectivePortalTid);

      const isActive = userData ? userData.isActive !== false : true;
      const sessionInvalidBeforeMs =
        userData && typeof userData.sessionInvalidBeforeMs === 'number'
          ? userData.sessionInvalidBeforeMs
          : null;

      const ownerEval = evaluateServerAdminEligibility({
        email: fbUser.email,
        emailVerified: fbUser.emailVerified,
        storedRole,
        superAdminEmails: getEffectiveSuperAdminEmails(),
        verifiedProjectOwnerEmail: PROJECT_OWNER_GOOGLE_EMAIL,
        sessionInvalidBeforeMs,
        tokenAuthTimeMs: fbUser.authTimeMs,
      });

      // Evaluate Staff / Tenant Owner access (strictly separate from Platform Owner)
      let isStaff = false;
      let isTenantOwner = false;
      let adminTenantId: string | null = null;
      let adminTenantSlug: string | null = null;
      let tenantSetupCompleted = true;
      let staffId: string | null = null;
      let staffName: string | null = null;
      let staffRole: StaffRolePreset | null = null;
      let staffPermissions = createEmptyStaffPermissions();
      let staffSessionRevoked = false;
      let adminAllowed = ownerEval.allowed;
      let adminRejectedReasonBn = ownerEval.messageBn;
      let adminRejectedReasonEn = ownerEval.messageEn;

      if (ownerEval.allowed) {
        staffPermissions = createAllStaffPermissions();
        // Platform owner cannot silently enter a tenant's /t/:slug/admin without support grant
        if (reqTenantCtx.tenantId) {
          adminAllowed = false;
          adminRejectedReasonBn = 'মূল প্ল্যাটফর্ম মালিক টেন্যান্ট অ্যাডমিনে সরাসরি প্রবেশ করতে পারবেন না।';
          adminRejectedReasonEn = 'The platform owner cannot enter a tenant admin portal directly.';
        }
      } else if (assignment.isTenantOwner && assignment.tenantId) {
        const tSnap = await getDoc(doc(db, 'tenants', assignment.tenantId));
        if (!tSnap.exists() || tSnap.data().status === 'deleted') {
          adminAllowed = false;
          adminRejectedReasonBn = 'এই প্রোভাইডার অ্যাকাউন্টটি আর সক্রিয় নেই।';
          adminRejectedReasonEn = 'This provider account is no longer active.';
        } else if (isSessionRevokedByTimestamp(fbUser.authTimeMs, sessionInvalidBeforeMs)) {
          staffSessionRevoked = true;
          adminAllowed = false;
          adminRejectedReasonBn =
            'আপনার সেশন সব ডিভাইস থেকে লগআউট করা হয়েছে। অনুগ্রহ করে আবার লগইন করুন।';
          adminRejectedReasonEn =
            'Your session was signed out from all devices. Please log in again.';
        } else if (reqTenantCtx.tenantId && reqTenantCtx.tenantId !== assignment.tenantId) {
          adminAllowed = false;
          adminRejectedReasonBn = 'এই পোর্টালের জন্য আপনার অ্যাকাউন্ট অনুমোদিত নয়।';
          adminRejectedReasonEn = 'Your account is not authorized for this portal.';
        } else {
          isTenantOwner = true;
          adminTenantId = assignment.tenantId;
          adminTenantSlug = String(tSnap.data().slug || '');
          tenantSetupCompleted = Boolean(tSnap.data().setupCompleted);
          staffPermissions = createAllStaffPermissions();
          adminAllowed = true;
          adminRejectedReasonBn = null;
          adminRejectedReasonEn = null;
        }
      } else if (staffSnap.exists()) {
        const sd = staffSnap.data();
        const staffEmail = typeof sd.email === 'string' ? sd.email.trim().toLowerCase() : '';
        const staffInvalidBefore =
          typeof sd.sessionInvalidBeforeMs === 'number' ? sd.sessionInvalidBeforeMs : null;
        const staffTenantId = normalizeTenantId(sd.tenantId);

        if (
          isSessionRevokedByTimestamp(fbUser.authTimeMs, staffInvalidBefore) ||
          isSessionRevokedByTimestamp(fbUser.authTimeMs, sessionInvalidBeforeMs)
        ) {
          staffSessionRevoked = true;
          adminAllowed = false;
          adminRejectedReasonBn =
            'আপনার সেশন সব ডিভাইস থেকে লগআউট করা হয়েছে। অনুগ্রহ করে আবার লগইন করুন।';
          adminRejectedReasonEn =
            'Your session was signed out from all devices. Please log in again.';
        } else if (sd.status === 'active' && (!staffEmail || staffEmail === fbUser.email)) {
          if (reqTenantCtx.tenantId && reqTenantCtx.tenantId !== staffTenantId) {
            adminAllowed = false;
            adminRejectedReasonBn = 'এই পোর্টালের জন্য আপনার স্টাফ অ্যাকাউন্ট অনুমোদিত নয়।';
            adminRejectedReasonEn = 'Your staff account is not authorized for this portal.';
          } else {
            let tenantAlive = true;
            if (staffTenantId) {
              const tSnap = await getDoc(doc(db, 'tenants', staffTenantId));
              if (!tSnap.exists() || tSnap.data().status === 'deleted') {
                tenantAlive = false;
              } else {
                adminTenantSlug = String(tSnap.data().slug || '');
                tenantSetupCompleted = Boolean(tSnap.data().setupCompleted);
              }
            }
            if (!tenantAlive) {
              adminAllowed = false;
              adminRejectedReasonBn = 'এই প্রোভাইডার অ্যাকাউন্টটি আর সক্রিয় নেই।';
              adminRejectedReasonEn = 'This provider account is no longer active.';
            } else {
              isStaff = true;
              adminTenantId = staffTenantId;
              staffId = staffSnap.id;
              staffName = typeof sd.name === 'string' && sd.name.trim() ? sd.name.trim() : fbUser.email;
              const rawPreset = String(sd.rolePreset || 'custom');
              staffRole =
                rawPreset === 'support' || rawPreset === 'operations' || rawPreset === 'accounts'
                  ? rawPreset
                  : 'custom';
              staffPermissions = sanitizeStaffPermissions(sd.permissions);
              adminAllowed = true;
              adminRejectedReasonBn = null;
              adminRejectedReasonEn = null;

              void updateDoc(doc(db, 'adminStaff', fbUser.uid), {
                lastLoginAt: serverTimestamp(),
              }).catch(() => {});
            }
          }
        } else if (sd.status === 'disabled') {
          adminAllowed = false;
          adminRejectedReasonBn =
            'আপনার স্টাফ অ্যাকাউন্টটি নিষ্ক্রিয় করা হয়েছে। মালিকের সাথে যোগাযোগ করুন।';
          adminRejectedReasonEn =
            'Your staff account has been disabled. Please contact the owner.';
        }
      }

      // Merchant eligibility is strictly separate — staff/cross-tenant role NEVER leaks across portals
      const merchantEval = evaluateServerMerchantEligibility({
        isActive,
        editionMode: edition.mode,
        ownerUid: edition.ownerUid,
        uid: fbUser.uid,
        isSuperAdmin: ownerEval.allowed || isTenantOwner,
        sessionInvalidBeforeMs,
        tokenAuthTimeMs: fbUser.authTimeMs,
      });

      let merchantAllowed = merchantEval.allowed;
      let merchantRejectedReasonBn = merchantEval.messageBn;
      let merchantRejectedReasonEn = merchantEval.messageEn;
      if (merchantAllowed && reqTenantCtx.tenantId !== userTenantId) {
        // Customer belongs to a different tenant (or platform vs tenant mismatch)
        if (userSnap.exists()) {
          merchantAllowed = false;
          merchantRejectedReasonBn = 'এই পোর্টালে আপনার গ্রাহক অ্যাকাউন্ট পাওয়া যায়নি।';
          merchantRejectedReasonEn = 'No customer account was found for you on this portal.';
        }
      }

      // Per-session revocation, idle timeout & TOTP 2FA gate
      const totpEnabled = Boolean(userSecSnap.exists() && userSecSnap.data().totpEnabled === true);
      let perSessionRevoked = false;
      let sessionIdleExpired = false;
      let sessionTotpVerified = false;

      if (sessionSnap && sessionSnap.exists() && sessionSnap.data().uid === fbUser.uid) {
        const sd = sessionSnap.data();
        const nowMs = Date.now();
        if (typeof sd.revokedAtMs === 'number' && sd.revokedAtMs > 0) {
          perSessionRevoked = true;
        } else {
          const isAdmSession = sd.portal === 'admin' || adminAllowed;
          const idleHours = isAdmSession
            ? secSettings.adminIdleTimeoutHours
            : secSettings.merchantIdleTimeoutHours;
          const lastActiveMs = Number(sd.lastActiveAtMs || sd.createdAtMs || nowMs);
          if (isSessionIdleExpired(lastActiveMs, idleHours, nowMs)) {
            sessionIdleExpired = true;
            perSessionRevoked = true;
            void updateDoc(doc(db, 'userSessions', validSessionId), {
              revokedAtMs: nowMs,
              updatedAt: serverTimestamp(),
            }).catch(() => {});
          } else {
            sessionTotpVerified = Boolean(sd.totpVerified);
          }
        }
      }

      const totpRequired = totpEnabled && !sessionTotpVerified;

      // Guarantee zero admin fields leak when adminAllowed is false
      const safeStaffPermissions = adminAllowed ? staffPermissions : createEmptyStaffPermissions();

      res.json({
        ok: true,
        uid: fbUser.uid,
        email: fbUser.email,
        isSuperAdmin: adminAllowed && ownerEval.allowed,
        isOwner: adminAllowed && (ownerEval.allowed || isTenantOwner),
        isTenantOwner: adminAllowed && isTenantOwner,
        tenantId: adminAllowed ? (adminTenantId ?? userTenantId) : userTenantId,
        tenantSlug: adminAllowed ? (adminTenantSlug ?? reqTenantCtx.tenantSlug) : reqTenantCtx.tenantSlug,
        tenantSetupCompleted: adminAllowed ? tenantSetupCompleted : true,
        isStaff: adminAllowed && isStaff,
        staffId: adminAllowed ? staffId : null,
        staffName: adminAllowed ? staffName : null,
        staffRole: adminAllowed ? staffRole : null,
        staffPermissions: safeStaffPermissions,
        isActive,
        sessionRevoked:
          ownerEval.sessionRevoked ||
          staffSessionRevoked ||
          merchantEval.sessionRevoked ||
          perSessionRevoked,
        sessionIdleExpired,
        totpEnabled,
        totpRequired,
        adminAllowed,
        adminRejectedReasonBn,
        adminRejectedReasonEn,
        merchantAllowed,
        singleUserBlockedForMerchant: merchantEval.singleUserBlocked,
        merchantRejectedReasonBn,
        merchantRejectedReasonEn,
        editionMode: edition.mode,
      });
    } catch {
      res.status(500).json({
        ok: false,
        errorCode: 'PORTAL_SESSION_CHECK_FAILED',
        message: 'অ্যাকাউন্টের অনুমতি যাচাই করা সম্ভব হয়নি।',
      });
    }
  });

  app.post('/api/auth/logout-all', async (req: Request, res: Response) => {
    const token = extractBearer(req);
    const fbUser = await lookupFirebaseTokenUser(firebaseConfig, token);
    if (!fbUser) {
      res.status(401).json({
        ok: false,
        errorCode: 'UNAUTHORIZED',
        message: 'লগইন সেশন পাওয়া যায়নি।',
      });
      return;
    }

    try {
      const { db } = await getBackendService();
      const userRef = doc(db, 'users', fbUser.uid);
      const staffRef = doc(db, 'adminStaff', fbUser.uid);
      const [userSnap, staffSnap] = await Promise.all([getDoc(userRef), getDoc(staffRef)]);
      const userData = userSnap.exists() ? userSnap.data() : null;
      const staffData = staffSnap.exists() ? staffSnap.data() : null;

      const prevInvalidBefore = Math.max(
        userData && typeof userData.sessionInvalidBeforeMs === 'number'
          ? userData.sessionInvalidBeforeMs
          : 0,
        staffData && typeof staffData.sessionInvalidBeforeMs === 'number'
          ? staffData.sessionInvalidBeforeMs
          : 0
      );

      if (
        prevInvalidBefore > 0 &&
        fbUser.authTimeMs !== null &&
        fbUser.authTimeMs < prevInvalidBefore
      ) {
        res.status(401).json({
          ok: false,
          errorCode: 'SESSION_REVOKED',
          message: 'এই সেশনটি আগেই সব ডিভাইস থেকে লগআউট করা হয়েছে।',
        });
        return;
      }

      const invalidBeforeMs = Date.now();
      if (userSnap.exists()) {
        await updateDoc(userRef, {
          sessionInvalidBeforeMs: invalidBeforeMs,
          updatedAt: serverTimestamp(),
        });
      }
      if (staffSnap.exists()) {
        await updateDoc(staffRef, {
          sessionInvalidBeforeMs: invalidBeforeMs,
          updatedAt: serverTimestamp(),
        });
      }

      // Also mark all active userSessions as revoked
      const activeSessSnap = await getDocs(
        query(collection(db, 'userSessions'), where('uid', '==', fbUser.uid), limit(50))
      );
      for (const s of activeSessSnap.docs) {
        if (!s.data().revokedAtMs) {
          await updateDoc(s.ref, {
            revokedAtMs: invalidBeforeMs,
            updatedAt: serverTimestamp(),
          }).catch(() => {});
        }
      }
      invalidateSessionStatusCache();

      const storedRole = userData && typeof userData.role === 'string' ? userData.role : null;
      const adminEval = evaluateServerAdminEligibility({
        email: fbUser.email,
        emailVerified: fbUser.emailVerified,
        storedRole,
        superAdminEmails: getEffectiveSuperAdminEmails(),
        verifiedProjectOwnerEmail: PROJECT_OWNER_GOOGLE_EMAIL,
      });

      if (adminEval.allowed || (staffData && staffData.status === 'active')) {
        await writeAdminAudit(db, {
          category: 'auth',
          action: 'logout_all_devices',
          detailBn: `${adminEval.allowed ? 'মালিক' : 'স্টাফ'} (${maskEmailForAudit(fbUser.email)}) সব ডিভাইস থেকে লগআউট সম্পন্ন করেছেন।`,
          targetId: fbUser.uid,
          actorRole: adminEval.allowed ? 'owner' : 'staff',
          adminUid: fbUser.uid,
          adminName: String(staffData?.name || userData?.name || fbUser.email),
          adminEmail: fbUser.email,
        });
      }

      const nextWholeSecondMs = Math.ceil(invalidBeforeMs / 1000) * 1000;
      const waitMs = Math.max(0, Math.min(1050, nextWholeSecondMs - Date.now() + 20));
      if (waitMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, waitMs));
      }

      res.json({
        ok: true,
        sessionInvalidBeforeMs: invalidBeforeMs,
        message: 'সব ডিভাইস থেকে লগআউট সম্পন্ন হয়েছে।',
      });
    } catch {
      res.status(500).json({
        ok: false,
        errorCode: 'LOGOUT_ALL_FAILED',
        message: 'সব ডিভাইস থেকে লগআউট করা সম্ভব হয়নি।',
      });
    }
  });

  app.post('/api/public/registration-check', async (req: Request, res: Response) => {
    try {
      const { db } = await getBackendService();
      const ctx = await resolveRequestTenantContext(db, req);
      if (ctx.notFoundSlug) {
        res.status(404).json({ ok: false, errorCode: 'TENANT_NOT_FOUND', message: 'পোর্টাল পাওয়া যায়নি।' });
        return;
      }

      const edition = await getEditionModeAndOwner(db, ctx.tenantId);
      if (edition.mode === 'single_user') {
        res.json({
          ok: true,
          allowed: false,
          errorCode: 'SINGLE_USER_MODE',
          message: 'Single-User মোডে নতুন গ্রাহক নিবন্ধন বন্ধ আছে।',
        });
        return;
      }

      const gate = await checkTenantCustomerRegistrationGate(db, ctx.tenantId);
      res.json({
        ok: true,
        allowed: gate.allowed,
        errorCode: gate.errorCode || null,
        message: gate.messageBn || null,
      });
    } catch {
      res.status(500).json({ ok: false, errorCode: 'REG_CHECK_FAILED', message: 'নিবন্ধন যাচাই করা যায়নি।' });
    }
  });

  app.post('/api/auth/register-tenant-customer', async (req: Request, res: Response) => {
    const token = extractBearer(req);
    const fbUser = await lookupFirebaseTokenUser(firebaseConfig, token);
    if (!fbUser) {
      res.status(401).json({ ok: false, errorCode: 'UNAUTHORIZED', message: 'লগইন সেশন পাওয়া যায়নি।' });
      return;
    }

    const name =
      typeof req.body?.name === 'string' && req.body.name.trim()
        ? req.body.name.trim().slice(0, 80)
        : fbUser.email.split('@')[0] || 'গ্রাহক';

    try {
      const { db } = await getBackendService();
      const ctx = await resolveRequestTenantContext(db, req);
      if (ctx.notFoundSlug) {
        res.status(404).json({ ok: false, errorCode: 'TENANT_NOT_FOUND', message: 'পোর্টাল পাওয়া যায়নি।' });
        return;
      }

      const userRef = doc(db, 'users', fbUser.uid);
      const existingSnap = await getDoc(userRef);
      if (existingSnap.exists()) {
        const existingTid = normalizeTenantId(existingSnap.data().tenantId);
        if (existingTid !== ctx.tenantId) {
          res.status(403).json({
            ok: false,
            errorCode: 'TENANT_MISMATCH',
            message: 'এই ইমেইলটি ভিন্ন একটি পোর্টালে নিবন্ধিত আছে।',
          });
          return;
        }
        res.json({ ok: true, tenantId: existingTid, alreadyRegistered: true });
        return;
      }

      const edition = await getEditionModeAndOwner(db, ctx.tenantId);
      if (edition.mode === 'single_user') {
        res.status(403).json({
          ok: false,
          errorCode: 'SINGLE_USER_MODE',
          message: 'Single-User মোডে নতুন গ্রাহক নিবন্ধন বন্ধ আছে।',
        });
        return;
      }

      const gate = await checkTenantCustomerRegistrationGate(db, ctx.tenantId);
      if (!gate.allowed) {
        res.status(403).json({
          ok: false,
          errorCode: gate.errorCode || 'REG_BLOCKED',
          message: gate.messageBn || 'এই মুহূর্তে নতুন নিবন্ধন বন্ধ আছে।',
        });
        return;
      }

      await setDoc(userRef, {
        uid: fbUser.uid,
        tenantId: ctx.tenantId,
        name,
        email: fbUser.email,
        role: 'customer',
        smsBalance: 0,
        totalSent: 0,
        totalFailed: 0,
        totalPending: 0,
        totalCreditsGiven: 0,
        isActive: true,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });

      res.status(201).json({ ok: true, tenantId: ctx.tenantId });
    } catch {
      res.status(500).json({ ok: false, errorCode: 'REG_FAILED', message: 'অ্যাকাউন্ট তৈরি করা যায়নি।' });
    }
  });
}
