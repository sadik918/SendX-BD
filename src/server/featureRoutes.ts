import crypto from 'node:crypto';
import type { Express, Request, Response } from 'express';
import {
  collection,
  doc,
  getDoc,
  getDocs,
  limit,
  orderBy,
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
  CLAIM_WINDOW_MS,
  evaluateUnclaimedClaimEligibility,
  extractFileNameFromApkUrl,
  inferAppUpdateSourceFields,
  isValidTrxId,
  matchesBuyerContact,
  normalizeBuyerContactForMatch,
  normalizeTrxId,
  validateAppVersionPayload,
  validateEmailChangeInput,
  validateGuestCheckoutInput,
} from '../utils/checkoutRecoveryRules';
import { PURCHASE_EXPIRY_MS } from '../utils/paymentApiRules';
import { evaluateTenantBoundary, normalizeTenantId } from '../utils/prompt13Rules';
import {
  buildCheckoutDedupeSignature,
  canReuseFailedCheckoutRecord,
  hasRealPendingCheckoutSession,
} from '../utils/checkoutSessionRules';
import { buildCheckoutReturnUrls } from '../utils/environmentRules';
import {
  createPayVerifyCheckout,
  logAdminPaymentSessionDiagnostic,
  readSavedPayVerifyConfig,
  resolveCheckoutFrontendOrigin,
  type BackendServiceContext,
  type ServerFirebaseConfig,
} from './paymentAndApiRoutes';
import { lookupFirebaseTokenUser } from './portalAuthRoutes';
import { writeAdminAudit } from './prompt05Routes';
import { requireAdminActorOrSend } from './prompt09Routes';
import { getLiveSecuritySettings } from './prompt11Routes';
import { getTenantSettingDoc, resolveRequestTenantContext } from './prompt13Routes';
import { APP_ENVIRONMENT } from '../config/firebaseConfig';

// =============================================================================
// Helpers: Rate Limiting, HMAC Claim Tokens, IDs
// =============================================================================

function randomDocId(prefix: string): string {
  return `${prefix}_${crypto.randomBytes(10).toString('hex')}`;
}

function generateGuestReference(): string {
  const rand = crypto.randomBytes(4).toString('hex').toUpperCase();
  const ts = Date.now().toString(36).toUpperCase().slice(-4);
  return `SXG-${ts}-${rand}`;
}

function extractBearer(req: Request): string {
  const h = req.header('Authorization') ?? '';
  return h.startsWith('Bearer ') ? h.slice(7).trim() : '';
}

function toMillisSafe(ts: unknown): number | null {
  if (!ts) return null;
  if (typeof ts === 'number' && Number.isFinite(ts)) return ts;
  if (ts instanceof Timestamp) return ts.toMillis();
  if (typeof ts === 'object' && 'toMillis' in ts && typeof (ts as { toMillis: unknown }).toMillis === 'function') {
    return (ts as { toMillis: () => number }).toMillis();
  }
  return null;
}

function toIsoSafe(ts: unknown): string | null {
  const ms = toMillisSafe(ts);
  return ms ? new Date(ms).toISOString() : null;
}

const claimVerifyLimiter = new Map<string, number[]>();
const guestCheckoutLimiter = new Map<string, number[]>();

function checkIpWindowLimit(
  bucket: Map<string, number[]>,
  ip: string,
  maxRequests: number,
  windowMs: number
): boolean {
  const now = Date.now();
  const prev = bucket.get(ip) ?? [];
  const recent = prev.filter((t) => now - t < windowMs);
  if (recent.length >= maxRequests) {
    bucket.set(ip, recent);
    return false;
  }
  recent.push(now);
  bucket.set(ip, recent);
  return true;
}

function getClaimSigningSecret(): string {
  return (
    process.env.SENDX_CLAIM_SIGNING_SECRET ||
    process.env.SENDX_SERVER_SECRET ||
    'sendx_bd_claim_token_hmac_v1'
  );
}

function signClaimToken(purchaseId: string, contactKey: string): string {
  const expMs = Date.now() + 60 * 60 * 1000; // 60 minutes
  const payload = Buffer.from(
    JSON.stringify({ pid: purchaseId, c: contactKey, exp: expMs }),
    'utf8'
  ).toString('base64url');
  const sig = crypto
    .createHmac('sha256', getClaimSigningSecret())
    .update(payload, 'utf8')
    .digest('base64url');
  return `${payload}.${sig}`;
}

function verifyClaimToken(token: string): { purchaseId: string; contactKey: string } | null {
  if (!token || typeof token !== 'string') return null;
  const parts = token.trim().split('.');
  if (parts.length !== 2) return null;
  const [payload, sig] = parts;
  if (!payload || !sig) return null;

  const expected = crypto
    .createHmac('sha256', getClaimSigningSecret())
    .update(payload, 'utf8')
    .digest('base64url');

  const sigBuf = Buffer.from(sig, 'utf8');
  const expBuf = Buffer.from(expected, 'utf8');
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return null;
  }

  try {
    const parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as {
      pid?: string;
      c?: string;
      exp?: number;
    };
    if (!parsed.pid || typeof parsed.exp !== 'number' || Date.now() > parsed.exp) {
      return null;
    }
    return { purchaseId: parsed.pid, contactKey: String(parsed.c || '') };
  } catch {
    return null;
  }
}

function resolveRequestOrigin(req: Request): string {
  const envUrl = (process.env.APP_URL ?? '').trim().replace(/\/+$/, '');
  if (envUrl && envUrl !== 'MY_APP_URL') return envUrl;
  const proto = (req.header('x-forwarded-proto') || req.protocol || 'http').split(',')[0].trim();
  const host = req.get('host') || 'localhost:3000';
  return `${proto}://${host}`;
}

async function checkExistingCustomerAccount(
  db: Firestore,
  buyerEmail: string,
  buyerPhone: string
): Promise<boolean> {
  const emailNorm = buyerEmail.trim().toLowerCase();
  const phoneNorm = normalizeBuyerContactForMatch(buyerPhone).value;
  if (emailNorm) {
    const byEmail = await getDocs(
      query(collection(db, 'users'), where('email', '==', emailNorm), limit(1))
    );
    if (!byEmail.empty) return true;
  }
  if (phoneNorm) {
    const byPhone = await getDocs(
      query(collection(db, 'users'), where('phone', '==', phoneNorm), limit(1))
    );
    if (!byPhone.empty) return true;
  }
  return false;
}

// =============================================================================
// Route Registration
// =============================================================================

export function registerFeatureRoutes(params: {
  app: Express;
  firebaseConfig: ServerFirebaseConfig;
  getBackendService: () => Promise<BackendServiceContext>;
}) {
  const { app, firebaseConfig, getBackendService } = params;

  // ===========================================================================
  // 1. ANDROID APP UPDATE SETTINGS (Public + Gateway + Super Admin)
  // ===========================================================================

  const parseFirestoreRestFields = (fields: Record<string, Record<string, unknown>> | undefined) => {
    const str = (k: string): string => {
      const f = fields?.[k];
      return typeof f?.stringValue === 'string' ? f.stringValue : '';
    };
    const num = (k: string): number => {
      const f = fields?.[k];
      if (typeof f?.integerValue === 'string' || typeof f?.integerValue === 'number') {
        return Number(f.integerValue);
      }
      if (typeof f?.doubleValue === 'number') return f.doubleValue;
      return 0;
    };
    const bool = (k: string): boolean => Boolean(fields?.[k]?.booleanValue);
    const ts = (k: string): string | null => {
      const f = fields?.[k];
      if (typeof f?.timestampValue === 'string' && f.timestampValue) return f.timestampValue;
      if (typeof f?.stringValue === 'string' && f.stringValue) return f.stringValue;
      return null;
    };
    return {
      latestVersion: str('latestVersion'),
      latestVersionCode: num('latestVersionCode'),
      apkUrl: str('apkUrl'),
      uploadedApkUrl: str('uploadedApkUrl') || null,
      backupApkUrl: str('backupApkUrl') || null,
      apkFileName: str('apkFileName') || null,
      apkFileSize: num('apkFileSize') > 0 ? num('apkFileSize') : null,
      downloadSource: str('downloadSource') || null,
      releaseNotesBn: str('releaseNotesBn'),
      mandatory: bool('mandatory'),
      updatedAtIso: ts('updatedAt') || ts('updatedAtIso'),
      updatedByName: str('updatedByName') || null,
      updatedByEmail: str('updatedByEmail') || null,
    };
  };

  const handleGetAppVersionPublic = async (_req: Request, res: Response) => {
    try {
      let d: Record<string, unknown> | null = null;
      try {
        const { db } = await getBackendService();
        const snap = await getDoc(doc(db, 'settings', 'appVersion'));
        if (snap.exists()) {
          d = snap.data() as Record<string, unknown>;
        }
      } catch {
        // settings/appVersion allows public get — read via Firestore REST API when backend service auth is absent
        const restUrl = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(firebaseConfig.projectId)}/databases/(default)/documents/settings/appVersion`;
        const restRes = await fetch(restUrl, { method: 'GET' });
        if (restRes.status === 404) {
          d = null;
        } else if (restRes.ok) {
          const restJson = (await restRes.json()) as {
            fields?: Record<string, Record<string, unknown>>;
          };
          d = parseFirestoreRestFields(restJson.fields);
        } else {
          throw new Error(`Firestore REST ${restRes.status}`);
        }
      }

      if (!d) {
        res.json({
          ok: true,
          configured: false,
          latestVersion: '',
          latestVersionCode: 0,
          apkUrl: '',
          uploadedApkUrl: null,
          backupApkUrl: null,
          apkFileName: null,
          apkFileSize: null,
          downloadSource: 'link',
          releaseNotesBn: '',
          mandatory: false,
          updatedAtIso: null,
          updatedByName: null,
          updatedByEmail: null,
        });
        return;
      }

      const inferred = inferAppUpdateSourceFields({
        apkUrl: typeof d.apkUrl === 'string' ? d.apkUrl : '',
        uploadedApkUrl: typeof d.uploadedApkUrl === 'string' ? d.uploadedApkUrl : null,
        backupApkUrl: typeof d.backupApkUrl === 'string' ? d.backupApkUrl : null,
        downloadSource: typeof d.downloadSource === 'string' ? d.downloadSource : null,
      });
      const configured =
        typeof d.latestVersion === 'string' &&
        d.latestVersion.trim().length > 0 &&
        inferred.apkUrl.length > 0;
      res.json({
        ok: true,
        configured,
        latestVersion: String(d.latestVersion || ''),
        latestVersionCode: Number(d.latestVersionCode || 0),
        apkUrl: inferred.apkUrl,
        uploadedApkUrl: inferred.uploadedApkUrl,
        backupApkUrl: inferred.backupApkUrl,
        apkFileName:
          typeof d.apkFileName === 'string' && d.apkFileName.trim()
            ? d.apkFileName.trim()
            : inferred.uploadedApkUrl
              ? extractFileNameFromApkUrl(inferred.uploadedApkUrl)
              : null,
        apkFileSize:
          typeof d.apkFileSize === 'number' && Number.isFinite(d.apkFileSize) && d.apkFileSize > 0
            ? d.apkFileSize
            : null,
        downloadSource: inferred.downloadSource,
        releaseNotesBn: String(d.releaseNotesBn || ''),
        mandatory: Boolean(d.mandatory),
        updatedAtIso: toIsoSafe(d.updatedAt) || (typeof d.updatedAtIso === 'string' ? d.updatedAtIso : null),
        updatedByName: typeof d.updatedByName === 'string' ? d.updatedByName : null,
        updatedByEmail: typeof d.updatedByEmail === 'string' ? d.updatedByEmail : null,
      });
    } catch {
      res.status(500).json({
        ok: false,
        errorCode: 'APP_VERSION_READ_FAILED',
        message: 'অ্যাপ আপডেট তথ্য লোড করা সম্ভব হয়নি।',
      });
    }
  };

  app.get('/api/public/app-version', handleGetAppVersionPublic);
  app.get('/api/gateway/app-version', handleGetAppVersionPublic);

  app.get('/api/admin/app-version', async (req, res) => {
    const actor = await requireAdminActorOrSend(req, res, firebaseConfig, getBackendService, {
      ownerOnly: true,
      platformOwnerOnly: true,
    });
    if (!actor) return;
    await handleGetAppVersionPublic(req, res);
  });

  app.get('/api/admin/app-version/logs', async (req, res) => {
    const actor = await requireAdminActorOrSend(req, res, firebaseConfig, getBackendService, {
      ownerOnly: true,
      platformOwnerOnly: true,
    });
    if (!actor) return;
    try {
      const { db } = await getBackendService();
      const q = query(collection(db, 'appUpdateLogs'), orderBy('publishedAt', 'desc'), limit(50));
      const snap = await getDocs(q);
      const logs = snap.docs.map((docSnap) => {
        const d = docSnap.data();
        const inferred = inferAppUpdateSourceFields({
          apkUrl: typeof d.apkUrl === 'string' ? d.apkUrl : '',
          uploadedApkUrl: typeof d.uploadedApkUrl === 'string' ? d.uploadedApkUrl : null,
          backupApkUrl: typeof d.backupApkUrl === 'string' ? d.backupApkUrl : null,
          downloadSource: typeof d.downloadSource === 'string' ? d.downloadSource : null,
        });
        return {
          id: docSnap.id,
          latestVersion: String(d.latestVersion || ''),
          latestVersionCode: Number(d.latestVersionCode || 0),
          apkUrl: inferred.apkUrl,
          uploadedApkUrl: inferred.uploadedApkUrl,
          backupApkUrl: inferred.backupApkUrl,
          apkFileName: typeof d.apkFileName === 'string' ? d.apkFileName : null,
          apkFileSize:
            typeof d.apkFileSize === 'number' && Number.isFinite(d.apkFileSize) && d.apkFileSize > 0
              ? d.apkFileSize
              : null,
          downloadSource: inferred.downloadSource,
          releaseNotesBn: String(d.releaseNotesBn || ''),
          mandatory: Boolean(d.mandatory),
          publishedAtIso:
            toIsoSafe(d.publishedAt) || (typeof d.publishedAtIso === 'string' ? d.publishedAtIso : null),
          publishedByName: typeof d.publishedByName === 'string' && d.publishedByName.trim()
            ? d.publishedByName
            : 'সুপার অ্যাডমিন',
          publishedByEmail: typeof d.publishedByEmail === 'string' ? d.publishedByEmail : null,
          isRollback: Boolean(d.isRollback),
        };
      });
      res.json({ ok: true, logs });
    } catch {
      res.status(500).json({
        ok: false,
        errorCode: 'APP_VERSION_LOGS_READ_FAILED',
        message: 'আপডেট প্রকাশের ইতিহাস লোড করা যায়নি।',
      });
    }
  });

  app.post('/api/admin/app-version', async (req, res) => {
    const actor = await requireAdminActorOrSend(req, res, firebaseConfig, getBackendService, {
      ownerOnly: true,
      platformOwnerOnly: true,
    });
    if (!actor) return;

    const validation = validateAppVersionPayload({
      latestVersion: req.body?.latestVersion,
      latestVersionCode: req.body?.latestVersionCode,
      apkUrl: req.body?.apkUrl,
      manualApkUrl: req.body?.manualApkUrl,
      uploadedApkUrl: req.body?.uploadedApkUrl,
      backupApkUrl: req.body?.backupApkUrl,
      apkFileName: req.body?.apkFileName,
      apkFileSize: req.body?.apkFileSize,
      releaseNotesBn: req.body?.releaseNotesBn,
      mandatory: req.body?.mandatory,
    });

    if (!validation.valid || !validation.data) {
      res.status(400).json({
        ok: false,
        errorCode: 'INVALID_APP_VERSION',
        message: validation.errorBn || 'সঠিক অ্যাপ আপডেট তথ্য দিন।',
      });
      return;
    }

    try {
      const { db } = await getBackendService();
      const norm = validation.data;
      const nowIso = new Date().toISOString();
      const isRollback = Boolean(req.body?.isRollback);

      await setDoc(doc(db, 'settings', 'appVersion'), {
        latestVersion: norm.latestVersion,
        latestVersionCode: norm.latestVersionCode,
        apkUrl: norm.apkUrl,
        uploadedApkUrl: norm.uploadedApkUrl,
        backupApkUrl: norm.backupApkUrl,
        apkFileName: norm.apkFileName,
        apkFileSize: norm.apkFileSize,
        downloadSource: norm.downloadSource,
        releaseNotesBn: norm.releaseNotesBn,
        mandatory: norm.mandatory,
        updatedByUid: actor.uid,
        updatedByName: actor.name,
        updatedByEmail: actor.email,
        updatedAtIso: nowIso,
        updatedAt: serverTimestamp(),
      });

      const logId = randomDocId('upd');
      await setDoc(doc(db, 'appUpdateLogs', logId), {
        latestVersion: norm.latestVersion,
        latestVersionCode: norm.latestVersionCode,
        apkUrl: norm.apkUrl,
        uploadedApkUrl: norm.uploadedApkUrl,
        backupApkUrl: norm.backupApkUrl,
        apkFileName: norm.apkFileName,
        apkFileSize: norm.apkFileSize,
        downloadSource: norm.downloadSource,
        releaseNotesBn: norm.releaseNotesBn,
        mandatory: norm.mandatory,
        publishedByUid: actor.uid,
        publishedByName: actor.name || actor.email || 'সুপার অ্যাডমিন',
        publishedByEmail: actor.email || null,
        publishedAtIso: nowIso,
        publishedAt: serverTimestamp(),
        isRollback,
      });

      await writeAdminAudit(db, {
        category: 'security',
        action: isRollback ? 'android_app_version_republished' : 'android_app_version_updated',
        detailBn: `${isRollback ? 'আবার প্রকাশ' : 'Android অ্যাপ আপডেট'}: v${norm.latestVersion} (code ${norm.latestVersionCode}, বাধ্যতামূলক: ${norm.mandatory ? 'হ্যাঁ' : 'না'})`,
        targetId: 'appVersion',
        tenantId: null,
        actorRole: 'owner',
        adminUid: actor.uid,
        adminName: actor.name,
        adminEmail: actor.email,
      });

      res.json({
        ok: true,
        configured: true,
        ...norm,
        updatedAtIso: nowIso,
        updatedByName: actor.name,
        updatedByEmail: actor.email,
        logWritten: true,
        logEntry: {
          id: logId,
          ...norm,
          publishedAtIso: nowIso,
          publishedByName: actor.name || actor.email || 'সুপার অ্যাডমিন',
          publishedByEmail: actor.email || null,
          isRollback,
        },
        message: isRollback
          ? `v${norm.latestVersion} সফলভাবে আবার প্রকাশ করা হয়েছে।`
          : 'অ্যাপ আপডেট সফলভাবে প্রকাশ করা হয়েছে।',
      });
    } catch {
      res.status(500).json({
        ok: false,
        errorCode: 'APP_VERSION_SAVE_FAILED',
        message: 'অ্যাপ আপডেট তথ্য সংরক্ষণ করা যায়নি। অনুগ্রহ করে আবার চেষ্টা করুন।',
      });
    }
  });

  // ===========================================================================
  // 2. GUEST PLAN CHECKOUT (Landing -> Plan Buy -> PayVerify -> Claim/Signup)
  // ===========================================================================

  app.post('/api/public/checkout/guest', async (req, res) => {
    const clientIp = req.ip || 'unknown';
    if (!checkIpWindowLimit(guestCheckoutLimiter, clientIp, 15, 15 * 60 * 1000)) {
      res.status(429).json({
        ok: false,
        errorCode: 'RATE_LIMITED',
        message: 'অনেকবার চেষ্টা করা হয়েছে। অনুগ্রহ করে ১৫ মিনিট পর আবার চেষ্টা করুন।',
      });
      return;
    }

    const validation = validateGuestCheckoutInput({
      buyerName: req.body?.buyerName,
      buyerPhone: req.body?.buyerPhone,
      buyerEmail: req.body?.buyerEmail,
      planId: req.body?.planId,
    });

    if (!validation.valid || !validation.data) {
      res.status(400).json({
        ok: false,
        errorCode: 'INVALID_CHECKOUT_INPUT',
        message: validation.errorBn || 'সঠিক তথ্য প্রদান করুন।',
      });
      return;
    }

    const { buyerName, buyerPhone, buyerEmail, planId } = validation.data;

    try {
      const { db } = await getBackendService();
      const reqCtx = await resolveRequestTenantContext(db, req);
      const scopedTid = reqCtx.notFoundSlug ? null : reqCtx.tenantId;

      const planSnap = await getDoc(doc(db, 'plans', planId));
      if (!planSnap.exists() || !evaluateTenantBoundary(scopedTid, planSnap.data().tenantId).allowed) {
        res.status(404).json({
          ok: false,
          errorCode: 'PLAN_NOT_FOUND',
          message: 'নির্বাচিত প্ল্যানটি পাওয়া যায়নি।',
        });
        return;
      }

      const plan = planSnap.data();
      if (plan.isActive === false) {
        res.status(400).json({
          ok: false,
          errorCode: 'PLAN_INACTIVE',
          message: 'এই প্ল্যানটি বর্তমানে সক্রিয় নয়।',
        });
        return;
      }

      const smsCount = Number(plan.smsCount || 0);
      const amountBdt = Number(plan.priceBdt || 0);
      const planName = String(plan.name || planId);

      const [savedPv, pubPayment, existingAccount] = await Promise.all([
        readSavedPayVerifyConfig(db, scopedTid),
        getTenantSettingDoc(db, scopedTid, 'paymentPublic'),
        checkExistingCustomerAccount(db, buyerEmail, buyerPhone),
      ]);

      const cleanIdempotencyKey =
        typeof req.body?.idempotencyKey === 'string' ? req.body.idempotencyKey.trim().slice(0, 80) : '';
      const cleanRetryReference =
        typeof req.body?.retryReference === 'string' ? req.body.retryReference.trim().slice(0, 64) : '';
      const dedupeSignature = buildCheckoutDedupeSignature({
        scopeId: `guest:${buyerEmail.toLowerCase()}`,
        type: 'plan',
        planId: String(plan.id || planId),
      });

      const recentGuestSnap = await getDocs(
        query(collection(db, 'purchases'), where('buyerEmail', '==', buyerEmail), limit(15))
      ).catch(() => null);

      const nowMs = Date.now();
      let reusableFailedGuest: { id: string; reference: string; attemptCount: number } | null = null;
      if (recentGuestSnap && !recentGuestSnap.empty) {
        for (const d of recentGuestSnap.docs) {
          const data = d.data();
          const expMs = toMillisSafe(data.expiresAt) ?? 0;
          const docRef = typeof data.reference === 'string' ? data.reference.trim() : '';
          const docIdem = typeof data.idempotencyKey === 'string' ? data.idempotencyKey.trim() : '';
          const docSig = typeof data.dedupeSignature === 'string' ? data.dedupeSignature.trim() : '';
          const matchesIntent =
            (cleanIdempotencyKey && docIdem === cleanIdempotencyKey) ||
            (cleanRetryReference && docRef === cleanRetryReference) ||
            (docSig && docSig === dedupeSignature);

          if (
            matchesIntent &&
            hasRealPendingCheckoutSession(
              {
                status: typeof data.status === 'string' ? data.status : null,
                checkoutUrl: typeof data.checkoutUrl === 'string' ? data.checkoutUrl : null,
                expiresAtMs: expMs,
              },
              nowMs
            )
          ) {
            res.status(200).json({
              ok: true,
              reused: true,
              purchaseId: d.id,
              reference: docRef,
              planId: String(plan.id || planId),
              planName,
              smsCount,
              amountBdt,
              status: 'payment_pending',
              expiresAtMs: expMs,
              checkoutUrl: String(data.checkoutUrl),
              warningBn: null,
              payVerifyConfigured: savedPv.isCompleteForCheckout,
              paymentInstructionsBn:
                pubPayment && typeof pubPayment.instructionsBn === 'string'
                  ? pubPayment.instructionsBn
                  : null,
              existingAccount,
            });
            return;
          }

          if (
            !reusableFailedGuest &&
            docRef &&
            canReuseFailedCheckoutRecord(
              {
                status: typeof data.status === 'string' ? data.status : null,
                reference: docRef,
                idempotencyKey: docIdem || null,
                dedupeSignature: docSig || null,
                updatedAtMs: toMillisSafe(data.updatedAt) ?? toMillisSafe(data.createdAt) ?? 0,
              },
              {
                retryReference: cleanRetryReference || null,
                idempotencyKey: cleanIdempotencyKey || null,
                dedupeSignature,
                nowMs,
              }
            )
          ) {
            reusableFailedGuest = {
              id: d.id,
              reference: docRef,
              attemptCount: Number(data.attemptCount || 1),
            };
          }
        }
      }

      const purchaseId = reusableFailedGuest ? reusableFailedGuest.id : randomDocId('pur');
      const reference = reusableFailedGuest ? reusableFailedGuest.reference : generateGuestReference();
      const nextAttemptCount = reusableFailedGuest ? reusableFailedGuest.attemptCount + 1 : 1;
      const expiresAtMs = Date.now() + PURCHASE_EXPIRY_MS;
      const backendOrigin = resolveRequestOrigin(req);
      const slugHdr = String(req.header('x-sendx-tenant-slug') || '').trim().toLowerCase();
      const secCfg = await getLiveSecuritySettings(getBackendService, scopedTid).catch(() => null);
      const frontendOrigin = resolveCheckoutFrontendOrigin(
        req,
        secCfg?.canonicalUrl || null,
        savedPv.baseUrl
      );
      const returnUrls = buildCheckoutReturnUrls({
        frontendOrigin,
        reference,
        tenantSlug: slugHdr || null,
      });
      const webhookUrl = `${backendOrigin}/api/payments/payverify/webhook${
        scopedTid ? `?tenant=${encodeURIComponent(scopedTid)}` : ''
      }`;

      const pvResult = await createPayVerifyCheckout({
        baseUrl: savedPv.baseUrl,
        storeId: savedPv.storeId,
        storeKey: savedPv.storeKey,
        reference,
        amountBdt,
        customerName: buyerName,
        customerEmail: buyerEmail,
        customerPhone: buyerPhone,
        returnUrl: returnUrls.returnUrl,
        successUrl: returnUrls.successUrl,
        failUrl: returnUrls.failUrl,
        cancelUrl: returnUrls.cancelUrl,
        webhookUrl,
        description: `${planName} (${smsCount} SMS)`,
      });

      void logAdminPaymentSessionDiagnostic(db, {
        tenantId: scopedTid,
        reference,
        purchaseType: 'guest_plan',
        source: 'guest_checkout',
        frontendOrigin,
        returnUrl: returnUrls.returnUrl,
        successUrl: returnUrls.successUrl,
        failUrl: returnUrls.failUrl,
        cancelUrl: returnUrls.cancelUrl,
        canonicalUrlUsed: secCfg?.canonicalUrl || null,
        payVerifyBaseUrl: savedPv.baseUrl,
        payverifySessionOk: Boolean(pvResult.checkoutUrl),
        payverifyHttpStatus: pvResult.httpStatus,
        errorCode: pvResult.errorCode,
      });

      const baseGuestDoc: Record<string, unknown> = {
        tenantId: scopedTid,
        environment: APP_ENVIRONMENT,
        reference,
        userId: null,
        userName: buyerName,
        userEmail: buyerEmail,
        buyerName,
        buyerPhone,
        buyerEmail,
        type: 'plan',
        planId: String(plan.id || planId),
        planName,
        smsCount,
        amountBdt,
        source: 'guest_checkout',
        websiteId: null,
        websiteName: null,
        returnUrlSent: returnUrls.returnUrl,
        successUrlSent: returnUrls.successUrl,
        failUrlSent: returnUrls.failUrl,
        cancelUrlSent: returnUrls.cancelUrl,
        transactionId: null,
        submittedTrxId: null,
        webhookVerified: false,
        paidAmountBdt: null,
        paidAt: null,
        claimExpiresAtMs: null,
        claimedByUserId: null,
        claimedAt: null,
        claimMethod: null,
        claimNote: null,
        refundReason: null,
        refundedBy: null,
        refundedByName: null,
        refundedAt: null,
        manualMarkReason: null,
        manualMarkedBy: null,
        manualMarkedByName: null,
        idempotencyKey: cleanIdempotencyKey || null,
        dedupeSignature,
        attemptCount: nextAttemptCount,
        updatedAt: serverTimestamp(),
      };
      if (!reusableFailedGuest) {
        baseGuestDoc.createdAt = serverTimestamp();
      }

      if (!pvResult.checkoutUrl) {
        const failureCode = pvResult.errorCode || 'PAYVERIFY_CHECKOUT_FAILED';
        const failureReasonBn =
          pvResult.errorBn ||
          pvResult.warningBn ||
          'PayVerify পেমেন্ট সেশন তৈরি করা যায়নি। একটু পর আবার চেষ্টা করুন।';

        await setDoc(
          doc(db, 'purchases', purchaseId),
          {
            ...baseGuestDoc,
            status: 'failed',
            checkoutUrl: null,
            expiresAt: null,
            failureCode,
            failureReasonBn,
            failureHttpStatus: pvResult.httpStatus,
          },
          { merge: true }
        );

        res.status(pvResult.isConfigError ? 422 : 502).json({
          ok: false,
          errorCode: failureCode,
          message: failureReasonBn,
          purchaseId,
          reference,
          canRetry: true,
        });
        return;
      }

      await setDoc(
        doc(db, 'purchases', purchaseId),
        {
          ...baseGuestDoc,
          status: 'payment_pending',
          checkoutUrl: pvResult.checkoutUrl,
          expiresAt: Timestamp.fromMillis(expiresAtMs),
          failureCode: null,
          failureReasonBn: null,
          failureHttpStatus: null,
        },
        { merge: true }
      );

      res.status(201).json({
        ok: true,
        purchaseId,
        reference,
        planId: String(plan.id || planId),
        planName,
        smsCount,
        amountBdt,
        status: 'payment_pending',
        expiresAtMs,
        checkoutUrl: pvResult.checkoutUrl,
        warningBn: null,
        payVerifyConfigured: savedPv.isCompleteForCheckout,
        paymentInstructionsBn:
          pubPayment && typeof pubPayment.instructionsBn === 'string'
            ? pubPayment.instructionsBn
            : null,
        existingAccount,
      });
    } catch {
      res.status(500).json({
        ok: false,
        errorCode: 'GUEST_CHECKOUT_FAILED',
        message: 'চেকআউট তৈরি করা যায়নি। অনুগ্রহ করে একটু পর আবার চেষ্টা করুন।',
      });
    }
  });

  // Record buyer's submitted TrxID on a pending guest order (NEVER marks paid!)
  app.post('/api/public/checkout/submit-trx', async (req, res) => {
    const clientIp = req.ip || 'unknown';
    if (!checkIpWindowLimit(guestCheckoutLimiter, clientIp, 15, 15 * 60 * 1000)) {
      res.status(429).json({
        ok: false,
        errorCode: 'RATE_LIMITED',
        message: 'অনেকবার চেষ্টা করা হয়েছে। একটু পর আবার চেষ্টা করুন।',
      });
      return;
    }

    const reference = typeof req.body?.reference === 'string' ? req.body.reference.trim() : '';
    const contact = typeof req.body?.contact === 'string' ? req.body.contact.trim() : '';
    const rawTrxId = typeof req.body?.trxId === 'string' ? req.body.trxId.trim() : '';

    if (!reference || !contact || !isValidTrxId(rawTrxId)) {
      res.status(400).json({
        ok: false,
        errorCode: 'INVALID_TRX_SUBMIT',
        message: 'সঠিক অর্ডার রেফারেন্স, মোবাইল/ইমেইল এবং TrxID দিন (কমপক্ষে ৬ অক্ষর)।',
      });
      return;
    }

    const normalizedTrx = normalizeTrxId(rawTrxId);

    try {
      const { db } = await getBackendService();
      const snap = await getDocs(
        query(collection(db, 'purchases'), where('reference', '==', reference), limit(1))
      );
      if (snap.empty) {
        res.status(404).json({
          ok: false,
          errorCode: 'ORDER_NOT_FOUND',
          message: 'এই রেফারেন্সের অর্ডার পাওয়া যায়নি।',
        });
        return;
      }

      const pDoc = snap.docs[0];
      const p = pDoc.data();
      if (
        !matchesBuyerContact({
          inputContact: contact,
          buyerEmail: p.buyerEmail || p.userEmail,
          buyerPhone: p.buyerPhone,
        })
      ) {
        res.status(404).json({
          ok: false,
          errorCode: 'ORDER_NOT_FOUND',
          message: 'অর্ডার তথ্য মেলেনি। সঠিক মোবাইল বা ইমেইল দিন।',
        });
        return;
      }

      if (p.status === 'paid_unclaimed' && p.webhookVerified === true) {
        const existingAccount = await checkExistingCustomerAccount(
          db,
          String(p.buyerEmail || p.userEmail || ''),
          String(p.buyerPhone || '')
        );
        const claimToken = signClaimToken(pDoc.id, normalizeBuyerContactForMatch(contact).value);
        res.json({
          ok: true,
          status: 'paid_unclaimed',
          verified: true,
          claimToken,
          existingAccount,
          message: 'পেমেন্ট যাচাই সম্পন্ন হয়েছে! এখন অ্যাকাউন্ট তৈরি বা লগইন করে প্ল্যান সক্রিয় করুন।',
        });
        return;
      }

      if (p.status === 'paid') {
        res.json({
          ok: true,
          status: 'paid',
          verified: true,
          message: 'এই পেমেন্টটি ইতিমধ্যে সক্রিয় হয়ে গেছে। লগইন করে ড্যাশবোর্ড দেখুন।',
        });
        return;
      }

      // Security invariant: NEVER activate on TrxID submit alone! Store as submittedTrxId only.
      await updateDoc(pDoc.ref, {
        submittedTrxId: normalizedTrx,
        updatedAt: serverTimestamp(),
      });

      res.json({
        ok: true,
        status: 'payment_pending',
        verified: false,
        submittedTrxId: normalizedTrx,
        message:
          'আপনার TrxID সংরক্ষণ করা হয়েছে — যাচাই চলছে। পেমেন্ট নিশ্চিত হলেই প্ল্যান সক্রিয় করার ধাপ চালু হবে।',
      });
    } catch {
      res.status(500).json({
        ok: false,
        errorCode: 'TRX_SUBMIT_FAILED',
        message: 'TrxID জমা দিতে সমস্যা হয়েছে। আবার চেষ্টা করুন।',
      });
    }
  });

  // Poll guest checkout status (requires matching ref + contact to prevent enumeration)
  app.get('/api/public/checkout/status', async (req, res) => {
    const reference = typeof req.query.ref === 'string' ? req.query.ref.trim() : '';
    const contact = typeof req.query.contact === 'string' ? req.query.contact.trim() : '';
    if (!reference || !contact) {
      res.status(400).json({
        ok: false,
        errorCode: 'MISSING_PARAMS',
        message: 'রেফারেন্স এবং যোগাযোগের তথ্য দিন।',
      });
      return;
    }

    try {
      const { db } = await getBackendService();
      const snap = await getDocs(
        query(collection(db, 'purchases'), where('reference', '==', reference), limit(1))
      );
      if (snap.empty) {
        res.status(404).json({ ok: false, errorCode: 'NOT_FOUND', message: 'অর্ডার পাওয়া যায়নি।' });
        return;
      }

      const pDoc = snap.docs[0];
      const p = pDoc.data();
      if (
        !matchesBuyerContact({
          inputContact: contact,
          buyerEmail: p.buyerEmail || p.userEmail,
          buyerPhone: p.buyerPhone,
        })
      ) {
        res.status(404).json({ ok: false, errorCode: 'NOT_FOUND', message: 'অর্ডার পাওয়া যায়নি।' });
        return;
      }

      const verified = p.status === 'paid_unclaimed' && p.webhookVerified === true;
      let claimToken: string | null = null;
      let existingAccount = false;

      if (verified) {
        existingAccount = await checkExistingCustomerAccount(
          db,
          String(p.buyerEmail || p.userEmail || ''),
          String(p.buyerPhone || '')
        );
        claimToken = signClaimToken(pDoc.id, normalizeBuyerContactForMatch(contact).value);
      }

      res.json({
        ok: true,
        reference: String(p.reference || reference),
        status: String(p.status || 'payment_pending'),
        verified,
        planId: p.planId ?? null,
        planName: p.planName ?? null,
        smsCount: Number(p.smsCount || 0),
        amountBdt: Number(p.amountBdt || 0),
        transactionId: p.transactionId ?? null,
        submittedTrxId: p.submittedTrxId ?? null,
        buyerName: p.buyerName ?? p.userName ?? '',
        buyerEmail: p.buyerEmail ?? p.userEmail ?? '',
        buyerPhone: p.buyerPhone ?? '',
        claimToken,
        existingAccount,
      });
    } catch {
      res.status(500).json({
        ok: false,
        errorCode: 'STATUS_CHECK_FAILED',
        message: 'অর্ডার স্ট্যাটাস যাচাই করা যায়নি।',
      });
    }
  });

  // ===========================================================================
  // 2b. PROMPT 21 WORKER-ALIGNED PUBLIC PLAN CHECKOUT (/api/public/plan-checkout*)
  // ===========================================================================

  app.post('/api/public/plan-checkout', async (req, res) => {
    const clientIp = req.ip || 'unknown';
    if (!checkIpWindowLimit(guestCheckoutLimiter, clientIp, 15, 15 * 60 * 1000)) {
      res.status(429).json({
        ok: false,
        errorCode: 'RATE_LIMITED',
        message: 'অনেকবার চেষ্টা করা হয়েছে। অনুগ্রহ করে ১৫ মিনিট পর আবার চেষ্টা করুন।',
      });
      return;
    }

    const validation = validateGuestCheckoutInput({
      buyerName: req.body?.buyerName,
      buyerPhone: req.body?.buyerPhone,
      buyerEmail: req.body?.buyerEmail,
      planId: req.body?.planId,
    });

    if (!validation.valid || !validation.data) {
      res.status(400).json({
        ok: false,
        errorCode: 'INVALID_BUYER',
        message: 'নাম, সঠিক মোবাইল নম্বর ও ইমেইল দিন।',
      });
      return;
    }

    const { buyerName, buyerPhone, buyerEmail, planId } = validation.data;

    try {
      const { db } = await getBackendService();
      const reqCtx = await resolveRequestTenantContext(db, req);
      const scopedTid = reqCtx.notFoundSlug ? null : reqCtx.tenantId;

      const planSnap = await getDoc(doc(db, 'plans', planId));
      if (!planSnap.exists() || !evaluateTenantBoundary(scopedTid, planSnap.data().tenantId).allowed) {
        res.status(404).json({
          ok: false,
          errorCode: 'PLAN_NOT_FOUND',
          message: 'প্ল্যান পাওয়া যায়নি।',
        });
        return;
      }

      const plan = planSnap.data();
      if (plan.isActive === false) {
        res.status(400).json({
          ok: false,
          errorCode: 'PLAN_INACTIVE',
          message: 'এই প্ল্যানটি বর্তমানে সক্রিয় নয়।',
        });
        return;
      }

      const smsCount = Number(plan.smsCount || 0);
      const amountBdt = Number(plan.priceBdt || 0);
      const planName = String(plan.name || planId);

      const [savedPv, existingAccount] = await Promise.all([
        readSavedPayVerifyConfig(db, scopedTid),
        checkExistingCustomerAccount(db, buyerEmail, buyerPhone),
      ]);

      const cleanIdempotencyKey =
        typeof req.body?.idempotencyKey === 'string' ? req.body.idempotencyKey.trim().slice(0, 80) : '';
      const cleanRetryReference =
        typeof req.body?.retryReference === 'string' ? req.body.retryReference.trim().slice(0, 64) : '';
      const dedupeSignature = buildCheckoutDedupeSignature({
        scopeId: `guest:${buyerEmail.toLowerCase()}`,
        type: 'plan',
        planId: String(plan.id || planId),
      });

      const recentPlanGuestSnap = await getDocs(
        query(collection(db, 'purchases'), where('buyerEmail', '==', buyerEmail), limit(15))
      ).catch(() => null);

      const nowMs = Date.now();
      let reusableFailedDoc: { id: string; reference: string; attemptCount: number } | null = null;
      if (recentPlanGuestSnap && !recentPlanGuestSnap.empty) {
        for (const d of recentPlanGuestSnap.docs) {
          const data = d.data();
          const expMs = toMillisSafe(data.expiresAt) ?? 0;
          const docRef = typeof data.reference === 'string' ? data.reference.trim() : '';
          const docIdem = typeof data.idempotencyKey === 'string' ? data.idempotencyKey.trim() : '';
          const docSig = typeof data.dedupeSignature === 'string' ? data.dedupeSignature.trim() : '';
          const matchesIntent =
            (cleanIdempotencyKey && docIdem === cleanIdempotencyKey) ||
            (cleanRetryReference && docRef === cleanRetryReference) ||
            (docSig && docSig === dedupeSignature);

          if (
            matchesIntent &&
            hasRealPendingCheckoutSession(
              {
                status: typeof data.status === 'string' ? data.status : null,
                checkoutUrl: typeof data.checkoutUrl === 'string' ? data.checkoutUrl : null,
                expiresAtMs: expMs,
              },
              nowMs
            )
          ) {
            const claimToken = signClaimToken(d.id, buyerEmail.toLowerCase());
            res.status(200).json({
              ok: true,
              reused: true,
              reference: docRef,
              checkoutUrl: String(data.checkoutUrl),
              claimToken,
              amountBdt,
              smsCount,
              planName,
              planId: String(plan.id || planId),
              existingAccount,
            });
            return;
          }

          if (
            !reusableFailedDoc &&
            docRef &&
            canReuseFailedCheckoutRecord(
              {
                status: typeof data.status === 'string' ? data.status : null,
                reference: docRef,
                idempotencyKey: docIdem || null,
                dedupeSignature: docSig || null,
                updatedAtMs: toMillisSafe(data.updatedAt) ?? toMillisSafe(data.createdAt) ?? 0,
              },
              {
                retryReference: cleanRetryReference || null,
                idempotencyKey: cleanIdempotencyKey || null,
                dedupeSignature,
                nowMs,
              }
            )
          ) {
            reusableFailedDoc = {
              id: d.id,
              reference: docRef,
              attemptCount: Number(data.attemptCount || 1),
            };
          }
        }
      }

      const purchaseId = reusableFailedDoc ? reusableFailedDoc.id : randomDocId('pur');
      const reference = reusableFailedDoc ? reusableFailedDoc.reference : generateGuestReference();
      const nextAttemptCount = reusableFailedDoc ? reusableFailedDoc.attemptCount + 1 : 1;
      const expiresAtMs = Date.now() + PURCHASE_EXPIRY_MS;
      const backendOrigin = resolveRequestOrigin(req);
      const slugHdr = String(req.header('x-sendx-tenant-slug') || '').trim().toLowerCase();
      const secCfg = await getLiveSecuritySettings(getBackendService, scopedTid).catch(() => null);
      const frontendOrigin = resolveCheckoutFrontendOrigin(
        req,
        secCfg?.canonicalUrl || null,
        savedPv.baseUrl
      );
      const returnUrls = buildCheckoutReturnUrls({
        frontendOrigin,
        reference,
        tenantSlug: slugHdr || null,
      });
      const webhookUrl = `${backendOrigin}/api/payments/payverify/webhook${
        scopedTid ? `?tenant=${encodeURIComponent(scopedTid)}` : ''
      }`;

      const pvResult = await createPayVerifyCheckout({
        baseUrl: savedPv.baseUrl,
        storeId: savedPv.storeId,
        storeKey: savedPv.storeKey,
        reference,
        amountBdt,
        customerName: buyerName,
        customerEmail: buyerEmail,
        customerPhone: buyerPhone,
        returnUrl: returnUrls.returnUrl,
        successUrl: returnUrls.successUrl,
        failUrl: returnUrls.failUrl,
        cancelUrl: returnUrls.cancelUrl,
        webhookUrl,
        description: `${planName} (${smsCount} SMS)`,
      });

      void logAdminPaymentSessionDiagnostic(db, {
        tenantId: scopedTid,
        reference,
        purchaseType: 'guest_plan',
        source: 'guest_checkout',
        frontendOrigin,
        returnUrl: returnUrls.returnUrl,
        successUrl: returnUrls.successUrl,
        failUrl: returnUrls.failUrl,
        cancelUrl: returnUrls.cancelUrl,
        canonicalUrlUsed: secCfg?.canonicalUrl || null,
        payVerifyBaseUrl: savedPv.baseUrl,
        payverifySessionOk: Boolean(pvResult.checkoutUrl),
        payverifyHttpStatus: pvResult.httpStatus,
        errorCode: pvResult.errorCode,
      });

      const basePlanGuestDoc: Record<string, unknown> = {
        tenantId: scopedTid,
        environment: APP_ENVIRONMENT,
        reference,
        userId: null,
        userName: buyerName,
        userEmail: buyerEmail,
        buyerName,
        buyerPhone,
        buyerEmail,
        type: 'plan',
        planId: String(plan.id || planId),
        planName,
        smsCount,
        amountBdt,
        source: 'guest_checkout',
        websiteId: null,
        websiteName: null,
        returnUrlSent: returnUrls.returnUrl,
        successUrlSent: returnUrls.successUrl,
        failUrlSent: returnUrls.failUrl,
        cancelUrlSent: returnUrls.cancelUrl,
        transactionId: null,
        submittedTrxId: null,
        webhookVerified: false,
        paidAmountBdt: null,
        paidAt: null,
        claimExpiresAtMs: null,
        claimedByUserId: null,
        claimedAt: null,
        claimMethod: null,
        claimNote: null,
        refundReason: null,
        refundedBy: null,
        refundedByName: null,
        refundedAt: null,
        manualMarkReason: null,
        manualMarkedBy: null,
        manualMarkedByName: null,
        idempotencyKey: cleanIdempotencyKey || null,
        dedupeSignature,
        attemptCount: nextAttemptCount,
        updatedAt: serverTimestamp(),
      };
      if (!reusableFailedDoc) {
        basePlanGuestDoc.createdAt = serverTimestamp();
      }

      if (!pvResult.checkoutUrl) {
        const failureCode = pvResult.errorCode || 'PAYVERIFY_CHECKOUT_FAILED';
        const failureReasonBn =
          pvResult.errorBn ||
          pvResult.warningBn ||
          'PayVerify পেমেন্ট লিংক তৈরি করা যায়নি। একটু পর আবার চেষ্টা করুন।';

        await setDoc(
          doc(db, 'purchases', purchaseId),
          {
            ...basePlanGuestDoc,
            status: 'failed',
            checkoutUrl: null,
            expiresAt: null,
            failureCode,
            failureReasonBn,
            failureHttpStatus: pvResult.httpStatus,
          },
          { merge: true }
        );

        res.status(pvResult.isConfigError ? 422 : 502).json({
          ok: false,
          errorCode: failureCode,
          message: failureReasonBn,
          purchaseId,
          reference,
          canRetry: true,
        });
        return;
      }

      const claimToken = signClaimToken(purchaseId, buyerEmail.toLowerCase());

      await setDoc(
        doc(db, 'purchases', purchaseId),
        {
          ...basePlanGuestDoc,
          status: 'payment_pending',
          checkoutUrl: pvResult.checkoutUrl,
          expiresAt: Timestamp.fromMillis(expiresAtMs),
          failureCode: null,
          failureReasonBn: null,
          failureHttpStatus: null,
        },
        { merge: true }
      );

      res.status(201).json({
        ok: true,
        reference,
        checkoutUrl: pvResult.checkoutUrl,
        claimToken,
        amountBdt,
        smsCount,
        planName,
        planId: String(plan.id || planId),
        existingAccount,
      });
    } catch {
      res.status(500).json({
        ok: false,
        errorCode: 'PLAN_CHECKOUT_FAILED',
        message: 'পেমেন্ট শুরু করা যায়নি। অনুগ্রহ করে একটু পর আবার চেষ্টা করুন।',
      });
    }
  });

  app.get('/api/public/plan-checkout/status', async (req, res) => {
    const reference =
      typeof req.query.reference === 'string'
        ? req.query.reference.trim()
        : typeof req.query.ref === 'string'
          ? req.query.ref.trim()
          : '';
    const trxId = typeof req.query.trxId === 'string' ? normalizeTrxId(req.query.trxId) : '';
    const contact = typeof req.query.contact === 'string' ? req.query.contact.trim() : '';

    if (!reference && !trxId) {
      res.status(404).json({
        ok: false,
        errorCode: 'PURCHASE_NOT_FOUND',
        message: 'অর্ডার পাওয়া যায়নি।',
      });
      return;
    }

    try {
      const { db } = await getBackendService();
      let snap = reference
        ? await getDocs(query(collection(db, 'purchases'), where('reference', '==', reference), limit(1)))
        : null;

      if ((!snap || snap.empty) && trxId) {
        snap = await getDocs(
          query(collection(db, 'purchases'), where('transactionId', '==', trxId), limit(3))
        );
      }

      if (!snap || snap.empty) {
        res.status(404).json({
          ok: false,
          errorCode: 'PURCHASE_NOT_FOUND',
          message: 'অর্ডার পাওয়া যায়নি।',
        });
        return;
      }

      const matchedDoc = contact
        ? snap.docs.find((d) => {
            const data = d.data();
            return matchesBuyerContact({
              inputContact: contact,
              buyerEmail: data.buyerEmail || data.userEmail,
              buyerPhone: data.buyerPhone,
            });
          })
        : snap.docs[0];

      if (!matchedDoc) {
        res.status(404).json({
          ok: false,
          errorCode: 'PURCHASE_NOT_FOUND',
          message: 'অর্ডার পাওয়া যায়নি।',
        });
        return;
      }

      const p = matchedDoc.data();
      let status = String(p.status || 'payment_pending');
      const expMs = toMillisSafe(p.expiresAt);
      if (status === 'payment_pending' && expMs && Date.now() > expMs) {
        status = 'expired';
      }

      const verifiedUnclaimed = status === 'paid_unclaimed' && p.webhookVerified === true;
      const buyerEmail = String(p.buyerEmail || p.userEmail || '');
      const buyerPhone = String(p.buyerPhone || '');
      const existingAccount = verifiedUnclaimed
        ? await checkExistingCustomerAccount(db, buyerEmail, buyerPhone)
        : false;
      const claimToken = verifiedUnclaimed
        ? signClaimToken(matchedDoc.id, (buyerEmail || buyerPhone).toLowerCase())
        : null;

      res.json({
        ok: true,
        reference: String(p.reference || reference),
        status,
        type: typeof p.type === 'string' ? p.type : 'plan',
        planId: p.planId ?? null,
        planName: p.planName ?? null,
        packageId: p.packageId ?? null,
        packageName: p.packageName ?? null,
        source: typeof p.source === 'string' ? p.source : null,
        smsCount: Number(p.smsCount || 0),
        amountBdt: Number(p.amountBdt || 0),
        buyerName: String(p.buyerName || p.userName || ''),
        buyerEmail,
        buyerPhone,
        transactionId: p.transactionId ?? null,
        claimToken,
        existingAccount,
        paidAtIso: toIsoSafe(p.paidAt),
      });
    } catch {
      res.status(500).json({
        ok: false,
        errorCode: 'STATUS_CHECK_FAILED',
        message: 'অর্ডার স্ট্যাটাস যাচাই করা যায়নি।',
      });
    }
  });

  app.post('/api/public/plan-checkout/claim', async (req, res) => {
    const token = extractBearer(req);
    const fbUser = await lookupFirebaseTokenUser(firebaseConfig, token);
    if (!fbUser) {
      res.status(401).json({
        ok: false,
        errorCode: 'UNAUTHORIZED',
        message: 'আগে অ্যাকাউন্টে লগইন করুন।',
      });
      return;
    }

    const reference = typeof req.body?.reference === 'string' ? req.body.reference.trim() : '';
    const claimToken = typeof req.body?.claimToken === 'string' ? req.body.claimToken.trim() : '';
    const verifiedToken = claimToken ? verifyClaimToken(claimToken) : null;

    if (!reference && !verifiedToken) {
      res.status(400).json({
        ok: false,
        errorCode: 'INVALID_CLAIM_REQUEST',
        message: 'সঠিক অর্ডার রেফারেন্স বা টোকেন দিন।',
      });
      return;
    }

    try {
      const { db, uid: svcUid } = await getBackendService();
      let purchaseDocId = verifiedToken?.purchaseId ?? null;
      if (!purchaseDocId && reference) {
        const refSnap = await getDocs(
          query(collection(db, 'purchases'), where('reference', '==', reference), limit(1))
        );
        if (!refSnap.empty) purchaseDocId = refSnap.docs[0].id;
      }

      if (!purchaseDocId) {
        res.status(404).json({
          ok: false,
          errorCode: 'PURCHASE_NOT_FOUND',
          message: 'পেমেন্ট রেকর্ড পাওয়া যায়নি।',
        });
        return;
      }

      const purchaseRef = doc(db, 'purchases', purchaseDocId);
      const userRef = doc(db, 'users', fbUser.uid);
      const ledgerRef = doc(db, 'wallets', fbUser.uid, 'ledger', randomDocId('clm'));

      const txResult = await runTransaction(db, async (tx) => {
        const [pSnap, uSnap] = await Promise.all([tx.get(purchaseRef), tx.get(userRef)]);
        if (!pSnap.exists()) {
          return { ok: false as const, code: 'PURCHASE_NOT_FOUND', msg: 'পেমেন্ট রেকর্ড পাওয়া যায়নি।' };
        }
        if (!uSnap.exists()) {
          return { ok: false as const, code: 'PROFILE_MISSING', msg: 'অ্যাকাউন্ট প্রোফাইল পাওয়া যায়নি। একটু পর আবার চেষ্টা করুন।' };
        }
        const p = pSnap.data();
        const u = uSnap.data();
        if (u.role !== 'customer') {
          return { ok: false as const, code: 'MERCHANT_ONLY', msg: 'শুধুমাত্র মার্চেন্ট অ্যাকাউন্টে প্ল্যান সক্রিয় করা যাবে।' };
        }

        if (p.status === 'paid' && p.claimedByUserId === fbUser.uid) {
          return {
            ok: true as const,
            alreadyClaimedBySelf: true,
            smsCount: Number(p.smsCount || 0),
            balanceAfter: Number(u.smsBalance || 0),
            planName: String(p.planName || ''),
            reference: String(p.reference || ''),
            amountBdt: Number(p.amountBdt || 0),
            tenantId: normalizeTenantId(p.tenantId),
            userName: String(u.name || fbUser.email),
          };
        }

        const elig = evaluateUnclaimedClaimEligibility({
          status: String(p.status || ''),
          webhookVerified: Boolean(p.webhookVerified),
          claimedByUid: typeof p.claimedByUserId === 'string' ? p.claimedByUserId : null,
          paidAtMs: toMillisSafe(p.paidAt),
          claimExpiresAtMs: typeof p.claimExpiresAtMs === 'number' ? p.claimExpiresAtMs : null,
        });
        if (elig.outcome !== 'eligible') {
          return { ok: false as const, code: elig.outcome.toUpperCase(), msg: elig.messageBn || 'পেমেন্ট দাবি করা যাচ্ছে না।' };
        }

        const smsCount = Number(p.smsCount || 0);
        const nextBalance = Number(u.smsBalance || 0) + smsCount;
        const nextTotalGiven = Number(u.totalCreditsGiven || 0) + smsCount;
        const purchaseTid = normalizeTenantId(p.tenantId);

        tx.update(purchaseRef, {
          status: 'paid',
          userId: fbUser.uid,
          userName: String(u.name || p.buyerName || ''),
          userEmail: String(u.email || fbUser.email),
          claimedByUserId: fbUser.uid,
          claimedAt: serverTimestamp(),
          claimMethod: 'self_claim',
          updatedAt: serverTimestamp(),
        });

        const userUpdate: Record<string, unknown> = {
          smsBalance: nextBalance,
          totalCreditsGiven: nextTotalGiven,
          updatedAt: serverTimestamp(),
        };
        if (p.type === 'plan' && p.planId && p.planName) {
          userUpdate.planId = p.planId;
          userUpdate.planName = p.planName;
        }
        tx.update(userRef, userUpdate);

        tx.set(ledgerRef, {
          tenantId: purchaseTid,
          userId: fbUser.uid,
          type: 'credit',
          amount: smsCount,
          balanceAfter: nextBalance,
          reason: `প্ল্যান চেকআউট ক্লেইম (${String(p.reference || '')})`.slice(0, 200),
          createdBy: svcUid,
          createdAt: serverTimestamp(),
        });

        return {
          ok: true as const,
          alreadyClaimedBySelf: false,
          smsCount,
          balanceAfter: nextBalance,
          planName: String(p.planName || ''),
          reference: String(p.reference || ''),
          amountBdt: Number(p.amountBdt || 0),
          tenantId: purchaseTid,
          userName: String(u.name || fbUser.email),
        };
      });

      if (!txResult.ok) {
        res.status(409).json({ ok: false, errorCode: txResult.code, message: txResult.msg });
        return;
      }

      if (!txResult.alreadyClaimedBySelf) {
        await setDoc(doc(db, 'paymentAudits', randomDocId('aud')), {
          tenantId: txResult.tenantId,
          purchaseId: purchaseDocId,
          reference: txResult.reference,
          userId: fbUser.uid,
          userName: txResult.userName,
          smsCount: txResult.smsCount,
          amountBdt: txResult.amountBdt,
          reason: `গেস্ট চেকআউট থেকে গ্রাহক নিজে প্ল্যান সক্রিয় করেছেন (${fbUser.email})`,
          adminUid: svcUid,
          adminName: 'Self-Claim',
          adminEmail: fbUser.email,
          createdAt: serverTimestamp(),
        }).catch(() => {});
      }

      res.json({
        ok: true,
        smsAdded: txResult.smsCount,
        balanceAfter: txResult.balanceAfter,
        planName: txResult.planName,
        message: `${txResult.planName || 'প্ল্যান'} সফলভাবে সক্রিয় হয়েছে (+${txResult.smsCount} SMS যোগ হয়েছে)।`,
      });
    } catch {
      res.status(500).json({
        ok: false,
        errorCode: 'CLAIM_FAILED',
        message: 'প্ল্যান সক্রিয় করা যায়নি। অনুগ্রহ করে আবার চেষ্টা করুন।',
      });
    }
  });

  // ===========================================================================
  // 3. PAID-BUT-UNCLAIMED RECOVERY (/claim + auto-claim on signup/login)
  // ===========================================================================

  app.post('/api/public/claim/verify', async (req, res) => {
    const clientIp = req.ip || 'unknown';
    if (!checkIpWindowLimit(claimVerifyLimiter, clientIp, 8, 15 * 60 * 1000)) {
      res.status(429).json({
        ok: false,
        errorCode: 'RATE_LIMITED',
        message: 'অনেকবার যাচাই চেষ্টা করা হয়েছে। নিরাপত্তার জন্য ১৫ মিনিট পর আবার চেষ্টা করুন।',
      });
      return;
    }

    const contact = typeof req.body?.contact === 'string' ? req.body.contact.trim() : '';
    const rawTrxId = typeof req.body?.trxId === 'string' ? req.body.trxId.trim() : '';

    const contactNorm = normalizeBuyerContactForMatch(contact);
    if (contactNorm.kind === 'invalid' || !isValidTrxId(rawTrxId)) {
      res.status(400).json({
        ok: false,
        errorCode: 'INVALID_CLAIM_INPUT',
        message: 'সঠিক মোবাইল নম্বর (01XXXXXXXXX) বা ইমেইল এবং বৈধ TrxID দিন।',
      });
      return;
    }

    const normalizedTrx = normalizeTrxId(rawTrxId);
    const genericNotFound = {
      ok: false,
      errorCode: 'CLAIM_NOT_FOUND',
      message:
        'এই মোবাইল/ইমেইল এবং TrxID-এর সাথে মিলে যাওয়া কোনো যাচাইকৃত পেমেন্ট পাওয়া যায়নি। তথ্য যাচাই করে আবার চেষ্টা করুন।',
    };

    try {
      const { db } = await getBackendService();
      let snap = await getDocs(
        query(collection(db, 'purchases'), where('transactionId', '==', normalizedTrx), limit(3))
      );

      // If no webhook-verified transactionId match, check if buyer only submitted TrxID and webhook hasn't arrived yet
      if (snap.empty) {
        const pendingSnap = await getDocs(
          query(collection(db, 'purchases'), where('submittedTrxId', '==', normalizedTrx), limit(3))
        );
        const matchingPending = pendingSnap.docs.find((d) => {
          const p = d.data();
          return matchesBuyerContact({
            inputContact: contact,
            buyerEmail: p.buyerEmail || p.userEmail,
            buyerPhone: p.buyerPhone,
          });
        });
        if (matchingPending) {
          res.status(409).json({
            ok: false,
            errorCode: 'PENDING_VERIFICATION',
            message:
              'এই TrxID-এর পেমেন্ট এখনও যাচাই চলছে। পেমেন্ট নিশ্চিত হওয়ার পর আবার চেষ্টা করুন অথবা অ্যাডমিনের সাথে যোগাযোগ করুন।',
          });
          return;
        }
        res.status(404).json(genericNotFound);
        return;
      }

      const matchingDoc = snap.docs.find((d) => {
        const p = d.data();
        return matchesBuyerContact({
          inputContact: contact,
          buyerEmail: p.buyerEmail || p.userEmail,
          buyerPhone: p.buyerPhone,
        });
      });

      if (!matchingDoc) {
        // Zero data leak: never reveal that TrxID exists for another user
        res.status(404).json(genericNotFound);
        return;
      }

      const p = matchingDoc.data();
      const eligibility = evaluateUnclaimedClaimEligibility({
        status: String(p.status || ''),
        webhookVerified: Boolean(p.webhookVerified),
        claimedByUid: typeof p.claimedByUserId === 'string' ? p.claimedByUserId : null,
        paidAtMs: toMillisSafe(p.paidAt),
        claimExpiresAtMs: typeof p.claimExpiresAtMs === 'number' ? p.claimExpiresAtMs : null,
      });

      if (eligibility.outcome !== 'eligible') {
        res.status(409).json({
          ok: false,
          errorCode: eligibility.outcome.toUpperCase(),
          message: eligibility.messageBn || 'এই পেমেন্টটি বর্তমানে দাবি করা যাচ্ছে না।',
        });
        return;
      }

      const existingAccount = await checkExistingCustomerAccount(
        db,
        String(p.buyerEmail || p.userEmail || ''),
        String(p.buyerPhone || '')
      );
      const claimToken = signClaimToken(matchingDoc.id, contactNorm.value);

      res.json({
        ok: true,
        claimToken,
        existingAccount,
        summary: {
          purchaseId: matchingDoc.id,
          reference: String(p.reference || ''),
          planId: p.planId ?? null,
          planName: String(p.planName || 'SMS প্ল্যান'),
          smsCount: Number(p.smsCount || 0),
          amountBdt: Number(p.amountBdt || 0),
          transactionId: String(p.transactionId || normalizedTrx),
          paidAtIso: toIsoSafe(p.paidAt),
          buyerName: String(p.buyerName || p.userName || ''),
          buyerEmail: String(p.buyerEmail || p.userEmail || ''),
          buyerPhone: String(p.buyerPhone || ''),
        },
      });
    } catch {
      res.status(500).json({
        ok: false,
        errorCode: 'CLAIM_VERIFY_FAILED',
        message: 'পেমেন্ট যাচাই করতে সমস্যা হয়েছে। অনুগ্রহ করে একটু পর আবার চেষ্টা করুন।',
      });
    }
  });

  app.post('/api/auth/claim-payment', async (req, res) => {
    const token = extractBearer(req);
    const fbUser = await lookupFirebaseTokenUser(firebaseConfig, token);
    if (!fbUser) {
      res.status(401).json({
        ok: false,
        errorCode: 'UNAUTHORIZED',
        message: 'পেমেন্ট দাবি করতে আগে লগইন বা অ্যাকাউন্ট তৈরি করুন।',
      });
      return;
    }

    const claimToken = typeof req.body?.claimToken === 'string' ? req.body.claimToken.trim() : '';
    const verifiedToken = verifyClaimToken(claimToken);
    if (!verifiedToken) {
      res.status(400).json({
        ok: false,
        errorCode: 'INVALID_CLAIM_TOKEN',
        message: 'পেমেন্ট দাবির সেশন মেয়াদোত্তীর্ণ হয়েছে। অনুগ্রহ করে আবার TrxID যাচাই করুন।',
      });
      return;
    }

    try {
      const { db, uid: svcUid } = await getBackendService();
      const purchaseRef = doc(db, 'purchases', verifiedToken.purchaseId);
      const userRef = doc(db, 'users', fbUser.uid);
      const ledgerRef = doc(db, 'wallets', fbUser.uid, 'ledger', randomDocId('clm'));

      const txResult = await runTransaction(db, async (tx) => {
        const [pSnap, uSnap] = await Promise.all([tx.get(purchaseRef), tx.get(userRef)]);
        if (!pSnap.exists()) return { ok: false as const, code: 'NOT_FOUND', msg: 'পেমেন্ট রেকর্ড পাওয়া যায়নি।' };
        if (!uSnap.exists()) return { ok: false as const, code: 'PROFILE_MISSING', msg: 'অ্যাকাউন্ট প্রোফাইল পাওয়া যায়নি। একটু পর আবার চেষ্টা করুন।' };

        const p = pSnap.data();
        const u = uSnap.data();
        if (u.role !== 'customer') {
          return { ok: false as const, code: 'MERCHANT_ONLY', msg: 'শুধুমাত্র মার্চেন্ট অ্যাকাউন্টে পেমেন্ট দাবি করা যাবে।' };
        }

        const elig = evaluateUnclaimedClaimEligibility({
          status: String(p.status || ''),
          webhookVerified: Boolean(p.webhookVerified),
          claimedByUid: typeof p.claimedByUserId === 'string' ? p.claimedByUserId : null,
          paidAtMs: toMillisSafe(p.paidAt),
          claimExpiresAtMs: typeof p.claimExpiresAtMs === 'number' ? p.claimExpiresAtMs : null,
        });
        if (elig.outcome !== 'eligible') {
          return { ok: false as const, code: elig.outcome.toUpperCase(), msg: elig.messageBn || 'পেমেন্ট দাবি করা যাচ্ছে না।' };
        }

        const smsCount = Number(p.smsCount || 0);
        const nextBalance = Number(u.smsBalance || 0) + smsCount;
        const nextTotalGiven = Number(u.totalCreditsGiven || 0) + smsCount;
        const purchaseTid = normalizeTenantId(p.tenantId);

        tx.update(purchaseRef, {
          status: 'paid',
          userId: fbUser.uid,
          userName: String(u.name || p.buyerName || ''),
          userEmail: String(u.email || fbUser.email),
          claimedByUserId: fbUser.uid,
          claimedAt: serverTimestamp(),
          claimMethod: 'self_claim',
          updatedAt: serverTimestamp(),
        });

        const userUpdate: Record<string, unknown> = {
          smsBalance: nextBalance,
          totalCreditsGiven: nextTotalGiven,
          updatedAt: serverTimestamp(),
        };
        if (p.type === 'plan' && p.planId && p.planName) {
          userUpdate.planId = p.planId;
          userUpdate.planName = p.planName;
        }
        tx.update(userRef, userUpdate);

        tx.set(ledgerRef, {
          tenantId: purchaseTid,
          userId: fbUser.uid,
          type: 'credit',
          amount: smsCount,
          balanceAfter: nextBalance,
          reason: `পেমেন্ট ক্লেইম (${String(p.reference || '')} · TrxID: ${String(p.transactionId || '')})`.slice(0, 200),
          createdBy: svcUid,
          createdAt: serverTimestamp(),
        });

        return {
          ok: true as const,
          smsCount,
          balanceAfter: nextBalance,
          planName: String(p.planName || ''),
          reference: String(p.reference || ''),
          amountBdt: Number(p.amountBdt || 0),
          tenantId: purchaseTid,
          userName: String(u.name || fbUser.email),
        };
      });

      if (!txResult.ok) {
        res.status(409).json({ ok: false, errorCode: txResult.code, message: txResult.msg });
        return;
      }

      await setDoc(doc(db, 'paymentAudits', randomDocId('aud')), {
        tenantId: txResult.tenantId,
        purchaseId: verifiedToken.purchaseId,
        reference: txResult.reference,
        userId: fbUser.uid,
        userName: txResult.userName,
        smsCount: txResult.smsCount,
        amountBdt: txResult.amountBdt,
        reason: `গ্রাহক নিজে পেমেন্ট ক্লেইম করেছেন (${fbUser.email})`,
        adminUid: svcUid,
        adminName: 'Self-Claim',
        adminEmail: fbUser.email,
        createdAt: serverTimestamp(),
      }).catch(() => {});

      res.json({
        ok: true,
        smsAdded: txResult.smsCount,
        balanceAfter: txResult.balanceAfter,
        planName: txResult.planName,
        message: `${txResult.planName || 'প্ল্যান'} সফলভাবে সক্রিয় হয়েছে (+${txResult.smsCount} SMS যোগ হয়েছে)।`,
      });
    } catch {
      res.status(500).json({
        ok: false,
        errorCode: 'CLAIM_FAILED',
        message: 'পেমেন্ট দাবি প্রক্রিয়া সম্পন্ন করা যায়নি। অনুগ্রহ করে আবার চেষ্টা করুন।',
      });
    }
  });

  // Auto-claim any verified paid_unclaimed payments matching newly signed-up / logged-in merchant's email or phone
  app.post('/api/auth/auto-claim-unclaimed', async (req, res) => {
    const token = extractBearer(req);
    const fbUser = await lookupFirebaseTokenUser(firebaseConfig, token);
    if (!fbUser) {
      res.status(401).json({ ok: false, errorCode: 'UNAUTHORIZED', message: 'অনুমোদিত নয়।' });
      return;
    }

    try {
      const { db, uid: svcUid } = await getBackendService();
      const userRef = doc(db, 'users', fbUser.uid);
      const userSnap = await getDoc(userRef);
      if (!userSnap.exists()) {
        res.json({ ok: true, claimedCount: 0, totalSmsAdded: 0, planNames: [], messageBn: null });
        return;
      }

      const userData = userSnap.data();
      if (userData.role !== 'customer' || userData.isActive === false) {
        res.json({ ok: true, claimedCount: 0, totalSmsAdded: 0, planNames: [], messageBn: null });
        return;
      }

      const userEmail = String(userData.email || fbUser.email).trim().toLowerCase();
      const userPhone = typeof userData.phone === 'string' ? userData.phone.trim() : '';

      const unclaimedSnap = await getDocs(
        query(collection(db, 'purchases'), where('status', '==', 'paid_unclaimed'), limit(50))
      );

      const candidates = unclaimedSnap.docs.filter((d) => {
        const p = d.data();
        if (p.webhookVerified !== true || p.claimedByUserId) return false;
        const emailMatch =
          Boolean(userEmail) &&
          matchesBuyerContact({
            inputContact: userEmail,
            buyerEmail: p.buyerEmail || p.userEmail,
            buyerPhone: null,
          });
        const phoneMatch =
          Boolean(userPhone) &&
          matchesBuyerContact({
            inputContact: userPhone,
            buyerEmail: null,
            buyerPhone: p.buyerPhone,
          });
        if (!emailMatch && !phoneMatch) return false;
        const elig = evaluateUnclaimedClaimEligibility({
          status: String(p.status || ''),
          webhookVerified: Boolean(p.webhookVerified),
          claimedByUid: typeof p.claimedByUserId === 'string' ? p.claimedByUserId : null,
          paidAtMs: toMillisSafe(p.paidAt),
          claimExpiresAtMs: typeof p.claimExpiresAtMs === 'number' ? p.claimExpiresAtMs : null,
        });
        return elig.outcome === 'eligible';
      });

      let claimedCount = 0;
      let totalSmsAdded = 0;
      const planNames: string[] = [];

      for (const candidate of candidates) {
        const ledgerRef = doc(db, 'wallets', fbUser.uid, 'ledger', randomDocId('aclm'));
        try {
          const claimed = await runTransaction(db, async (tx) => {
            const [pSnap, uSnap] = await Promise.all([tx.get(candidate.ref), tx.get(userRef)]);
            if (!pSnap.exists() || !uSnap.exists()) return null;
            const p = pSnap.data();
            const u = uSnap.data();
            if (p.status !== 'paid_unclaimed' || p.webhookVerified !== true || p.claimedByUserId) {
              return null;
            }

            const smsCount = Number(p.smsCount || 0);
            const nextBalance = Number(u.smsBalance || 0) + smsCount;
            const nextTotalGiven = Number(u.totalCreditsGiven || 0) + smsCount;
            const purchaseTid = normalizeTenantId(p.tenantId);

            tx.update(candidate.ref, {
              status: 'paid',
              userId: fbUser.uid,
              userName: String(u.name || p.buyerName || ''),
              userEmail: String(u.email || userEmail),
              claimedByUserId: fbUser.uid,
              claimedAt: serverTimestamp(),
              claimMethod: 'auto_signup',
              updatedAt: serverTimestamp(),
            });

            const userUpdate: Record<string, unknown> = {
              smsBalance: nextBalance,
              totalCreditsGiven: nextTotalGiven,
              updatedAt: serverTimestamp(),
            };
            if (p.type === 'plan' && p.planId && p.planName) {
              userUpdate.planId = p.planId;
              userUpdate.planName = p.planName;
            }
            tx.update(userRef, userUpdate);

            tx.set(ledgerRef, {
              tenantId: purchaseTid,
              userId: fbUser.uid,
              type: 'credit',
              amount: smsCount,
              balanceAfter: nextBalance,
              reason: `অটো পেমেন্ট ক্লেইম (${String(p.reference || '')})`.slice(0, 200),
              createdBy: svcUid,
              createdAt: serverTimestamp(),
            });

            return {
              smsCount,
              planName: String(p.planName || 'SMS প্ল্যান'),
              reference: String(p.reference || ''),
              amountBdt: Number(p.amountBdt || 0),
              tenantId: purchaseTid,
              userName: String(u.name || userEmail),
            };
          });

          if (claimed) {
            claimedCount += 1;
            totalSmsAdded += claimed.smsCount;
            if (claimed.planName && !planNames.includes(claimed.planName)) {
              planNames.push(claimed.planName);
            }
            await setDoc(doc(db, 'paymentAudits', randomDocId('aud')), {
              tenantId: claimed.tenantId,
              purchaseId: candidate.id,
              reference: claimed.reference,
              userId: fbUser.uid,
              userName: claimed.userName,
              smsCount: claimed.smsCount,
              amountBdt: claimed.amountBdt,
              reason: `সাইনআপ/লগইনে স্বয়ংক্রিয়ভাবে অদাবিকৃত পেমেন্ট যুক্ত হয়েছে (${userEmail})`,
              adminUid: svcUid,
              adminName: 'Auto-Claim',
              adminEmail: userEmail,
              createdAt: serverTimestamp(),
            }).catch(() => {});
          }
        } catch {
          // Concurrent claim handled safely by transaction
        }
      }

      const messageBn =
        claimedCount > 0
          ? `আপনার পূর্বে পরিশোধিত ${planNames.join(', ') || 'প্ল্যান'} স্বয়ংক্রিয়ভাবে অ্যাকাউন্টে যুক্ত হয়েছে (+${totalSmsAdded} SMS)!`
          : null;

      res.json({ ok: true, claimedCount, totalSmsAdded, planNames, messageBn });
    } catch {
      res.status(500).json({ ok: false, errorCode: 'AUTO_CLAIM_FAILED', message: 'অটো-ক্লেইম ব্যর্থ হয়েছে।' });
    }
  });

  // ===========================================================================
  // 4. ADMIN UNCLAIMED PAYMENTS MANAGEMENT
  // ===========================================================================

  app.get('/api/admin/unclaimed-payments', async (req, res) => {
    const actor = await requireAdminActorOrSend(req, res, firebaseConfig, getBackendService, {
      anyOfPermissions: ['viewPayments', 'manualMarkPaid'],
    });
    if (!actor) return;

    const search = typeof req.query.q === 'string' ? req.query.q.trim().toLowerCase() : '';
    const statusFilter = typeof req.query.status === 'string' ? req.query.status.trim() : 'all';

    try {
      const { db } = await getBackendService();
      const snap = actor.tenantId
        ? await getDocs(
            query(collection(db, 'purchases'), where('tenantId', '==', actor.tenantId), limit(250))
          )
        : await getDocs(query(collection(db, 'purchases'), limit(250)));

      const items = snap.docs
        .map((d) => {
          const p = d.data();
          const isGuest = p.source === 'guest_checkout' || p.status === 'paid_unclaimed' || Boolean(p.claimMethod) || p.status === 'refunded';
          if (!isGuest) return null;
          if (!evaluateTenantBoundary(actor.tenantId, p.tenantId).allowed) return null;

          const paidAtMs = toMillisSafe(p.paidAt);
          const createdAtMs = toMillisSafe(p.createdAt) ?? 0;
          const claimExpiresAtMs =
            typeof p.claimExpiresAtMs === 'number'
              ? p.claimExpiresAtMs
              : paidAtMs
                ? paidAtMs + CLAIM_WINDOW_MS
                : null;
          const expiredWindow =
            p.status === 'paid_unclaimed' && claimExpiresAtMs != null && Date.now() > claimExpiresAtMs;

          return {
            id: d.id,
            reference: String(p.reference || ''),
            buyerName: String(p.buyerName || p.userName || ''),
            buyerPhone: String(p.buyerPhone || ''),
            buyerEmail: String(p.buyerEmail || p.userEmail || ''),
            planId: p.planId ?? null,
            planName: p.planName ?? null,
            smsCount: Number(p.smsCount || 0),
            amountBdt: Number(p.amountBdt || 0),
            paidAmountBdt: typeof p.paidAmountBdt === 'number' ? p.paidAmountBdt : null,
            status: String(p.status || 'payment_pending'),
            transactionId: p.transactionId ?? null,
            submittedTrxId: p.submittedTrxId ?? null,
            webhookVerified: Boolean(p.webhookVerified),
            paidAtIso: toIsoSafe(p.paidAt),
            createdAtIso: toIsoSafe(p.createdAt),
            createdAtMs,
            claimExpiresAtMs,
            expiredWindow,
            claimedByUserId: p.claimedByUserId ?? null,
            claimedAtIso: toIsoSafe(p.claimedAt),
            claimMethod: p.claimMethod ?? null,
            claimNote: p.claimNote ?? null,
            refundReason: p.refundReason ?? null,
            refundedByName: p.refundedByName ?? null,
            refundedAtIso: toIsoSafe(p.refundedAt),
          };
        })
        .filter((x): x is NonNullable<typeof x> => x !== null)
        .filter((item) => {
          if (statusFilter && statusFilter !== 'all') {
            if (statusFilter === 'expired_window') {
              if (!item.expiredWindow) return false;
            } else if (item.status !== statusFilter) {
              return false;
            }
          }
          if (!search) return true;
          return (
            item.reference.toLowerCase().includes(search) ||
            item.buyerName.toLowerCase().includes(search) ||
            item.buyerPhone.toLowerCase().includes(search) ||
            item.buyerEmail.toLowerCase().includes(search) ||
            (item.transactionId || '').toLowerCase().includes(search) ||
            (item.submittedTrxId || '').toLowerCase().includes(search)
          );
        })
        .sort((a, b) => b.createdAtMs - a.createdAtMs);

      res.json({ ok: true, items });
    } catch {
      res.status(500).json({
        ok: false,
        errorCode: 'UNCLAIMED_LIST_FAILED',
        message: 'অদাবিকৃত পেমেন্ট তালিকা লোড করা যায়নি।',
      });
    }
  });

  app.post('/api/admin/unclaimed-payments/:id/assign', async (req, res) => {
    const actor = await requireAdminActorOrSend(req, res, firebaseConfig, getBackendService, {
      permission: 'manualMarkPaid',
    });
    if (!actor) return;

    const purchaseId = String(req.params.id || '').trim();
    const targetUid = typeof req.body?.targetUid === 'string' ? req.body.targetUid.trim() : '';
    const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim().slice(0, 240) : '';

    if (!purchaseId || !targetUid || reason.length < 4) {
      res.status(400).json({
        ok: false,
        errorCode: 'INVALID_ASSIGN_INPUT',
        message: 'গ্রাহক নির্বাচন করুন এবং কমপক্ষে ৪ অক্ষরের কারণ লিখুন।',
      });
      return;
    }

    try {
      const { db, uid: svcUid } = await getBackendService();
      const purchaseRef = doc(db, 'purchases', purchaseId);
      const userRef = doc(db, 'users', targetUid);
      const ledgerRef = doc(db, 'wallets', targetUid, 'ledger', randomDocId('adm_clm'));

      const txRes = await runTransaction(db, async (tx) => {
        const [pSnap, uSnap] = await Promise.all([tx.get(purchaseRef), tx.get(userRef)]);
        if (!pSnap.exists()) return { ok: false as const, msg: 'পেমেন্ট রেকর্ড পাওয়া যায়নি।' };
        if (!uSnap.exists()) return { ok: false as const, msg: 'নির্বাচিত গ্রাহক অ্যাকাউন্ট পাওয়া যায়নি।' };

        const p = pSnap.data();
        const u = uSnap.data();

        if (!evaluateTenantBoundary(actor.tenantId, p.tenantId).allowed) {
          return { ok: false as const, msg: 'এই পেমেন্টটি আপনার পোর্টালের আওতায় নয়।' };
        }
        if (p.status === 'paid' || p.claimedByUserId) {
          return { ok: false as const, msg: 'এই পেমেন্টটি ইতিমধ্যে দাবি করা হয়েছে।' };
        }
        if (p.status === 'refunded') {
          return { ok: false as const, msg: 'রিফান্ড করা পেমেন্ট অ্যাসাইন করা যাবে না।' };
        }
        if (p.status !== 'paid_unclaimed' || p.webhookVerified !== true) {
          return {
            ok: false as const,
            msg: 'শুধুমাত্র PayVerify যাচাইকৃত অদাবিকৃত পেমেন্ট ম্যানুয়ালি অ্যাসাইন করা যাবে।',
          };
        }

        const smsCount = Number(p.smsCount || 0);
        const nextBalance = Number(u.smsBalance || 0) + smsCount;
        const nextTotalGiven = Number(u.totalCreditsGiven || 0) + smsCount;
        const purchaseTid = normalizeTenantId(p.tenantId);

        tx.update(purchaseRef, {
          status: 'paid',
          userId: targetUid,
          userName: String(u.name || ''),
          userEmail: String(u.email || ''),
          claimedByUserId: targetUid,
          claimedAt: serverTimestamp(),
          claimMethod: 'admin_assign',
          claimNote: reason,
          manualMarkReason: reason,
          manualMarkedBy: actor.uid,
          manualMarkedByName: actor.name,
          updatedAt: serverTimestamp(),
        });

        const userUpdate: Record<string, unknown> = {
          smsBalance: nextBalance,
          totalCreditsGiven: nextTotalGiven,
          updatedAt: serverTimestamp(),
        };
        if (p.type === 'plan' && p.planId && p.planName) {
          userUpdate.planId = p.planId;
          userUpdate.planName = p.planName;
        }
        tx.update(userRef, userUpdate);

        tx.set(ledgerRef, {
          tenantId: purchaseTid,
          userId: targetUid,
          type: 'credit',
          amount: smsCount,
          balanceAfter: nextBalance,
          reason: `অ্যাডমিন পেমেন্ট অ্যাসাইন (${String(p.reference || '')} · ${reason})`.slice(0, 200),
          createdBy: svcUid,
          createdAt: serverTimestamp(),
        });

        return {
          ok: true as const,
          smsCount,
          amountBdt: Number(p.amountBdt || 0),
          reference: String(p.reference || ''),
          planName: String(p.planName || ''),
          userName: String(u.name || u.email || ''),
          userEmail: String(u.email || ''),
          tenantId: purchaseTid,
        };
      });

      if (!txRes.ok) {
        res.status(409).json({ ok: false, errorCode: 'ASSIGN_REJECTED', message: txRes.msg });
        return;
      }

      await Promise.all([
        setDoc(doc(db, 'paymentAudits', randomDocId('aud')), {
          tenantId: txRes.tenantId,
          purchaseId,
          reference: txRes.reference,
          userId: targetUid,
          userName: txRes.userName,
          smsCount: txRes.smsCount,
          amountBdt: txRes.amountBdt,
          reason: `অ্যাডমিন ম্যানুয়াল অ্যাসাইন: ${reason}`,
          adminUid: actor.uid,
          adminName: actor.name,
          adminEmail: actor.email,
          createdAt: serverTimestamp(),
        }),
        writeAdminAudit(db, {
          category: 'money',
          action: 'unclaimed_payment_assigned',
          detailBn: `অদাবিকৃত পেমেন্ট ${txRes.reference} (${txRes.smsCount} SMS) গ্রাহক ${txRes.userEmail}-কে অ্যাসাইন করা হয়েছে। কারণ: ${reason}`,
          targetId: purchaseId,
          tenantId: txRes.tenantId,
          actorRole: actor.isOwner ? 'owner' : 'staff',
          adminUid: actor.uid,
          adminName: actor.name,
          adminEmail: actor.email,
        }),
      ]).catch(() => {});

      res.json({
        ok: true,
        message: `${txRes.userName}-এর অ্যাকাউন্টে ${txRes.smsCount} SMS সফলভাবে যুক্ত করা হয়েছে।`,
      });
    } catch {
      res.status(500).json({
        ok: false,
        errorCode: 'ASSIGN_FAILED',
        message: 'পেমেন্ট অ্যাসাইন করতে সমস্যা হয়েছে।',
      });
    }
  });

  app.post('/api/admin/unclaimed-payments/:id/refund', async (req, res) => {
    const actor = await requireAdminActorOrSend(req, res, firebaseConfig, getBackendService, {
      permission: 'manualMarkPaid',
    });
    if (!actor) return;

    const purchaseId = String(req.params.id || '').trim();
    const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim().slice(0, 240) : '';

    if (!purchaseId || reason.length < 4) {
      res.status(400).json({
        ok: false,
        errorCode: 'INVALID_REFUND_INPUT',
        message: 'রিফান্ড চিহ্নিত করতে কমপক্ষে ৪ অক্ষরের কারণ লিখুন।',
      });
      return;
    }

    try {
      const { db } = await getBackendService();
      const purchaseRef = doc(db, 'purchases', purchaseId);

      const txRes = await runTransaction(db, async (tx) => {
        const pSnap = await tx.get(purchaseRef);
        if (!pSnap.exists()) return { ok: false as const, msg: 'পেমেন্ট রেকর্ড পাওয়া যায়নি।' };
        const p = pSnap.data();

        if (!evaluateTenantBoundary(actor.tenantId, p.tenantId).allowed) {
          return { ok: false as const, msg: 'এই পেমেন্টটি আপনার পোর্টালের আওতায় নয়।' };
        }
        if (p.status === 'paid' || p.claimedByUserId) {
          return { ok: false as const, msg: 'ইতিমধ্যে দাবি করা পেমেন্ট রিফান্ড চিহ্নিত করা যাবে না।' };
        }
        if (p.status === 'refunded') {
          return { ok: false as const, msg: 'এই পেমেন্টটি ইতিমধ্যে রিফান্ড চিহ্নিত আছে।' };
        }

        tx.update(purchaseRef, {
          status: 'refunded',
          refundReason: reason,
          refundedBy: actor.uid,
          refundedByName: actor.name,
          refundedAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });

        return {
          ok: true as const,
          reference: String(p.reference || ''),
          smsCount: Number(p.smsCount || 0),
          amountBdt: Number(p.amountBdt || 0),
          buyerName: String(p.buyerName || p.userName || 'Guest'),
          tenantId: normalizeTenantId(p.tenantId),
        };
      });

      if (!txRes.ok) {
        res.status(409).json({ ok: false, errorCode: 'REFUND_REJECTED', message: txRes.msg });
        return;
      }

      await Promise.all([
        setDoc(doc(db, 'paymentAudits', randomDocId('aud')), {
          tenantId: txRes.tenantId,
          purchaseId,
          reference: txRes.reference,
          userId: null,
          userName: txRes.buyerName,
          smsCount: txRes.smsCount,
          amountBdt: txRes.amountBdt,
          reason: `রিফান্ড চিহ্নিত: ${reason}`,
          adminUid: actor.uid,
          adminName: actor.name,
          adminEmail: actor.email,
          createdAt: serverTimestamp(),
        }),
        writeAdminAudit(db, {
          category: 'money',
          action: 'unclaimed_payment_refunded',
          detailBn: `অদাবিকৃত পেমেন্ট ${txRes.reference} (৳${txRes.amountBdt}) রিফান্ড হিসেবে চিহ্নিত করা হয়েছে। কারণ: ${reason}`,
          targetId: purchaseId,
          tenantId: txRes.tenantId,
          actorRole: actor.isOwner ? 'owner' : 'staff',
          adminUid: actor.uid,
          adminName: actor.name,
          adminEmail: actor.email,
        }),
      ]).catch(() => {});

      res.json({
        ok: true,
        message: 'পেমেন্টটি রিফান্ড হিসেবে চিহ্নিত করা হয়েছে এবং ক্লেইম বন্ধ করা হয়েছে।',
      });
    } catch {
      res.status(500).json({
        ok: false,
        errorCode: 'REFUND_MARK_FAILED',
        message: 'রিফান্ড চিহ্নিত করতে সমস্যা হয়েছে।',
      });
    }
  });

  // ===========================================================================
  // 5. GOOGLE PROVIDER SYNC, DUPLICATE MERGE PREVENTION & EMAIL CHANGE/TRANSFER
  // ===========================================================================

  app.post('/api/auth/sync-providers', async (req, res) => {
    const token = extractBearer(req);
    const fbUser = await lookupFirebaseTokenUser(firebaseConfig, token);
    if (!fbUser) {
      res.status(401).json({ ok: false, errorCode: 'UNAUTHORIZED', message: 'অনুমোদিত নয়।' });
      return;
    }

    try {
      const { db, uid: svcUid } = await getBackendService();
      const userRef = doc(db, 'users', fbUser.uid);
      const userSnap = await getDoc(userRef);
      if (!userSnap.exists()) {
        res.json({ ok: true, synced: false });
        return;
      }

      const currentData = userSnap.data();
      const prevEmail = String(currentData.email || '').trim().toLowerCase();
      const authEmail = fbUser.email.trim().toLowerCase();
      const emailChanged = Boolean(authEmail && prevEmail && authEmail !== prevEmail);

      const updates: Record<string, unknown> = {
        linkedProviders: fbUser.linkedProviders,
        googleEmail: fbUser.googleEmail,
        updatedAt: serverTimestamp(),
      };

      if (emailChanged) {
        updates.email = authEmail;
        updates.pendingEmailChange = null;
      } else if (
        typeof currentData.pendingEmailChange === 'string' &&
        currentData.pendingEmailChange.trim().toLowerCase() === authEmail
      ) {
        updates.pendingEmailChange = null;
      }

      await updateDoc(userRef, updates);

      if (emailChanged) {
        await writeAdminAudit(db, {
          category: 'security',
          action: 'customer_email_verified_transfer',
          detailBn: `গ্রাহকের ইমেইল যাচাইয়ের মাধ্যমে পরিবর্তিত হয়েছে: ${prevEmail} → ${authEmail} (একই UID, ব্যালেন্স ও API কী অক্ষুণ্ণ)`,
          targetId: fbUser.uid,
          tenantId: normalizeTenantId(currentData.tenantId),
          adminUid: fbUser.uid,
          adminName: String(currentData.name || authEmail),
          adminEmail: authEmail,
        }).catch(() => {});
      }

      // Duplicate account prevention/merge: if another active customer doc shares this exact email, consolidate into active UID
      let mergedDuplicateCount = 0;
      if (currentData.role === 'customer' && authEmail) {
        const dupSnap = await getDocs(
          query(collection(db, 'users'), where('email', '==', authEmail), limit(5))
        );
        for (const dupDoc of dupSnap.docs) {
          if (dupDoc.id === fbUser.uid) continue;
          const dupData = dupDoc.data();
          if (dupData.role !== 'customer' || dupData.isActive === false) continue;

          const dupBalance = Number(dupData.smsBalance || 0);
          const dupCredits = Number(dupData.totalCreditsGiven || 0);
          const mergeLedgerRef = doc(db, 'wallets', fbUser.uid, 'ledger', randomDocId('mrg'));

          await runTransaction(db, async (tx) => {
            const [mainSnap, otherSnap] = await Promise.all([tx.get(userRef), tx.get(dupDoc.ref)]);
            if (!mainSnap.exists() || !otherSnap.exists()) return;
            const m = mainSnap.data();
            const o = otherSnap.data();
            if (o.isActive === false) return;

            const transferSms = Math.max(0, Number(o.smsBalance || 0));
            const nextBalance = Number(m.smsBalance || 0) + transferSms;
            const nextCredits = Number(m.totalCreditsGiven || 0) + Math.max(0, Number(o.totalCreditsGiven || 0));

            const mainPatch: Record<string, unknown> = {
              smsBalance: nextBalance,
              totalCreditsGiven: nextCredits,
              updatedAt: serverTimestamp(),
            };
            if (!m.planId && o.planId && o.planName) {
              mainPatch.planId = o.planId;
              mainPatch.planName = o.planName;
            }
            tx.update(userRef, mainPatch);
            tx.update(dupDoc.ref, {
              isActive: false,
              smsBalance: 0,
              updatedAt: serverTimestamp(),
            });

            if (transferSms > 0) {
              tx.set(mergeLedgerRef, {
                tenantId: normalizeTenantId(m.tenantId),
                userId: fbUser.uid,
                type: 'credit',
                amount: transferSms,
                balanceAfter: nextBalance,
                reason: `ডুপ্লিকেট অ্যাকাউন্ট মার্জ (${dupDoc.id.slice(0, 8)})`,
                createdBy: svcUid,
                createdAt: serverTimestamp(),
              });
            }
          });

          mergedDuplicateCount += 1;
          await writeAdminAudit(db, {
            category: 'security',
            action: 'duplicate_customer_merged',
            detailBn: `একই ইমেইলের (${authEmail}) ডুপ্লিকেট গ্রাহক অ্যাকাউন্ট (${dupDoc.id}) মূল অ্যাকাউন্টে (${fbUser.uid}) মার্জ করা হয়েছে (স্থানান্তরিত ব্যালেন্স: ${dupBalance} SMS, মোট ক্রেডিট: ${dupCredits})।`,
            targetId: fbUser.uid,
            tenantId: normalizeTenantId(currentData.tenantId),
            adminUid: svcUid,
            adminName: 'System Merge Guard',
            adminEmail: authEmail,
          }).catch(() => {});
        }
      }

      res.json({
        ok: true,
        synced: true,
        email: authEmail,
        emailChanged,
        linkedProviders: fbUser.linkedProviders,
        googleEmail: fbUser.googleEmail,
        mergedDuplicateCount,
      });
    } catch {
      res.status(500).json({
        ok: false,
        errorCode: 'SYNC_PROVIDERS_FAILED',
        message: 'লগইন মাধ্যম সিঙ্ক করা সম্ভব হয়নি।',
      });
    }
  });

  app.post('/api/account/email-change/check', async (req, res) => {
    const token = extractBearer(req);
    const fbUser = await lookupFirebaseTokenUser(firebaseConfig, token);
    if (!fbUser) {
      res.status(401).json({ ok: false, errorCode: 'UNAUTHORIZED', message: 'আগে লগইন করুন।' });
      return;
    }

    const validation = validateEmailChangeInput({
      currentEmail: fbUser.email,
      newEmail: req.body?.newEmail,
      currentPassword: req.body?.currentPassword,
      requirePassword: false,
    });
    if (!validation.valid || !validation.normalizedNewEmail) {
      res.status(400).json({
        ok: false,
        errorCode: 'INVALID_NEW_EMAIL',
        message: validation.errorBn || 'সঠিক নতুন ইমেইল ঠিকানা দিন।',
      });
      return;
    }

    const newEmail = validation.normalizedNewEmail;

    try {
      const { db } = await getBackendService();
      const existingSnap = await getDocs(
        query(collection(db, 'users'), where('email', '==', newEmail), limit(2))
      );
      const conflict = existingSnap.docs.some((d) => d.id !== fbUser.uid && d.data().isActive !== false);
      if (conflict) {
        res.status(409).json({
          ok: false,
          errorCode: 'EMAIL_ALREADY_IN_USE',
          message: 'এই ইমেইলটি ইতিমধ্যে অন্য একটি অ্যাকাউন্টে ব্যবহৃত হচ্ছে। অন্য ইমেইল দিন।',
        });
        return;
      }

      const userRef = doc(db, 'users', fbUser.uid);
      const userSnap = await getDoc(userRef);
      if (userSnap.exists()) {
        await updateDoc(userRef, {
          pendingEmailChange: newEmail,
          updatedAt: serverTimestamp(),
        });
        await writeAdminAudit(db, {
          category: 'security',
          action: 'customer_email_change_requested',
          detailBn: `গ্রাহক ইমেইল পরিবর্তনের অনুরোধ করেছেন: ${fbUser.email} → ${newEmail} (যাচাইকরণ লিংক পাঠানো হচ্ছে)`,
          targetId: fbUser.uid,
          tenantId: normalizeTenantId(userSnap.data().tenantId),
          adminUid: fbUser.uid,
          adminName: String(userSnap.data().name || fbUser.email),
          adminEmail: fbUser.email,
        }).catch(() => {});
      }

      res.json({
        ok: true,
        available: true,
        newEmail,
        message: 'নতুন ইমেইল উপলব্ধ আছে। এখন যাচাইকরণ লিংক পাঠানো হচ্ছে।',
      });
    } catch {
      res.status(500).json({
        ok: false,
        errorCode: 'EMAIL_CHECK_FAILED',
        message: 'ইমেইল যাচাই করা যায়নি। একটু পর আবার চেষ্টা করুন।',
      });
    }
  });

  app.post('/api/admin/customers/:uid/assist-email-change', async (req, res) => {
    const actor = await requireAdminActorOrSend(req, res, firebaseConfig, getBackendService, {
      anyOfPermissions: ['toggleCustomerStatus', 'viewCustomers'],
    });
    if (!actor) return;

    const targetUid = String(req.params.uid || '').trim();
    const newEmailRaw = typeof req.body?.newEmail === 'string' ? req.body.newEmail.trim() : '';
    const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim().slice(0, 240) : '';

    if (!targetUid || reason.length < 4) {
      res.status(400).json({
        ok: false,
        errorCode: 'INVALID_REASON',
        message: 'ইমেইল পরিবর্তন সহায়তার জন্য কমপক্ষে ৪ অক্ষরের কারণ লিখুন।',
      });
      return;
    }

    try {
      const { db } = await getBackendService();
      const userRef = doc(db, 'users', targetUid);
      const userSnap = await getDoc(userRef);
      if (!userSnap.exists()) {
        res.status(404).json({ ok: false, errorCode: 'NOT_FOUND', message: 'গ্রাহক পাওয়া যায়নি।' });
        return;
      }

      const targetData = userSnap.data();
      if (!evaluateTenantBoundary(actor.tenantId, targetData.tenantId).allowed) {
        res.status(403).json({ ok: false, errorCode: 'FORBIDDEN', message: 'অনুমোদিত নয়।' });
        return;
      }

      const prevEmail = String(targetData.email || '').trim().toLowerCase();
      const validation = validateEmailChangeInput({
        currentEmail: prevEmail,
        newEmail: newEmailRaw,
        requirePassword: false,
      });
      if (!validation.valid || !validation.normalizedNewEmail) {
        res.status(400).json({
          ok: false,
          errorCode: 'INVALID_EMAIL',
          message: validation.errorBn || 'সঠিক নতুন ইমেইল ঠিকানা দিন।',
        });
        return;
      }

      const nextEmail = validation.normalizedNewEmail;
      const existingSnap = await getDocs(
        query(collection(db, 'users'), where('email', '==', nextEmail), limit(2))
      );
      if (existingSnap.docs.some((d) => d.id !== targetUid && d.data().isActive !== false)) {
        res.status(409).json({
          ok: false,
          errorCode: 'EMAIL_ALREADY_IN_USE',
          message: 'এই ইমেইলটি ইতিমধ্যে অন্য একটি সক্রিয় অ্যাকাউন্টে ব্যবহৃত হচ্ছে।',
        });
        return;
      }

      await updateDoc(userRef, {
        pendingEmailChange: nextEmail,
        updatedAt: serverTimestamp(),
      });

      await writeAdminAudit(db, {
        category: 'customer',
        action: 'admin_assisted_email_change',
        detailBn: `অ্যাডমিন ইমেইল পরিবর্তন সহায়তা নিবন্ধন করেছেন: ${prevEmail} → ${nextEmail}। কারণ: ${reason}`,
        targetId: targetUid,
        tenantId: normalizeTenantId(targetData.tenantId),
        actorRole: actor.isOwner ? 'owner' : 'staff',
        adminUid: actor.uid,
        adminName: actor.name,
        adminEmail: actor.email,
      });

      res.json({
        ok: true,
        pendingEmailChange: nextEmail,
        message: `ইমেইল পরিবর্তনের সহায়তা (${nextEmail}) নথিভুক্ত হয়েছে। গ্রাহক লগইন করে সেটিংস থেকে নতুন ইমেইল যাচাই করলেই পরিবর্তন সম্পূর্ণ হবে।`,
      });
    } catch {
      res.status(500).json({
        ok: false,
        errorCode: 'ASSIST_EMAIL_FAILED',
        message: 'ইমেইল পরিবর্তন সহায়তা সংরক্ষণ করা যায়নি।',
      });
    }
  });
}
