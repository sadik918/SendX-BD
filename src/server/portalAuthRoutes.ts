import type { Express, Request, Response } from 'express';
import { doc, getDoc, serverTimestamp, updateDoc } from 'firebase/firestore';
import {
  PROJECT_OWNER_GOOGLE_EMAIL,
  SUPER_ADMIN_EMAILS,
} from '../config/appConfig';
import {
  evaluateServerAdminEligibility,
  evaluateServerMerchantEligibility,
} from '../utils/portalRules';
import { getEditionModeAndOwner, type BackendSvcContext } from './licenceAndBrandingRoutes';
import type { ServerFirebaseConfig } from './paymentAndApiRoutes';
import { writeAdminAudit } from './prompt05Routes';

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
): Promise<{ uid: string; email: string; emailVerified: boolean; authTimeMs: number | null } | null> {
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
      users?: Array<{ localId?: string; email?: string; emailVerified?: boolean }>;
    };
    const fbUser = authJson.users?.[0];
    if (!fbUser?.localId || !fbUser.email) return null;

    return {
      uid: fbUser.localId,
      email: fbUser.email.trim().toLowerCase(),
      emailVerified: Boolean(fbUser.emailVerified),
      authTimeMs: extractJwtAuthTimeMs(idToken),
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
      const [userSnap, edition] = await Promise.all([
        getDoc(doc(db, 'users', fbUser.uid)),
        getEditionModeAndOwner(db),
      ]);

      const userData = userSnap.exists() ? userSnap.data() : null;
      const storedRole = userData && typeof userData.role === 'string' ? userData.role : null;
      const isActive = userData ? userData.isActive !== false : true;
      const sessionInvalidBeforeMs =
        userData && typeof userData.sessionInvalidBeforeMs === 'number'
          ? userData.sessionInvalidBeforeMs
          : null;

      const adminEval = evaluateServerAdminEligibility({
        email: fbUser.email,
        emailVerified: fbUser.emailVerified,
        storedRole,
        superAdminEmails: getEffectiveSuperAdminEmails(),
        verifiedProjectOwnerEmail: PROJECT_OWNER_GOOGLE_EMAIL,
        sessionInvalidBeforeMs,
        tokenAuthTimeMs: fbUser.authTimeMs,
      });

      const merchantEval = evaluateServerMerchantEligibility({
        isActive,
        editionMode: edition.mode,
        ownerUid: edition.ownerUid,
        uid: fbUser.uid,
        isSuperAdmin: adminEval.allowed,
        sessionInvalidBeforeMs,
        tokenAuthTimeMs: fbUser.authTimeMs,
      });

      res.json({
        ok: true,
        uid: fbUser.uid,
        email: fbUser.email,
        isSuperAdmin: adminEval.allowed,
        isActive,
        sessionRevoked: adminEval.sessionRevoked || merchantEval.sessionRevoked,
        adminAllowed: adminEval.allowed,
        adminRejectedReasonBn: adminEval.messageBn,
        merchantAllowed: merchantEval.allowed,
        singleUserBlockedForMerchant: merchantEval.singleUserBlocked,
        merchantRejectedReasonBn: merchantEval.messageBn,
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
      const userSnap = await getDoc(userRef);
      const userData = userSnap.exists() ? userSnap.data() : null;
      const prevInvalidBefore =
        userData && typeof userData.sessionInvalidBeforeMs === 'number'
          ? userData.sessionInvalidBeforeMs
          : null;

      if (
        prevInvalidBefore !== null &&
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

      const storedRole = userData && typeof userData.role === 'string' ? userData.role : null;
      const adminEval = evaluateServerAdminEligibility({
        email: fbUser.email,
        emailVerified: fbUser.emailVerified,
        storedRole,
        superAdminEmails: getEffectiveSuperAdminEmails(),
        verifiedProjectOwnerEmail: PROJECT_OWNER_GOOGLE_EMAIL,
      });

      if (adminEval.allowed) {
        await writeAdminAudit(db, {
          category: 'customer',
          action: 'logout_all_devices',
          detailBn: `সুপার অ্যাডমিন (${fbUser.email}) সব ডিভাইস থেকে লগআউট সম্পন্ন করেছেন।`,
          targetId: fbUser.uid,
          adminUid: fbUser.uid,
          adminName: String(userData?.name || fbUser.email),
          adminEmail: fbUser.email,
        });
      }

      // Wait to the next whole second so an immediate subsequent sign-in receives an auth_time >= invalidBeforeMs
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
}
