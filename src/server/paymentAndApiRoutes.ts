import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import net from 'node:net';
import type { Express, Request, Response } from 'express';
import { deleteApp, initializeApp, type FirebaseApp } from 'firebase/app';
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
  increment,
  limit,
  query,
  runTransaction,
  serverTimestamp,
  setDoc,
  setLogLevel,
  terminate,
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
  DEFAULT_SENDX_PAYVERIFY_WEBHOOK_URL,
  DEFAULT_TOPUP_RATE_BDT,
  dispatchSignedWebhookWithRetries,
  isExactBdtAmountMatch,
  isPayVerifyConnected,
  isPurchaseExpired,
  maskSecretValue,
  mergePayVerifySettingsUpdate,
  prepareBulkRecipients,
  PURCHASE_EXPIRY_MS,
  resolveSmsPriority,
  signWebhookPayload,
  validateSafeExternalUrl,
  verifyIncomingWebhookSecret,
} from '../utils/paymentApiRules';
import {
  classifyApiKeyPrefix,
  classifySandboxTestNumber,
  classifyWebhookFailure,
  maskPhonePreview,
  maskWebhookSignaturePreview,
  resolveEffectiveSandboxStatus,
  SANDBOX_FIXED_BALANCE,
  sanitizeWebhookBodyPreview,
} from '../utils/prompt12Rules';
import {
  CLAIM_WINDOW_MS,
  normalizeTrxId,
} from '../utils/checkoutRecoveryRules';
import {
  buildCheckoutDedupeSignature,
  buildPayVerifySessionEndpoints,
  canReuseFailedCheckoutRecord,
  extractPayVerifyCheckoutUrl,
  getPayVerifyConfigMissingError,
  hasRealPendingCheckoutSession,
  mapPayVerifyHttpFailureToBangla,
  mergeSavedPayVerifyConfig,
  PAYMENT_UPSTREAM_TIMEOUT_MS,
  type ResolvedPayVerifyConfig,
} from '../utils/checkoutSessionRules';
import { APP_ENVIRONMENT } from '../config/firebaseConfig';
import {
  buildCheckoutReturnUrls,
  DEFAULT_PRODUCTION_FRONTEND_URL,
  DEFAULT_TEST_FRONTEND_URL,
  isEnvironmentHeaderMismatch,
  isForbiddenCheckoutReturnHost,
  isPurchaseEnvironmentMismatch,
  isWorkersDevHostname,
  normalizeHostname,
  resolveCheckoutEnvironmentOverride,
  resolveFrontendOriginForCheckout,
  SENDX_ENV_HEADER,
} from '../utils/environmentRules';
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
import { validateMandatoryReason } from '../utils/prompt09Rules';
import {
  buildManualOrderReference,
  isPurchaseManual,
  isPurchaseManuallyMarkable,
  validateManualMarkPaidInput,
  validateManualOrderInput,
  validateManualReverseInput,
} from '../utils/adminManualOrderRules';
import type {
  CheckoutReturnSessionDiagnostic,
  PlanRecord,
  PurchaseRecord,
  RechargePackageRecord,
} from '../types/models';
import { writeAdminAudit } from './prompt05Routes';
import { enforceAbusePreSendCheck } from './prompt08Routes';
import { requireAdminActorOrSend } from './prompt09Routes';
import { getLiveSecuritySettings, resolveCanonicalBaseUrlForRequest } from './prompt11Routes';
import {
  checkTenantOperationalSendGate,
  checkTenantWebsiteLimitGate,
  getTenantAndLicenceContext,
  getTenantSettingDoc,
  recordCrossTenantProbeAnd404,
  resolveRequestTenantContext,
  setTenantSettingDoc,
} from './prompt13Routes';
import { evaluateTenantBoundary, normalizeTenantId } from '../utils/prompt13Rules';

export interface ServerFirebaseConfig {
  apiKey: string;
  authDomain: string;
  projectId: string;
  storageBucket: string;
  messagingSenderId: string;
  appId: string;
  measurementId?: string;
}

export interface RequestWithRawBody extends Request {
  rawBody?: string;
}

export interface BackendServiceContext {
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

export function resolveCheckoutFrontendOrigin(
  req: Request,
  canonicalOrigin?: string | null,
  payVerifyBaseUrl?: string | null
): string {
  const body =
    req.body && typeof req.body === 'object'
      ? (req.body as Record<string, unknown>)
      : {};
  const explicitOrigin =
    typeof body.frontendOrigin === 'string' && body.frontendOrigin.trim()
      ? body.frontendOrigin.trim()
      : typeof body.returnBaseUrl === 'string' && body.returnBaseUrl.trim()
        ? body.returnBaseUrl.trim()
        : typeof body.successUrl === 'string' && body.successUrl.trim()
          ? body.successUrl.trim()
          : null;

  const extraProdHostnames =
    process.env.PROD_HOSTNAMES || process.env.VITE_PROD_HOSTNAMES || null;
  const effectiveEnv = resolveCheckoutEnvironmentOverride({
    serverEnv: APP_ENVIRONMENT,
    explicitEnvRaw: process.env.APP_ENV || process.env.SENDX_ENV || null,
    explicitOrigin,
    requestOriginHeader: req.header('origin') ?? null,
    refererHeader: req.header('referer') ?? null,
    extraProdHostnames,
  });

  return resolveFrontendOriginForCheckout({
    env: effectiveEnv,
    explicitOrigin,
    requestOriginHeader: req.header('origin') ?? null,
    refererHeader: req.header('referer') ?? null,
    canonicalUrl:
      canonicalOrigin && !isForbiddenCheckoutReturnHost(canonicalOrigin, payVerifyBaseUrl)
        ? canonicalOrigin
        : null,
    appUrl: process.env.APP_URL ?? null,
    payVerifyBaseUrl,
    requestHost: req.get('host') ?? null,
    requestProto: req.header('x-forwarded-proto') || req.protocol || null,
    extraProdHostnames,
  });
}

export async function logAdminPaymentSessionDiagnostic(
  db: Firestore,
  params: {
    tenantId?: string | null;
    reference: string;
    purchaseType: 'plan' | 'topup' | 'package' | 'guest_plan';
    source: string;
    frontendOrigin: string;
    returnUrl: string;
    successUrl: string;
    failUrl: string;
    cancelUrl: string;
    canonicalUrlUsed?: string | null;
    payVerifyBaseUrl?: string | null;
    payverifySessionOk: boolean;
    payverifyHttpStatus: number | null;
    errorCode: string | null;
  }
): Promise<void> {
  const nowMs = Date.now();
  const payload: CheckoutReturnSessionDiagnostic = {
    reference: params.reference,
    purchaseType: params.purchaseType,
    source: params.source,
    environment:
      normalizeHostname(params.frontendOrigin) === normalizeHostname(DEFAULT_PRODUCTION_FRONTEND_URL) ||
      APP_ENVIRONMENT === 'production'
        ? 'production'
        : 'test',
    frontendOrigin: params.frontendOrigin,
    returnUrl: params.returnUrl,
    successUrl: params.successUrl,
    failUrl: params.failUrl,
    cancelUrl: params.cancelUrl,
    canonicalUrlUsed: params.canonicalUrlUsed || null,
    payverifyBaseUrlHost: normalizeHostname(params.payVerifyBaseUrl) || null,
    payverifySessionOk: params.payverifySessionOk,
    payverifyHttpStatus: params.payverifyHttpStatus,
    errorCode: params.errorCode,
    recordedAtIso: new Date(nowMs).toISOString(),
    recordedAtMs: nowMs,
  };

  console.info(
    `[PayVerifyReturn] env=${payload.environment} type=${payload.purchaseType} source=${payload.source} ref=${payload.reference} ok=${payload.payverifySessionOk} returnUrl=${payload.returnUrl} successUrl=${payload.successUrl} failUrl=${payload.failUrl} cancelUrl=${payload.cancelUrl}`
  );

  try {
    await setTenantSettingDoc(db, params.tenantId ?? null, 'paymentDiagnostics', {
      ...payload,
      updatedAt: serverTimestamp(),
    });
  } catch {
    // Non-blocking diagnostic persistence
  }
}

// =============================================================================
// Singleton Backend Service Identity (Zero-IAM Firestore Access)
// =============================================================================

// Silence harmless Node.js gRPC idle Listen stream disconnect logs (Code: 1 CANCELLED)
setLogLevel('silent');

let backendContextPromise: Promise<BackendServiceContext> | null = null;
let backendInitLastFailedAtMs = 0;
let backendInitLastError: unknown = null;
const BACKEND_INIT_FAILURE_COOLDOWN_MS = 15_000;

function deriveBackendServicePassword(cfg: ServerFirebaseConfig): string {
  const seed =
    (process.env.SENDX_SERVER_SECRET ?? '').trim() ||
    `${cfg.apiKey}:${cfg.projectId}:(default):sendx_backend_v1`;
  return `SxSvc!${sha256Hex(seed).slice(0, 44)}`;
}

async function initBackendService(cfg: ServerFirebaseConfig): Promise<BackendServiceContext> {
  const svcApp = initializeApp(cfg, `sendx_backend_svc_${crypto.randomBytes(3).toString('hex')}`);
  const svcAuth = getAuth(svcApp);
  const svcDb = getFirestore(svcApp);
  const password = deriveBackendServicePassword(cfg);

  try {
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
  } catch (err) {
    // Always terminate Firestore and delete the app on failure to prevent leaked gRPC Listen streams
    await terminate(svcDb).catch(() => {});
    await deleteApp(svcApp).catch(() => {});
    throw err;
  }
}

export function createBackendServiceGetter(cfg: ServerFirebaseConfig) {
  return async function getBackendService(): Promise<BackendServiceContext> {
    if (!backendContextPromise) {
      const nowMs = Date.now();
      if (
        backendInitLastFailedAtMs > 0 &&
        nowMs - backendInitLastFailedAtMs < BACKEND_INIT_FAILURE_COOLDOWN_MS
      ) {
        throw backendInitLastError ?? new Error('Backend Firestore service temporarily unavailable');
      }
      backendContextPromise = initBackendService(cfg)
        .then((ctx) => {
          backendInitLastFailedAtMs = 0;
          backendInitLastError = null;
          return ctx;
        })
        .catch((err) => {
          backendContextPromise = null;
          backendInitLastFailedAtMs = Date.now();
          backendInitLastError = err;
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

function isPrivateOrDisallowedIpAddress(rawIp: string): boolean {
  const clean = rawIp.trim().toLowerCase().replace(/^::ffff:/, '');
  if (!clean) return true;
  if (clean === '::1' || clean === '::' || clean === '0.0.0.0') return true;
  if (net.isIPv4(clean)) {
    const parts = clean.split('.').map(Number);
    if (parts.length !== 4) return true;
    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
    if (a >= 224) return true; // multicast / reserved
    return false;
  }
  if (net.isIPv6(clean)) {
    if (
      clean === '::1' ||
      clean.startsWith('fe80:') ||
      clean.startsWith('fc') ||
      clean.startsWith('fd')
    ) {
      return true;
    }
    return false;
  }
  return true;
}

export async function assertSafeExternalUrlWithDns(rawUrl: string): Promise<{
  valid: boolean;
  normalized: string;
  reasonBn?: string;
}> {
  const basic = validateSafeExternalUrl(rawUrl);
  if (!basic.valid) return basic;

  try {
    const parsed = new URL(basic.normalized);
    const host = parsed.hostname;
    if (net.isIP(host)) {
      if (isPrivateOrDisallowedIpAddress(host)) {
        return {
          valid: false,
          normalized: '',
          reasonBn: 'লোকালহোস্ট বা প্রাইভেট নেটওয়ার্ক IP ঠিকানা অনুমোদিত নয়।',
        };
      }
      return basic;
    }

    const records = await dns.lookup(host, { all: true }).catch(() => []);
    for (const rec of records) {
      if (isPrivateOrDisallowedIpAddress(rec.address)) {
        return {
          valid: false,
          normalized: '',
          reasonBn: 'ডোমেইনটি প্রাইভেট বা ইন্টারনাল নেটওয়ার্ক IP-তে নির্দেশ করছে — এটি অনুমোদিত নয়।',
        };
      }
    }
  } catch {
    // Allow DNS resolution failure to be reported honestly on delivery test rather than blocking if offline
  }

  return basic;
}

export function createInternalPlaygroundToken(uid: string, mode: 'sandbox' | 'live'): string {
  const ts = Date.now();
  const sigSeed = `${process.env.SENDX_SERVER_SECRET || 'sendx_internal_pg_v1'}:${uid}:${mode}:${ts}`;
  const sig = sha256Hex(sigSeed);
  return `${uid}:${mode}:${ts}:${sig}`;
}

export function verifyInternalPlaygroundToken(token: string): {
  uid: string;
  mode: 'sandbox' | 'live';
} | null {
  const parts = token.split(':');
  if (parts.length !== 4) return null;
  const [uid, mode, tsStr, sig] = parts;
  if (!uid || (mode !== 'sandbox' && mode !== 'live')) return null;
  const ts = Number(tsStr);
  if (!Number.isFinite(ts) || Math.abs(Date.now() - ts) > 30_000) return null;
  const expected = sha256Hex(
    `${process.env.SENDX_SERVER_SECRET || 'sendx_internal_pg_v1'}:${uid}:${mode}:${ts}`
  );
  if (sig.length !== expected.length) return null;
  const match = crypto.timingSafeEqual(Buffer.from(sig, 'utf8'), Buffer.from(expected, 'utf8'));
  return match ? { uid, mode } : null;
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
    mode?: 'live' | 'sandbox';
  }
): Promise<void> {
  const mode: 'live' | 'sandbox' = params.mode === 'sandbox' ? 'sandbox' : 'live';
  try {
    const { db } = await getBackendService();
    const [secretSnap, usageSnap] = await Promise.all([
      getDoc(doc(db, 'serverSecrets', `cwh_${params.userId}`)),
      getDoc(doc(db, 'customerSandboxUsage', params.userId)),
    ]);
    if (!secretSnap.exists()) return;

    if (mode === 'live' && usageSnap.exists() && usageSnap.data().webhooksPaused === true) {
      return;
    }

    const secretData = secretSnap.data() as {
      tenantId?: unknown;
      url?: string;
      secret?: string;
      sandboxUrl?: string;
      sandboxSecret?: string;
    };
    const userTenantId = normalizeTenantId(
      secretData.tenantId ?? (usageSnap.exists() ? usageSnap.data().tenantId : null)
    );
    const url =
      mode === 'sandbox'
        ? typeof secretData.sandboxUrl === 'string'
          ? secretData.sandboxUrl.trim()
          : ''
        : typeof secretData.url === 'string'
          ? secretData.url.trim()
          : '';
    const secret =
      mode === 'sandbox'
        ? typeof secretData.sandboxSecret === 'string'
          ? secretData.sandboxSecret.trim()
          : ''
        : typeof secretData.secret === 'string'
          ? secretData.secret.trim()
          : '';
    if (!url || !secret) return;

    const urlCheck = await assertSafeExternalUrlWithDns(url);
    if (!urlCheck.valid) return;

    const eventName = `sms.${params.status}`;
    const eventId = randomDocId('evt');
    const payload: Record<string, unknown> = {
      event: eventName,
      eventId,
      sandbox: mode === 'sandbox',
      messageId: params.messageId,
      to: params.to,
      status: params.status,
      parts: params.parts,
      failureReason: params.failureReason ?? null,
      refunded: Boolean(params.refunded),
      timestamp: new Date().toISOString(),
    };
    const rawBody = JSON.stringify(payload);
    const sig = signWebhookPayload(rawBody, secret);
    const maskedSignature = maskWebhookSignaturePreview(sig);
    const requestPreview = sanitizeWebhookBodyPreview(rawBody);

    const retryDelaysMs = mode === 'sandbox' ? [1500, 3000] : [2000, 5000, 10000];
    const maxRetries = retryDelaysMs.length;
    const totalAttemptsPlanned = 1 + maxRetries;
    const logIds: string[] = [];
    let attemptDurationMs: number | null = null;

    const result = await dispatchSignedWebhookWithRetries({
      url: urlCheck.normalized,
      secret,
      payload,
      maxRetries,
      retryDelaysMs,
      sendFn: async (u, body, hdrs) => {
        const started = Date.now();
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 8000);
        try {
          const res = await fetch(u, {
            method: 'POST',
            headers: {
              ...hdrs,
              'X-SendX-Event-Id': eventId,
              ...(mode === 'sandbox' ? { 'X-SendX-Sandbox': 'true' } : {}),
            },
            body,
            signal: controller.signal,
          });
          attemptDurationMs = Date.now() - started;
          return { ok: res.ok, status: res.status };
        } catch (err) {
          attemptDurationMs = Date.now() - started;
          return {
            ok: false,
            status: null,
            error: err instanceof Error ? err.message.slice(0, 160) : 'নেটওয়ার্ক সংযোগ ব্যর্থ',
          };
        } finally {
          clearTimeout(timer);
        }
      },
      onAttempt: async (attempt) => {
        const hasMoreRetries = !attempt.ok && attempt.attempt < totalAttemptsPlanned;
        const nextDelayMs = hasMoreRetries ? (retryDelaysMs[attempt.attempt - 1] ?? 2000) : null;
        const failureInfo = attempt.ok
          ? { category: null, hintBn: null, hintEn: null }
          : classifyWebhookFailure({
              ok: attempt.ok,
              httpStatus: attempt.httpStatus,
              errorMessage: attempt.errorMessage,
            });
        const logId = randomDocId('whl');
        logIds.push(logId);
        try {
          await setDoc(doc(db, 'customerWebhookLogs', logId), {
            tenantId: userTenantId,
            userId: params.userId,
            eventId,
            messageId: params.messageId,
            event: eventName,
            mode,
            url: urlCheck.normalized,
            recipientMasked: maskPhonePreview(params.to),
            attempt: attempt.attempt,
            ok: attempt.ok,
            httpStatus: attempt.httpStatus,
            durationMs: attemptDurationMs,
            nextRetryAtMs: nextDelayMs ? Date.now() + nextDelayMs : null,
            finalState: attempt.ok ? 'delivered' : hasMoreRetries ? 'retrying' : 'failed',
            isResend: false,
            failureCategory: failureInfo.category,
            failureHintBn: failureInfo.hintBn,
            failureHintEn: failureInfo.hintEn,
            maskedSignature,
            requestPreview,
            responsePreview: attempt.ok
              ? `HTTP ${attempt.httpStatus}`
              : attempt.errorMessage || `HTTP ${attempt.httpStatus ?? '—'}`,
            errorMessage: attempt.errorMessage,
            createdAt: serverTimestamp(),
          });
        } catch {
          // Non-fatal logging error
        }
      },
    });

    if (mode === 'live') {
      const usageRef = doc(db, 'customerSandboxUsage', params.userId);
      const whMetaRef = doc(db, 'customerWebhooks', params.userId);
      if (result.delivered) {
        await Promise.all([
          setDoc(
            usageRef,
            {
              tenantId: userTenantId,
              userId: params.userId,
              consecutiveWebhookFailures: 0,
              updatedAt: serverTimestamp(),
            },
            { merge: true }
          ),
          setDoc(
            whMetaRef,
            {
              tenantId: userTenantId,
              userId: params.userId,
              consecutiveFailures: 0,
              updatedAt: serverTimestamp(),
            },
            { merge: true }
          ),
        ]).catch(() => {});
      } else {
        await Promise.all([
          setDoc(
            usageRef,
            {
              tenantId: userTenantId,
              userId: params.userId,
              webhookFailuresTotal: increment(1),
              consecutiveWebhookFailures: increment(1),
              lastWebhookFailureAt: serverTimestamp(),
              updatedAt: serverTimestamp(),
            },
            { merge: true }
          ),
          setDoc(
            whMetaRef,
            {
              tenantId: userTenantId,
              userId: params.userId,
              totalFailures: increment(1),
              consecutiveFailures: increment(1),
              updatedAt: serverTimestamp(),
            },
            { merge: true }
          ),
        ]).catch(() => {});
      }
    }
  } catch {
    // Non-fatal background webhook error
  }
}

// =============================================================================
// PayVerify Saved Config Reader & Checkout Session Helper
// =============================================================================

export async function readSavedPayVerifyConfig(
  db: Firestore,
  tenantId: string | null
): Promise<ResolvedPayVerifyConfig> {
  const secretDocId = tenantId ? `tenant_${tenantId}_payverify` : 'payverify';
  const [secretSnap, cfgData] = await Promise.all([
    getDoc(doc(db, 'serverSecrets', secretDocId)).catch(() => null),
    getTenantSettingDoc(db, tenantId, 'paymentConfig').catch(() => null),
  ]);
  const secretData = secretSnap && secretSnap.exists() ? secretSnap.data() : null;
  return mergeSavedPayVerifyConfig(secretData, cfgData);
}

export interface PayVerifyCheckoutResult {
  checkoutUrl: string | null;
  warningBn: string | null;
  errorCode: string | null;
  errorBn: string | null;
  httpStatus: number | null;
  isConfigError: boolean;
}

export async function createPayVerifyCheckout(params: {
  baseUrl: string;
  storeId?: string;
  storeKey: string;
  reference: string;
  amountBdt: number;
  customerName: string;
  customerEmail: string;
  customerPhone?: string;
  returnUrl: string;
  successUrl?: string;
  failUrl?: string;
  cancelUrl?: string;
  webhookUrl: string;
  description: string;
}): Promise<PayVerifyCheckoutResult> {
  const mergedCfg = mergeSavedPayVerifyConfig(
    {
      baseUrl: params.baseUrl,
      storeId: params.storeId,
      storeKey: params.storeKey,
    },
    null
  );

  const missingErr = getPayVerifyConfigMissingError(mergedCfg);
  if (missingErr) {
    return {
      checkoutUrl: null,
      warningBn: missingErr.errorBn,
      errorCode: missingErr.errorCode,
      errorBn: missingErr.errorBn,
      httpStatus: null,
      isConfigError: true,
    };
  }

  const urlCheck = validateSafeExternalUrl(mergedCfg.baseUrl);
  if (!urlCheck.valid) {
    const msg =
      urlCheck.reasonBn ||
      'PayVerify Base URL সঠিক নয়। অ্যাডমিন প্যানেলের পেমেন্ট সেটিংস থেকে সঠিক HTTPS URL সংরক্ষণ করুন।';
    return {
      checkoutUrl: null,
      warningBn: msg,
      errorCode: 'PAYVERIFY_INVALID_BASE_URL',
      errorBn: msg,
      httpStatus: null,
      isConfigError: true,
    };
  }

  const cleanStoreId = mergedCfg.storeId;
  const cleanStoreKey = mergedCfg.storeKey;
  const endpoints = buildPayVerifySessionEndpoints(urlCheck.normalized);

  const fallbackSafeOrigin =
    APP_ENVIRONMENT === 'production' ? DEFAULT_PRODUCTION_FRONTEND_URL : DEFAULT_TEST_FRONTEND_URL;
  const fallbackSafeUrls = buildCheckoutReturnUrls({
    frontendOrigin: fallbackSafeOrigin,
    reference: params.reference,
  });
  const sanitizeGatewayReturnUrl = (candidate: string | undefined, safeDefault: string): string => {
    const trimmed = (candidate ?? '').trim();
    if (!trimmed || isForbiddenCheckoutReturnHost(trimmed, urlCheck.normalized)) {
      return safeDefault;
    }
    return trimmed;
  };

  const resolvedReturnUrl = sanitizeGatewayReturnUrl(params.returnUrl, fallbackSafeUrls.returnUrl);
  const resolvedSuccessUrl = sanitizeGatewayReturnUrl(
    params.successUrl || resolvedReturnUrl,
    fallbackSafeUrls.successUrl
  );
  const resolvedFailUrl = sanitizeGatewayReturnUrl(
    params.failUrl || resolvedReturnUrl,
    fallbackSafeUrls.failUrl
  );
  const resolvedCancelUrl = sanitizeGatewayReturnUrl(
    params.cancelUrl || resolvedFailUrl,
    fallbackSafeUrls.cancelUrl
  );

  const requestBody: Record<string, unknown> = {
    store_id: cleanStoreId,
    storeId: cleanStoreId,
    reference: params.reference,
    order_id: params.reference,
    merchant_order_id: params.reference,
    amount: params.amountBdt,
    currency: 'BDT',
    description: params.description,
    customer_name: params.customerName,
    customer_email: params.customerEmail,
    return_url: resolvedReturnUrl,
    returnUrl: resolvedReturnUrl,
    success_url: resolvedSuccessUrl,
    successUrl: resolvedSuccessUrl,
    fail_url: resolvedFailUrl,
    failUrl: resolvedFailUrl,
    cancel_url: resolvedCancelUrl,
    cancelUrl: resolvedCancelUrl,
    webhook_url: params.webhookUrl,
    callback_url: params.webhookUrl,
  };
  if (params.customerPhone && params.customerPhone.trim()) {
    requestBody.customer_phone = params.customerPhone.trim();
  }

  let lastHttpStatus: number | null = null;
  let lastUpstreamBody: unknown = null;
  let hadTimeout = false;

  for (let i = 0; i < endpoints.length; i += 1) {
    const endpoint = endpoints[i];
    const hasNextFallback = i < endpoints.length - 1;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), PAYMENT_UPSTREAM_TIMEOUT_MS);

    try {
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          'x-store-key': cleanStoreKey,
          'x-store-id': cleanStoreId,
          Authorization: `Bearer ${cleanStoreKey}`,
        },
        body: JSON.stringify(requestBody),
        signal: controller.signal,
      });

      lastHttpStatus = res.status;

      const contentType = res.headers.get('content-type') || '';
      let parsedBody: unknown = null;
      if (contentType.includes('application/json')) {
        parsedBody = await res.json().catch(() => null);
      } else {
        const textBody = await res.text().catch(() => '');
        try {
          parsedBody = textBody ? JSON.parse(textBody) : null;
        } catch {
          parsedBody = textBody;
        }
      }
      lastUpstreamBody = parsedBody;

      if (!res.ok) {
        if ((res.status === 404 || res.status === 405) && hasNextFallback) {
          continue;
        }
        const mapped = mapPayVerifyHttpFailureToBangla({
          httpStatus: res.status,
          upstreamBody: parsedBody,
        });
        return {
          checkoutUrl: null,
          warningBn: mapped.errorBn,
          errorCode: mapped.errorCode,
          errorBn: mapped.errorBn,
          httpStatus: res.status,
          isConfigError: mapped.isConfigError,
        };
      }

      const rawCheckoutUrl = extractPayVerifyCheckoutUrl(parsedBody, urlCheck.normalized);
      if (rawCheckoutUrl) {
        const checkOutValid = validateSafeExternalUrl(rawCheckoutUrl);
        if (checkOutValid.valid) {
          return {
            checkoutUrl: checkOutValid.normalized,
            warningBn: null,
            errorCode: null,
            errorBn: null,
            httpStatus: res.status,
            isConfigError: false,
          };
        }
      }

      const missingUrlMsg =
        'PayVerify সেশন রেসপন্সে বৈধ পেমেন্ট লিংক (checkout_url) পাওয়া যায়নি। PayVerify কনফিগারেশন যাচাই করুন।';
      return {
        checkoutUrl: null,
        warningBn: missingUrlMsg,
        errorCode: 'PAYVERIFY_MISSING_CHECKOUT_URL',
        errorBn: missingUrlMsg,
        httpStatus: res.status,
        isConfigError: false,
      };
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') {
        hadTimeout = true;
      }
      break;
    } finally {
      clearTimeout(timer);
    }
  }

  const mapped = mapPayVerifyHttpFailureToBangla({
    httpStatus: lastHttpStatus,
    upstreamBody: lastUpstreamBody,
    isTimeout: hadTimeout,
  });
  return {
    checkoutUrl: null,
    warningBn: mapped.errorBn,
    errorCode: mapped.errorCode,
    errorBn: mapped.errorBn,
    httpStatus: lastHttpStatus,
    isConfigError: mapped.isConfigError,
  };
}

// =============================================================================
// Per-API-Key Rate Limiter (60 req/min)
// =============================================================================

const apiKeyRateWindow = new Map<string, number[]>();

function checkApiKeyRateLimit(keyHash: string, maxPerMin: number): boolean {
  const now = Date.now();
  const windowMs = 60_000;
  const prev = apiKeyRateWindow.get(keyHash) ?? [];
  const recent = prev.filter((t) => now - t < windowMs);
  if (recent.length >= maxPerMin) {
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

  // Helper: authenticate Customer Send API v1 via Bearer, X-API-Key, or verified Playground internal token
  async function authenticateCustomerApiKey(req: Request, res: Response): Promise<{
    db: Firestore;
    svcUid: string;
    userId: string;
    tenantId: string | null;
    userData: Record<string, unknown>;
    keyHash: string;
    mode: 'live' | 'sandbox';
    maskedKey: string;
  } | null> {
    const pgToken = (req.header('X-SendX-Playground-Internal') ?? '').trim();
    const pgVerified = pgToken ? verifyInternalPlaygroundToken(pgToken) : null;

    const rawKey = (extractBearer(req) || req.header('X-API-Key') || '').trim();
    const keyMode = pgVerified
      ? pgVerified.mode
      : classifyApiKeyPrefix(rawKey);

    if (!pgVerified && (keyMode === 'invalid' || rawKey.length < 16)) {
      res.status(401).json({
        ok: false,
        errorCode: 'INVALID_API_KEY',
        message: 'সঠিক SendX BD API Key প্রদান করুন (Authorization: Bearer <API_KEY>)।',
      });
      return null;
    }

    const mode: 'live' | 'sandbox' = keyMode === 'sandbox' ? 'sandbox' : 'live';
    const keyHash = pgVerified ? `pg_${pgVerified.uid}_${mode}` : sha256Hex(rawKey);

    try {
      const { db, uid: svcUid } = await getBackendService();
      const reqCtx = await resolveRequestTenantContext(db, req);
      const sec = await getLiveSecuritySettings(getBackendService, reqCtx.tenantId);

      const maxPerMin =
        mode === 'sandbox'
          ? sec.rateLimits.sandboxApiPerMinPerKey || 20
          : sec.rateLimits.sendApiPerMinPerKey || API_RATE_LIMIT_PER_MIN;

      if (!checkApiKeyRateLimit(keyHash, maxPerMin)) {
        res.status(429).json({
          ok: false,
          errorCode: 'RATE_LIMITED',
          message: `প্রতি মিনিটে সর্বোচ্চ ${maxPerMin}টি API রিকোয়েস্ট অনুমোদিত। একটু পর আবার চেষ্টা করুন।`,
        });
        return null;
      }

      let resolvedUserId = '';
      let resolvedMaskedKey = '';

      if (pgVerified) {
        const colName = mode === 'sandbox' ? 'sandboxKeys' : 'apiKeys';
        const keyDocSnap = await getDoc(doc(db, colName, pgVerified.uid));
        if (!keyDocSnap.exists() || keyDocSnap.data().status !== 'active') {
          res.status(401).json({
            ok: false,
            errorCode: mode === 'sandbox' ? 'SANDBOX_KEY_REQUIRED' : 'API_KEY_NOT_FOUND',
            message:
              mode === 'sandbox'
                ? 'প্রথমে একটি স্যান্ডবক্স টেস্ট কী (sxb_test_...) তৈরি করুন।'
                : 'আগে একটি সক্রিয় লাইভ API Key (sxb_...) তৈরি করুন।',
          });
          return null;
        }
        resolvedUserId = pgVerified.uid;
        resolvedMaskedKey = String(keyDocSnap.data().maskedKey || '');
      } else {
        // Strict isolation: sxb_test_ checks sandboxKeys ONLY; sxb_ checks apiKeys ONLY
        const colName = mode === 'sandbox' ? 'sandboxKeys' : 'apiKeys';
        const keySnap = await getDocs(
          query(collection(db, colName), where('keyHash', '==', keyHash), limit(1))
        );
        if (keySnap.empty) {
          res.status(401).json({
            ok: false,
            errorCode: 'API_KEY_NOT_FOUND',
            message:
              mode === 'sandbox'
                ? 'স্যান্ডবক্স টেস্ট কী সঠিক নয় বা বাতিল হয়ে গেছে।'
                : 'API Key সঠিক নয় বা বাতিল হয়ে গেছে।',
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
        resolvedUserId = keyData.userId;
        resolvedMaskedKey = String(keyData.maskedKey || '');
      }

      const userSnap = await getDoc(doc(db, 'users', resolvedUserId));
      if (!userSnap.exists()) {
        res.status(401).json({
          ok: false,
          errorCode: 'ACCOUNT_NOT_FOUND',
          message: 'গ্রাহকের অ্যাকাউন্ট পাওয়া যায়নি।',
        });
        return null;
      }

      const userData = userSnap.data() as Record<string, unknown>;
      const userTenantId = normalizeTenantId(userData.tenantId);

      if (reqCtx.tenantId && !evaluateTenantBoundary(reqCtx.tenantId, userTenantId).allowed) {
        res.status(401).json({
          ok: false,
          errorCode: 'TENANT_KEY_MISMATCH',
          message: 'এই API Key-টি এই পোর্টালের জন্য অনুমোদিত নয়।',
        });
        return null;
      }

      if (userData.isActive !== true) {
        res.status(403).json({
          ok: false,
          errorCode: 'ACCOUNT_DISABLED',
          message: 'এই অ্যাকাউন্টটি নিষ্ক্রিয় রয়েছে। অ্যাডমিনের সাথে যোগাযোগ করুন।',
        });
        return null;
      }

      if (mode === 'sandbox') {
        const usageSnap = await getDoc(doc(db, 'customerSandboxUsage', resolvedUserId));
        if (usageSnap.exists() && usageSnap.data().sandboxDisabledByAdmin === true) {
          res.status(403).json({
            ok: false,
            errorCode: 'SANDBOX_DISABLED',
            message:
              'অ্যাডমিন কর্তৃক আপনার স্যান্ডবক্স টেস্ট সুবিধা সাময়িকভাবে বন্ধ করা হয়েছে।',
          });
          return null;
        }
      }

      // Prompt 04: In Single-User mode, non-owner customer accounts cannot access live API
      const edition = await getEditionModeAndOwner(db, userTenantId);
      if (edition.mode === 'single_user') {
        const role = String(userData.role || 'customer');
        const isOwnerOrAdmin =
          role === 'super_admin' || (edition.ownerUid !== null && edition.ownerUid === resolvedUserId);
        if (!isOwnerOrAdmin) {
          res.status(403).json({
            ok: false,
            errorCode: 'SINGLE_USER_CUSTOMER_DISABLED',
            message: 'এই সিস্টেমটি Single-User মোডে চালু আছে। শুধুমাত্র মালিকের অ্যাকাউন্ট থেকে SMS পাঠানো যাবে।',
          });
          return null;
        }
      }

      return {
        db,
        svcUid,
        userId: resolvedUserId,
        tenantId: userTenantId,
        userData,
        keyHash,
        mode,
        maskedKey: resolvedMaskedKey,
      };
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
    const actor = await requireAdminActorOrSend(req, res, firebaseConfig, getBackendService, {
      ownerOnly: true,
    });
    if (!actor) return;

    try {
      const { db } = await getBackendService();
      const [cfgData, pubData, savedPv, diagData] = await Promise.all([
        getTenantSettingDoc(db, actor.tenantId, 'paymentConfig'),
        getTenantSettingDoc(db, actor.tenantId, 'paymentPublic'),
        readSavedPayVerifyConfig(db, actor.tenantId),
        getTenantSettingDoc(db, actor.tenantId, 'paymentDiagnostics'),
      ]);

      const cfg = cfgData ?? {};
      const pub = pubData ?? {};
      const baseOrigin = await resolveCanonicalBaseUrlForRequest(req, getBackendService);
      const isNonWorkerHost =
        !baseOrigin ||
        /localhost|127\.0\.0\.1|\.run\.app|\.web\.app|\.firebaseapp\.com/i.test(baseOrigin);
      const baseWebhookUrl = isNonWorkerHost
        ? DEFAULT_SENDX_PAYVERIFY_WEBHOOK_URL
        : `${baseOrigin}/api/payments/payverify/webhook`;
      const webhookEndpointUrl = `${baseWebhookUrl}${
        actor.tenantId ? `?tenant=${encodeURIComponent(actor.tenantId)}` : ''
      }`;

      const baseUrl = savedPv.baseUrl;
      const rawStoreId = savedPv.storeId || null;
      const storeIdMasked =
        typeof cfg.storeIdMasked === 'string' && cfg.storeIdMasked.trim()
          ? cfg.storeIdMasked
          : rawStoreId
            ? maskSecretValue(rawStoreId)
            : null;
      const storeKeyMasked =
        typeof cfg.storeKeyMasked === 'string' && cfg.storeKeyMasked.trim()
          ? cfg.storeKeyMasked
          : savedPv.storeKey
            ? maskSecretValue(savedPv.storeKey)
            : null;
      const webhookSecretMasked =
        typeof cfg.webhookSecretMasked === 'string' && cfg.webhookSecretMasked.trim()
          ? cfg.webhookSecretMasked
          : savedPv.webhookSecret
            ? maskSecretValue(savedPv.webhookSecret)
            : null;
      const storeIdSaved = Boolean(savedPv.storeId);
      const storeKeySaved = Boolean(savedPv.storeKey);
      const webhookSecretSaved = Boolean(savedPv.webhookSecret);
      const lastTestOk = typeof cfg.lastTestOk === 'boolean' ? cfg.lastTestOk : null;
      const lastTestedAt =
        toIsoSafe(cfg.lastTestedAt) ||
        toIsoSafe(cfg.lastTestVerifiedAt) ||
        (typeof cfg.lastTestedAtIso === 'string' ? cfg.lastTestedAtIso : null);
      const lastTestMessageBn =
        typeof cfg.lastTestMessageBn === 'string' ? cfg.lastTestMessageBn : null;

      const payverifyConnected = isPayVerifyConnected({
        baseUrl,
        storeIdSaved,
        storeKeySaved,
        webhookSecretSaved,
        lastTestOk,
      });

      const lastReturnDiagnostic: CheckoutReturnSessionDiagnostic | null =
        diagData && typeof diagData.returnUrl === 'string'
          ? {
              reference: String(diagData.reference || ''),
              purchaseType:
                diagData.purchaseType === 'topup' ||
                diagData.purchaseType === 'package' ||
                diagData.purchaseType === 'guest_plan'
                  ? diagData.purchaseType
                  : 'plan',
              source: String(diagData.source || ''),
              environment: diagData.environment === 'production' ? 'production' : 'test',
              frontendOrigin: String(diagData.frontendOrigin || ''),
              returnUrl: String(diagData.returnUrl || ''),
              successUrl: String(diagData.successUrl || ''),
              failUrl: String(diagData.failUrl || ''),
              cancelUrl: String(diagData.cancelUrl || ''),
              canonicalUrlUsed:
                typeof diagData.canonicalUrlUsed === 'string' ? diagData.canonicalUrlUsed : null,
              payverifyBaseUrlHost:
                typeof diagData.payverifyBaseUrlHost === 'string'
                  ? diagData.payverifyBaseUrlHost
                  : null,
              payverifySessionOk: Boolean(diagData.payverifySessionOk),
              payverifyHttpStatus:
                typeof diagData.payverifyHttpStatus === 'number'
                  ? diagData.payverifyHttpStatus
                  : null,
              errorCode: typeof diagData.errorCode === 'string' ? diagData.errorCode : null,
              recordedAtIso:
                typeof diagData.recordedAtIso === 'string'
                  ? diagData.recordedAtIso
                  : toIsoSafe(diagData.updatedAt) || '',
              recordedAtMs:
                typeof diagData.recordedAtMs === 'number'
                  ? diagData.recordedAtMs
                  : toMillisSafe(diagData.updatedAt) || 0,
            }
          : null;

      res.json({
        ok: true,
        config: {
          baseUrl,
          storeId: rawStoreId,
          storeIdMasked,
          storeIdSaved,
          storeIdSavedAt: toIsoSafe(cfg.storeIdSavedAt),
          storeKeyMasked,
          storeKeySaved,
          storeKeySavedAt: toIsoSafe(cfg.storeKeySavedAt),
          webhookSecretMasked,
          webhookSecretSaved,
          webhookSecretSavedAt: toIsoSafe(cfg.webhookSecretSavedAt),
          lastTestOk,
          lastTestedAt,
          lastTestMessageBn,
          payverifyConnected,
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
        webhookEndpointUrl,
        lastReturnDiagnostic,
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
    const actor = await requireAdminActorOrSend(req, res, firebaseConfig, getBackendService, {
      ownerOnly: true,
    });
    if (!actor) return;

    const baseUrlRaw = typeof req.body?.baseUrl === 'string' ? req.body.baseUrl.trim() : undefined;
    const storeIdRaw = typeof req.body?.storeId === 'string' ? req.body.storeId.trim() : '';
    const storeKeyRaw = typeof req.body?.storeKey === 'string' ? req.body.storeKey.trim() : '';
    const webhookSecretRaw =
      typeof req.body?.webhookSecret === 'string' ? req.body.webhookSecret.trim() : '';
    const topUpRateRaw = req.body?.topUpRateBdt;
    const minTopUpRaw = req.body?.minTopUpSms;

    let validatedBaseUrl: string | undefined;
    if (baseUrlRaw !== undefined && baseUrlRaw !== '') {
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

    if (storeIdRaw && storeIdRaw.length > 160) {
      res.status(400).json({
        ok: false,
        errorCode: 'INVALID_STORE_ID',
        message: 'Store ID সর্বোচ্চ ১৬০ অক্ষরের মধ্যে হতে হবে।',
      });
      return;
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
      const secretDocId = actor.tenantId ? `tenant_${actor.tenantId}_payverify` : 'payverify';
      const secretRef = doc(db, 'serverSecrets', secretDocId);

      const [existingSecretSnap, existingCfgData] = await Promise.all([
        getDoc(secretRef),
        getTenantSettingDoc(db, actor.tenantId, 'paymentConfig'),
      ]);

      const prevSecret = existingSecretSnap.exists() ? existingSecretSnap.data() : {};
      const prevCfg = existingCfgData ?? {};

      const existingResolved = mergeSavedPayVerifyConfig(prevSecret, prevCfg);

      const merged = mergePayVerifySettingsUpdate({
        existing: {
          baseUrl: existingResolved.baseUrl,
          storeId: existingResolved.storeId,
          storeKey: existingResolved.storeKey,
          webhookSecret: existingResolved.webhookSecret,
        },
        incoming: {
          baseUrl: validatedBaseUrl,
          storeId: storeIdRaw || undefined,
          storeKey: storeKeyRaw || undefined,
          webhookSecret: webhookSecretRaw || undefined,
        },
      });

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

      // Reset connection verification whenever any credential changed; preserve when only rates changed
      const prevLastTestOk = typeof prevCfg.lastTestOk === 'boolean' ? prevCfg.lastTestOk : null;
      const nextLastTestOk = merged.credentialsChanged ? null : prevLastTestOk;
      const nextLastTestedAt = merged.credentialsChanged
        ? null
        : prevCfg.lastTestedAt ?? prevCfg.lastTestVerifiedAt ?? null;
      const nextLastTestedAtIso = merged.credentialsChanged
        ? null
        : toIsoSafe(prevCfg.lastTestedAt) ||
          toIsoSafe(prevCfg.lastTestVerifiedAt) ||
          (typeof prevCfg.lastTestedAtIso === 'string' ? prevCfg.lastTestedAtIso : null);
      const nextLastTestMessageBn = merged.credentialsChanged
        ? null
        : typeof prevCfg.lastTestMessageBn === 'string'
          ? prevCfg.lastTestMessageBn
          : null;

      await setDoc(secretRef, {
        tenantId: actor.tenantId,
        baseUrl: merged.baseUrl,
        storeId: merged.storeId,
        storeKey: merged.storeKey,
        webhookSecret: merged.webhookSecret,
        updatedAt: serverTimestamp(),
      });

      const allConfigured = Boolean(
        merged.baseUrl && merged.storeId && merged.storeKey && merged.webhookSecret
      );
      const payverifyConnected = isPayVerifyConnected({
        baseUrl: merged.baseUrl,
        storeIdSaved: Boolean(merged.storeId),
        storeKeySaved: Boolean(merged.storeKey),
        webhookSecretSaved: Boolean(merged.webhookSecret),
        lastTestOk: nextLastTestOk,
      });

      const cfgPayload: Record<string, unknown> = {
        baseUrl: merged.baseUrl,
        storeId: merged.storeId || null,
        storeIdMasked: merged.storeIdChanged
          ? maskSecretValue(merged.storeId)
          : prevCfg.storeIdMasked ?? (merged.storeId ? maskSecretValue(merged.storeId) : null),
        storeIdSavedAt: merged.storeIdChanged
          ? serverTimestamp()
          : prevCfg.storeIdSavedAt ?? null,
        storeKeyMasked: merged.storeKeyChanged
          ? maskSecretValue(merged.storeKey)
          : prevCfg.storeKeyMasked ?? (merged.storeKey ? maskSecretValue(merged.storeKey) : null),
        storeKeySavedAt: merged.storeKeyChanged
          ? serverTimestamp()
          : prevCfg.storeKeySavedAt ?? null,
        webhookSecretMasked: merged.webhookSecretChanged
          ? maskSecretValue(merged.webhookSecret)
          : prevCfg.webhookSecretMasked ??
            (merged.webhookSecret ? maskSecretValue(merged.webhookSecret) : null),
        webhookSecretSavedAt: merged.webhookSecretChanged
          ? serverTimestamp()
          : prevCfg.webhookSecretSavedAt ?? null,
        lastTestOk: nextLastTestOk,
        lastTestedAt: nextLastTestedAt,
        lastTestedAtIso: nextLastTestedAtIso,
        lastTestMessageBn: nextLastTestMessageBn,
        topUpRateBdt: finalTopUpRate,
        minTopUpSms: finalMinTopUp,
        updatedAt: serverTimestamp(),
      };

      await setTenantSettingDoc(db, actor.tenantId, 'paymentConfig', cfgPayload);

      await setTenantSettingDoc(db, actor.tenantId, 'paymentPublic', {
        topUpRateBdt: finalTopUpRate,
        minTopUpSms: finalMinTopUp,
        payverifyConfigured: allConfigured,
        payverifyConnected,
        lastTestOk: nextLastTestOk,
        lastTestedAt: nextLastTestedAtIso,
        lastTestMessageBn: nextLastTestMessageBn,
        updatedAt: serverTimestamp(),
      });

      await writeAdminAudit(db, {
        tenantId: actor.tenantId,
        category: 'security',
        action: 'payment_settings_updated',
        detailBn: `PayVerify ও টপ-আপ সেটিংস আপডেট করা হয়েছে (রেট: ৳${finalTopUpRate}/SMS, সর্বনিম্ন: ${finalMinTopUp} SMS)।`,
        actorRole: 'owner',
        adminUid: actor.uid,
        adminName: actor.name,
        adminEmail: actor.email,
      });

      const fresh = (await getTenantSettingDoc(db, actor.tenantId, 'paymentConfig')) || {};
      const freshLastTestedAt =
        toIsoSafe(fresh.lastTestedAt) ||
        toIsoSafe(fresh.lastTestVerifiedAt) ||
        (typeof fresh.lastTestedAtIso === 'string' ? fresh.lastTestedAtIso : null);

      res.json({
        ok: true,
        message: 'পেমেন্ট সেটিংস নিরাপদে সংরক্ষিত হয়েছে।',
        config: {
          baseUrl: fresh.baseUrl || '',
          storeId:
            typeof fresh.storeId === 'string' && fresh.storeId.trim()
              ? fresh.storeId.trim()
              : merged.storeId || null,
          storeIdMasked: fresh.storeIdMasked || null,
          storeIdSaved: Boolean(merged.storeId),
          storeIdSavedAt: toIsoSafe(fresh.storeIdSavedAt),
          storeKeyMasked: fresh.storeKeyMasked || null,
          storeKeySaved: Boolean(merged.storeKey),
          storeKeySavedAt: toIsoSafe(fresh.storeKeySavedAt),
          webhookSecretMasked: fresh.webhookSecretMasked || null,
          webhookSecretSaved: Boolean(merged.webhookSecret),
          webhookSecretSavedAt: toIsoSafe(fresh.webhookSecretSavedAt),
          lastTestOk: typeof fresh.lastTestOk === 'boolean' ? fresh.lastTestOk : null,
          lastTestedAt: freshLastTestedAt,
          lastTestMessageBn:
            typeof fresh.lastTestMessageBn === 'string' ? fresh.lastTestMessageBn : null,
          payverifyConnected,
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
    const actor = await requireAdminActorOrSend(req, res, firebaseConfig, getBackendService, {
      ownerOnly: true,
    });
    if (!actor) return;

    try {
      const { db } = await getBackendService();
      const [savedPv, pubData] = await Promise.all([
        readSavedPayVerifyConfig(db, actor.tenantId),
        getTenantSettingDoc(db, actor.tenantId, 'paymentPublic'),
      ]);

      const baseUrl = savedPv.baseUrl;
      const storeId = savedPv.storeId;
      const storeKey = savedPv.storeKey;
      const webhookSecret = savedPv.webhookSecret;

      const nowIso = new Date().toISOString();
      const urlCheck = validateSafeExternalUrl(baseUrl);
      const checks = {
        baseUrlOk: urlCheck.valid,
        storeIdSaved: storeId.length >= 2,
        storeKeySaved: storeKey.length >= 4,
        webhookSecretSaved: webhookSecret.length >= 4,
        reachable: false,
        httpStatus: null as number | null,
      };

      const persistTestOutcome = async (ok: boolean, messageBn: string) => {
        const allConfigured =
          checks.baseUrlOk &&
          checks.storeIdSaved &&
          checks.storeKeySaved &&
          checks.webhookSecretSaved;
        const connected = isPayVerifyConnected({
          baseUrl: urlCheck.valid ? urlCheck.normalized : '',
          storeIdSaved: checks.storeIdSaved,
          storeKeySaved: checks.storeKeySaved,
          webhookSecretSaved: checks.webhookSecretSaved,
          lastTestOk: ok,
        });
        await Promise.all([
          setTenantSettingDoc(db, actor.tenantId, 'paymentConfig', {
            lastTestOk: ok,
            lastTestedAt: serverTimestamp(),
            lastTestedAtIso: nowIso,
            lastTestVerifiedAt: ok ? serverTimestamp() : null,
            lastTestMessageBn: messageBn,
          }).catch(() => {}),
          setTenantSettingDoc(db, actor.tenantId, 'paymentPublic', {
            topUpRateBdt:
              typeof pubData?.topUpRateBdt === 'number'
                ? pubData.topUpRateBdt
                : DEFAULT_TOPUP_RATE_BDT,
            minTopUpSms:
              typeof pubData?.minTopUpSms === 'number'
                ? pubData.minTopUpSms
                : DEFAULT_MIN_TOPUP_SMS,
            payverifyConfigured: allConfigured,
            payverifyConnected: connected,
            lastTestOk: ok,
            lastTestedAt: nowIso,
            lastTestMessageBn: messageBn,
            updatedAt: serverTimestamp(),
          }).catch(() => {}),
        ]);
        return connected;
      };

      if (
        !checks.baseUrlOk ||
        !checks.storeIdSaved ||
        !checks.storeKeySaved ||
        !checks.webhookSecretSaved
      ) {
        const missing: string[] = [];
        if (!checks.baseUrlOk) missing.push('সঠিক Base URL');
        if (!checks.storeIdSaved) missing.push('Store ID');
        if (!checks.storeKeySaved) missing.push('Store API Key');
        if (!checks.webhookSecretSaved) missing.push('Webhook Secret');
        const messageBn = `সংযোগ পরীক্ষা অসম্পূর্ণ: ${missing.join(', ')} সংরক্ষণ করুন।`;
        const connected = await persistTestOutcome(false, messageBn);
        res.json({
          ok: false,
          lastTestOk: false,
          lastTestedAt: nowIso,
          payverifyConnected: connected,
          checks,
          messageBn,
        });
        return;
      }

      // Live authenticated probe (never exposes or logs any secret; never green on 401/403/404/5xx)
      const probeHeaders: Record<string, string> = {
        Authorization: `Bearer ${storeKey}`,
        'x-store-key': storeKey,
        'x-store-id': storeId,
        Accept: 'application/json',
      };
      const probeUrls = [
        `${urlCheck.normalized}/api/stores/verify`,
        `${urlCheck.normalized}/stores/verify`,
        `${urlCheck.normalized}/session/verify`,
        `${urlCheck.normalized}/api/health`,
      ];

      let authFailed = false;
      let explicitApiError: string | null = null;

      for (const probeUrl of probeUrls) {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 6500);
        try {
          const probeRes = await fetch(probeUrl, {
            method: 'GET',
            headers: probeHeaders,
            signal: controller.signal,
          });
          checks.httpStatus = probeRes.status;

          if (probeRes.status === 401 || probeRes.status === 403) {
            authFailed = true;
            checks.reachable = false;
            break;
          }

          if (probeRes.status >= 200 && probeRes.status < 300) {
            const contentType = probeRes.headers.get('content-type') || '';
            if (contentType.includes('application/json')) {
              const jsonBody = (await probeRes.json().catch(() => null)) as {
                ok?: boolean;
                error?: string;
                message?: string;
              } | null;
              if (jsonBody && jsonBody.ok === false) {
                checks.reachable = false;
                explicitApiError =
                  typeof jsonBody.message === 'string' && jsonBody.message.trim()
                    ? jsonBody.message.trim()
                    : typeof jsonBody.error === 'string' && jsonBody.error.trim()
                      ? jsonBody.error.trim()
                      : 'PayVerify অনুমোদন ব্যর্থ হয়েছে।';
                break;
              }
            }
            checks.reachable = true;
            break;
          }

          // If endpoint is 404/405, try the next fallback endpoint; otherwise stop
          if (probeRes.status !== 404 && probeRes.status !== 405) {
            checks.reachable = false;
            break;
          }
        } catch {
          checks.reachable = false;
        } finally {
          clearTimeout(timer);
        }
      }

      const messageBn = checks.reachable
        ? `সব সেটিংস যাচাই হয়েছে এবং PayVerify সার্ভারে সংযোগ সফল হয়েছে (HTTP ${checks.httpStatus})।`
        : authFailed
          ? `Store ID বা Store API Key সঠিক নয় (HTTP ${checks.httpStatus})। সঠিক কী দিয়ে আবার চেষ্টা করুন।`
          : explicitApiError
            ? `PayVerify সংযোগ ব্যর্থ: ${explicitApiError}`
            : checks.httpStatus
              ? `PayVerify সার্ভার সঠিক সাড়া দেয়নি (HTTP ${checks.httpStatus})। Base URL ও Store তথ্য যাচাই করুন।`
              : 'PayVerify সার্ভারের সাথে সংযোগ স্থাপন করা যায়নি। Base URL ও ইন্টারনেট সংযোগ যাচাই করুন।';

      const connected = await persistTestOutcome(checks.reachable, messageBn);

      res.json({
        ok: checks.reachable,
        lastTestOk: checks.reachable,
        lastTestedAt: nowIso,
        payverifyConnected: connected,
        checks,
        messageBn,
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
  // B. SUPER ADMIN — Manual Mark-as-Paid (with method, TrxID, note & audit log)
  // ---------------------------------------------------------------------------
  app.post('/api/admin/purchases/:purchaseId/mark-paid', async (req, res) => {
    const actor = await requireAdminActorOrSend(req, res, firebaseConfig, getBackendService, {
      permission: 'manualMarkPaid',
    });
    if (!actor) return;

    const purchaseId = String(req.params.purchaseId || '').trim();
    if (!/^[a-zA-Z0-9_-]{1,128}$/.test(purchaseId)) {
      res.status(400).json({ ok: false, errorCode: 'INVALID_ID', message: 'সঠিক অর্ডার ID নয়।' });
      return;
    }

    const parsed = validateManualMarkPaidInput({
      paymentMethod: req.body?.paymentMethod,
      trxId: req.body?.trxId,
      note: req.body?.note,
      reason: req.body?.reason,
      targetUserId: req.body?.targetUserId,
    });
    if (!parsed.ok) {
      res.status(400).json({
        ok: false,
        errorCode: 'VALIDATION_FAILED',
        message: parsed.errorBn,
      });
      return;
    }
    const { paymentMethod, trxId, note, reason, targetUserId: requestedUserId } = parsed.data;

    try {
      const { db, uid: svcUid } = await getBackendService();
      const purchaseRef = doc(db, 'purchases', purchaseId);
      const preSnap = await getDoc(purchaseRef);
      if (!preSnap.exists()) {
        res.status(404).json({ ok: false, errorCode: 'NOT_FOUND', message: 'অর্ডারটি পাওয়া যায়নি।' });
        return;
      }

      const preData = preSnap.data();
      const purchaseTid = normalizeTenantId(preData.tenantId);
      if (!evaluateTenantBoundary(actor.tenantId, purchaseTid).allowed) {
        await recordCrossTenantProbeAnd404(db, res, {
          actorUid: actor.uid,
          actorEmail: actor.email,
          actorTenantId: actor.tenantId,
          targetResource: `purchases/${purchaseId}`,
          targetTenantId: purchaseTid,
        });
        return;
      }

      const targetUserId = String(preData.userId || '').trim() || requestedUserId || '';
      if (!targetUserId) {
        res.status(400).json({
          ok: false,
          errorCode: 'MERCHANT_REQUIRED',
          message: 'এই অতিথি অর্ডারটির জন্য একটি নিবন্ধিত মার্চেন্ট অ্যাকাউন্ট নির্বাচন করুন।',
        });
        return;
      }

      const userRef = doc(db, 'users', targetUserId);
      const adminName = actor.name;
      const ledgerRef = doc(db, 'wallets', targetUserId, 'ledger', randomDocId('man'));
      const auditRef = doc(db, 'paymentAudits', randomDocId('aud'));

      const txResult = await runTransaction(db, async (tx) => {
        const [pSnap, uSnap] = await Promise.all([tx.get(purchaseRef), tx.get(userRef)]);
        if (!pSnap.exists()) throw new Error('NOT_FOUND');
        const p = pSnap.data() as Partial<PurchaseRecord>;

        if (p.status === 'paid' || p.status === 'paid_unclaimed') {
          return { alreadyPaid: true, notMarkable: false, smsCount: Number(p.smsCount || 0) };
        }
        if (!isPurchaseManuallyMarkable({ status: p.status ?? 'expired', isReversal: p.isReversal })) {
          return { alreadyPaid: false, notMarkable: true, smsCount: 0 };
        }
        if (!uSnap.exists()) throw new Error('USER_NOT_FOUND');

        const u = uSnap.data();
        const userTid = normalizeTenantId(u.tenantId);
        if (!evaluateTenantBoundary(actor.tenantId, userTid).allowed) {
          throw new Error('TENANT_MISMATCH');
        }

        const smsCount = Math.max(0, Math.floor(Number(p.smsCount || 0)));
        const amountBdt = Number(p.amountBdt || 0);
        const prevBalance = Number(u.smsBalance || 0);
        const nextBalance = prevBalance + smsCount;
        const nextTotalGiven = Number(u.totalCreditsGiven || 0) + smsCount;
        const effectiveTrx = trxId || (typeof p.transactionId === 'string' && p.transactionId.trim() ? p.transactionId.trim() : null);

        const purchaseUpdate: Record<string, unknown> = {
          status: 'paid',
          isManual: true,
          paymentMethod,
          transactionId: effectiveTrx,
          paidAmountBdt: amountBdt,
          paidAt: serverTimestamp(),
          manualNote: note,
          manualMarkReason: reason,
          manualMarkedBy: actor.uid,
          manualMarkedByName: adminName,
          updatedAt: serverTimestamp(),
        };
        if (!String(p.userId || '').trim()) {
          purchaseUpdate.userId = targetUserId;
          purchaseUpdate.userName = String(u.name || p.buyerName || '');
          purchaseUpdate.userEmail = String(u.email || p.buyerEmail || '');
        }
        tx.update(purchaseRef, purchaseUpdate);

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

        if (smsCount > 0) {
          tx.set(ledgerRef, {
            tenantId: purchaseTid,
            userId: targetUserId,
            type: 'credit',
            amount: smsCount,
            balanceAfter: nextBalance,
            reason: `ম্যানুয়াল পেমেন্ট নিশ্চিত (${String(p.reference || purchaseId)})`.slice(0, 200),
            createdBy: svcUid,
            createdAt: serverTimestamp(),
          });
        }

        const orderCategory: 'plan' | 'recharge' = p.type === 'plan' ? 'plan' : 'recharge';
        tx.set(auditRef, {
          tenantId: purchaseTid,
          purchaseId,
          reference: String(p.reference || purchaseId),
          userId: targetUserId,
          userName: String(p.userName || u.name || p.buyerName || ''),
          smsCount,
          amountBdt,
          reason,
          action: 'manual_mark_paid',
          orderCategory,
          paymentMethod,
          trxId: effectiveTrx,
          note,
          adminUid: actor.uid,
          adminName,
          adminEmail: actor.email,
          createdAt: serverTimestamp(),
        });

        return {
          alreadyPaid: false,
          notMarkable: false,
          smsCount,
          amountBdt,
          prevBalance,
          balanceAfter: nextBalance,
          merchantName: String(u.name || p.userName || p.buyerName || 'মার্চেন্ট'),
          prevStatus: String(p.status || 'payment_pending'),
        };
      });

      if (txResult.alreadyPaid) {
        res.status(409).json({
          ok: false,
          errorCode: 'ALREADY_PAID',
          message: 'এই অর্ডারটি ইতিমধ্যেই পরিশোধিত হিসেবে চিহ্নিত আছে।',
        });
        return;
      }
      if (txResult.notMarkable) {
        res.status(409).json({
          ok: false,
          errorCode: 'NOT_MARKABLE',
          message: 'এই অর্ডারটি ম্যানুয়ালি পরিশোধিত চিহ্নিত করা যাবে না।',
        });
        return;
      }

      await writeAdminAudit(db, {
        tenantId: actor.tenantId,
        category: 'money',
        action: 'manual_mark_paid',
        detailBn: `${txResult.merchantName}-এর ${String(preData.reference || purchaseId)} অর্ডারে ${txResult.smsCount} SMS (${paymentMethod}${trxId ? ` · ${trxId}` : ''}) ম্যানুয়ালি পরিশোধিত চিহ্নিত করা হয়েছে।`,
        reason,
        targetId: purchaseId,
        targetLabel: String(preData.reference || purchaseId),
        beforeValue: `${txResult.prevStatus} (ব্যালেন্স ${txResult.prevBalance} SMS)`,
        afterValue: `পরিশোধিত ৳${txResult.amountBdt} (ব্যালেন্স ${txResult.balanceAfter} SMS)`,
        actorRole: actor.isOwner ? 'owner' : 'staff',
        adminUid: actor.uid,
        adminName,
        adminEmail: actor.email,
      });

      res.json({
        ok: true,
        message: `${txResult.smsCount} SMS গ্রাহকের ওয়ালেটে যোগ হয়েছে এবং অডিট লগ সংরক্ষিত হয়েছে।`,
        ...txResult,
      });
    } catch (err) {
      if (err instanceof Error && err.message === 'USER_NOT_FOUND') {
        res.status(404).json({ ok: false, errorCode: 'USER_NOT_FOUND', message: 'মার্চেন্ট অ্যাকাউন্ট পাওয়া যায়নি।' });
        return;
      }
      res.status(500).json({
        ok: false,
        errorCode: 'MANUAL_MARK_FAILED',
        message: 'ম্যানুয়াল পেমেন্ট সম্পন্ন করা সম্ভব হয়নি।',
      });
    }
  });

  // ---------------------------------------------------------------------------
  // B2. SUPER ADMIN — Create Manual Order (Idempotent, credits strictly once)
  // ---------------------------------------------------------------------------
  app.post('/api/admin/manual-orders', async (req, res) => {
    const actor = await requireAdminActorOrSend(req, res, firebaseConfig, getBackendService, {
      permission: 'manualMarkPaid',
    });
    if (!actor) return;

    try {
      const { db, uid: svcUid } = await getBackendService();
      const [plansSnap, pkgsSnap, pubPayData] = await Promise.all([
        getDocs(query(collection(db, 'plans'), limit(100))),
        getDocs(query(collection(db, 'rechargePackages'), limit(200))),
        getTenantSettingDoc(db, actor.tenantId, 'paymentPublic'),
      ]);

      const plans: PlanRecord[] = plansSnap.docs.map((d) => ({
        id: d.id,
        ...(d.data() as Omit<PlanRecord, 'id'>),
      }));
      const packages: RechargePackageRecord[] = pkgsSnap.docs.map((d) => ({
        id: d.id,
        ...(d.data() as Omit<RechargePackageRecord, 'id'>),
      }));
      const topUpRateBdt =
        pubPayData && Number(pubPayData.topUpRateBdt) > 0
          ? Number(pubPayData.topUpRateBdt)
          : DEFAULT_TOPUP_RATE_BDT;

      const parsed = validateManualOrderInput(
        {
          userId: req.body?.userId,
          orderType: req.body?.orderType,
          planId: req.body?.planId,
          planChangeType: req.body?.planChangeType,
          packageId: req.body?.packageId,
          smsCount: req.body?.smsCount,
          amountBdt: req.body?.amountBdt,
          priceOverrideReason: req.body?.priceOverrideReason,
          paymentMethod: req.body?.paymentMethod,
          trxId: req.body?.trxId,
          note: req.body?.note,
          idempotencyKey: req.body?.idempotencyKey,
        },
        { plans, packages, topUpRateBdt }
      );

      if (!parsed.ok) {
        res.status(400).json({
          ok: false,
          errorCode: 'VALIDATION_FAILED',
          message: parsed.errorBn,
        });
        return;
      }

      const data = parsed.data;
      const purchaseId = `man_${data.idempotencyKey}`;
      const reference = buildManualOrderReference(data.orderType, data.idempotencyKey);
      const userRef = doc(db, 'users', data.userId);
      const purchaseRef = doc(db, 'purchases', purchaseId);
      const ledgerRef = doc(db, 'wallets', data.userId, 'ledger', `led_${data.idempotencyKey}`);
      const auditRef = doc(db, 'paymentAudits', `aud_${data.idempotencyKey}`);
      const adminName = actor.name;

      const txResult = await runTransaction(db, async (tx) => {
        const [existingSnap, uSnap] = await Promise.all([tx.get(purchaseRef), tx.get(userRef)]);
        if (existingSnap.exists()) {
          const prev = existingSnap.data();
          return {
            alreadyProcessed: true,
            purchaseId,
            reference: String(prev.reference || reference),
            smsCount: Number(prev.smsCount || data.smsCount),
            amountBdt: Number(prev.amountBdt || data.amountBdt),
            merchantName: String(prev.userName || ''),
            prevBalance: 0,
            balanceAfter: 0,
          };
        }
        if (!uSnap.exists()) throw new Error('USER_NOT_FOUND');

        const u = uSnap.data();
        const userTid = normalizeTenantId(u.tenantId);
        if (!evaluateTenantBoundary(actor.tenantId, userTid).allowed) {
          throw new Error('TENANT_MISMATCH');
        }

        const prevBalance = Number(u.smsBalance || 0);
        const nextBalance = prevBalance + data.smsCount;
        const nextTotalGiven = Number(u.totalCreditsGiven || 0) + data.smsCount;
        const merchantName = String(u.name || 'মার্চেন্ট');
        const merchantEmail = String(u.email || '');
        const merchantPhone = typeof u.phone === 'string' ? u.phone : null;

        tx.set(purchaseRef, {
          tenantId: userTid,
          environment: APP_ENVIRONMENT,
          reference,
          userId: data.userId,
          userName: merchantName,
          userEmail: merchantEmail,
          buyerName: merchantName,
          buyerPhone: merchantPhone,
          buyerEmail: merchantEmail,
          type: data.orderType,
          planId: data.planId,
          planName: data.planName,
          packageId: data.packageId,
          packageName: data.packageName,
          changeType: data.planChangeType,
          smsCount: data.smsCount,
          amountBdt: data.amountBdt,
          originalAmountBdt: data.defaultAmountBdt,
          priceOverrideReason: data.priceOverrideReason,
          status: 'paid',
          source: 'manual',
          isManual: true,
          paymentMethod: data.paymentMethod,
          manualNote: data.note,
          idempotencyKey: data.idempotencyKey,
          websiteId: null,
          websiteName: null,
          checkoutUrl: null,
          transactionId: data.trxId,
          paidAmountBdt: data.amountBdt,
          paidAt: serverTimestamp(),
          expiresAt: null,
          manualMarkReason: data.effectiveReason,
          manualMarkedBy: actor.uid,
          manualMarkedByName: adminName,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });

        const userUpdate: Record<string, unknown> = {
          smsBalance: nextBalance,
          totalCreditsGiven: nextTotalGiven,
          updatedAt: serverTimestamp(),
        };
        if (data.orderType === 'plan' && data.planId && data.planName) {
          userUpdate.planId = data.planId;
          userUpdate.planName = data.planName;
        }
        tx.update(userRef, userUpdate);

        tx.set(ledgerRef, {
          tenantId: userTid,
          userId: data.userId,
          type: 'credit',
          amount: data.smsCount,
          balanceAfter: nextBalance,
          reason: `ম্যানুয়াল ${data.orderType === 'plan' ? `প্ল্যান (${data.planName})` : data.orderType === 'package' ? `প্যাকেজ (${data.packageName})` : 'রিচার্জ'} — ${reference}`.slice(0, 200),
          createdBy: svcUid,
          createdAt: serverTimestamp(),
        });

        tx.set(auditRef, {
          tenantId: userTid,
          purchaseId,
          reference,
          userId: data.userId,
          userName: merchantName,
          smsCount: data.smsCount,
          amountBdt: data.amountBdt,
          reason: data.effectiveReason,
          action: 'manual_order_created',
          orderCategory: data.orderType === 'plan' ? 'plan' : 'recharge',
          paymentMethod: data.paymentMethod,
          trxId: data.trxId,
          note: data.note || data.priceOverrideReason || null,
          adminUid: actor.uid,
          adminName,
          adminEmail: actor.email,
          createdAt: serverTimestamp(),
        });

        return {
          alreadyProcessed: false,
          purchaseId,
          reference,
          smsCount: data.smsCount,
          amountBdt: data.amountBdt,
          merchantName,
          prevBalance,
          balanceAfter: nextBalance,
        };
      });

      if (!txResult.alreadyProcessed) {
        const itemLabel =
          data.orderType === 'plan'
            ? `প্ল্যান (${data.planName})`
            : data.orderType === 'package'
              ? `প্যাকেজ (${data.packageName})`
              : 'SMS টপ-আপ';
        await writeAdminAudit(db, {
          tenantId: actor.tenantId,
          category: 'money',
          action: 'manual_order_created',
          detailBn: `${txResult.merchantName}-এর জন্য ম্যানুয়াল ${itemLabel} অর্ডার (${txResult.reference}) তৈরি করে ${txResult.smsCount} SMS যোগ করা হয়েছে (৳${txResult.amountBdt} · ${data.paymentMethod}).`,
          reason: data.effectiveReason,
          targetId: txResult.purchaseId,
          targetLabel: txResult.reference,
          beforeValue: `ব্যালেন্স ${txResult.prevBalance} SMS`,
          afterValue: `৳${txResult.amountBdt} · ব্যালেন্স ${txResult.balanceAfter} SMS`,
          actorRole: actor.isOwner ? 'owner' : 'staff',
          adminUid: actor.uid,
          adminName,
          adminEmail: actor.email,
        });
      }

      res.json({
        ok: true,
        alreadyProcessed: txResult.alreadyProcessed,
        purchaseId: txResult.purchaseId,
        reference: txResult.reference,
        smsCount: txResult.smsCount,
        amountBdt: txResult.amountBdt,
        message: txResult.alreadyProcessed
          ? 'এই ম্যানুয়াল অর্ডারটি ইতিমধ্যেই সম্পন্ন হয়েছে (দ্বিগুণ ক্রেডিট হয়নি)।'
          : `ম্যানুয়াল অর্ডার (${txResult.reference}) তৈরি হয়েছে এবং ${txResult.smsCount} SMS ক্রেডিট করা হয়েছে।`,
      });
    } catch (err) {
      if (err instanceof Error && err.message === 'USER_NOT_FOUND') {
        res.status(404).json({ ok: false, errorCode: 'USER_NOT_FOUND', message: 'মার্চেন্ট অ্যাকাউন্ট পাওয়া যায়নি।' });
        return;
      }
      if (err instanceof Error && err.message === 'TENANT_MISMATCH') {
        res.status(404).json({ ok: false, errorCode: 'NOT_FOUND', message: 'মার্চেন্ট অ্যাকাউন্ট পাওয়া যায়নি।' });
        return;
      }
      res.status(500).json({
        ok: false,
        errorCode: 'MANUAL_ORDER_FAILED',
        message: 'ম্যানুয়াল অর্ডার তৈরি করা সম্ভব হয়নি।',
      });
    }
  });

  // ---------------------------------------------------------------------------
  // B3. SUPER ADMIN — Reverse a Manual Order (Immutable Reversing Entry, Never Delete)
  // ---------------------------------------------------------------------------
  app.post('/api/admin/purchases/:purchaseId/reverse', async (req, res) => {
    const actor = await requireAdminActorOrSend(req, res, firebaseConfig, getBackendService, {
      permission: 'manualMarkPaid',
    });
    if (!actor) return;

    const purchaseId = String(req.params.purchaseId || '').trim();
    if (!/^[a-zA-Z0-9_-]{1,128}$/.test(purchaseId)) {
      res.status(400).json({ ok: false, errorCode: 'INVALID_ID', message: 'সঠিক অর্ডার ID নয়।' });
      return;
    }

    const parsed = validateManualReverseInput({ reason: req.body?.reason });
    if (!parsed.ok) {
      res.status(400).json({ ok: false, errorCode: 'REASON_REQUIRED', message: parsed.errorBn });
      return;
    }
    const reason = parsed.reason;

    try {
      const { db, uid: svcUid } = await getBackendService();
      const origRef = doc(db, 'purchases', purchaseId);
      const preSnap = await getDoc(origRef);
      if (!preSnap.exists()) {
        res.status(404).json({ ok: false, errorCode: 'NOT_FOUND', message: 'অর্ডারটি পাওয়া যায়নি।' });
        return;
      }
      const preData = preSnap.data() as Partial<PurchaseRecord>;
      const purchaseTid = normalizeTenantId(preData.tenantId);
      if (!evaluateTenantBoundary(actor.tenantId, purchaseTid).allowed) {
        await recordCrossTenantProbeAnd404(db, res, {
          actorUid: actor.uid,
          actorEmail: actor.email,
          actorTenantId: actor.tenantId,
          targetResource: `purchases/${purchaseId}`,
          targetTenantId: purchaseTid,
        });
        return;
      }

      const targetUserId = String(preData.userId || '').trim();
      if (!targetUserId) {
        res.status(400).json({ ok: false, errorCode: 'NO_USER', message: 'এই অর্ডারের সাথে কোনো মার্চেন্ট যুক্ত নেই।' });
        return;
      }

      const reversalId = `rev_${purchaseId}`;
      const reversalRef = doc(db, 'purchases', reversalId);
      const userRef = doc(db, 'users', targetUserId);
      const ledgerRef = doc(db, 'wallets', targetUserId, 'ledger', `led_rev_${purchaseId}`);
      const auditRef = doc(db, 'paymentAudits', `aud_rev_${purchaseId}`);
      const adminName = actor.name;

      const txResult = await runTransaction(db, async (tx) => {
        const [origSnap, revSnap, uSnap] = await Promise.all([
          tx.get(origRef),
          tx.get(reversalRef),
          tx.get(userRef),
        ]);
        if (!origSnap.exists()) throw new Error('NOT_FOUND');
        const orig = origSnap.data() as Partial<PurchaseRecord>;

        if (orig.reversedById || revSnap.exists()) {
          return { conflict: 'ALREADY_REVERSED' as const };
        }
        if (orig.isReversal) {
          return { conflict: 'IS_REVERSAL' as const };
        }
        if (orig.status !== 'paid' || !isPurchaseManual({
          isManual: orig.isManual,
          source: orig.source ?? 'panel',
          manualMarkedBy: orig.manualMarkedBy ?? null,
          manualMarkReason: orig.manualMarkReason ?? null,
        })) {
          return { conflict: 'NOT_REVERSIBLE' as const };
        }
        if (!uSnap.exists()) throw new Error('USER_NOT_FOUND');

        const u = uSnap.data();
        const origSms = Math.max(0, Math.floor(Number(orig.smsCount || 0)));
        const origAmount = Number(orig.paidAmountBdt ?? orig.amountBdt ?? 0);
        const prevBalance = Math.max(0, Math.floor(Number(u.smsBalance || 0)));
        const prevTotalGiven = Math.max(0, Math.floor(Number(u.totalCreditsGiven || 0)));
        const debitedSms = Math.min(prevBalance, origSms);
        const nextBalance = prevBalance - debitedSms;
        const nextTotalGiven = Math.max(0, prevTotalGiven - origSms);
        const origRefCode = String(orig.reference || purchaseId);
        const reversalRefCode = `REV-${origRefCode}`.slice(0, 64);
        const merchantName = String(u.name || orig.userName || 'মার্চেন্ট');

        // Mark original as reversed/refunded (NEVER delete)
        tx.update(origRef, {
          status: 'refunded',
          refundReason: reason,
          refundedAt: serverTimestamp(),
          reversedById: reversalId,
          reversedByUid: actor.uid,
          reversedByName: adminName,
          reversedAt: serverTimestamp(),
          reversalReason: reason,
          updatedAt: serverTimestamp(),
        });

        // Create immutable reversing entry document
        tx.set(reversalRef, {
          tenantId: purchaseTid,
          reference: reversalRefCode,
          userId: targetUserId,
          userName: merchantName,
          userEmail: String(u.email || orig.userEmail || ''),
          buyerName: merchantName,
          buyerPhone: typeof u.phone === 'string' ? u.phone : orig.buyerPhone ?? null,
          buyerEmail: String(u.email || orig.userEmail || ''),
          type: orig.type || 'topup',
          planId: orig.planId ?? null,
          planName: orig.planName ?? null,
          packageId: orig.packageId ?? null,
          packageName: orig.packageName ?? null,
          changeType: orig.changeType ?? null,
          smsCount: -origSms,
          amountBdt: -Math.abs(origAmount),
          paidAmountBdt: -Math.abs(origAmount),
          status: 'refunded',
          source: 'manual',
          isManual: true,
          isReversal: true,
          reversalOfPurchaseId: purchaseId,
          reversalOfReference: origRefCode,
          reversalReason: reason,
          paymentMethod: orig.paymentMethod ?? null,
          manualNote: reason,
          websiteId: null,
          websiteName: null,
          checkoutUrl: null,
          transactionId: orig.transactionId ?? null,
          paidAt: serverTimestamp(),
          expiresAt: null,
          manualMarkReason: `রিভার্স এন্ট্রি (${origRefCode}): ${reason}`.slice(0, 240),
          manualMarkedBy: actor.uid,
          manualMarkedByName: adminName,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });

        tx.update(userRef, {
          smsBalance: nextBalance,
          totalCreditsGiven: nextTotalGiven,
          updatedAt: serverTimestamp(),
        });

        if (debitedSms > 0) {
          tx.set(ledgerRef, {
            tenantId: purchaseTid,
            userId: targetUserId,
            type: 'debit',
            amount: debitedSms,
            balanceAfter: nextBalance,
            reason: `রিভার্স এন্ট্রি (${origRefCode}): ${reason}`.slice(0, 200),
            createdBy: svcUid,
            createdAt: serverTimestamp(),
          });
        }

        const orderCategory: 'plan' | 'recharge' = orig.type === 'plan' ? 'plan' : 'recharge';
        tx.set(auditRef, {
          tenantId: purchaseTid,
          purchaseId: reversalId,
          reference: reversalRefCode,
          reversalOfPurchaseId: purchaseId,
          userId: targetUserId,
          userName: merchantName,
          smsCount: -origSms,
          amountBdt: -Math.abs(origAmount),
          reason,
          action: 'manual_order_reversed',
          orderCategory,
          paymentMethod: orig.paymentMethod ?? null,
          trxId: orig.transactionId ?? null,
          note: reason,
          adminUid: actor.uid,
          adminName,
          adminEmail: actor.email,
          createdAt: serverTimestamp(),
        });

        return {
          conflict: null,
          reversalId,
          reversalRefCode,
          origRefCode,
          origAmount,
          origSms,
          debitedSms,
          prevBalance,
          balanceAfter: nextBalance,
          merchantName,
        };
      });

      if (txResult.conflict === 'ALREADY_REVERSED') {
        res.status(409).json({ ok: false, errorCode: 'ALREADY_REVERSED', message: 'এই অর্ডারটির রিভার্স এন্ট্রি ইতিমধ্যেই তৈরি করা হয়েছে।' });
        return;
      }
      if (txResult.conflict === 'IS_REVERSAL' || txResult.conflict === 'NOT_REVERSIBLE') {
        res.status(409).json({ ok: false, errorCode: 'NOT_REVERSIBLE', message: 'শুধুমাত্র পরিশোধিত ম্যানুয়াল অর্ডারেই রিভার্স এন্ট্রি করা যাবে।' });
        return;
      }

      await writeAdminAudit(db, {
        tenantId: actor.tenantId,
        category: 'money',
        action: 'manual_order_reversed',
        detailBn: `${txResult.merchantName}-এর ম্যানুয়াল অর্ডার ${txResult.origRefCode} (৳${txResult.origAmount})-এর বিপরীতে রিভার্স এন্ট্রি (${txResult.reversalRefCode}) তৈরি করা হয়েছে (${txResult.debitedSms} SMS সমন্বয়)।`,
        reason,
        targetId: txResult.reversalId,
        targetLabel: txResult.reversalRefCode,
        beforeValue: `পরিশোধিত ৳${txResult.origAmount} (ব্যালেন্স ${txResult.prevBalance} SMS)`,
        afterValue: `রিভার্স এন্ট্রি (ব্যালেন্স ${txResult.balanceAfter} SMS)`,
        actorRole: actor.isOwner ? 'owner' : 'staff',
        adminUid: actor.uid,
        adminName,
        adminEmail: actor.email,
      });

      res.json({
        ok: true,
        reversalId: txResult.reversalId,
        reference: txResult.reversalRefCode,
        debitedSms: txResult.debitedSms,
        message: `রিভার্স এন্ট্রি (${txResult.reversalRefCode}) সংরক্ষিত হয়েছে এবং ${txResult.debitedSms} SMS সমন্বয় করা হয়েছে।`,
      });
    } catch (err) {
      if (err instanceof Error && err.message === 'USER_NOT_FOUND') {
        res.status(404).json({ ok: false, errorCode: 'USER_NOT_FOUND', message: 'মার্চেন্ট অ্যাকাউন্ট পাওয়া যায়নি।' });
        return;
      }
      res.status(500).json({
        ok: false,
        errorCode: 'REVERSE_FAILED',
        message: 'রিভার্স এন্ট্রি তৈরি করা সম্ভব হয়নি।',
      });
    }
  });

  // ---------------------------------------------------------------------------
  // C. CUSTOMER CHECKOUT (Plan, Custom Top-Up, or Recharge Package via PayVerify)
  // ---------------------------------------------------------------------------
  interface CheckoutExecutionOutcome {
    statusCode: number;
    body: Record<string, unknown>;
  }
  const inFlightMerchantCheckouts = new Map<string, Promise<CheckoutExecutionOutcome>>();

  async function executeCheckoutCreation(opts: {
    req: Request;
    res: Response;
    userId: string;
    type: 'plan' | 'topup' | 'package';
    planId?: string;
    packageId?: string;
    smsCountRaw?: unknown;
    idempotencyKey?: string;
    retryReference?: string;
    source: 'panel' | 'recharge_link';
    websiteId?: string | null;
    websiteName?: string | null;
    returnPath: string;
  }) {
    const {
      req,
      res,
      userId,
      type,
      planId,
      packageId,
      smsCountRaw,
      idempotencyKey,
      retryReference,
      source,
      websiteId,
      websiteName,
    } = opts;

    const cleanIdempotencyKey =
      typeof idempotencyKey === 'string' ? idempotencyKey.trim().slice(0, 80) : '';
    const cleanRetryReference =
      typeof retryReference === 'string' ? retryReference.trim().slice(0, 64) : '';

    try {
      const { db } = await getBackendService();
      const userSnap = await getDoc(doc(db, 'users', userId));
      if (!userSnap.exists()) {
        res.status(404).json({ ok: false, errorCode: 'USER_NOT_FOUND', message: 'অ্যাকাউন্ট পাওয়া যায়নি।' });
        return;
      }
      const userData = userSnap.data();
      const userTenantId = normalizeTenantId(userData.tenantId);

      const edition = await getEditionModeAndOwner(db, userTenantId);
      if (edition.mode === 'single_user') {
        res.status(403).json({
          ok: false,
          errorCode: 'SINGLE_USER_MODE_ACTIVE',
          message: 'এই সিস্টেমটি Single-User মোডে চালু আছে। প্ল্যান কেনা ও রিচার্জ সুবিধা বন্ধ রয়েছে।',
        });
        return;
      }
      if (userData.isActive !== true) {
        res.status(403).json({
          ok: false,
          errorCode: 'ACCOUNT_DISABLED',
          message: 'অ্যাকাউন্টটি নিষ্ক্রিয় রয়েছে। এই মুহূর্তে রিচার্জ করা যাবে না।',
        });
        return;
      }

      const tenantCtx = await getTenantAndLicenceContext(db, userTenantId);
      if (!tenantCtx.lifecycle.allowNewPurchases) {
        res.status(403).json({
          ok: false,
          errorCode: 'LICENCE_PURCHASE_PAUSED',
          message:
            tenantCtx.lifecycle.bannerBn ||
            'লাইসেন্সের মেয়াদ বা অবস্থার কারণে এই মুহূর্তে নতুন ক্রয় ও রিচার্জ স্থগিত রয়েছে।',
        });
        return;
      }

      const [pubData, savedPv] = await Promise.all([
        getTenantSettingDoc(db, userTenantId, 'paymentPublic'),
        readSavedPayVerifyConfig(db, userTenantId),
      ]);

      const pub = pubData ?? {};
      const topUpRateBdt =
        typeof pub.topUpRateBdt === 'number' ? pub.topUpRateBdt : DEFAULT_TOPUP_RATE_BDT;
      const minTopUpSms =
        typeof pub.minTopUpSms === 'number' ? pub.minTopUpSms : DEFAULT_MIN_TOPUP_SMS;

      let smsCount = 0;
      let amountBdt = 0;
      let resolvedPlanId: string | null = null;
      let resolvedPlanName: string | null = null;
      let resolvedPackageId: string | null = null;
      let resolvedPackageName: string | null = null;
      let description = '';

      if (type === 'plan') {
        if (!planId || !/^[a-zA-Z0-9_-]{1,64}$/.test(planId)) {
          res.status(400).json({ ok: false, errorCode: 'INVALID_PLAN', message: 'সঠিক প্ল্যান নির্বাচন করুন।' });
          return;
        }
        const planSnap = await getDoc(doc(db, 'plans', planId));
        if (!planSnap.exists() || !evaluateTenantBoundary(userTenantId, planSnap.data().tenantId).allowed) {
          res.status(404).json({ ok: false, errorCode: 'PLAN_NOT_FOUND', message: 'নির্বাচিত প্ল্যানটি পাওয়া যায়নি।' });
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
        smsCount = Number(plan.smsCount || 0);
        amountBdt = Number(plan.priceBdt || 0);
        resolvedPlanId = String(plan.id || planSnap.id);
        resolvedPlanName = String(plan.name || resolvedPlanId);
        description = `${resolvedPlanName} (${smsCount} SMS)`;
      } else if (type === 'package') {
        if (!packageId || !/^[a-zA-Z0-9_-]{1,80}$/.test(packageId)) {
          res.status(400).json({
            ok: false,
            errorCode: 'INVALID_PACKAGE',
            message: 'সঠিক রিচার্জ প্যাকেজ নির্বাচন করুন।',
          });
          return;
        }
        const pkgSnap = await getDoc(doc(db, 'rechargePackages', packageId));
        if (!pkgSnap.exists() || !evaluateTenantBoundary(userTenantId, pkgSnap.data().tenantId).allowed) {
          res.status(404).json({
            ok: false,
            errorCode: 'PACKAGE_NOT_FOUND',
            message: 'নির্বাচিত রিচার্জ প্যাকেজটি পাওয়া যায়নি।',
          });
          return;
        }
        const pkg = pkgSnap.data();
        if (pkg.isActive === false) {
          res.status(400).json({
            ok: false,
            errorCode: 'PACKAGE_INACTIVE',
            message: 'এই রিচার্জ প্যাকেজটি বর্তমানে বন্ধ আছে।',
          });
          return;
        }
        smsCount = Math.floor(Number(pkg.smsCount || 0));
        amountBdt = Number(pkg.priceBdt || 0);
        if (!Number.isFinite(smsCount) || smsCount <= 0 || !Number.isFinite(amountBdt) || amountBdt <= 0) {
          res.status(400).json({
            ok: false,
            errorCode: 'INVALID_PACKAGE_PRICING',
            message: 'প্যাকেজটির SMS বা মূল্য সঠিক নয়। অ্যাডমিনের সাথে যোগাযোগ করুন।',
          });
          return;
        }
        resolvedPackageId = pkgSnap.id;
        resolvedPackageName =
          typeof pkg.name === 'string' && pkg.name.trim()
            ? pkg.name.trim()
            : `${smsCount} SMS প্যাকেজ`;
        description = `${resolvedPackageName} (${smsCount} SMS)`;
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
        description = `কাস্টম টপ-আপ (${smsCount} SMS)`;
      }

      const dedupeSignature = buildCheckoutDedupeSignature({
        scopeId: userId,
        type,
        planId: resolvedPlanId,
        packageId: resolvedPackageId,
        smsCount,
      });
      const inFlightKey = `${userId}:${cleanIdempotencyKey || dedupeSignature}`;

      const existingFlight = inFlightMerchantCheckouts.get(inFlightKey);
      if (existingFlight) {
        const shared = await existingFlight;
        res.status(shared.statusCode).json(shared.body);
        return;
      }

      const runCheckout = async (): Promise<CheckoutExecutionOutcome> => {
        const nowMs = Date.now();
        const recentSnap = await getDocs(
          query(collection(db, 'purchases'), where('userId', '==', userId), limit(30))
        ).catch(() => null);

        let reusableFailedDoc: {
          id: string;
          reference: string;
          attemptCount: number;
        } | null = null;

        if (recentSnap && !recentSnap.empty) {
          const docsSorted = recentSnap.docs
            .map((d) => ({
              id: d.id,
              data: d.data(),
              updatedAtMs: toMillisSafe(d.data().updatedAt) ?? toMillisSafe(d.data().createdAt) ?? 0,
            }))
            .sort((a, b) => b.updatedAtMs - a.updatedAtMs);

          for (const entry of docsSorted) {
            const d = entry.data;
            const expMs = toMillisSafe(d.expiresAt) ?? 0;
            const docRefStr = typeof d.reference === 'string' ? d.reference.trim() : '';
            const docIdem = typeof d.idempotencyKey === 'string' ? d.idempotencyKey.trim() : '';
            const docSig = typeof d.dedupeSignature === 'string' ? d.dedupeSignature.trim() : '';

            // 1. If an unexpired PayVerify session with a REAL checkoutUrl already exists for this intent, reuse it!
            const matchesActiveIntent =
              (cleanIdempotencyKey && docIdem === cleanIdempotencyKey) ||
              (cleanRetryReference && docRefStr === cleanRetryReference) ||
              (docSig && docSig === dedupeSignature);

            if (
              matchesActiveIntent &&
              hasRealPendingCheckoutSession(
                {
                  status: typeof d.status === 'string' ? d.status : null,
                  checkoutUrl: typeof d.checkoutUrl === 'string' ? d.checkoutUrl : null,
                  expiresAtMs: expMs,
                },
                nowMs
              )
            ) {
              return {
                statusCode: 200,
                body: {
                  ok: true,
                  reused: true,
                  purchaseId: entry.id,
                  reference: docRefStr,
                  type: d.type || type,
                  planName: typeof d.planName === 'string' ? d.planName : resolvedPlanName,
                  packageId: typeof d.packageId === 'string' ? d.packageId : resolvedPackageId,
                  packageName: typeof d.packageName === 'string' ? d.packageName : resolvedPackageName,
                  smsCount: Number(d.smsCount || smsCount),
                  amountBdt: Number(d.amountBdt || amountBdt),
                  status: 'payment_pending',
                  expiresAtMs: expMs,
                  checkoutUrl: String(d.checkoutUrl),
                  warningBn: null,
                },
              };
            }

            // 2. If a previous failed session exists for this retry/intent, reuse the SAME purchaseId & reference!
            if (
              !reusableFailedDoc &&
              docRefStr &&
              canReuseFailedCheckoutRecord(
                {
                  status: typeof d.status === 'string' ? d.status : null,
                  reference: docRefStr,
                  idempotencyKey: docIdem || null,
                  dedupeSignature: docSig || null,
                  updatedAtMs: entry.updatedAtMs,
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
                id: entry.id,
                reference: docRefStr,
                attemptCount: Number(d.attemptCount || 1),
              };
            }
          }
        }

        const purchaseId = reusableFailedDoc ? reusableFailedDoc.id : randomDocId('pur');
        const reference = reusableFailedDoc ? reusableFailedDoc.reference : generatePurchaseReference();
        const nextAttemptCount = reusableFailedDoc ? reusableFailedDoc.attemptCount + 1 : 1;
        const expiresAtMs = Date.now() + PURCHASE_EXPIRY_MS;

        const backendOrigin = await resolveCanonicalBaseUrlForRequest(req, getBackendService);
        const slugHdr = String(req.header('x-sendx-tenant-slug') || '').trim().toLowerCase();
        const frontendOrigin = resolveCheckoutFrontendOrigin(
          req,
          backendOrigin,
          savedPv.baseUrl
        );
        const returnUrls = buildCheckoutReturnUrls({
          frontendOrigin,
          reference,
          tenantSlug: slugHdr || null,
        });
        const webhookUrl = `${backendOrigin}/api/payments/payverify/webhook${
          userTenantId ? `?tenant=${encodeURIComponent(userTenantId)}` : ''
        }`;

        const pvResult = await createPayVerifyCheckout({
          baseUrl: savedPv.baseUrl,
          storeId: savedPv.storeId,
          storeKey: savedPv.storeKey,
          reference,
          amountBdt,
          customerName: String(userData.name || 'Customer'),
          customerEmail: String(userData.email || ''),
          customerPhone: typeof userData.phone === 'string' ? userData.phone : undefined,
          returnUrl: returnUrls.returnUrl,
          successUrl: returnUrls.successUrl,
          failUrl: returnUrls.failUrl,
          cancelUrl: returnUrls.cancelUrl,
          webhookUrl,
          description,
        });

        void logAdminPaymentSessionDiagnostic(db, {
          tenantId: userTenantId,
          reference,
          purchaseType: type,
          source,
          frontendOrigin,
          returnUrl: returnUrls.returnUrl,
          successUrl: returnUrls.successUrl,
          failUrl: returnUrls.failUrl,
          cancelUrl: returnUrls.cancelUrl,
          canonicalUrlUsed: isForbiddenCheckoutReturnHost(backendOrigin, savedPv.baseUrl)
            ? null
            : backendOrigin,
          payVerifyBaseUrl: savedPv.baseUrl,
          payverifySessionOk: Boolean(pvResult.checkoutUrl),
          payverifyHttpStatus: pvResult.httpStatus,
          errorCode: pvResult.errorCode,
        });

        const baseRecord: Record<string, unknown> = {
          tenantId: userTenantId,
          environment: APP_ENVIRONMENT,
          reference,
          userId,
          userName: String(userData.name || ''),
          userEmail: String(userData.email || ''),
          type,
          planId: resolvedPlanId,
          planName: resolvedPlanName,
          packageId: resolvedPackageId,
          packageName: resolvedPackageName,
          smsCount,
          amountBdt,
          source,
          websiteId: websiteId ?? null,
          websiteName: websiteName ?? null,
          returnUrlSent: returnUrls.returnUrl,
          successUrlSent: returnUrls.successUrl,
          failUrlSent: returnUrls.failUrl,
          cancelUrlSent: returnUrls.cancelUrl,
          transactionId: null,
          paidAmountBdt: null,
          paidAt: null,
          manualMarkReason: null,
          manualMarkedBy: null,
          manualMarkedByName: null,
          idempotencyKey: cleanIdempotencyKey || null,
          dedupeSignature,
          attemptCount: nextAttemptCount,
          updatedAt: serverTimestamp(),
        };
        if (!reusableFailedDoc) {
          baseRecord.createdAt = serverTimestamp();
        }

        // CRITICAL: Never create a fake "payment_pending" order or 30-min countdown timer if PayVerify failed!
        if (!pvResult.checkoutUrl) {
          const failureCode = pvResult.errorCode || 'PAYVERIFY_SESSION_FAILED';
          const failureReasonBn =
            pvResult.errorBn ||
            pvResult.warningBn ||
            'PayVerify পেমেন্ট সেশন তৈরি করা যায়নি। পেমেন্ট সেটিংস যাচাই করে আবার চেষ্টা করুন।';

          await setDoc(
            doc(db, 'purchases', purchaseId),
            {
              ...baseRecord,
              status: 'failed',
              checkoutUrl: null,
              expiresAt: null,
              failureCode,
              failureReasonBn,
              failureHttpStatus: pvResult.httpStatus,
            },
            { merge: true }
          );

          return {
            statusCode: pvResult.isConfigError ? 422 : 502,
            body: {
              ok: false,
              errorCode: failureCode,
              message: failureReasonBn,
              purchaseId,
              reference,
              canRetry: true,
            },
          };
        }

        await setDoc(
          doc(db, 'purchases', purchaseId),
          {
            ...baseRecord,
            status: 'payment_pending',
            checkoutUrl: pvResult.checkoutUrl,
            expiresAt: Timestamp.fromMillis(expiresAtMs),
            failureCode: null,
            failureReasonBn: null,
            failureHttpStatus: null,
          },
          { merge: true }
        );

        return {
          statusCode: 201,
          body: {
            ok: true,
            purchaseId,
            reference,
            type,
            planName: resolvedPlanName,
            packageId: resolvedPackageId,
            packageName: resolvedPackageName,
            smsCount,
            amountBdt,
            status: 'payment_pending',
            expiresAtMs,
            checkoutUrl: pvResult.checkoutUrl,
            warningBn: null,
          },
        };
      };

      const flightPromise = runCheckout();
      inFlightMerchantCheckouts.set(inFlightKey, flightPromise);
      try {
        const outcome = await flightPromise;
        res.status(outcome.statusCode).json(outcome.body);
      } finally {
        inFlightMerchantCheckouts.delete(inFlightKey);
      }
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

    const rawType = String(req.body?.type || '').trim().toLowerCase();
    const type: 'plan' | 'topup' | 'package' =
      rawType === 'topup' ? 'topup' : rawType === 'package' ? 'package' : 'plan';

    await executeCheckoutCreation({
      req,
      res,
      userId: user.uid,
      type,
      planId: typeof req.body?.planId === 'string' ? req.body.planId.trim() : undefined,
      packageId: typeof req.body?.packageId === 'string' ? req.body.packageId.trim() : undefined,
      smsCountRaw: req.body?.smsCount,
      idempotencyKey:
        typeof req.body?.idempotencyKey === 'string' ? req.body.idempotencyKey.trim() : undefined,
      retryReference:
        typeof req.body?.retryReference === 'string' ? req.body.retryReference.trim() : undefined,
      source: 'panel',
      returnPath: type === 'plan' ? '/login/plans' : '/login/recharge',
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

      // Resolve tenant context from query param OR matching purchase document so each tenant's PayVerify secret is verified independently
      const queryTid = normalizeTenantId(req.query?.tenant);
      let prePurchaseSnap = referenceHint
        ? await getDocs(
            query(collection(db, 'purchases'), where('reference', '==', referenceHint), limit(1))
          )
        : null;
      const purchaseTid =
        prePurchaseSnap && !prePurchaseSnap.empty
          ? normalizeTenantId(prePurchaseSnap.docs[0].data().tenantId)
          : queryTid;

      const secretDocId = purchaseTid ? `tenant_${purchaseTid}_payverify` : 'payverify';
      const secretSnap = await getDoc(doc(db, 'serverSecrets', secretDocId));
      const configuredSecret =
        secretSnap.exists() && typeof secretSnap.data().webhookSecret === 'string'
          ? secretSnap.data().webhookSecret.trim()
          : '';

      const logRejection = async (reason: string) => {
        try {
          await setDoc(doc(db, 'webhookRejections', randomDocId('wrj')), {
            tenantId: purchaseTid,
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
      const normalizedTrx = normalizeTrxId(transactionId);
      const paidAmountBdt = Number(
        req.body?.amount ?? req.body?.paid_amount ?? req.body?.amount_bdt ?? NaN
      );

      if ((!reference && !normalizedTrx) || !transactionId || !Number.isFinite(paidAmountBdt) || paidAmountBdt <= 0) {
        await logRejection('অসম্পূর্ণ পেলোড (reference/transaction_id অথবা amount অনুপস্থিত)');
        res.status(400).json({
          ok: false,
          errorCode: 'INVALID_PAYLOAD',
          message: 'reference/transaction_id এবং amount প্রদান করা আবশ্যক।',
        });
        return;
      }

      let purchaseSnap =
        prePurchaseSnap && !prePurchaseSnap.empty
          ? prePurchaseSnap
          : reference
            ? await getDocs(
                query(collection(db, 'purchases'), where('reference', '==', reference), limit(1))
              )
            : null;

      if ((!purchaseSnap || purchaseSnap.empty) && normalizedTrx) {
        purchaseSnap = await getDocs(
          query(collection(db, 'purchases'), where('submittedTrxId', '==', normalizedTrx), limit(1))
        );
      }

      if (!purchaseSnap || purchaseSnap.empty) {
        await logRejection(`অজানা অর্ডার রেফারেন্স (${reference || normalizedTrx})`);
        res.status(404).json({
          ok: false,
          errorCode: 'PURCHASE_NOT_FOUND',
          message: 'এই রেফারেন্সের কোনো অর্ডার পাওয়া যায়নি।',
        });
        return;
      }

      const purchaseDoc = purchaseSnap.docs[0];
      const purchaseData = purchaseDoc.data();
      const purchaseRef = purchaseDoc.ref;
      const purchaseDocTid = normalizeTenantId(purchaseData.tenantId);

      // Strict TEST/PRODUCTION isolation: never allow cross-environment payment credit
      const incomingWebhookEnv =
        req.header(SENDX_ENV_HEADER) ||
        (typeof req.body?.environment === 'string' ? req.body.environment : null);
      if (
        isEnvironmentHeaderMismatch(APP_ENVIRONMENT, incomingWebhookEnv) ||
        isPurchaseEnvironmentMismatch(APP_ENVIRONMENT, purchaseData.environment)
      ) {
        await logRejection(
          `পরিবেশ অমিল (সার্ভার: ${APP_ENVIRONMENT}, অর্ডার: ${String(purchaseData.environment || incomingWebhookEnv || 'unknown')})`
        );
        res.status(409).json({
          ok: false,
          errorCode: 'ENVIRONMENT_MISMATCH',
          message: 'টেস্ট ও প্রোডাকশন পেমেন্ট একে অপরের অ্যাকাউন্টে ক্রেডিট করা যাবে না।',
        });
        return;
      }

      const resolvedRef = String(purchaseData.reference || reference);
      const txKey = `tx_${sha256Hex(normalizedTrx || transactionId).slice(0, 48)}`;
      const processedTxRef = doc(db, 'processedTransactions', txKey);

      const isGuestOrder =
        purchaseData.source === 'guest_checkout' ||
        !purchaseData.userId ||
        typeof purchaseData.userId !== 'string';

      if (isGuestOrder) {
        const claimExpiresAtMs = Date.now() + CLAIM_WINDOW_MS;
        const guestOutcome = await runTransaction(db, async (tx) => {
          const [pSnap, processedSnap] = await Promise.all([
            tx.get(purchaseRef),
            tx.get(processedTxRef),
          ]);
          if (processedSnap.exists()) {
            return { outcome: 'duplicate_tx' as const };
          }
          if (!pSnap.exists()) {
            return { outcome: 'not_found' as const };
          }
          const p = pSnap.data();
          if (p.status === 'paid' || p.status === 'paid_unclaimed') {
            return { outcome: 'already_paid' as const, status: p.status };
          }
          if (p.status === 'refunded') {
            return { outcome: 'refunded' as const };
          }

          const expectedBdt = Number(p.amountBdt || 0);
          if (!isExactBdtAmountMatch(expectedBdt, paidAmountBdt)) {
            tx.update(purchaseRef, {
              status: 'amount_mismatch',
              paidAmountBdt,
              transactionId: normalizedTrx || transactionId,
              updatedAt: serverTimestamp(),
            });
            return { outcome: 'amount_mismatch' as const, expectedBdt, paidAmountBdt };
          }

          tx.set(processedTxRef, {
            tenantId: purchaseDocTid,
            transactionId: normalizedTrx || transactionId,
            purchaseId: pSnap.id,
            reference: resolvedRef,
            amountBdt: paidAmountBdt,
            createdAt: serverTimestamp(),
          });

          tx.update(purchaseRef, {
            status: 'paid_unclaimed',
            transactionId: normalizedTrx || transactionId,
            paidAmountBdt,
            webhookVerified: true,
            paidAt: serverTimestamp(),
            claimExpiresAtMs,
            updatedAt: serverTimestamp(),
          });

          return { outcome: 'paid_unclaimed' as const, smsCount: Number(p.smsCount || 0) };
        });

        if (guestOutcome.outcome === 'duplicate_tx' || guestOutcome.outcome === 'already_paid') {
          res.json({ ok: true, idempotent: true, credited: false, status: 'paid_unclaimed' });
          return;
        }
        if (guestOutcome.outcome === 'refunded') {
          res.json({ ok: true, credited: false, status: 'refunded' });
          return;
        }
        if (guestOutcome.outcome === 'amount_mismatch') {
          res.json({ ok: true, credited: false, status: 'amount_mismatch' });
          return;
        }
        if (guestOutcome.outcome === 'paid_unclaimed') {
          await setDoc(doc(db, 'paymentAudits', randomDocId('aud')), {
            tenantId: purchaseDocTid,
            purchaseId: purchaseDoc.id,
            reference: resolvedRef,
            userId: null,
            userName: String(purchaseData.buyerName || purchaseData.userName || 'Guest'),
            smsCount: guestOutcome.smsCount,
            amountBdt: paidAmountBdt,
            reason: `PayVerify Webhook যাচাই সম্পন্ন (TrxID: ${normalizedTrx || transactionId}) — দাবির জন্য অপেক্ষমাণ`,
            adminUid: svcUid,
            adminName: 'PayVerify Webhook',
            adminEmail: 'webhook@payverify',
            createdAt: serverTimestamp(),
          }).catch(() => {});

          res.json({
            ok: true,
            credited: false,
            unclaimed: true,
            status: 'paid_unclaimed',
            smsCount: guestOutcome.smsCount,
          });
          return;
        }

        res.status(404).json({ ok: false, errorCode: 'NOT_FOUND', message: 'অর্ডার পাওয়া যায়নি।' });
        return;
      }

      const targetUserId = String(purchaseData.userId);
      const userRef = doc(db, 'users', targetUserId);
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
            transactionId: normalizedTrx || transactionId,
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
          tenantId: purchaseDocTid,
          transactionId: normalizedTrx || transactionId,
          purchaseId: pSnap.id,
          reference: resolvedRef,
          amountBdt: paidAmountBdt,
          createdAt: serverTimestamp(),
        });

        tx.update(purchaseRef, {
          status: 'paid',
          transactionId: normalizedTrx || transactionId,
          paidAmountBdt,
          webhookVerified: true,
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
          tenantId: purchaseDocTid,
          userId: targetUserId,
          type: 'credit',
          amount: smsCount,
          balanceAfter: nextBalance,
          reason: `PayVerify পেমেন্ট (${resolvedRef} · TrxID: ${normalizedTrx || transactionId})`.slice(0, 200),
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
      const siteTenantId = normalizeTenantId(siteData.tenantId);

      const [edition, tenantCtx, userSnap] = await Promise.all([
        getEditionModeAndOwner(db, siteTenantId),
        getTenantAndLicenceContext(db, siteTenantId),
        getDoc(doc(db, 'users', String(siteData.userId))),
      ]);

      if (edition.mode === 'single_user') {
        res.status(403).json({
          ok: false,
          errorCode: 'SINGLE_USER_MODE_ACTIVE',
          message: 'এই সিস্টেমটি Single-User মোডে চালু আছে। পাবলিক রিচার্জ লিংক বর্তমানে বন্ধ রয়েছে।',
        });
        return;
      }
      if (!tenantCtx.lifecycle.allowNewPurchases) {
        res.status(403).json({
          ok: false,
          errorCode: 'LICENCE_PURCHASE_PAUSED',
          message: tenantCtx.lifecycle.bannerBn || 'এই মুহূর্তে পাবলিক রিচার্জ বন্ধ রয়েছে।',
        });
        return;
      }

      if (!userSnap.exists() || userSnap.data().isActive !== true) {
        res.status(403).json({
          ok: false,
          errorCode: 'ACCOUNT_UNAVAILABLE',
          message: 'এই ওয়েবসাইটের অ্যাকাউন্টটি বর্তমানে নিষ্ক্রিয় রয়েছে।',
        });
        return;
      }

      const [plansSnap, pubData, brandData] = await Promise.all([
        siteTenantId
          ? getDocs(query(collection(db, 'plans'), where('tenantId', '==', siteTenantId), limit(15)))
          : getDocs(query(collection(db, 'plans'), limit(15))),
        getTenantSettingDoc(db, siteTenantId, 'paymentPublic'),
        getTenantSettingDoc(db, siteTenantId, 'branding'),
      ]);

      const plans = plansSnap.docs
        .filter((d) => evaluateTenantBoundary(siteTenantId, d.data().tenantId).allowed)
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

      const pub = pubData ?? {};
      const brand = brandData ?? {};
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
        tenantId: siteTenantId,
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
      const siteTenantId = normalizeTenantId(siteData.tenantId);
      const edition = await getEditionModeAndOwner(db, siteTenantId);
      if (edition.mode === 'single_user') {
        res.status(403).json({
          ok: false,
          errorCode: 'SINGLE_USER_MODE_ACTIVE',
          message: 'এই সিস্টেমটি Single-User মোডে চালু আছে। পাবলিক রিচার্জ বর্তমানে বন্ধ রয়েছে।',
        });
        return;
      }

      const rawType = String(req.body?.type || '').trim().toLowerCase();
      const type: 'plan' | 'topup' | 'package' =
        rawType === 'topup' ? 'topup' : rawType === 'package' ? 'package' : 'plan';

      await executeCheckoutCreation({
        req,
        res,
        userId: String(siteData.userId),
        type,
        planId: typeof req.body?.planId === 'string' ? req.body.planId.trim() : undefined,
        packageId: typeof req.body?.packageId === 'string' ? req.body.packageId.trim() : undefined,
        smsCountRaw: req.body?.smsCount,
        idempotencyKey:
          typeof req.body?.idempotencyKey === 'string' ? req.body.idempotencyKey.trim() : undefined,
        retryReference:
          typeof req.body?.retryReference === 'string' ? req.body.retryReference.trim() : undefined,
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
        type: String(p.type || 'plan'),
        planId: p.planId ?? null,
        planName: p.planName ?? null,
        packageId: p.packageId ?? null,
        packageName: p.packageName ?? null,
        source: typeof p.source === 'string' ? p.source : null,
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
  // F. CUSTOMER DELIVERY WEBHOOK SETTINGS & TEST (Live + Sandbox Isolated)
  // ---------------------------------------------------------------------------
  app.post('/api/customer/webhook', async (req, res) => {
    const user = await verifyCustomerBearerToken(firebaseConfig, extractBearer(req), getBackendService);
    if (!user) {
      res.status(401).json({ ok: false, errorCode: 'UNAUTHORIZED', message: 'আগে লগইন করুন।' });
      return;
    }

    const hasLiveUrl = typeof req.body?.url === 'string';
    const rawUrl = hasLiveUrl ? req.body.url.trim() : undefined;
    const customSecret = typeof req.body?.secret === 'string' ? req.body.secret.trim() : '';
    const rotateSecret = Boolean(req.body?.rotateSecret);

    const hasSandboxUrl = typeof req.body?.sandboxUrl === 'string';
    const rawSandboxUrl = hasSandboxUrl ? req.body.sandboxUrl.trim() : undefined;
    const customSandboxSecret =
      typeof req.body?.sandboxSecret === 'string' ? req.body.sandboxSecret.trim() : '';
    const rotateSandboxSecret = Boolean(req.body?.rotateSandboxSecret);

    let normalizedUrl: string | null | undefined = undefined;
    if (rawUrl !== undefined) {
      if (rawUrl === '') {
        normalizedUrl = null;
      } else {
        const check = await assertSafeExternalUrlWithDns(rawUrl);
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
    }

    let normalizedSandboxUrl: string | null | undefined = undefined;
    if (rawSandboxUrl !== undefined) {
      if (rawSandboxUrl === '') {
        normalizedSandboxUrl = null;
      } else {
        const check = await assertSafeExternalUrlWithDns(rawSandboxUrl);
        if (!check.valid) {
          res.status(400).json({
            ok: false,
            errorCode: 'INVALID_WEBHOOK_URL',
            message: check.reasonBn || 'সঠিক পাবলিক স্যান্ডবক্স Webhook URL লিখুন।',
          });
          return;
        }
        normalizedSandboxUrl = check.normalized;
      }
    }

    if (customSecret && (customSecret.length < 12 || customSecret.length > 128)) {
      res.status(400).json({
        ok: false,
        errorCode: 'INVALID_WEBHOOK_SECRET',
        message: 'Webhook Secret কমপক্ষে ১২ এবং সর্বোচ্চ ১২৮ অক্ষরের হতে হবে।',
      });
      return;
    }

    if (customSandboxSecret && (customSandboxSecret.length < 12 || customSandboxSecret.length > 128)) {
      res.status(400).json({
        ok: false,
        errorCode: 'INVALID_WEBHOOK_SECRET',
        message: 'স্যান্ডবক্স Webhook Secret কমপক্ষে ১২ এবং সর্বোচ্চ ১২৮ অক্ষরের হতে হবে।',
      });
      return;
    }

    try {
      const { db } = await getBackendService();
      const userSnap = await getDoc(doc(db, 'users', user.uid));
      const userTenantId = userSnap.exists() ? normalizeTenantId(userSnap.data().tenantId) : null;
      const secretRef = doc(db, 'serverSecrets', `cwh_${user.uid}`);
      const metaRef = doc(db, 'customerWebhooks', user.uid);

      const [prevSecretSnap, prevMetaSnap] = await Promise.all([
        getDoc(secretRef),
        getDoc(metaRef),
      ]);

      const prevSecData = prevSecretSnap.exists() ? prevSecretSnap.data() : {};
      const prevSecret = typeof prevSecData.secret === 'string' ? prevSecData.secret : '';
      const prevSandboxSecret =
        typeof prevSecData.sandboxSecret === 'string' ? prevSecData.sandboxSecret : '';
      const prevMeta = prevMetaSnap.exists() ? prevMetaSnap.data() : {};

      const nextLiveUrl =
        normalizedUrl !== undefined
          ? normalizedUrl
          : typeof prevSecData.url === 'string' && prevSecData.url
            ? prevSecData.url
            : null;
      const nextSandboxUrl =
        normalizedSandboxUrl !== undefined
          ? normalizedSandboxUrl
          : typeof prevSecData.sandboxUrl === 'string' && prevSecData.sandboxUrl
            ? prevSecData.sandboxUrl
            : null;

      let finalSecret = prevSecret;
      let freshSecret: string | null = null;
      if (rotateSecret) {
        finalSecret = `whsec_${crypto.randomBytes(24).toString('hex')}`;
        freshSecret = finalSecret;
      } else if (customSecret) {
        finalSecret = customSecret;
        freshSecret = finalSecret;
      } else if (!finalSecret && nextLiveUrl) {
        finalSecret = `whsec_${crypto.randomBytes(24).toString('hex')}`;
        freshSecret = finalSecret;
      }

      let finalSandboxSecret = prevSandboxSecret;
      let freshSandboxSecret: string | null = null;
      if (rotateSandboxSecret) {
        finalSandboxSecret = `whsec_test_${crypto.randomBytes(22).toString('hex')}`;
        freshSandboxSecret = finalSandboxSecret;
      } else if (customSandboxSecret) {
        finalSandboxSecret = customSandboxSecret;
        freshSandboxSecret = finalSandboxSecret;
      } else if (!finalSandboxSecret && nextSandboxUrl) {
        finalSandboxSecret = `whsec_test_${crypto.randomBytes(22).toString('hex')}`;
        freshSandboxSecret = finalSandboxSecret;
      }

      await setDoc(secretRef, {
        tenantId: userTenantId,
        userId: user.uid,
        url: nextLiveUrl,
        secret: finalSecret,
        sandboxUrl: nextSandboxUrl,
        sandboxSecret: finalSandboxSecret,
        updatedAt: serverTimestamp(),
      });

      const maskedSecret = finalSecret ? maskSecretValue(finalSecret) : null;
      const sandboxMaskedSecret = finalSandboxSecret ? maskSecretValue(finalSandboxSecret) : null;

      await setDoc(
        metaRef,
        {
          tenantId: userTenantId,
          userId: user.uid,
          url: nextLiveUrl,
          maskedSecret,
          secretSavedAt: freshSecret ? serverTimestamp() : prevMeta.secretSavedAt ?? null,
          sandboxUrl: nextSandboxUrl,
          sandboxMaskedSecret,
          sandboxSecretSavedAt: freshSandboxSecret
            ? serverTimestamp()
            : prevMeta.sandboxSecretSavedAt ?? null,
          updatedAt: serverTimestamp(),
        },
        { merge: true }
      );

      res.json({
        ok: true,
        url: nextLiveUrl,
        maskedSecret,
        freshSecret,
        sandboxUrl: nextSandboxUrl,
        sandboxMaskedSecret,
        freshSandboxSecret,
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

    const mode: 'live' | 'sandbox' = req.body?.mode === 'sandbox' ? 'sandbox' : 'live';

    try {
      const { db } = await getBackendService();
      const [secretSnap, userSnap] = await Promise.all([
        getDoc(doc(db, 'serverSecrets', `cwh_${user.uid}`)),
        getDoc(doc(db, 'users', user.uid)),
      ]);
      const userTenantId = normalizeTenantId(
        (secretSnap.exists() ? secretSnap.data().tenantId : null) ??
          (userSnap.exists() ? userSnap.data().tenantId : null)
      );
      if (!secretSnap.exists()) {
        res.status(400).json({
          ok: false,
          errorCode: 'NO_WEBHOOK',
          message:
            mode === 'sandbox'
              ? 'আগে একটি স্যান্ডবক্স Webhook URL সংরক্ষণ করুন।'
              : 'আগে একটি Webhook URL সংরক্ষণ করুন।',
        });
        return;
      }

      const data = secretSnap.data();
      const url =
        mode === 'sandbox'
          ? typeof data.sandboxUrl === 'string'
            ? data.sandboxUrl.trim()
            : ''
          : typeof data.url === 'string'
            ? data.url.trim()
            : '';
      const secret =
        mode === 'sandbox'
          ? typeof data.sandboxSecret === 'string'
            ? data.sandboxSecret.trim()
            : ''
          : typeof data.secret === 'string'
            ? data.secret.trim()
            : '';
      const check = await assertSafeExternalUrlWithDns(url);

      if (!check.valid || !secret) {
        res.status(400).json({
          ok: false,
          errorCode: 'INVALID_WEBHOOK_CONFIG',
          message:
            check.reasonBn ||
            (mode === 'sandbox'
              ? 'সঠিক স্যান্ডবক্স Webhook URL এবং Secret সংরক্ষিত থাকতে হবে।'
              : 'সঠিক Webhook URL এবং Secret সংরক্ষিত থাকতে হবে।'),
        });
        return;
      }

      const testMsgId = `${mode === 'sandbox' ? 'sbm_test' : 'test'}_${crypto.randomBytes(6).toString('hex')}`;
      const eventId = randomDocId('evt');
      const payload: Record<string, unknown> = {
        event: 'sms.test',
        eventId,
        sandbox: mode === 'sandbox',
        messageId: testMsgId,
        to: '01700000001',
        status: 'delivered',
        parts: 1,
        failureReason: null,
        refunded: false,
        timestamp: new Date().toISOString(),
      };
      const rawBody = JSON.stringify(payload);
      const maskedSignature = maskWebhookSignaturePreview(signWebhookPayload(rawBody, secret));
      const requestPreview = sanitizeWebhookBodyPreview(rawBody);

      let measuredDurationMs: number | null = null;

      const result = await dispatchSignedWebhookWithRetries({
        url: check.normalized,
        secret,
        maxRetries: 0,
        payload,
        sendFn: async (u, body, hdrs) => {
          const started = Date.now();
          const controller = new AbortController();
          const timer = setTimeout(() => controller.abort(), 8000);
          try {
            const response = await fetch(u, {
              method: 'POST',
              headers: {
                ...hdrs,
                'X-SendX-Event-Id': eventId,
                ...(mode === 'sandbox' ? { 'X-SendX-Sandbox': 'true' } : {}),
              },
              body,
              signal: controller.signal,
            });
            measuredDurationMs = Date.now() - started;
            return { ok: response.ok, status: response.status };
          } catch (err) {
            measuredDurationMs = Date.now() - started;
            return {
              ok: false,
              status: null,
              error: err instanceof Error ? err.message.slice(0, 160) : 'নেটওয়ার্ক সংযোগ ব্যর্থ',
            };
          } finally {
            clearTimeout(timer);
          }
        },
        onAttempt: async (attempt) => {
          const failureInfo = attempt.ok
            ? { category: null, hintBn: null, hintEn: null }
            : classifyWebhookFailure({
                ok: attempt.ok,
                httpStatus: attempt.httpStatus,
                errorMessage: attempt.errorMessage,
              });
          try {
            await setDoc(doc(db, 'customerWebhookLogs', randomDocId('whl')), {
              tenantId: userTenantId,
              userId: user.uid,
              eventId,
              messageId: testMsgId,
              event: 'sms.test',
              mode,
              url: check.normalized,
              recipientMasked: maskPhonePreview('01700000001'),
              attempt: attempt.attempt,
              ok: attempt.ok,
              httpStatus: attempt.httpStatus,
              durationMs: measuredDurationMs,
              nextRetryAtMs: null,
              finalState: attempt.ok ? 'delivered' : 'failed',
              isResend: false,
              failureCategory: failureInfo.category,
              failureHintBn: failureInfo.hintBn,
              failureHintEn: failureInfo.hintEn,
              maskedSignature,
              requestPreview,
              responsePreview: attempt.ok
                ? `HTTP ${attempt.httpStatus}`
                : attempt.errorMessage || `HTTP ${attempt.httpStatus ?? '—'}`,
              errorMessage: attempt.errorMessage,
              createdAt: serverTimestamp(),
            });
          } catch {
            // Non-fatal
          }
        },
      });

      let resumedWebhooks = false;
      if (mode === 'live' && result.delivered) {
        const usageRef = doc(db, 'customerSandboxUsage', user.uid);
        const whMetaRef = doc(db, 'customerWebhooks', user.uid);
        const usageSnap = await getDoc(usageRef);
        if (usageSnap.exists() && usageSnap.data().webhooksPaused === true) {
          resumedWebhooks = true;
        }
        await Promise.all([
          setDoc(
            usageRef,
            {
              tenantId: userTenantId,
              userId: user.uid,
              webhooksPaused: false,
              pausedReasonBn: null,
              consecutiveWebhookFailures: 0,
              updatedAt: serverTimestamp(),
            },
            { merge: true }
          ),
          setDoc(
            whMetaRef,
            {
              tenantId: userTenantId,
              userId: user.uid,
              webhooksPaused: false,
              pausedReasonBn: null,
              consecutiveFailures: 0,
              updatedAt: serverTimestamp(),
            },
            { merge: true }
          ),
        ]).catch(() => {});
      }

      const first = result.attempts[0];
      res.json({
        ok: result.delivered,
        delivered: result.delivered,
        mode,
        resumedWebhooks,
        httpStatus: first?.httpStatus ?? null,
        durationMs: measuredDurationMs,
        errorMessage: first?.errorMessage ?? null,
        messageBn: result.delivered
          ? `${mode === 'sandbox' ? 'স্যান্ডবক্স ' : ''}টেস্ট Webhook সফলভাবে পৌঁছেছে (HTTP ${first?.httpStatus})।${resumedWebhooks ? ' স্থগিত থাকা লাইভ Webhook পুনরায় সচল হয়েছে।' : ''}`
          : `${mode === 'sandbox' ? 'স্যান্ডবক্স ' : ''}টেস্ট Webhook ব্যর্থ হয়েছে: ${first?.errorMessage || 'সার্ভার সাড়া দেয়নি'}।`,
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
  // F2. CUSTOMER WEBSITES (Server-Side Limit Check + Tenant Stamp)
  // ---------------------------------------------------------------------------
  app.post('/api/customer/websites', async (req, res) => {
    const user = await verifyCustomerBearerToken(firebaseConfig, extractBearer(req), getBackendService);
    if (!user) {
      res.status(401).json({ ok: false, errorCode: 'UNAUTHORIZED', message: 'আগে লগইন করুন।' });
      return;
    }

    const name = typeof req.body?.name === 'string' ? req.body.name.trim().slice(0, 80) : '';
    const domainRaw = typeof req.body?.domain === 'string' ? req.body.domain.trim().slice(0, 120) : '';
    if (!name || !domainRaw) {
      res.status(400).json({
        ok: false,
        errorCode: 'INVALID_WEBSITE',
        message: 'ওয়েবসাইটের নাম এবং ডোমেইন লিখুন।',
      });
      return;
    }

    try {
      const { db } = await getBackendService();
      const userSnap = await getDoc(doc(db, 'users', user.uid));
      const userTenantId = userSnap.exists() ? normalizeTenantId(userSnap.data().tenantId) : null;

      const limitGate = await checkTenantWebsiteLimitGate(db, userTenantId, user.uid);
      if (!limitGate.allowed) {
        res.status(403).json({
          ok: false,
          errorCode: limitGate.errorCode || 'WEBSITE_LIMIT_REACHED',
          message: limitGate.messageBn || 'ওয়েবসাইট যোগ করার সীমা পূর্ণ হয়েছে।',
        });
        return;
      }

      const websiteId = randomDocId('web');
      const rechargeToken = `rcg_${crypto.randomBytes(16).toString('hex')}`;
      await setDoc(doc(db, 'websites', websiteId), {
        tenantId: userTenantId,
        userId: user.uid,
        name,
        domain: domainRaw,
        rechargeToken,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });

      res.status(201).json({
        ok: true,
        id: websiteId,
        rechargeToken,
        message: 'ওয়েবসাইট সংরক্ষিত হয়েছে।',
      });
    } catch {
      res.status(500).json({
        ok: false,
        errorCode: 'WEBSITE_CREATE_FAILED',
        message: 'ওয়েবসাইট যোগ করা সম্ভব হয়নি।',
      });
    }
  });

  // ---------------------------------------------------------------------------
  // G. CUSTOMER SEND API v1 (Bearer API Key Auth — Live + Sandbox Isolated)
  // ---------------------------------------------------------------------------
  app.get('/api/v1/balance', async (req, res) => {
    const ctx = await authenticateCustomerApiKey(req, res);
    if (!ctx) return;

    if (ctx.mode === 'sandbox') {
      res.json({
        ok: true,
        sandbox: true,
        smsBalance: SANDBOX_FIXED_BALANCE,
        planName: 'Sandbox Test Mode',
        isActive: Boolean(ctx.userData.isActive),
        totalSent: 0,
        totalPending: 0,
      });
      return;
    }

    res.json({
      ok: true,
      sandbox: false,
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
      if (ctx.mode === 'sandbox') {
        const msgSnap = await getDoc(doc(ctx.db, 'sandboxMessages', msgId));
        if (!msgSnap.exists() || msgSnap.data().userId !== ctx.userId) {
          res.status(404).json({
            ok: false,
            errorCode: 'MESSAGE_NOT_FOUND',
            message: 'স্যান্ডবক্সে এই ID-এর কোনো টেস্ট SMS পাওয়া যায়নি।',
          });
          return;
        }
        const m = msgSnap.data();
        const createdAtMs = toMillisSafe(m.createdAt) ?? Date.now();
        const rawStoredStatus = String(m.status || 'pending');
        const storedStatus: 'pending' | 'sent' | 'delivered' | 'failed' =
          rawStoredStatus === 'sent' ||
          rawStoredStatus === 'delivered' ||
          rawStoredStatus === 'failed'
            ? rawStoredStatus
            : 'pending';
        const testScenario: 'always_delivered' | 'always_failed' | 'normal_simulated' =
          m.testScenario === 'always_failed' || m.testBehavior === 'always_failed'
            ? 'always_failed'
            : m.testScenario === 'normal_simulated'
              ? 'normal_simulated'
              : 'always_delivered';
        const resolved = resolveEffectiveSandboxStatus({
          storedStatus,
          testScenario,
          createdAtMs,
          nowMs: Date.now(),
        });
        const effectiveStatus = resolved.status;

        if (m.status !== effectiveStatus) {
          const patch: Record<string, unknown> = {
            status: effectiveStatus,
            updatedAt: serverTimestamp(),
          };
          if (effectiveStatus === 'sent' && !m.sentAt) {
            patch.sentAt = serverTimestamp();
          }
          if (effectiveStatus === 'delivered' && !m.deliveredAt) {
            patch.deliveredAt = serverTimestamp();
          }
          if (effectiveStatus === 'failed' && !m.failedAt) {
            patch.failedAt = serverTimestamp();
            patch.failureReason = resolved.failureReason;
          }
          await updateDoc(msgSnap.ref, patch).catch(() => {});
        }

        res.json({
          ok: true,
          sandbox: true,
          message: {
            id: msgSnap.id,
            to: String(m.recipient),
            status: effectiveStatus,
            parts: Number(m.parts || 1),
            encoding: String(m.encoding || 'gsm'),
            priority: String(m.priority || 'normal'),
            smsType: String(m.smsType || 'alert'),
            websiteName: m.websiteName ?? null,
            failureReason:
              effectiveStatus === 'failed'
                ? m.failureReason ?? resolved.failureReason ?? 'Sandbox simulated failure (01700000002)'
                : null,
            refunded: false,
            createdAt: toIsoSafe(m.createdAt),
            sentAt: effectiveStatus !== 'pending' ? (toIsoSafe(m.sentAt) ?? new Date().toISOString()) : null,
            deliveredAt:
              effectiveStatus === 'delivered' ? (toIsoSafe(m.deliveredAt) ?? new Date().toISOString()) : null,
            failedAt:
              effectiveStatus === 'failed' ? (toIsoSafe(m.failedAt) ?? new Date().toISOString()) : null,
          },
        });
        return;
      }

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
        sandbox: false,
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

  function scheduleSandboxMessageLifecycle(params: {
    db: Firestore;
    userId: string;
    messageId: string;
    to: string;
    parts: number;
    behavior: 'always_delivered' | 'always_failed';
  }) {
    const { db, userId, messageId, to, parts, behavior } = params;
    const msgRef = doc(db, 'sandboxMessages', messageId);

    setTimeout(() => {
      void updateDoc(msgRef, {
        status: 'sent',
        sentAtMs: Date.now(),
        sentAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      }).catch(() => {});
    }, 900);

    setTimeout(() => {
      void (async () => {
        const finalStatus = behavior === 'always_failed' ? 'failed' : 'delivered';
        const failureReason =
          finalStatus === 'failed'
            ? 'স্যান্ডবক্স টেস্ট নম্বর 01700000002 — সিমুলেটেড ডেলিভারি ব্যর্থ'
            : null;
        try {
          const snap = await getDoc(msgRef);
          if (!snap.exists()) return;
          const alreadyFired = Boolean(snap.data().webhookFired);
          const nowTs = Date.now();
          await updateDoc(msgRef, {
            status: finalStatus,
            ...(finalStatus === 'delivered'
              ? { deliveredAt: serverTimestamp(), deliveredAtMs: nowTs }
              : { failedAt: serverTimestamp(), failedAtMs: nowTs, failureReason }),
            webhookDispatched: true,
            webhookFired: true,
            updatedAt: serverTimestamp(),
          });
          if (!alreadyFired) {
            await dispatchCustomerDeliveryWebhook(getBackendService, {
              userId,
              messageId,
              to,
              status: finalStatus,
              parts,
              failureReason,
              refunded: false,
              mode: 'sandbox',
            });
          }
        } catch {
          // Non-fatal simulation update
        }
      })();
    }, 2200);
  }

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

    // SANDBOX ISOLATED EXECUTION PATH — never touches wallets, messages, simStock, or real balance
    if (ctx.mode === 'sandbox') {
      const testScenario = classifySandboxTestNumber(phoneCheck.normalized);
      if (testScenario === 'invalid_number') {
        res.status(400).json({
          ok: false,
          sandbox: true,
          errorCode: 'SANDBOX_INVALID_TEST_NUMBER',
          message:
            'স্যান্ডবক্স টেস্ট নম্বর 01700000003 সবসময় HTTP 400 ত্রুটি ফেরত দেয় — এরর হ্যান্ডলিং পরীক্ষার জন্য।',
        });
        return;
      }

      try {
        let resolvedWebsiteId: string | null = null;
        let resolvedWebsiteName: string | null = null;
        if (websiteIdRaw && /^[a-zA-Z0-9_-]{1,128}$/.test(websiteIdRaw)) {
          const wSnap = await getDoc(doc(ctx.db, 'websites', websiteIdRaw));
          if (wSnap.exists() && wSnap.data().userId === ctx.userId) {
            resolvedWebsiteId = wSnap.id;
            resolvedWebsiteName = String(wSnap.data().name);
          }
        }

        const idemDocId = idemRaw
          ? `sbidm_${sha256Hex(`${ctx.userId}:sandbox_send:${idemRaw}`).slice(0, 48)}`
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

        const sbmId = randomDocId('sbm');
        const behavior: 'always_delivered' | 'always_failed' =
          testScenario === 'always_failed' ? 'always_failed' : 'always_delivered';

        const payload: Record<string, unknown> = {
          ok: true,
          sandbox: true,
          messageId: sbmId,
          to: phoneCheck.normalized,
          status: 'pending',
          testScenario,
          parts: analysis.parts,
          encoding: analysis.encoding,
          smsType,
          priority,
          balanceAfter: SANDBOX_FIXED_BALANCE,
        };

        await Promise.all([
          setDoc(doc(ctx.db, 'sandboxMessages', sbmId), {
            tenantId: ctx.tenantId,
            userId: ctx.userId,
            websiteId: resolvedWebsiteId,
            websiteName: resolvedWebsiteName,
            recipient: phoneCheck.normalized,
            text: messageRaw,
            encoding: analysis.encoding,
            charCount: analysis.charCount,
            parts: analysis.parts,
            smsType,
            priority,
            status: 'pending',
            testScenario,
            testBehavior: behavior,
            failureReason: null,
            webhookDispatched: false,
            webhookFired: false,
            createdAtMs: Date.now(),
            createdAt: serverTimestamp(),
            sentAtMs: null,
            deliveredAtMs: null,
            failedAtMs: null,
            sentAt: null,
            deliveredAt: null,
            failedAt: null,
          }),
          setDoc(
            doc(ctx.db, 'customerSandboxUsage', ctx.userId),
            {
              tenantId: ctx.tenantId,
              userId: ctx.userId,
              sandboxCallsTotal: increment(1),
              sandboxLastCallAt: serverTimestamp(),
              updatedAt: serverTimestamp(),
            },
            { merge: true }
          ),
          ...(idemRef
            ? [
                setDoc(idemRef, {
                  userId: ctx.userId,
                  response: payload,
                  createdAt: serverTimestamp(),
                }),
              ]
            : []),
        ]);

        scheduleSandboxMessageLifecycle({
          db: ctx.db,
          userId: ctx.userId,
          messageId: sbmId,
          to: phoneCheck.normalized,
          parts: analysis.parts,
          behavior,
        });

        res.status(201).json(payload);
      } catch {
        res.status(500).json({
          ok: false,
          sandbox: true,
          errorCode: 'SANDBOX_SEND_FAILED',
          message: 'স্যান্ডবক্স টেস্ট SMS তৈরি করতে সমস্যা হয়েছে।',
        });
      }
      return;
    }

    try {
      const singleUserGate = await evaluateSingleUserSendOnServer(
        ctx.db,
        ctx.userId,
        String(ctx.userData.role || 'customer'),
        ctx.tenantId
      );
      if (!singleUserGate.allowed) {
        res.status(403).json({
          ok: false,
          errorCode: singleUserGate.errorCode || 'SINGLE_USER_SEND_BLOCKED',
          message: singleUserGate.reasonBn || 'এই মুহূর্তে SMS পাঠানো বন্ধ আছে।',
        });
        return;
      }

      const tenantGate = await checkTenantOperationalSendGate(
        ctx.db,
        ctx.tenantId,
        smsType,
        analysis.parts
      );
      if (!tenantGate.allowed) {
        res.status(403).json({
          ok: false,
          errorCode: tenantGate.errorCode || 'TENANT_SEND_BLOCKED',
          message: tenantGate.messageBn || 'এই মুহূর্তে SMS পাঠানো বন্ধ আছে।',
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
        tenantId: ctx.tenantId,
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
              tenantId: ctx.tenantId,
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
            tenantId: ctx.tenantId,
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
          tenantId: ctx.tenantId,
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
            tenantId: ctx.tenantId,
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
          sandbox: false,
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

    // SANDBOX BULK ISOLATION PATH
    if (ctx.mode === 'sandbox') {
      const invalidSandboxNums = recipientCheck.uniqueRecipients.filter(
        (num) => classifySandboxTestNumber(num) === 'invalid_number'
      );
      if (invalidSandboxNums.length > 0) {
        res.status(400).json({
          ok: false,
          sandbox: true,
          errorCode: 'SANDBOX_INVALID_TEST_NUMBER',
          message:
            'প্রাপক তালিকায় অবৈধ স্যান্ডবক্স টেস্ট নম্বর (01700000003) রয়েছে — কোনো টেস্ট SMS কিউ হয়নি।',
          invalidRecipients: invalidSandboxNums,
        });
        return;
      }

      try {
        let resolvedWebsiteId: string | null = null;
        let resolvedWebsiteName: string | null = null;
        if (websiteIdRaw && /^[a-zA-Z0-9_-]{1,128}$/.test(websiteIdRaw)) {
          const wSnap = await getDoc(doc(ctx.db, 'websites', websiteIdRaw));
          if (wSnap.exists() && wSnap.data().userId === ctx.userId) {
            resolvedWebsiteId = wSnap.id;
            resolvedWebsiteName = String(wSnap.data().name);
          }
        }

        const idemDocId = idemRaw
          ? `sbidm_${sha256Hex(`${ctx.userId}:sandbox_bulk:${idemRaw}`).slice(0, 48)}`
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

        const messageIds = recipientCheck.uniqueRecipients.map(() => randomDocId('sbm'));
        const payload: Record<string, unknown> = {
          ok: true,
          sandbox: true,
          queuedCount: recipientCheck.uniqueRecipients.length,
          duplicatesRemoved: recipientCheck.duplicatesRemoved,
          partsPerMessage: cost.parts,
          totalParts: cost.totalParts,
          encoding: cost.encoding,
          smsType,
          priority,
          balanceAfter: SANDBOX_FIXED_BALANCE,
          messageIds,
        };

        const CHUNK_SIZE = 200;
        for (let i = 0; i < recipientCheck.uniqueRecipients.length; i += CHUNK_SIZE) {
          const batch = writeBatch(ctx.db);
          const slice = recipientCheck.uniqueRecipients.slice(i, i + CHUNK_SIZE);
          for (let j = 0; j < slice.length; j += 1) {
            const idx = i + j;
            const recPhone = slice[j];
            const testScenario = classifySandboxTestNumber(recPhone);
            const behavior: 'always_delivered' | 'always_failed' =
              testScenario === 'always_failed' ? 'always_failed' : 'always_delivered';
            batch.set(doc(ctx.db, 'sandboxMessages', messageIds[idx]), {
              tenantId: ctx.tenantId,
              userId: ctx.userId,
              websiteId: resolvedWebsiteId,
              websiteName: resolvedWebsiteName,
              recipient: recPhone,
              text: messageRaw,
              encoding: cost.encoding,
              charCount: cost.charCount,
              parts: cost.parts,
              smsType,
              priority,
              status: 'pending',
              testScenario,
              testBehavior: behavior,
              failureReason: null,
              webhookDispatched: false,
              webhookFired: false,
              createdAtMs: Date.now(),
              createdAt: serverTimestamp(),
              sentAtMs: null,
              deliveredAtMs: null,
              failedAtMs: null,
              sentAt: null,
              deliveredAt: null,
              failedAt: null,
            });
          }
          await batch.commit();
        }

        await Promise.all([
          setDoc(
            doc(ctx.db, 'customerSandboxUsage', ctx.userId),
            {
              tenantId: ctx.tenantId,
              userId: ctx.userId,
              sandboxCallsTotal: increment(1),
              sandboxLastCallAt: serverTimestamp(),
              updatedAt: serverTimestamp(),
            },
            { merge: true }
          ),
          ...(idemRef
            ? [
                setDoc(idemRef, {
                  userId: ctx.userId,
                  response: payload,
                  createdAt: serverTimestamp(),
                }),
              ]
            : []),
        ]);

        recipientCheck.uniqueRecipients.slice(0, 15).forEach((recPhone, idx) => {
          const behavior: 'always_delivered' | 'always_failed' =
            classifySandboxTestNumber(recPhone) === 'always_failed'
              ? 'always_failed'
              : 'always_delivered';
          scheduleSandboxMessageLifecycle({
            db: ctx.db,
            userId: ctx.userId,
            messageId: messageIds[idx],
            to: recPhone,
            parts: cost.parts,
            behavior,
          });
        });

        res.status(201).json(payload);
      } catch {
        res.status(500).json({
          ok: false,
          sandbox: true,
          errorCode: 'SANDBOX_BULK_FAILED',
          message: 'স্যান্ডবক্স বাল্ক SMS তৈরি করতে সমস্যা হয়েছে।',
        });
      }
      return;
    }

    try {
      const singleUserGate = await evaluateSingleUserSendOnServer(
        ctx.db,
        ctx.userId,
        String(ctx.userData.role || 'customer'),
        ctx.tenantId
      );
      if (!singleUserGate.allowed) {
        res.status(403).json({
          ok: false,
          errorCode: singleUserGate.errorCode || 'SINGLE_USER_SEND_BLOCKED',
          message: singleUserGate.reasonBn || 'এই মুহূর্তে SMS পাঠানো বন্ধ আছে।',
        });
        return;
      }

      const tenantGate = await checkTenantOperationalSendGate(
        ctx.db,
        ctx.tenantId,
        smsType,
        cost.totalParts
      );
      if (!tenantGate.allowed) {
        res.status(403).json({
          ok: false,
          errorCode: tenantGate.errorCode || 'TENANT_SEND_BLOCKED',
          message: tenantGate.messageBn || 'এই মুহূর্তে SMS পাঠানো বন্ধ আছে।',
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
        tenantId: ctx.tenantId,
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
              tenantId: ctx.tenantId,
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
            tenantId: ctx.tenantId,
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
            tenantId: ctx.tenantId,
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
          sandbox: false,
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
            tenantId: ctx.tenantId,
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

  // Safety redirect: if any legacy/external PayVerify return lands on workers.dev/checkout/return,
  // redirect cleanly to the shop frontend /checkout/return instead of returning JSON NOT_FOUND.
  const handleWorkerCheckoutReturnRedirect = (
    req: Request,
    res: Response,
    next: () => void
  ) => {
    const host = req.get('host') || '';
    if (!isWorkersDevHostname(host)) {
      next();
      return;
    }
    const frontendOrigin = resolveCheckoutFrontendOrigin(req, null);
    const qsIndex = req.originalUrl.indexOf('?');
    const qs = qsIndex >= 0 ? req.originalUrl.slice(qsIndex) : '';
    const targetPath = req.path || '/checkout/return';
    res.redirect(302, `${frontendOrigin}${targetPath}${qs}`);
  };
  app.get('/checkout/return', handleWorkerCheckoutReturnRedirect);
  app.get('/t/:slug/checkout/return', handleWorkerCheckoutReturnRedirect);
}
