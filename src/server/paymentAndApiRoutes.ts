import crypto from 'node:crypto';
import type { Express, Request, Response } from 'express';
import { initializeApp, type FirebaseApp } from 'firebase/app';
import {
  createUserWithEmailAndPassword,
  getAuth,
  signInWithEmailAndPassword,
  type Auth,
} from 'firebase/auth';
import {
  collection,
  doc,
  getDoc,
  getDocFromServer,
  getDocs,
  getFirestore,
  limit,
  query,
  runTransaction,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
  where,
  writeBatch,
  type Firestore,
} from 'firebase/firestore';
import {
  API_RATE_LIMIT_PER_MIN,
  calculateBulkSmsCost,
  calculateTopUpAmountBdt,
  canonicalizeBdPhone,
  DEFAULT_MIN_TOPUP_SMS,
  DEFAULT_TOPUP_RATE_BDT,
  dispatchSignedWebhookWithRetries,
  isExactBdtAmountMatch,
  isPurchaseExpired,
  maskSecretValue,
  prepareBulkRecipients,
  PURCHASE_EXPIRY_MS,
  resolveSmsPriority,
  validateSafeExternalUrl,
  verifyIncomingWebhookSecret,
} from '../utils/paymentApiRules';
import { analyzeSmsText } from '../utils/smsUtils';
import {
  DEFAULT_BRAND_NAME,
  resolveAccentPreset,
  validateBrandLogoValue,
} from '../utils/prompt04Rules';
import {
  evaluateSingleUserSendOnServer,
  getEditionModeAndOwner,
} from './licenceAndBrandingRoutes';
import { lookupFirebaseTokenUser } from './portalAuthRoutes';
import { isSessionRevokedByTimestamp } from '../utils/portalRules';
import { writeAdminAudit } from './prompt05Routes';
import { enforceAbusePreSendCheck } from './prompt08Routes';

export interface ServerFirebaseConfig {
  apiKey: string;
  authDomain: string;
  projectId: string;
  storageBucket: string;
  messagingSenderId: string;
  appId: string;
  firestoreDatabaseId: string;
}

export interface RequestWithRawBody extends Request {
  rawBody?: string;
}

interface BackendServiceContext {
  app: FirebaseApp;
  auth: Auth;
  db: Firestore;
  uid: string;
}

const BACKEND_SERVICE_EMAIL = 'backend@service.sendxbd.internal';

function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

function randomDocId(prefix: string): string {
  return `${prefix}_${crypto.randomBytes(10).toString('hex')}`;
}

function generatePurchaseReference(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  const suffix = crypto.randomBytes(3).toString('hex').toUpperCase();
  return `SXB-${y}${m}${d}-${suffix}`;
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

function toIsoSafe(ts: unknown): string | null {
  const ms = toMillisSafe(ts);
  return ms ? new Date(ms).toISOString() : null;
}

function resolvePublicOrigin(req: Request): string {
  const envUrl = (process.env.APP_URL ?? '').trim().replace(/\/+$/, '');
  if (envUrl && envUrl !== 'MY_APP_URL') return envUrl;
  const proto = (req.header('x-forwarded-proto') || req.protocol || 'http').split(',')[0].trim();
  const host = req.get('host') || 'localhost:3000';
  return `${proto}://${host}`;
}

// =============================================================================
// Singleton Backend Service Identity (Zero-IAM Firestore Access)
// =============================================================================

let backendContextPromise: Promise<BackendServiceContext> | null = null;

function deriveBackendServicePassword(cfg: ServerFirebaseConfig): string {
  const seed =
    (process.env.SENDX_SERVER_SECRET ?? '').trim() ||
    `${cfg.apiKey}:${cfg.projectId}:${cfg.firestoreDatabaseId}:sendx_backend_v1`;
  return `SxSvc!${sha256Hex(seed).slice(0, 44)}`;
}

async function initBackendService(cfg: ServerFirebaseConfig): Promise<BackendServiceContext> {
  const svcApp = initializeApp(cfg, `sendx_backend_svc_${crypto.randomBytes(3).toString('hex')}`);
  const svcAuth = getAuth(svcApp);
  const svcDb = getFirestore(svcApp, cfg.firestoreDatabaseId);
  const password = deriveBackendServicePassword(cfg);

  let uid: string;
  try {
    const cred = await signInWithEmailAndPassword(svcAuth, BACKEND_SERVICE_EMAIL, password);
    uid = cred.user.uid;
  } catch {
    const cred = await createUserWithEmailAndPassword(svcAuth, BACKEND_SERVICE_EMAIL, password);
    uid = cred.user.uid;
  }

  const identityRef = doc(svcDb, 'serverMeta', 'serviceIdentity');
  const identitySnap = await getDocFromServer(identityRef);
  if (!identitySnap.exists()) {
    await setDoc(identityRef, {
      serviceUid: uid,
      createdAt: serverTimestamp(),
    });
  }

  // Ensure default public payment pricing exists without ever resetting saved values
  try {
    const pubRef = doc(svcDb, 'settings', 'paymentPublic');
    const pubSnap = await getDoc(pubRef);
    if (!pubSnap.exists()) {
      await setDoc(pubRef, {
        topUpRateBdt: DEFAULT_TOPUP_RATE_BDT,
        minTopUpSms: DEFAULT_MIN_TOPUP_SMS,
        payverifyConfigured: false,
        updatedAt: serverTimestamp(),
      });
    }
  } catch {
    // Non-fatal if rules are still deploying
  }

  return { app: svcApp, auth: svcAuth, db: svcDb, uid };
}

export function createBackendServiceGetter(cfg: ServerFirebaseConfig) {
  return async function getBackendService(): Promise<BackendServiceContext> {
    if (!backendContextPromise) {
      backendContextPromise = initBackendService(cfg).catch((err) => {
        backendContextPromise = null;
        throw err;
      });
    }
    return backendContextPromise;
  };
}

// =============================================================================
// Customer Firebase ID Token Verification
// =============================================================================

export async function verifyCustomerBearerToken(
  cfg: ServerFirebaseConfig,
  idToken: string,
  getBackendService?: () => Promise<BackendServiceContext>
): Promise<{ uid: string; email: string } | null> {
  const fbUser = await lookupFirebaseTokenUser(cfg, idToken);
  if (!fbUser) return null;

  if (getBackendService) {
    try {
      const { db } = await getBackendService();
      const userSnap = await getDoc(doc(db, 'users', fbUser.uid));
      if (userSnap.exists()) {
        const data = userSnap.data();
        if (data.isActive === false) return null;
        const invalidBefore =
          typeof data.sessionInvalidBeforeMs === 'number' ? data.sessionInvalidBeforeMs : null;
        if (isSessionRevokedByTimestamp(fbUser.authTimeMs, invalidBefore)) {
          return null;
        }
      }
    } catch {
      return null;
    }
  }

  return { uid: fbUser.uid, email: fbUser.email };
}

// =============================================================================
// Customer Delivery Webhook Dispatcher (called asynchronously on status change)
// =============================================================================

export async function dispatchCustomerDeliveryWebhook(
  getBackendService: () => Promise<BackendServiceContext>,
  params: {
    userId: string;
    messageId: string;
    to: string;
    status: 'sent' | 'delivered' | 'failed';
    parts: number;
    failureReason?: string | null;
    refunded?: boolean;
  }
): Promise<void> {
  try {
    const { db } = await getBackendService();
    const secretSnap = await getDoc(doc(db, 'serverSecrets', `cwh_${params.userId}`));
    if (!secretSnap.exists()) return;

    const secretData = secretSnap.data() as { url?: string; secret?: string };
    const url = typeof secretData.url === 'string' ? secretData.url.trim() : '';
    const secret = typeof secretData.secret === 'string' ? secretData.secret.trim() : '';
    if (!url || !secret) return;

    const urlCheck = validateSafeExternalUrl(url);
    if (!urlCheck.valid) return;

    const eventName = `sms.${params.status}`;
    const payload: Record<string, unknown> = {
      event: eventName,
      messageId: params.messageId,
      to: params.to,
      status: params.status,
      parts: params.parts,
      failureReason: params.failureReason ?? null,
      refunded: Boolean(params.refunded),
      timestamp: new Date().toISOString(),
    };

    await dispatchSignedWebhookWithRetries({
      url: urlCheck.normalized,
      secret,
      payload,
      maxRetries: 3,
      retryDelaysMs: [2000, 5000, 10000],
      onAttempt: async (attempt) => {
        try {
          await setDoc(doc(db, 'customerWebhookLogs', randomDocId('whl')), {
            userId: params.userId,
            messageId: params.messageId,
            event: eventName,
            url: urlCheck.normalized,
            attempt: attempt.attempt,
            ok: attempt.ok,
            httpStatus: attempt.httpStatus,
            errorMessage: attempt.errorMessage,
            createdAt: serverTimestamp(),
          });
        } catch {
          // Non-fatal logging error
        }
      },
    });
  } catch {
    // Non-fatal background webhook error
  }
}

// =============================================================================
// PayVerify Checkout Session Helper
// =============================================================================

async function createPayVerifyCheckout(params: {
  baseUrl: string;
  storeKey: string;
  reference: string;
  amountBdt: number;
  customerName: string;
  customerEmail: string;
  returnUrl: string;
  webhookUrl: string;
  description: string;
}): Promise<{ checkoutUrl: string | null; warningBn: string | null }> {
  const urlCheck = validateSafeExternalUrl(params.baseUrl);
  if (!urlCheck.valid || !params.storeKey.trim()) {
    return {
      checkoutUrl: null,
      warningBn:
        'PayVerify গেটওয়ে এখনও সম্পূর্ণভাবে কনফিগার করা হয়নি। আপনার অর্ডার "পেমেন্ট বাকি" হিসেবে সংরক্ষিত হয়েছে — পেমেন্ট সম্পন্ন না হওয়া পর্যন্ত SMS ব্যালেন্স যোগ হবে না।',
    };
  }

  const endpoint = `${urlCheck.normalized}/api/checkout`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 9000);

  try {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${params.storeKey.trim()}`,
        'X-Store-Key': params.storeKey.trim(),
      },
      body: JSON.stringify({
        reference: params.reference,
        amount: params.amountBdt,
        currency: 'BDT',
        description: params.description,
        customer_name: params.customerName,
        customer_email: params.customerEmail,
        return_url: params.returnUrl,
        cancel_url: params.returnUrl,
        webhook_url: params.webhookUrl,
      }),
      signal: controller.signal,
    });

    if (!res.ok) {
      return {
        checkoutUrl: null,
        warningBn: `PayVerify চেকআউট তৈরি করতে পারেনি (HTTP ${res.status})। আপনার অর্ডার "পেমেন্ট বাকি" হিসেবে সংরক্ষিত আছে।`,
      };
    }

    const body = (await res.json()) as {
      checkout_url?: string;
      checkoutUrl?: string;
      payment_url?: string;
      paymentUrl?: string;
      url?: string;
      data?: { checkout_url?: string; payment_url?: string; url?: string };
    };

    const rawCheckoutUrl =
      body.checkout_url ||
      body.checkoutUrl ||
      body.payment_url ||
      body.paymentUrl ||
      body.url ||
      body.data?.checkout_url ||
      body.data?.payment_url ||
      body.data?.url ||
      '';

    if (rawCheckoutUrl) {
      const checkOutValid = validateSafeExternalUrl(rawCheckoutUrl);
      if (checkOutValid.valid) {
        return { checkoutUrl: checkOutValid.normalized, warningBn: null };
      }
    }

    return {
      checkoutUrl: null,
      warningBn:
        'PayVerify থেকে চেকআউট লিংক পাওয়া যায়নি। আপনার অর্ডার "পেমেন্ট বাকি" হিসেবে সংরক্ষিত আছে।',
    };
  } catch {
    return {
      checkoutUrl: null,
      warningBn:
        'PayVerify সার্ভারের সাথে সংযোগ স্থাপন করা যায়নি। আপনার অর্ডার "পেমেন্ট বাকি" হিসেবে সংরক্ষিত আছে — পেমেন্ট যাচাই ছাড়া SMS যোগ হবে না।',
    };
  } finally {
    clearTimeout(timer);
  }
}

// =============================================================================
// Per-API-Key Rate Limiter (60 req/min)
// =============================================================================

const apiKeyRateWindow = new Map<string, number[]>();

function checkApiKeyRateLimit(keyHash: string): boolean {
  const now = Date.now();
  const windowMs = 60_000;
  const prev = apiKeyRateWindow.get(keyHash) ?? [];
  const recent = prev.filter((t) => now - t < windowMs);
  if (recent.length >= API_RATE_LIMIT_PER_MIN) {
    apiKeyRateWindow.set(keyHash, recent);
    return false;
  }
  recent.push(now);
  apiKeyRateWindow.set(keyHash, recent);
  return true;
}

// =============================================================================
// Route Registration
// =============================================================================

export function registerPaymentAndApiRoutes(params: {
  app: Express;
  firebaseConfig: ServerFirebaseConfig;
  getBackendService: () => Promise<BackendServiceContext>;
  verifySuperAdminBearerToken: (idToken: string) => Promise<{ uid: string; email: string } | null>;
}): void {
  const { app, firebaseConfig, getBackendService, verifySuperAdminBearerToken } = params;

  const extractBearer = (req: Request): string => {
    const authHeader = req.header('Authorization') ?? '';
    return authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  };

  // Helper: authenticate Customer Send API v1 via Bearer or X-API-Key
  async function authenticateCustomerApiKey(req: Request, res: Response): Promise<{
    db: Firestore;
    svcUid: string;
    userId: string;
    userData: Record<string, unknown>;
    keyHash: string;
  } | null> {
    const rawKey = (extractBearer(req) || req.header('X-API-Key') || '').trim();
    if (!rawKey || !rawKey.startsWith('sxb_') || rawKey.length < 16) {
      res.status(401).json({
        ok: false,
        errorCode: 'INVALID_API_KEY',
        message: 'সঠিক SendX BD API Key প্রদান করুন (Authorization: Bearer <API_KEY>)।',
      });
      return null;
    }

    const keyHash = sha256Hex(rawKey);
    if (!checkApiKeyRateLimit(keyHash)) {
      res.status(429).json({
        ok: false,
        errorCode: 'RATE_LIMITED',
        message: `প্রতি মিনিটে সর্বোচ্চ ${API_RATE_LIMIT_PER_MIN}টি API রিকোয়েস্ট অনুমোদিত। একটু পর আবার চেষ্টা করুন।`,
      });
      return null;
    }

    try {
      const { db, uid: svcUid } = await getBackendService();
      const keySnap = await getDocs(
        query(collection(db, 'apiKeys'), where('keyHash', '==', keyHash), limit(1))
      );
      if (keySnap.empty) {
        res.status(401).json({
          ok: false,
          errorCode: 'API_KEY_NOT_FOUND',
          message: 'API Key সঠিক নয় বা বাতিল হয়ে গেছে।',
        });
        return null;
      }

      const keyData = keySnap.docs[0].data();
      if (keyData.status !== 'active' || typeof keyData.userId !== 'string') {
        res.status(401).json({
          ok: false,
          errorCode: 'API_KEY_INACTIVE',
          message: 'এই API Key-টি সক্রিয় নয়।',
        });
        return null;
      }

      const userSnap = await getDoc(doc(db, 'users', keyData.userId));
      if (!userSnap.exists()) {
        res.status(401).json({
          ok: false,
          errorCode: 'ACCOUNT_NOT_FOUND',
          message: 'গ্রাহকের অ্যাকাউন্ট পাওয়া যায়নি।',
        });
        return null;
      }

      const userData = userSnap.data() as Record<string, unknown>;
      if (userData.isActive !== true) {
        res.status(403).json({
          ok: false,
          errorCode: 'ACCOUNT_DISABLED',
          message: 'এই অ্যাকাউন্টটি নিষ্ক্রিয় রয়েছে। অ্যাডমিনের সাথে যোগাযোগ করুন।',
        });
        return null;
      }

      // Prompt 04: In Single-User mode, non-owner customer accounts cannot access API
      const edition = await getEditionModeAndOwner(db);
      if (edition.mode === 'single_user') {
        const role = String(userData.role || 'customer');
        const isOwnerOrAdmin =
          role === 'super_admin' || (edition.ownerUid !== null && edition.ownerUid === keyData.userId);
        if (!isOwnerOrAdmin) {
          res.status(403).json({
            ok: false,
            errorCode: 'SINGLE_USER_CUSTOMER_DISABLED',
            message: 'এই সিস্টেমটি Single-User মোডে চালু আছে। শুধুমাত্র মালিকের অ্যাকাউন্ট থেকে SMS পাঠানো যাবে।',
          });
          return null;
        }
      }

      return { db, svcUid, userId: keyData.userId, userData, keyHash };
    } catch {
      res.status(500).json({
        ok: false,
        errorCode: 'AUTH_SERVICE_ERROR',
        message: 'API Key যাচাই করা সম্ভব হয়নি।',
      });
      return null;
    }
  }

  // ---------------------------------------------------------------------------
  // A. SUPER ADMIN — PayVerify Settings & Top-up Rate
  // ---------------------------------------------------------------------------
  app.get('/api/admin/payment-settings', async (req, res) => {
    const admin = await verifySuperAdminBearerToken(extractBearer(req));
    if (!admin) {
      res.status(401).json({ ok: false, errorCode: 'ADMIN_UNAUTHORIZED', message: 'অনুমোদিত নয়।' });
      return;
    }

    try {
      const { db } = await getBackendService();
      const [cfgSnap, pubSnap] = await Promise.all([
        getDoc(doc(db, 'settings', 'paymentConfig')),
        getDoc(doc(db, 'settings', 'paymentPublic')),
      ]);

      const cfg = cfgSnap.exists() ? cfgSnap.data() : {};
      const pub = pubSnap.exists() ? pubSnap.data() : {};

      res.json({
        ok: true,
        config: {
          baseUrl: typeof cfg.baseUrl === 'string' ? cfg.baseUrl : '',
          storeKeyMasked: typeof cfg.storeKeyMasked === 'string' ? cfg.storeKeyMasked : null,
          storeKeySavedAt: toIsoSafe(cfg.storeKeySavedAt),
          webhookSecretMasked:
            typeof cfg.webhookSecretMasked === 'string' ? cfg.webhookSecretMasked : null,
          webhookSecretSavedAt: toIsoSafe(cfg.webhookSecretSavedAt),
          topUpRateBdt:
            typeof cfg.topUpRateBdt === 'number'
              ? cfg.topUpRateBdt
              : typeof pub.topUpRateBdt === 'number'
                ? pub.topUpRateBdt
                : DEFAULT_TOPUP_RATE_BDT,
          minTopUpSms:
            typeof cfg.minTopUpSms === 'number'
              ? cfg.minTopUpSms
              : typeof pub.minTopUpSms === 'number'
                ? pub.minTopUpSms
                : DEFAULT_MIN_TOPUP_SMS,
          updatedAt: toIsoSafe(cfg.updatedAt),
        },
        webhookEndpointUrl: `${resolvePublicOrigin(req)}/api/payments/payverify/webhook`,
      });
    } catch {
      res.status(500).json({
        ok: false,
        errorCode: 'SETTINGS_LOAD_FAILED',
        message: 'পেমেন্ট সেটিংস লোড করা সম্ভব হয়নি।',
      });
    }
  });

  app.post('/api/admin/payment-settings', async (req, res) => {
    const admin = await verifySuperAdminBearerToken(extractBearer(req));
    if (!admin) {
      res.status(401).json({ ok: false, errorCode: 'ADMIN_UNAUTHORIZED', message: 'অনুমোদিত নয়।' });
      return;
    }

    const baseUrlRaw = typeof req.body?.baseUrl === 'string' ? req.body.baseUrl.trim() : undefined;
    const storeKeyRaw = typeof req.body?.storeKey === 'string' ? req.body.storeKey.trim() : '';
    const webhookSecretRaw =
      typeof req.body?.webhookSecret === 'string' ? req.body.webhookSecret.trim() : '';
    const topUpRateRaw = req.body?.topUpRateBdt;
    const minTopUpRaw = req.body?.minTopUpSms;

    let validatedBaseUrl: string | undefined;
    if (baseUrlRaw !== undefined) {
      if (baseUrlRaw === '') {
        validatedBaseUrl = '';
      } else {
        const check = validateSafeExternalUrl(baseUrlRaw);
        if (!check.valid) {
          res.status(400).json({
            ok: false,
            errorCode: 'INVALID_BASE_URL',
            message: check.reasonBn || 'PayVerify Base URL সঠিক নয়।',
          });
          return;
        }
        validatedBaseUrl = check.normalized;
      }
    }

    let nextTopUpRate: number | undefined;
    if (topUpRateRaw !== undefined) {
      const parsed = Number(topUpRateRaw);
      if (!Number.isFinite(parsed) || parsed <= 0 || parsed > 1000) {
        res.status(400).json({
          ok: false,
          errorCode: 'INVALID_TOPUP_RATE',
          message: 'প্রতি SMS রিচার্জ রেট 0.01 থেকে 1000 টাকার মধ্যে হতে হবে।',
        });
        return;
      }
      nextTopUpRate = Math.round(parsed * 100) / 100;
    }

    let nextMinTopUp: number | undefined;
    if (minTopUpRaw !== undefined) {
      const parsed = Math.floor(Number(minTopUpRaw));
      if (!Number.isFinite(parsed) || parsed < 1 || parsed > 1000000) {
        res.status(400).json({
          ok: false,
          errorCode: 'INVALID_MIN_TOPUP',
          message: 'সর্বনিম্ন টপ-আপ SMS সংখ্যা ১ বা তার বেশি হতে হবে।',
        });
        return;
      }
      nextMinTopUp = parsed;
    }

    try {
      const { db } = await getBackendService();
      const secretRef = doc(db, 'serverSecrets', 'payverify');
      const cfgRef = doc(db, 'settings', 'paymentConfig');
      const pubRef = doc(db, 'settings', 'paymentPublic');

      const [existingSecretSnap, existingCfgSnap] = await Promise.all([
        getDoc(secretRef),
        getDoc(cfgRef),
      ]);

      const prevSecret = existingSecretSnap.exists() ? existingSecretSnap.data() : {};
      const prevCfg = existingCfgSnap.exists() ? existingCfgSnap.data() : {};

      const finalBaseUrl =
        validatedBaseUrl !== undefined
          ? validatedBaseUrl
          : typeof prevCfg.baseUrl === 'string'
            ? prevCfg.baseUrl
            : '';

      const finalStoreKey =
        storeKeyRaw || (typeof prevSecret.storeKey === 'string' ? prevSecret.storeKey : '');
      const finalWebhookSecret =
        webhookSecretRaw ||
        (typeof prevSecret.webhookSecret === 'string' ? prevSecret.webhookSecret : '');

      const finalTopUpRate =
        nextTopUpRate !== undefined
          ? nextTopUpRate
          : typeof prevCfg.topUpRateBdt === 'number'
            ? prevCfg.topUpRateBdt
            : DEFAULT_TOPUP_RATE_BDT;

      const finalMinTopUp =
        nextMinTopUp !== undefined
          ? nextMinTopUp
          : typeof prevCfg.minTopUpSms === 'number'
            ? prevCfg.minTopUpSms
            : DEFAULT_MIN_TOPUP_SMS;

      await setDoc(secretRef, {
        baseUrl: finalBaseUrl,
        storeKey: finalStoreKey,
        webhookSecret: finalWebhookSecret,
        updatedAt: serverTimestamp(),
      });

      const cfgPayload: Record<string, unknown> = {
        baseUrl: finalBaseUrl,
        storeKeyMasked: storeKeyRaw
          ? maskSecretValue(storeKeyRaw)
          : prevCfg.storeKeyMasked ?? (finalStoreKey ? maskSecretValue(finalStoreKey) : null),
        storeKeySavedAt: storeKeyRaw ? serverTimestamp() : prevCfg.storeKeySavedAt ?? null,
        webhookSecretMasked: webhookSecretRaw
          ? maskSecretValue(webhookSecretRaw)
          : prevCfg.webhookSecretMasked ??
            (finalWebhookSecret ? maskSecretValue(finalWebhookSecret) : null),
        webhookSecretSavedAt: webhookSecretRaw
          ? serverTimestamp()
          : prevCfg.webhookSecretSavedAt ?? null,
        topUpRateBdt: finalTopUpRate,
        minTopUpSms: finalMinTopUp,
        updatedAt: serverTimestamp(),
      };

      await setDoc(cfgRef, cfgPayload);

      await setDoc(pubRef, {
        topUpRateBdt: finalTopUpRate,
        minTopUpSms: finalMinTopUp,
        payverifyConfigured: Boolean(finalBaseUrl && finalStoreKey && finalWebhookSecret),
        updatedAt: serverTimestamp(),
      });

      const freshCfgSnap = await getDoc(cfgRef);
      const fresh = freshCfgSnap.data() || {};

      res.json({
        ok: true,
        message: 'পেমেন্ট সেটিংস নিরাপদে সংরক্ষিত হয়েছে।',
        config: {
          baseUrl: fresh.baseUrl || '',
          storeKeyMasked: fresh.storeKeyMasked || null,
          storeKeySavedAt: toIsoSafe(fresh.storeKeySavedAt),
          webhookSecretMasked: fresh.webhookSecretMasked || null,
          webhookSecretSavedAt: toIsoSafe(fresh.webhookSecretSavedAt),
          topUpRateBdt: fresh.topUpRateBdt,
          minTopUpSms: fresh.minTopUpSms,
          updatedAt: toIsoSafe(fresh.updatedAt),
        },
      });
    } catch {
      res.status(500).json({
        ok: false,
        errorCode: 'SETTINGS_SAVE_FAILED',
        message: 'পেমেন্ট সেটিংস সংরক্ষণ করা সম্ভব হয়নি।',
      });
    }
  });

  app.post('/api/admin/payment-settings/test', async (req, res) => {
    const admin = await verifySuperAdminBearerToken(extractBearer(req));
    if (!admin) {
      res.status(401).json({ ok: false, errorCode: 'ADMIN_UNAUTHORIZED', message: 'অনুমোদিত নয়।' });
      return;
    }

    try {
      const { db } = await getBackendService();
      const secretSnap = await getDoc(doc(db, 'serverSecrets', 'payverify'));
      const data = secretSnap.exists() ? secretSnap.data() : {};

      const baseUrl = typeof data.baseUrl === 'string' ? data.baseUrl.trim() : '';
      const storeKey = typeof data.storeKey === 'string' ? data.storeKey.trim() : '';
      const webhookSecret = typeof data.webhookSecret === 'string' ? data.webhookSecret.trim() : '';

      const urlCheck = validateSafeExternalUrl(baseUrl);
      const checks = {
        baseUrlOk: urlCheck.valid,
        storeKeySaved: storeKey.length >= 4,
        webhookSecretSaved: webhookSecret.length >= 4,
        reachable: false,
        httpStatus: null as number | null,
      };

      if (!checks.baseUrlOk || !checks.storeKeySaved || !checks.webhookSecretSaved) {
        const missing: string[] = [];
        if (!checks.baseUrlOk) missing.push('সঠিক Base URL');
        if (!checks.storeKeySaved) missing.push('Store Key');
        if (!checks.webhookSecretSaved) missing.push('Webhook Secret');
        res.json({
          ok: false,
          checks,
          messageBn: `সংযোগ পরীক্ষা অসম্পূর্ণ: ${missing.join(', ')} সংরক্ষণ করুন।`,
        });
        return;
      }

      // Reachability ping (does not expose or log any secret)
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 6000);
      try {
        const pingRes = await fetch(urlCheck.normalized, {
          method: 'HEAD',
          signal: controller.signal,
        });
        checks.httpStatus = pingRes.status;
        checks.reachable = pingRes.status >= 200 && pingRes.status < 500;
      } catch {
        checks.reachable = false;
      } finally {
        clearTimeout(timer);
      }

      res.json({
        ok: checks.reachable,
        checks,
        messageBn: checks.reachable
          ? `সব সেটিংস সংরক্ষিত আছে এবং PayVerify সার্ভারে সংযোগ সফল হয়েছে (HTTP ${checks.httpStatus})।`
          : 'সেটিংস ফরম্যাট সঠিক ও সংরক্ষিত আছে, তবে PayVerify সার্ভার এই মুহূর্তে সাড়া দেয়নি। Base URL যাচাই করুন।',
      });
    } catch {
      res.status(500).json({
        ok: false,
        errorCode: 'TEST_FAILED',
        messageBn: 'সংযোগ পরীক্ষা চালানো সম্ভব হয়নি।',
      });
    }
  });

  // ---------------------------------------------------------------------------
  // B. SUPER ADMIN — Manual Mark-as-Paid (with mandatory reason & audit log)
  // ---------------------------------------------------------------------------
  app.post('/api/admin/purchases/:purchaseId/mark-paid', async (req, res) => {
    const admin = await verifySuperAdminBearerToken(extractBearer(req));
    if (!admin) {
      res.status(401).json({ ok: false, errorCode: 'ADMIN_UNAUTHORIZED', message: 'অনুমোদিত নয়।' });
      return;
    }

    const purchaseId = String(req.params.purchaseId || '').trim();
    const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim().slice(0, 240) : '';

    if (!/^[a-zA-Z0-9_-]{1,128}$/.test(purchaseId)) {
      res.status(400).json({ ok: false, errorCode: 'INVALID_ID', message: 'সঠিক অর্ডার ID নয়।' });
      return;
    }

    if (reason.length < 3) {
      res.status(400).json({
        ok: false,
        errorCode: 'REASON_REQUIRED',
        message: 'ম্যানুয়াল পেমেন্ট নিশ্চিত করার কারণ লেখা বাধ্যতামূলক (কমপক্ষে ৩ অক্ষর)।',
      });
      return;
    }

    try {
      const { db, uid: svcUid } = await getBackendService();
      const purchaseRef = doc(db, 'purchases', purchaseId);
      const preSnap = await getDoc(purchaseRef);
      if (!preSnap.exists()) {
        res.status(404).json({ ok: false, errorCode: 'NOT_FOUND', message: 'অর্ডারটি পাওয়া যায়নি।' });
        return;
      }

      const preData = preSnap.data();
      const targetUserId = String(preData.userId);
      const userRef = doc(db, 'users', targetUserId);
      const adminSnap = await getDoc(doc(db, 'users', admin.uid));
      const adminName = adminSnap.exists() ? String(adminSnap.data().name || admin.email) : admin.email;

      const ledgerRef = doc(db, 'wallets', targetUserId, 'ledger', randomDocId('man'));
      const auditRef = doc(db, 'paymentAudits', randomDocId('aud'));

      const txResult = await runTransaction(db, async (tx) => {
        const [pSnap, uSnap] = await Promise.all([tx.get(purchaseRef), tx.get(userRef)]);
        if (!pSnap.exists()) throw new Error('NOT_FOUND');
        const p = pSnap.data();

        if (p.status === 'paid') {
          return { alreadyPaid: true, smsCount: Number(p.smsCount || 0) };
        }
        if (!uSnap.exists()) throw new Error('USER_NOT_FOUND');

        const u = uSnap.data();
        const smsCount = Number(p.smsCount || 0);
        const amountBdt = Number(p.amountBdt || 0);
        const nextBalance = Number(u.smsBalance || 0) + smsCount;
        const nextTotalGiven = Number(u.totalCreditsGiven || 0) + smsCount;

        tx.update(purchaseRef, {
          status: 'paid',
          paidAmountBdt: amountBdt,
          paidAt: serverTimestamp(),
          manualMarkReason: reason,
          manualMarkedBy: admin.uid,
          manualMarkedByName: adminName,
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
          userId: targetUserId,
          type: 'credit',
          amount: smsCount,
          balanceAfter: nextBalance,
          reason: `ম্যানুয়াল পেমেন্ট (${p.reference}) — ${reason}`.slice(0, 200),
          createdBy: svcUid,
          createdAt: serverTimestamp(),
        });

        tx.set(auditRef, {
          purchaseId,
          reference: String(p.reference),
          userId: targetUserId,
          userName: String(p.userName || u.name || ''),
          smsCount,
          amountBdt,
          reason,
          adminUid: admin.uid,
          adminName,
          adminEmail: admin.email,
          createdAt: serverTimestamp(),
        });

        return { alreadyPaid: false, smsCount, balanceAfter: nextBalance };
      });

      if (txResult.alreadyPaid) {
        res.status(409).json({
          ok: false,
          errorCode: 'ALREADY_PAID',
          message: 'এই অর্ডারটি ইতিমধ্যেই পরিশোধিত হিসেবে চিহ্নিত আছে।',
        });
        return;
      }

      await writeAdminAudit(db, {
        category: 'money',
        action: 'manual_mark_paid',
        detailBn: `${String(preData.userName || 'গ্রাহক')}-এর ${String(preData.reference || purchaseId)} অর্ডারে ${txResult.smsCount} SMS ম্যানুয়ালি পরিশোধিত চিহ্নিত করা হয়েছে।`,
        reason,
        targetId: purchaseId,
        adminUid: admin.uid,
        adminName,
        adminEmail: admin.email,
      });

      res.json({
        ok: true,
        message: `${txResult.smsCount} SMS গ্রাহকের ওয়ালেটে যোগ হয়েছে এবং অডিট লগ সংরক্ষিত হয়েছে।`,
        ...txResult,
      });
    } catch {
      res.status(500).json({
        ok: false,
        errorCode: 'MANUAL_MARK_FAILED',
        message: 'ম্যানুয়াল পেমেন্ট সম্পন্ন করা সম্ভব হয়নি।',
      });
    }
  });

  // ---------------------------------------------------------------------------
  // C. CUSTOMER CHECKOUT (Plan or Custom Top-Up via PayVerify)
  // ---------------------------------------------------------------------------
  async function executeCheckoutCreation(opts: {
    req: Request;
    res: Response;
    userId: string;
    type: 'plan' | 'topup';
    planId?: string;
    smsCountRaw?: unknown;
    source: 'panel' | 'recharge_link';
    websiteId?: string | null;
    websiteName?: string | null;
    returnPath: string;
  }) {
    const { req, res, userId, type, planId, smsCountRaw, source, websiteId, websiteName, returnPath } = opts;

    try {
      const { db } = await getBackendService();
      const edition = await getEditionModeAndOwner(db);
      if (edition.mode === 'single_user') {
        res.status(403).json({
          ok: false,
          errorCode: 'SINGLE_USER_MODE_ACTIVE',
          message: 'এই সিস্টেমটি Single-User মোডে চালু আছে। প্ল্যান কেনা ও রিচার্জ সুবিধা বন্ধ রয়েছে।',
        });
        return;
      }
      const [userSnap, pubSnap, secretSnap] = await Promise.all([
        getDoc(doc(db, 'users', userId)),
        getDoc(doc(db, 'settings', 'paymentPublic')),
        getDoc(doc(db, 'serverSecrets', 'payverify')),
      ]);

      if (!userSnap.exists()) {
        res.status(404).json({ ok: false, errorCode: 'USER_NOT_FOUND', message: 'অ্যাকাউন্ট পাওয়া যায়নি।' });
        return;
      }
      const userData = userSnap.data();
      if (userData.isActive !== true) {
        res.status(403).json({
          ok: false,
          errorCode: 'ACCOUNT_DISABLED',
          message: 'অ্যাকাউন্টটি নিষ্ক্রিয় রয়েছে। এই মুহূর্তে রিচার্জ করা যাবে না।',
        });
        return;
      }

      const pub = pubSnap.exists() ? pubSnap.data() : {};
      const topUpRateBdt =
        typeof pub.topUpRateBdt === 'number' ? pub.topUpRateBdt : DEFAULT_TOPUP_RATE_BDT;
      const minTopUpSms =
        typeof pub.minTopUpSms === 'number' ? pub.minTopUpSms : DEFAULT_MIN_TOPUP_SMS;

      let smsCount = 0;
      let amountBdt = 0;
      let resolvedPlanId: string | null = null;
      let resolvedPlanName: string | null = null;
      let description = '';

      if (type === 'plan') {
        if (!planId || !/^[a-zA-Z0-9_-]{1,64}$/.test(planId)) {
          res.status(400).json({ ok: false, errorCode: 'INVALID_PLAN', message: 'সঠিক প্ল্যান নির্বাচন করুন।' });
          return;
        }
        const planSnap = await getDoc(doc(db, 'plans', planId));
        if (!planSnap.exists()) {
          res.status(404).json({ ok: false, errorCode: 'PLAN_NOT_FOUND', message: 'নির্বাচিত প্ল্যানটি পাওয়া যায়নি।' });
          return;
        }
        const plan = planSnap.data();
        smsCount = Number(plan.smsCount || 0);
        amountBdt = Number(plan.priceBdt || 0);
        resolvedPlanId = String(plan.id);
        resolvedPlanName = String(plan.name);
        description = `SendX BD ${resolvedPlanName} (${smsCount} SMS)`;
      } else {
        const requestedSms = Math.floor(Number(smsCountRaw));
        if (!Number.isFinite(requestedSms) || requestedSms < minTopUpSms) {
          res.status(400).json({
            ok: false,
            errorCode: 'BELOW_MIN_TOPUP',
            message: `সর্বনিম্ন ${minTopUpSms} SMS টপ-আপ করতে হবে।`,
          });
          return;
        }
        if (requestedSms > 1_000_000) {
          res.status(400).json({
            ok: false,
            errorCode: 'ABOVE_MAX_TOPUP',
            message: 'একবারে সর্বোচ্চ 1,000,000 SMS টপ-আপ করা যাবে।',
          });
          return;
        }
        smsCount = requestedSms;
        amountBdt = calculateTopUpAmountBdt(smsCount, topUpRateBdt);
        description = `SendX BD কাস্টম টপ-আপ (${smsCount} SMS)`;
      }

      const purchaseId = randomDocId('pur');
      const reference = generatePurchaseReference();
      const expiresAtMs = Date.now() + PURCHASE_EXPIRY_MS;
      const origin = resolvePublicOrigin(req);
      const returnUrl = `${origin}${returnPath}${returnPath.includes('?') ? '&' : '?'}payment=return&ref=${encodeURIComponent(reference)}`;
      const webhookUrl = `${origin}/api/payments/payverify/webhook`;

      const pvSecrets = secretSnap.exists() ? secretSnap.data() : {};
      const pvBaseUrl = typeof pvSecrets.baseUrl === 'string' ? pvSecrets.baseUrl.trim() : '';
      const pvStoreKey = typeof pvSecrets.storeKey === 'string' ? pvSecrets.storeKey.trim() : '';

      const pvResult = await createPayVerifyCheckout({
        baseUrl: pvBaseUrl,
        storeKey: pvStoreKey,
        reference,
        amountBdt,
        customerName: String(userData.name || 'Customer'),
        customerEmail: String(userData.email || ''),
        returnUrl,
        webhookUrl,
        description,
      });

      await setDoc(doc(db, 'purchases', purchaseId), {
        reference,
        userId,
        userName: String(userData.name || ''),
        userEmail: String(userData.email || ''),
        type,
        planId: resolvedPlanId,
        planName: resolvedPlanName,
        smsCount,
        amountBdt,
        status: 'payment_pending',
        source,
        websiteId: websiteId ?? null,
        websiteName: websiteName ?? null,
        checkoutUrl: pvResult.checkoutUrl,
        transactionId: null,
        paidAmountBdt: null,
        paidAt: null,
        expiresAt: Timestamp.fromMillis(expiresAtMs),
        manualMarkReason: null,
        manualMarkedBy: null,
        manualMarkedByName: null,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });

      res.status(201).json({
        ok: true,
        purchaseId,
        reference,
        type,
        planName: resolvedPlanName,
        smsCount,
        amountBdt,
        status: 'payment_pending',
        expiresAtMs,
        checkoutUrl: pvResult.checkoutUrl,
        warningBn: pvResult.warningBn,
      });
    } catch {
      res.status(500).json({
        ok: false,
        errorCode: 'CHECKOUT_CREATE_FAILED',
        message: 'পেমেন্ট অর্ডার তৈরি করতে সমস্যা হয়েছে। অনুগ্রহ করে আবার চেষ্টা করুন।',
      });
    }
  }

  app.post('/api/payments/create-checkout', async (req, res) => {
    const user = await verifyCustomerBearerToken(firebaseConfig, extractBearer(req), getBackendService);
    if (!user) {
      res.status(401).json({ ok: false, errorCode: 'UNAUTHORIZED', message: 'আগে লগইন করুন।' });
      return;
    }

    const type = req.body?.type === 'topup' ? 'topup' : 'plan';
    await executeCheckoutCreation({
      req,
      res,
      userId: user.uid,
      type,
      planId: typeof req.body?.planId === 'string' ? req.body.planId.trim() : undefined,
      smsCountRaw: req.body?.smsCount,
      source: 'panel',
      returnPath: '/login/plans',
    });
  });

  // ---------------------------------------------------------------------------
  // D. PAYVERIFY WEBHOOK (Strict Secret Verification + Atomic Idempotent Credit)
  // ---------------------------------------------------------------------------
  app.post('/api/payments/payverify/webhook', async (req: RequestWithRawBody, res) => {
    const rawBody =
      typeof req.rawBody === 'string' ? req.rawBody : JSON.stringify(req.body ?? {});

    try {
      const { db, uid: svcUid } = await getBackendService();
      const secretSnap = await getDoc(doc(db, 'serverSecrets', 'payverify'));
      const configuredSecret =
        secretSnap.exists() && typeof secretSnap.data().webhookSecret === 'string'
          ? secretSnap.data().webhookSecret.trim()
          : '';

      const signatureHeader =
        req.header('x-payverify-signature') ||
        req.header('x-webhook-signature') ||
        req.header('x-signature') ||
        null;
      const directSecretHeader =
        req.header('x-webhook-secret') || req.header('x-payverify-secret') || null;

      const refHintRaw =
        req.body?.reference || req.body?.order_id || req.body?.purchase_ref || null;
      const referenceHint =
        typeof refHintRaw === 'string' ? refHintRaw.trim().slice(0, 64) : null;

      const logRejection = async (reason: string) => {
        try {
          await setDoc(doc(db, 'webhookRejections', randomDocId('wrj')), {
            reason: reason.slice(0, 200),
            referenceHint,
            createdAt: serverTimestamp(),
          });
        } catch {
          // Non-fatal
        }
      };

      if (!configuredSecret) {
        await logRejection('PayVerify Webhook Secret সেট করা নেই');
        res.status(401).json({
          ok: false,
          errorCode: 'WEBHOOK_NOT_CONFIGURED',
          message: 'PayVerify Webhook Secret কনফিগার করা হয়নি।',
        });
        return;
      }

      const verified = verifyIncomingWebhookSecret({
        rawBody,
        configuredSecret,
        signatureHeader,
        directSecretHeader,
      });

      if (!verified) {
        await logRejection('অবৈধ বা অমিল Webhook সিগনেচার');
        res.status(401).json({
          ok: false,
          errorCode: 'INVALID_WEBHOOK_SIGNATURE',
          message: 'Webhook সিগনেচার যাচাই ব্যর্থ হয়েছে।',
        });
        return;
      }

      const incomingStatus = String(req.body?.status || 'paid').trim().toLowerCase();
      if (
        incomingStatus !== 'paid' &&
        incomingStatus !== 'completed' &&
        incomingStatus !== 'success' &&
        incomingStatus !== 'verified'
      ) {
        res.json({ ok: true, ignored: true, reason: 'NON_PAID_STATUS' });
        return;
      }

      const reference = typeof refHintRaw === 'string' ? refHintRaw.trim() : '';
      const rawTxId =
        req.body?.transaction_id || req.body?.trx_id || req.body?.txId || req.body?.transactionId;
      const transactionId = typeof rawTxId === 'string' ? rawTxId.trim().slice(0, 128) : '';
      const paidAmountBdt = Number(
        req.body?.amount ?? req.body?.paid_amount ?? req.body?.amount_bdt ?? NaN
      );

      if (!reference || !transactionId || !Number.isFinite(paidAmountBdt) || paidAmountBdt <= 0) {
        await logRejection('অসম্পূর্ণ পেলোড (reference, transaction_id অথবা amount অনুপস্থিত)');
        res.status(400).json({
          ok: false,
          errorCode: 'INVALID_PAYLOAD',
          message: 'reference, transaction_id এবং amount প্রদান করা আবশ্যক।',
        });
        return;
      }

      const purchaseSnap = await getDocs(
        query(collection(db, 'purchases'), where('reference', '==', reference), limit(1))
      );
      if (purchaseSnap.empty) {
        await logRejection(`অজানা অর্ডার রেফারেন্স (${reference})`);
        res.status(404).json({
          ok: false,
          errorCode: 'PURCHASE_NOT_FOUND',
          message: 'এই রেফারেন্সের কোনো অর্ডার পাওয়া যায়নি।',
        });
        return;
      }

      const purchaseDoc = purchaseSnap.docs[0];
      const purchaseRef = purchaseDoc.ref;
      const targetUserId = String(purchaseDoc.data().userId);
      const userRef = doc(db, 'users', targetUserId);
      const txKey = `tx_${sha256Hex(transactionId).slice(0, 48)}`;
      const processedTxRef = doc(db, 'processedTransactions', txKey);
      const ledgerRef = doc(db, 'wallets', targetUserId, 'ledger', randomDocId('pv'));

      const outcome = await runTransaction(db, async (tx) => {
        const [pSnap, uSnap, processedSnap] = await Promise.all([
          tx.get(purchaseRef),
          tx.get(userRef),
          tx.get(processedTxRef),
        ]);

        if (processedSnap.exists()) {
          return { outcome: 'duplicate_tx' as const };
        }
        if (!pSnap.exists()) {
          return { outcome: 'not_found' as const };
        }
        const p = pSnap.data();
        if (p.status === 'paid') {
          return { outcome: 'already_paid' as const };
        }

        const expiresAtMs = toMillisSafe(p.expiresAt) ?? 0;
        if (expiresAtMs > 0 && isPurchaseExpired(expiresAtMs)) {
          tx.update(purchaseRef, {
            status: 'expired',
            updatedAt: serverTimestamp(),
          });
          return { outcome: 'expired' as const };
        }

        const expectedBdt = Number(p.amountBdt || 0);
        if (!isExactBdtAmountMatch(expectedBdt, paidAmountBdt)) {
          tx.update(purchaseRef, {
            status: 'amount_mismatch',
            paidAmountBdt,
            transactionId,
            updatedAt: serverTimestamp(),
          });
          return { outcome: 'amount_mismatch' as const, expectedBdt, paidAmountBdt };
        }

        if (!uSnap.exists()) {
          return { outcome: 'user_not_found' as const };
        }

        const u = uSnap.data();
        const smsCount = Number(p.smsCount || 0);
        const nextBalance = Number(u.smsBalance || 0) + smsCount;
        const nextTotalGiven = Number(u.totalCreditsGiven || 0) + smsCount;

        tx.set(processedTxRef, {
          transactionId,
          purchaseId: pSnap.id,
          reference,
          amountBdt: paidAmountBdt,
          createdAt: serverTimestamp(),
        });

        tx.update(purchaseRef, {
          status: 'paid',
          transactionId,
          paidAmountBdt,
          paidAt: serverTimestamp(),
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
          userId: targetUserId,
          type: 'credit',
          amount: smsCount,
          balanceAfter: nextBalance,
          reason: `PayVerify পেমেন্ট (${reference} · TrxID: ${transactionId})`.slice(0, 200),
          createdBy: svcUid,
          createdAt: serverTimestamp(),
        });

        return { outcome: 'credited' as const, smsCount, balanceAfter: nextBalance };
      });

      if (outcome.outcome === 'duplicate_tx' || outcome.outcome === 'already_paid') {
        res.json({ ok: true, idempotent: true, credited: false, status: 'paid' });
        return;
      }

      if (outcome.outcome === 'expired') {
        res.json({ ok: true, credited: false, status: 'expired' });
        return;
      }

      if (outcome.outcome === 'amount_mismatch') {
        res.json({ ok: true, credited: false, status: 'amount_mismatch' });
        return;
      }

      if (outcome.outcome === 'credited') {
        res.json({
          ok: true,
          credited: true,
          status: 'paid',
          smsCount: outcome.smsCount,
        });
        return;
      }

      res.status(404).json({ ok: false, errorCode: 'NOT_FOUND', message: 'অর্ডার বা গ্রাহক পাওয়া যায়নি।' });
    } catch {
      res.status(500).json({
        ok: false,
        errorCode: 'WEBHOOK_PROCESSING_ERROR',
        message: 'পেমেন্ট Webhook প্রসেস করতে সমস্যা হয়েছে।',
      });
    }
  });

  // ---------------------------------------------------------------------------
  // E. PUBLIC RECHARGE LINK ROUTES (/recharge/:token — ZERO PII)
  // ---------------------------------------------------------------------------
  app.get('/api/public/recharge/:token', async (req, res) => {
    const token = String(req.params.token || '').trim();
    if (!/^rcg_[a-f0-9]{16,80}$/.test(token)) {
      res.status(404).json({
        ok: false,
        errorCode: 'INVALID_RECHARGE_LINK',
        message: 'রিচার্জ লিংকটি সঠিক নয় বা মেয়াদোত্তীর্ণ।',
      });
      return;
    }

    try {
      const { db } = await getBackendService();
      const edition = await getEditionModeAndOwner(db);
      if (edition.mode === 'single_user') {
        res.status(403).json({
          ok: false,
          errorCode: 'SINGLE_USER_MODE_ACTIVE',
          message: 'এই সিস্টেমটি Single-User মোডে চালু আছে। পাবলিক রিচার্জ লিংক বর্তমানে বন্ধ রয়েছে।',
        });
        return;
      }

      const siteSnap = await getDocs(
        query(collection(db, 'websites'), where('rechargeToken', '==', token), limit(1))
      );
      if (siteSnap.empty) {
        res.status(404).json({
          ok: false,
          errorCode: 'RECHARGE_LINK_NOT_FOUND',
          message: 'এই রিচার্জ লিংকটি বাতিল হয়েছে অথবা পাওয়া যায়নি।',
        });
        return;
      }

      const siteData = siteSnap.docs[0].data();
      const userSnap = await getDoc(doc(db, 'users', String(siteData.userId)));
      if (!userSnap.exists() || userSnap.data().isActive !== true) {
        res.status(403).json({
          ok: false,
          errorCode: 'ACCOUNT_UNAVAILABLE',
          message: 'এই ওয়েবসাইটের অ্যাকাউন্টটি বর্তমানে নিষ্ক্রিয় রয়েছে।',
        });
        return;
      }

      const [plansSnap, pubSnap, brandSnap] = await Promise.all([
        getDocs(query(collection(db, 'plans'), limit(10))),
        getDoc(doc(db, 'settings', 'paymentPublic')),
        getDoc(doc(db, 'settings', 'branding')),
      ]);

      const plans = plansSnap.docs
        .map((d) => {
          const p = d.data();
          return {
            id: String(p.id),
            name: String(p.name),
            smsCount: Number(p.smsCount),
            priceBdt: Number(p.priceBdt),
            isPopular: Boolean(p.isPopular),
            sortOrder: Number(p.sortOrder || 0),
          };
        })
        .sort((a, b) => a.sortOrder - b.sortOrder);

      const pub = pubSnap.exists() ? pubSnap.data() : {};
      const brand = brandSnap.exists() ? brandSnap.data() : {};
      const preset = resolveAccentPreset(
        typeof brand.accentColor === 'string' ? brand.accentColor : undefined
      );
      const safeLogoUrl =
        typeof brand.logoUrl === 'string' && validateBrandLogoValue(brand.logoUrl).valid
          ? brand.logoUrl.trim()
          : null;

      // Strictly ZERO customer PII (no email, no balance, no API key)
      res.json({
        ok: true,
        website: {
          name: String(siteData.name),
          domain: String(siteData.domain),
        },
        plans,
        topUpRateBdt:
          typeof pub.topUpRateBdt === 'number' ? pub.topUpRateBdt : DEFAULT_TOPUP_RATE_BDT,
        minTopUpSms:
          typeof pub.minTopUpSms === 'number' ? pub.minTopUpSms : DEFAULT_MIN_TOPUP_SMS,
        payverifyConfigured: Boolean(pub.payverifyConfigured),
        branding: {
          brandName:
            typeof brand.brandName === 'string' && brand.brandName.trim()
              ? brand.brandName.trim()
              : DEFAULT_BRAND_NAME,
          logoUrl: safeLogoUrl,
          accentColor: preset.primary,
          accentHover: preset.hover,
          accentSoft: preset.soft,
        },
      });
    } catch {
      res.status(500).json({
        ok: false,
        errorCode: 'RECHARGE_LOAD_FAILED',
        message: 'রিচার্জ তথ্য লোড করা সম্ভব হয়নি।',
      });
    }
  });

  app.post('/api/public/recharge/:token/checkout', async (req, res) => {
    const token = String(req.params.token || '').trim();
    if (!/^rcg_[a-f0-9]{16,80}$/.test(token)) {
      res.status(404).json({
        ok: false,
        errorCode: 'INVALID_RECHARGE_LINK',
        message: 'রিচার্জ লিংকটি সঠিক নয়।',
      });
      return;
    }

    try {
      const { db } = await getBackendService();
      const edition = await getEditionModeAndOwner(db);
      if (edition.mode === 'single_user') {
        res.status(403).json({
          ok: false,
          errorCode: 'SINGLE_USER_MODE_ACTIVE',
          message: 'এই সিস্টেমটি Single-User মোডে চালু আছে। পাবলিক রিচার্জ বর্তমানে বন্ধ রয়েছে।',
        });
        return;
      }

      const siteSnap = await getDocs(
        query(collection(db, 'websites'), where('rechargeToken', '==', token), limit(1))
      );
      if (siteSnap.empty) {
        res.status(404).json({
          ok: false,
          errorCode: 'RECHARGE_LINK_NOT_FOUND',
          message: 'এই রিচার্জ লিংকটি বাতিল হয়েছে অথবা পাওয়া যায়নি।',
        });
        return;
      }

      const siteDoc = siteSnap.docs[0];
      const siteData = siteDoc.data();
      const type = req.body?.type === 'topup' ? 'topup' : 'plan';

      await executeCheckoutCreation({
        req,
        res,
        userId: String(siteData.userId),
        type,
        planId: typeof req.body?.planId === 'string' ? req.body.planId.trim() : undefined,
        smsCountRaw: req.body?.smsCount,
        source: 'recharge_link',
        websiteId: siteDoc.id,
        websiteName: String(siteData.name),
        returnPath: `/recharge/${encodeURIComponent(token)}`,
      });
    } catch {
      res.status(500).json({
        ok: false,
        errorCode: 'RECHARGE_CHECKOUT_FAILED',
        message: 'রিচার্জ চেকআউট শুরু করা যায়নি।',
      });
    }
  });

  app.get('/api/public/purchases/:reference/status', async (req, res) => {
    const reference = String(req.params.reference || '').trim();
    if (!/^SXB-[A-Z0-9-]{6,40}$/.test(reference)) {
      res.status(400).json({ ok: false, errorCode: 'INVALID_REFERENCE', message: 'সঠিক রেফারেন্স নয়।' });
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
      let status = String(p.status);
      const expiresAtMs = toMillisSafe(p.expiresAt) ?? 0;

      if (status === 'payment_pending' && expiresAtMs > 0 && isPurchaseExpired(expiresAtMs)) {
        status = 'expired';
        try {
          await updateDoc(pDoc.ref, { status: 'expired', updatedAt: serverTimestamp() });
        } catch {
          // Non-fatal
        }
      }

      // Strictly ZERO customer PII
      res.json({
        ok: true,
        reference: String(p.reference),
        status,
        type: String(p.type),
        planName: p.planName ?? null,
        smsCount: Number(p.smsCount || 0),
        amountBdt: Number(p.amountBdt || 0),
        expiresAtMs,
        paidAt: toIsoSafe(p.paidAt),
      });
    } catch {
      res.status(500).json({ ok: false, errorCode: 'STATUS_FAILED', message: 'অবস্থা জানা যায়নি।' });
    }
  });

  // ---------------------------------------------------------------------------
  // F. CUSTOMER DELIVERY WEBHOOK SETTINGS & TEST (Customer Bearer Auth)
  // ---------------------------------------------------------------------------
  app.post('/api/customer/webhook', async (req, res) => {
    const user = await verifyCustomerBearerToken(firebaseConfig, extractBearer(req), getBackendService);
    if (!user) {
      res.status(401).json({ ok: false, errorCode: 'UNAUTHORIZED', message: 'আগে লগইন করুন।' });
      return;
    }

    const rawUrl = typeof req.body?.url === 'string' ? req.body.url.trim() : '';
    const customSecret = typeof req.body?.secret === 'string' ? req.body.secret.trim() : '';
    const rotateSecret = Boolean(req.body?.rotateSecret);

    let normalizedUrl: string | null = null;
    if (rawUrl) {
      const check = validateSafeExternalUrl(rawUrl);
      if (!check.valid) {
        res.status(400).json({
          ok: false,
          errorCode: 'INVALID_WEBHOOK_URL',
          message: check.reasonBn || 'সঠিক পাবলিক Webhook URL লিখুন।',
        });
        return;
      }
      normalizedUrl = check.normalized;
    }

    if (customSecret && (customSecret.length < 12 || customSecret.length > 128)) {
      res.status(400).json({
        ok: false,
        errorCode: 'INVALID_WEBHOOK_SECRET',
        message: 'Webhook Secret কমপক্ষে ১২ এবং সর্বোচ্চ ১২৮ অক্ষরের হতে হবে।',
      });
      return;
    }

    try {
      const { db } = await getBackendService();
      const secretRef = doc(db, 'serverSecrets', `cwh_${user.uid}`);
      const metaRef = doc(db, 'customerWebhooks', user.uid);

      const [prevSecretSnap, prevMetaSnap] = await Promise.all([
        getDoc(secretRef),
        getDoc(metaRef),
      ]);

      const prevSecret = prevSecretSnap.exists() ? String(prevSecretSnap.data().secret || '') : '';
      const prevMeta = prevMetaSnap.exists() ? prevMetaSnap.data() : {};

      let finalSecret = prevSecret;
      let freshSecret: string | null = null;

      if (rotateSecret) {
        finalSecret = `whsec_${crypto.randomBytes(24).toString('hex')}`;
        freshSecret = finalSecret;
      } else if (customSecret) {
        finalSecret = customSecret;
        freshSecret = finalSecret;
      } else if (!finalSecret && normalizedUrl) {
        finalSecret = `whsec_${crypto.randomBytes(24).toString('hex')}`;
        freshSecret = finalSecret;
      }

      await setDoc(secretRef, {
        userId: user.uid,
        url: normalizedUrl,
        secret: finalSecret,
        updatedAt: serverTimestamp(),
      });

      const maskedSecret = finalSecret ? maskSecretValue(finalSecret) : null;
      await setDoc(metaRef, {
        userId: user.uid,
        url: normalizedUrl,
        maskedSecret,
        secretSavedAt: freshSecret ? serverTimestamp() : prevMeta.secretSavedAt ?? null,
        updatedAt: serverTimestamp(),
      });

      res.json({
        ok: true,
        url: normalizedUrl,
        maskedSecret,
        freshSecret,
        message: 'ডেলিভারি Webhook সেটিংস সংরক্ষিত হয়েছে।',
      });
    } catch {
      res.status(500).json({
        ok: false,
        errorCode: 'WEBHOOK_SAVE_FAILED',
        message: 'Webhook সেটিংস সংরক্ষণ করা সম্ভব হয়নি।',
      });
    }
  });

  app.post('/api/customer/webhook/test', async (req, res) => {
    const user = await verifyCustomerBearerToken(firebaseConfig, extractBearer(req), getBackendService);
    if (!user) {
      res.status(401).json({ ok: false, errorCode: 'UNAUTHORIZED', message: 'আগে লগইন করুন।' });
      return;
    }

    try {
      const { db } = await getBackendService();
      const secretSnap = await getDoc(doc(db, 'serverSecrets', `cwh_${user.uid}`));
      if (!secretSnap.exists()) {
        res.status(400).json({
          ok: false,
          errorCode: 'NO_WEBHOOK',
          message: 'আগে একটি Webhook URL সংরক্ষণ করুন।',
        });
        return;
      }

      const data = secretSnap.data();
      const url = typeof data.url === 'string' ? data.url.trim() : '';
      const secret = typeof data.secret === 'string' ? data.secret.trim() : '';
      const check = validateSafeExternalUrl(url);

      if (!check.valid || !secret) {
        res.status(400).json({
          ok: false,
          errorCode: 'INVALID_WEBHOOK_CONFIG',
          message: 'সঠিক Webhook URL এবং Secret সংরক্ষিত থাকতে হবে।',
        });
        return;
      }

      const testMsgId = `test_${crypto.randomBytes(6).toString('hex')}`;
      const result = await dispatchSignedWebhookWithRetries({
        url: check.normalized,
        secret,
        maxRetries: 0,
        payload: {
          event: 'sms.test',
          messageId: testMsgId,
          to: '01700000000',
          status: 'delivered',
          parts: 1,
          failureReason: null,
          refunded: false,
          timestamp: new Date().toISOString(),
        },
        onAttempt: async (attempt) => {
          try {
            await setDoc(doc(db, 'customerWebhookLogs', randomDocId('whl')), {
              userId: user.uid,
              messageId: testMsgId,
              event: 'sms.test',
              url: check.normalized,
              attempt: attempt.attempt,
              ok: attempt.ok,
              httpStatus: attempt.httpStatus,
              errorMessage: attempt.errorMessage,
              createdAt: serverTimestamp(),
            });
          } catch {
            // Non-fatal
          }
        },
      });

      const first = result.attempts[0];
      res.json({
        ok: result.delivered,
        delivered: result.delivered,
        httpStatus: first?.httpStatus ?? null,
        errorMessage: first?.errorMessage ?? null,
        messageBn: result.delivered
          ? `টেস্ট Webhook সফলভাবে পৌঁছেছে (HTTP ${first?.httpStatus})।`
          : `টেস্ট Webhook ব্যর্থ হয়েছে: ${first?.errorMessage || 'সার্ভার সাড়া দেয়নি'}।`,
      });
    } catch {
      res.status(500).json({
        ok: false,
        errorCode: 'WEBHOOK_TEST_FAILED',
        messageBn: 'টেস্ট Webhook পাঠানো সম্ভব হয়নি।',
      });
    }
  });

  // ---------------------------------------------------------------------------
  // G. CUSTOMER SEND API v1 (Bearer API Key Auth)
  // ---------------------------------------------------------------------------
  app.get('/api/v1/balance', async (req, res) => {
    const ctx = await authenticateCustomerApiKey(req, res);
    if (!ctx) return;

    res.json({
      ok: true,
      smsBalance: Number(ctx.userData.smsBalance || 0),
      planName: ctx.userData.planName ?? null,
      isActive: Boolean(ctx.userData.isActive),
      totalSent: Number(ctx.userData.totalSent || 0),
      totalPending: Number(ctx.userData.totalPending || 0),
    });
  });

  app.get('/api/v1/sms/status/:id', async (req, res) => {
    const ctx = await authenticateCustomerApiKey(req, res);
    if (!ctx) return;

    const msgId = String(req.params.id || '').trim();
    if (!/^[a-zA-Z0-9_-]{1,128}$/.test(msgId)) {
      res.status(400).json({ ok: false, errorCode: 'INVALID_ID', message: 'সঠিক message ID দিন।' });
      return;
    }

    try {
      const msgSnap = await getDoc(doc(ctx.db, 'messages', msgId));
      if (!msgSnap.exists() || msgSnap.data().userId !== ctx.userId) {
        res.status(404).json({
          ok: false,
          errorCode: 'MESSAGE_NOT_FOUND',
          message: 'এই ID-এর কোনো SMS আপনার অ্যাকাউন্টে পাওয়া যায়নি।',
        });
        return;
      }

      const m = msgSnap.data();
      res.json({
        ok: true,
        message: {
          id: msgSnap.id,
          to: String(m.recipient),
          status: String(m.status),
          parts: Number(m.parts || 1),
          encoding: String(m.encoding || 'gsm'),
          priority: String(m.priority || 'normal'),
          smsType: String(m.smsType || 'alert'),
          websiteName: m.websiteName ?? null,
          failureReason: m.failureReason ?? null,
          refunded: Boolean(m.refunded),
          createdAt: toIsoSafe(m.createdAt),
          sentAt: toIsoSafe(m.sentAt),
          deliveredAt: toIsoSafe(m.deliveredAt),
          failedAt: toIsoSafe(m.failedAt),
        },
      });
    } catch {
      res.status(500).json({
        ok: false,
        errorCode: 'STATUS_LOOKUP_FAILED',
        message: 'SMS অবস্থা যাচাই করা যায়নি।',
      });
    }
  });

  app.post('/api/v1/sms/send', async (req, res) => {
    const ctx = await authenticateCustomerApiKey(req, res);
    if (!ctx) return;

    const toRaw = typeof req.body?.to === 'string' || typeof req.body?.to === 'number'
      ? String(req.body.to).trim()
      : '';
    const messageRaw = typeof req.body?.message === 'string' ? req.body.message.trim() : '';
    const websiteIdRaw = typeof req.body?.websiteId === 'string' ? req.body.websiteId.trim() : '';
    const idemRaw = (
      req.header('Idempotency-Key') ||
      (typeof req.body?.idempotencyKey === 'string' ? req.body.idempotencyKey : '')
    ).trim();

    const phoneCheck = canonicalizeBdPhone(toRaw);
    if (!phoneCheck.valid) {
      res.status(400).json({
        ok: false,
        errorCode: 'INVALID_PHONE',
        message: 'সঠিক বাংলাদেশী মোবাইল নম্বর দিন (যেমন: 01712345678)।',
      });
      return;
    }

    if (!messageRaw || messageRaw.length > 1000) {
      res.status(400).json({
        ok: false,
        errorCode: 'INVALID_MESSAGE',
        message: 'SMS বার্তা ১ থেকে ১০০০ অক্ষরের মধ্যে হতে হবে।',
      });
      return;
    }

    const analysis = analyzeSmsText(messageRaw);
    if (analysis.parts <= 0 || analysis.parts > 20) {
      res.status(400).json({
        ok: false,
        errorCode: 'MESSAGE_TOO_LONG',
        message: 'SMS বার্তাটি অনুমোদিত সীমার চেয়ে বড়।',
      });
      return;
    }

    const { smsType, priority } = resolveSmsPriority(req.body?.type);

    try {
      const singleUserGate = await evaluateSingleUserSendOnServer(
        ctx.db,
        ctx.userId,
        String(ctx.userData.role || 'customer')
      );
      if (!singleUserGate.allowed) {
        res.status(403).json({
          ok: false,
          errorCode: singleUserGate.errorCode || 'SINGLE_USER_SEND_BLOCKED',
          message: singleUserGate.reasonBn || 'এই মুহূর্তে SMS পাঠানো বন্ধ আছে।',
        });
        return;
      }

      let resolvedWebsiteId: string | null = null;
      let resolvedWebsiteName: string | null = null;
      if (websiteIdRaw && /^[a-zA-Z0-9_-]{1,128}$/.test(websiteIdRaw)) {
        const wSnap = await getDoc(doc(ctx.db, 'websites', websiteIdRaw));
        if (wSnap.exists() && wSnap.data().userId === ctx.userId) {
          resolvedWebsiteId = wSnap.id;
          resolvedWebsiteName = String(wSnap.data().name);
        }
      }

      const abuseCheck = await enforceAbusePreSendCheck({
        db: ctx.db,
        userId: ctx.userId,
        isSingleUserOwner: singleUserGate.skipWalletDeduction,
        smsType,
        priority,
        recipients: [phoneCheck.normalized],
        getPhone: (p) => p,
        computeTotalPartsForKept: () => analysis.parts,
        sampleBodyText: messageRaw,
        isCampaignOrBulk: false,
        accountCreatedAtMs: toMillisSafe(ctx.userData.createdAt),
        totalSentCount: Number(ctx.userData.totalSent || 0),
      });

      if (!abuseCheck.ok) {
        res.status(abuseCheck.httpStatus).json({
          ok: false,
          errorCode: abuseCheck.errorCode,
          message: abuseCheck.messageBn,
        });
        return;
      }

      if (abuseCheck.heldForApproval) {
        const campId = randomDocId('cmp');
        const userRefHold = doc(ctx.db, 'users', ctx.userId);
        const ledgerRefHold = doc(ctx.db, 'wallets', ctx.userId, 'ledger', randomDocId('hold'));
        const skipWalletHold = singleUserGate.skipWalletDeduction;

        const holdTx = await runTransaction(ctx.db, async (tx) => {
          const uSnap = await tx.get(userRefHold);
          if (!uSnap.exists()) throw new Error('ACCOUNT_NOT_FOUND');
          const u = uSnap.data();
          if (u.isActive !== true) throw new Error('ACCOUNT_DISABLED');
          const curBal = Number(u.smsBalance || 0);
          if (!skipWalletHold && curBal < analysis.parts) {
            throw new Error(`INSUFFICIENT_BALANCE:${curBal}`);
          }
          const nextBal = skipWalletHold ? curBal : curBal - analysis.parts;
          if (!skipWalletHold) {
            tx.update(userRefHold, { smsBalance: nextBal, updatedAt: serverTimestamp() });
            tx.set(ledgerRefHold, {
              userId: ctx.userId,
              type: 'debit',
              amount: analysis.parts,
              balanceAfter: nextBal,
              reason: `API পর্যালোচনার জন্য রিজার্ভ (${phoneCheck.normalized})`,
              createdBy: ctx.svcUid,
              createdAt: serverTimestamp(),
            });
          }
          tx.set(doc(ctx.db, 'campaigns', campId), {
            userId: ctx.userId,
            userName: String(u.name || ''),
            name: `API বার্তা (${phoneCheck.normalized})`,
            templateId: null,
            messageBody: messageRaw,
            selectedGroupIds: [],
            selectedContactIds: [],
            pastedNumbersText: phoneCheck.normalized,
            mode: 'now',
            status: 'pending_approval',
            singleUserMode: skipWalletHold,
            totalRecipients: 1,
            optedOutExcludedCount: 0,
            globalOptOutExcludedCount: 0,
            duplicatesRemoved: 0,
            totalParts: analysis.parts,
            reservedParts: skipWalletHold ? 0 : analysis.parts,
            pendingCount: 0,
            sentCount: 0,
            deliveredCount: 0,
            failedCount: 0,
            scheduledAtMs: null,
            queuedAt: null,
            cancelledAt: null,
            failureReason: null,
            matchedBlockedWord: abuseCheck.matchedBlockedWord,
            approvalReasonBn: abuseCheck.approvalReasonBn,
            rejectionReasonBn: null,
            proposedReducedCount: null,
            approvedBy: null,
            recipientsSnapshot: [
              {
                phone: phoneCheck.normalized,
                name: phoneCheck.normalized,
                renderedText: messageRaw,
                encoding: analysis.encoding,
                charCount: analysis.charCount,
                parts: analysis.parts,
              },
            ],
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
          return { balanceAfter: nextBal };
        });

        res.status(202).json({
          ok: true,
          heldForApproval: true,
          campaignId: campId,
          status: 'pending_approval',
          parts: analysis.parts,
          ...(skipWalletHold ? { singleUserMode: true } : { balanceAfter: holdTx.balanceAfter }),
          message:
            abuseCheck.approvalReasonBn ||
            'বার্তাটি পর্যালোচনার জন্য অ্যাডমিন অনুমোদনের অপেক্ষায় রয়েছে।',
        });
        return;
      }

      const idemDocId = idemRaw
        ? `idm_${sha256Hex(`${ctx.userId}:send:${idemRaw}`).slice(0, 48)}`
        : null;
      const idemRef = idemDocId ? doc(ctx.db, 'apiIdempotency', idemDocId) : null;

      if (idemRef) {
        const existingIdem = await getDoc(idemRef);
        if (existingIdem.exists()) {
          res.status(200).json({
            ...(existingIdem.data().response as Record<string, unknown>),
            idempotent: true,
          });
          return;
        }
      }

      const userRef = doc(ctx.db, 'users', ctx.userId);
      const msgId = randomDocId('msg');
      const msgRef = doc(ctx.db, 'messages', msgId);
      const ledgerRef = doc(ctx.db, 'wallets', ctx.userId, 'ledger', randomDocId('api'));
      const skipWallet = singleUserGate.skipWalletDeduction;

      const txRes = await runTransaction(ctx.db, async (tx) => {
        if (idemRef) {
          const idSnap = await tx.get(idemRef);
          if (idSnap.exists()) {
            return { cached: idSnap.data().response as Record<string, unknown> };
          }
        }

        const uSnap = await tx.get(userRef);
        if (!uSnap.exists()) throw new Error('ACCOUNT_NOT_FOUND');
        const u = uSnap.data();
        if (u.isActive !== true) throw new Error('ACCOUNT_DISABLED');

        const curBalance = Number(u.smsBalance || 0);
        if (!skipWallet && curBalance < analysis.parts) {
          throw new Error(`INSUFFICIENT_BALANCE:${curBalance}`);
        }

        const balanceAfter = skipWallet ? curBalance : curBalance - analysis.parts;
        const nextPending = Number(u.totalPending || 0) + 1;

        tx.update(userRef, {
          ...(skipWallet ? {} : { smsBalance: balanceAfter }),
          totalPending: nextPending,
          updatedAt: serverTimestamp(),
        });

        tx.set(msgRef, {
          userId: ctx.userId,
          userName: String(u.name || ''),
          websiteId: resolvedWebsiteId,
          websiteName: resolvedWebsiteName,
          smsType,
          source: 'api',
          priority,
          recipient: phoneCheck.normalized,
          text: messageRaw,
          encoding: analysis.encoding,
          charCount: analysis.charCount,
          parts: analysis.parts,
          status: 'pending',
          refunded: false,
          stuckReturnCount: 0,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });

        if (!skipWallet) {
          tx.set(ledgerRef, {
            userId: ctx.userId,
            type: 'debit',
            amount: analysis.parts,
            balanceAfter,
            reason: `API SMS (${phoneCheck.normalized} — ${analysis.parts} পার্ট)`,
            createdBy: ctx.svcUid,
            createdAt: serverTimestamp(),
          });
        }

        const payload: Record<string, unknown> = {
          ok: true,
          messageId: msgId,
          to: phoneCheck.normalized,
          status: 'pending',
          parts: analysis.parts,
          encoding: analysis.encoding,
          smsType,
          priority,
          ...(skipWallet ? { singleUserMode: true } : { balanceAfter }),
        };

        if (idemRef) {
          tx.set(idemRef, {
            userId: ctx.userId,
            response: payload,
            createdAt: serverTimestamp(),
          });
        }

        return { payload };
      });

      if ('cached' in txRes && txRes.cached) {
        res.status(200).json({ ...txRes.cached, idempotent: true });
        return;
      }

      res.status(201).json(txRes.payload);
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      if (msg.startsWith('INSUFFICIENT_BALANCE:')) {
        const cur = msg.split(':')[1] || '0';
        res.status(402).json({
          ok: false,
          errorCode: 'INSUFFICIENT_BALANCE',
          message: `পর্যাপ্ত SMS ব্যালেন্স নেই। প্রয়োজন ${analysis.parts} SMS, বর্তমান ব্যালেন্স ${cur} SMS।`,
        });
        return;
      }
      if (msg === 'ACCOUNT_DISABLED') {
        res.status(403).json({
          ok: false,
          errorCode: 'ACCOUNT_DISABLED',
          message: 'অ্যাকাউন্টটি নিষ্ক্রিয় রয়েছে।',
        });
        return;
      }
      res.status(500).json({
        ok: false,
        errorCode: 'SEND_FAILED',
        message: 'SMS কিউ করতে সমস্যা হয়েছে।',
      });
    }
  });

  app.post('/api/v1/sms/bulk', async (req, res) => {
    const ctx = await authenticateCustomerApiKey(req, res);
    if (!ctx) return;

    const recipientCheck = prepareBulkRecipients(req.body?.to);
    if (!recipientCheck.valid) {
      res.status(400).json({
        ok: false,
        errorCode: recipientCheck.errorCode || 'INVALID_RECIPIENTS',
        message: recipientCheck.errorBn || 'প্রাপক তালিকা সঠিক নয়।',
        invalidRecipients: recipientCheck.invalidRecipients.slice(0, 10),
      });
      return;
    }

    const messageRaw = typeof req.body?.message === 'string' ? req.body.message.trim() : '';
    if (!messageRaw || messageRaw.length > 1000) {
      res.status(400).json({
        ok: false,
        errorCode: 'INVALID_MESSAGE',
        message: 'SMS বার্তা ১ থেকে ১০০০ অক্ষরের মধ্যে হতে হবে।',
      });
      return;
    }

    const cost = calculateBulkSmsCost(recipientCheck.uniqueRecipients.length, messageRaw);
    if (cost.parts <= 0 || cost.parts > 20) {
      res.status(400).json({
        ok: false,
        errorCode: 'MESSAGE_TOO_LONG',
        message: 'SMS বার্তাটি অনুমোদিত সীমার চেয়ে বড়।',
      });
      return;
    }

    const { smsType, priority } = resolveSmsPriority(req.body?.type ?? 'campaign');
    const websiteIdRaw = typeof req.body?.websiteId === 'string' ? req.body.websiteId.trim() : '';
    const idemRaw = (
      req.header('Idempotency-Key') ||
      (typeof req.body?.idempotencyKey === 'string' ? req.body.idempotencyKey : '')
    ).trim();

    try {
      const singleUserGate = await evaluateSingleUserSendOnServer(
        ctx.db,
        ctx.userId,
        String(ctx.userData.role || 'customer')
      );
      if (!singleUserGate.allowed) {
        res.status(403).json({
          ok: false,
          errorCode: singleUserGate.errorCode || 'SINGLE_USER_SEND_BLOCKED',
          message: singleUserGate.reasonBn || 'এই মুহূর্তে SMS পাঠানো বন্ধ আছে।',
        });
        return;
      }

      let resolvedWebsiteId: string | null = null;
      let resolvedWebsiteName: string | null = null;
      if (websiteIdRaw && /^[a-zA-Z0-9_-]{1,128}$/.test(websiteIdRaw)) {
        const wSnap = await getDoc(doc(ctx.db, 'websites', websiteIdRaw));
        if (wSnap.exists() && wSnap.data().userId === ctx.userId) {
          resolvedWebsiteId = wSnap.id;
          resolvedWebsiteName = String(wSnap.data().name);
        }
      }

      const abuseCheck = await enforceAbusePreSendCheck({
        db: ctx.db,
        userId: ctx.userId,
        isSingleUserOwner: singleUserGate.skipWalletDeduction,
        smsType,
        priority,
        recipients: recipientCheck.uniqueRecipients,
        getPhone: (p) => p,
        computeTotalPartsForKept: (kept) => kept.length * cost.parts,
        sampleBodyText: messageRaw,
        isCampaignOrBulk: true,
        accountCreatedAtMs: toMillisSafe(ctx.userData.createdAt),
        totalSentCount: Number(ctx.userData.totalSent || 0),
      });

      if (!abuseCheck.ok) {
        res.status(abuseCheck.httpStatus).json({
          ok: false,
          errorCode: abuseCheck.errorCode,
          message: abuseCheck.messageBn,
        });
        return;
      }

      const finalRecipients = abuseCheck.keptRecipients;
      const finalTotalParts = finalRecipients.length * cost.parts;

      if (abuseCheck.heldForApproval) {
        const campId = randomDocId('cmp');
        const userRefHold = doc(ctx.db, 'users', ctx.userId);
        const ledgerRefHold = doc(ctx.db, 'wallets', ctx.userId, 'ledger', randomDocId('blkhold'));
        const skipWalletHold = singleUserGate.skipWalletDeduction;

        const holdTx = await runTransaction(ctx.db, async (tx) => {
          const uSnap = await tx.get(userRefHold);
          if (!uSnap.exists()) throw new Error('ACCOUNT_NOT_FOUND');
          const u = uSnap.data();
          if (u.isActive !== true) throw new Error('ACCOUNT_DISABLED');
          const curBal = Number(u.smsBalance || 0);
          if (!skipWalletHold && curBal < finalTotalParts) {
            throw new Error(`INSUFFICIENT_BALANCE:${curBal}`);
          }
          const nextBal = skipWalletHold ? curBal : curBal - finalTotalParts;
          if (!skipWalletHold) {
            tx.update(userRefHold, { smsBalance: nextBal, updatedAt: serverTimestamp() });
            tx.set(ledgerRefHold, {
              userId: ctx.userId,
              type: 'debit',
              amount: finalTotalParts,
              balanceAfter: nextBal,
              reason: `API বাল্ক পর্যালোচনার রিজার্ভ (${finalRecipients.length}টি নম্বর)`,
              createdBy: ctx.svcUid,
              createdAt: serverTimestamp(),
            });
          }
          tx.set(doc(ctx.db, 'campaigns', campId), {
            userId: ctx.userId,
            userName: String(u.name || ''),
            name: `API বাল্ক (${finalRecipients.length} প্রাপক)`,
            templateId: null,
            messageBody: messageRaw,
            selectedGroupIds: [],
            selectedContactIds: [],
            pastedNumbersText: finalRecipients.join(', '),
            mode: 'now',
            status: 'pending_approval',
            singleUserMode: skipWalletHold,
            totalRecipients: finalRecipients.length,
            optedOutExcludedCount: 0,
            globalOptOutExcludedCount: abuseCheck.globalOptOutExcludedCount,
            duplicatesRemoved: recipientCheck.duplicatesRemoved,
            totalParts: finalTotalParts,
            reservedParts: skipWalletHold ? 0 : finalTotalParts,
            pendingCount: 0,
            sentCount: 0,
            deliveredCount: 0,
            failedCount: 0,
            scheduledAtMs: null,
            queuedAt: null,
            cancelledAt: null,
            failureReason: null,
            matchedBlockedWord: abuseCheck.matchedBlockedWord,
            approvalReasonBn: abuseCheck.approvalReasonBn,
            rejectionReasonBn: null,
            proposedReducedCount: null,
            approvedBy: null,
            recipientsSnapshot: finalRecipients.map((p) => ({
              phone: p,
              name: p,
              renderedText: messageRaw,
              encoding: cost.encoding,
              charCount: cost.charCount,
              parts: cost.parts,
            })),
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
          return { balanceAfter: nextBal };
        });

        res.status(202).json({
          ok: true,
          heldForApproval: true,
          campaignId: campId,
          status: 'pending_approval',
          queuedCount: 0,
          pendingRecipients: finalRecipients.length,
          globalOptOutExcludedCount: abuseCheck.globalOptOutExcludedCount,
          totalParts: finalTotalParts,
          ...(skipWalletHold ? { singleUserMode: true } : { balanceAfter: holdTx.balanceAfter }),
          message:
            abuseCheck.approvalReasonBn ||
            'বাল্ক বার্তাটি অ্যাডমিন অনুমোদনের জন্য অপেক্ষমাণ রয়েছে।',
        });
        return;
      }

      const idemDocId = idemRaw
        ? `idm_${sha256Hex(`${ctx.userId}:bulk:${idemRaw}`).slice(0, 48)}`
        : null;
      const idemRef = idemDocId ? doc(ctx.db, 'apiIdempotency', idemDocId) : null;

      if (idemRef) {
        const existingIdem = await getDoc(idemRef);
        if (existingIdem.exists()) {
          res.status(200).json({
            ...(existingIdem.data().response as Record<string, unknown>),
            idempotent: true,
          });
          return;
        }
      }

      const userRef = doc(ctx.db, 'users', ctx.userId);
      const ledgerRef = doc(ctx.db, 'wallets', ctx.userId, 'ledger', randomDocId('blk'));
      const messageIds = finalRecipients.map(() => randomDocId('msg'));
      const skipWallet = singleUserGate.skipWalletDeduction;

      // Reserve full balance + ledger + idempotency atomically in 1 transaction (wallet skipped in Single-User owner mode)
      const txResult = await runTransaction(ctx.db, async (tx) => {
        if (idemRef) {
          const idSnap = await tx.get(idemRef);
          if (idSnap.exists()) {
            return { cached: idSnap.data().response as Record<string, unknown> };
          }
        }

        const uSnap = await tx.get(userRef);
        if (!uSnap.exists()) throw new Error('ACCOUNT_NOT_FOUND');
        const u = uSnap.data();
        if (u.isActive !== true) throw new Error('ACCOUNT_DISABLED');

        const curBalance = Number(u.smsBalance || 0);
        if (!skipWallet && curBalance < finalTotalParts) {
          throw new Error(`INSUFFICIENT_BALANCE:${curBalance}`);
        }

        const balanceAfter = skipWallet ? curBalance : curBalance - finalTotalParts;
        const nextPending = Number(u.totalPending || 0) + finalRecipients.length;

        tx.update(userRef, {
          ...(skipWallet ? {} : { smsBalance: balanceAfter }),
          totalPending: nextPending,
          updatedAt: serverTimestamp(),
        });

        if (!skipWallet) {
          tx.set(ledgerRef, {
            userId: ctx.userId,
            type: 'debit',
            amount: finalTotalParts,
            balanceAfter,
            reason: `বাল্ক API SMS (${finalRecipients.length}টি নম্বর × ${cost.parts} পার্ট)`,
            createdBy: ctx.svcUid,
            createdAt: serverTimestamp(),
          });
        }

        const payload: Record<string, unknown> = {
          ok: true,
          queuedCount: finalRecipients.length,
          duplicatesRemoved: recipientCheck.duplicatesRemoved,
          globalOptOutExcludedCount: abuseCheck.globalOptOutExcludedCount,
          partsPerMessage: cost.parts,
          totalParts: finalTotalParts,
          encoding: cost.encoding,
          smsType,
          priority,
          ...(skipWallet ? { singleUserMode: true } : { balanceAfter }),
          messageIds,
        };

        if (idemRef) {
          tx.set(idemRef, {
            userId: ctx.userId,
            response: payload,
            createdAt: serverTimestamp(),
          });
        }

        return { payload, userName: String(u.name || '') };
      });

      if ('cached' in txResult && txResult.cached) {
        res.status(200).json({ ...txResult.cached, idempotent: true });
        return;
      }

      // Write queued message docs in chunked batches (max 250 per batch)
      const CHUNK_SIZE = 250;
      for (let i = 0; i < finalRecipients.length; i += CHUNK_SIZE) {
        const batch = writeBatch(ctx.db);
        const slice = finalRecipients.slice(i, i + CHUNK_SIZE);
        for (let j = 0; j < slice.length; j += 1) {
          const idx = i + j;
          batch.set(doc(ctx.db, 'messages', messageIds[idx]), {
            userId: ctx.userId,
            userName: txResult.userName,
            websiteId: resolvedWebsiteId,
            websiteName: resolvedWebsiteName,
            smsType,
            source: 'api',
            priority,
            recipient: slice[j],
            text: messageRaw,
            encoding: cost.encoding,
            charCount: cost.charCount,
            parts: cost.parts,
            status: 'pending',
            refunded: false,
            stuckReturnCount: 0,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        }
        await batch.commit();
      }

      res.status(201).json(txResult.payload);
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      if (msg.startsWith('INSUFFICIENT_BALANCE:')) {
        const cur = msg.split(':')[1] || '0';
        res.status(402).json({
          ok: false,
          errorCode: 'INSUFFICIENT_BALANCE',
          message: `পর্যাপ্ত SMS ব্যালেন্স নেই। এই বাল্ক ব্যাচে ${cost.totalParts} SMS প্রয়োজন, কিন্তু আপনার ব্যালেন্স ${cur} SMS। কোনো SMS কিউ করা হয়নি।`,
        });
        return;
      }
      if (msg === 'ACCOUNT_DISABLED') {
        res.status(403).json({
          ok: false,
          errorCode: 'ACCOUNT_DISABLED',
          message: 'অ্যাকাউন্টটি নিষ্ক্রিয় রয়েছে।',
        });
        return;
      }
      res.status(500).json({
        ok: false,
        errorCode: 'BULK_SEND_FAILED',
        message: 'বাল্ক SMS কিউ করতে সমস্যা হয়েছে।',
      });
    }
  });
}
