import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express, { type Request, type Response } from 'express';
import QRCode from 'qrcode';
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
  DEFAULT_SIM_ALERT_SETTINGS,
  OWNER_EMAIL,
  PROJECT_OWNER_GOOGLE_EMAIL,
} from './src/config/appConfig';
import {
  evaluateServerAdminEligibility,
} from './src/utils/portalRules';
import {
  getEffectiveSuperAdminEmails,
  lookupFirebaseTokenUser,
  registerPortalAuthRoutes,
} from './src/server/portalAuthRoutes';
import {
  evaluateBundleAlertLevel,
  evaluateGatewayReport,
  evaluateStuckJob,
  isPairingCodeExpired,
  maskDeviceKey,
  PAIRING_CODE_TTL_MS,
  sanitizeGatewaySims,
  shouldEmitBundleAlert,
  sortPendingJobsForClaim,
  getTodayDateKey,
  type BundleAlertLevel,
  type ExtendedSmsStatus,
  type GatewayReportStatus,
  type GatewaySimInfo,
  type MessagePriority,
} from './src/utils/gatewayRules';
import {
  createBackendServiceGetter,
  dispatchCustomerDeliveryWebhook,
  registerPaymentAndApiRoutes,
  verifyCustomerBearerToken,
  type RequestWithRawBody,
} from './src/server/paymentAndApiRoutes';
import {
  checkGatewayDeviceLicence,
  registerLicenceAndBrandingRoutes,
  syncRemoteCommandsOnHeartbeat,
  type GatewayAuthInfo,
} from './src/server/licenceAndBrandingRoutes';
import {
  evaluateAndSyncOwnerAlerts,
  processDueScheduledCampaigns,
  queueCampaignMessages,
  registerPrompt05Routes,
  syncCampaignProgressById,
  writeAdminAudit,
} from './src/server/prompt05Routes';
import { classifyFailureReason } from './src/utils/prompt08Rules';
import {
  checkAndTriggerInvalidRateHealth,
  registerPrompt08Routes,
} from './src/server/prompt08Routes';
import {
  recordPendingPhoneBundlesFromHeartbeat,
  registerPrompt09Routes,
  requireAdminActorOrSend,
} from './src/server/prompt09Routes';
import { registerPwaRoutes } from './src/server/pwaRoutes';
import {
  createPrompt11Middleware,
  registerPrompt11Routes,
} from './src/server/prompt11Routes';
import { registerPrompt12Routes } from './src/server/prompt12Routes';

import firebaseConfig from './src/config/firebaseConfig';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const getBackendService = createBackendServiceGetter(firebaseConfig);

// =============================================================================
// Security & Crypto Helpers
// =============================================================================

function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

function deriveDevicePassword(deviceKey: string): string {
  // Deterministic 48-char password derived from the high-entropy device key
  return `SxGw!${sha256Hex(`sendxbd_gateway_auth_v1:${deviceKey}`).slice(0, 44)}`;
}

function timingSafeEqualStr(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function randomId(prefix: string): string {
  return `${prefix}_${crypto.randomBytes(10).toString('hex')}`;
}

function toMillis(ts: unknown): number | null {
  if (!ts) return null;
  if (ts instanceof Timestamp) return ts.toMillis();
  if (typeof ts === 'object' && 'toMillis' in ts && typeof (ts as { toMillis: unknown }).toMillis === 'function') {
    return (ts as { toMillis: () => number }).toMillis();
  }
  return null;
}

function toIsoString(ts: unknown): string {
  const ms = toMillis(ts);
  return ms ? new Date(ms).toISOString() : new Date().toISOString();
}

// =============================================================================
// In-Memory Single-Use Pairing Slot & Rate Limiter
// =============================================================================

interface ActivePairingSlot {
  code: string;
  pairingToken: string;
  expiresAtMs: number;
  used: boolean;
  inFlight: boolean;
  createdAtMs: number;
}

let activePairingSlot: ActivePairingSlot | null = null;

// Simple sliding-window rate limiter for /api/gateway/pair (20 req / 5 min per IP)
const pairRateLimitMap = new Map<string, number[]>();
const PAIR_RATE_WINDOW_MS = 5 * 60 * 1000;
const PAIR_RATE_MAX_ATTEMPTS = 25;

function checkPairRateLimit(ip: string): boolean {
  const now = Date.now();
  const prev = pairRateLimitMap.get(ip) ?? [];
  const recent = prev.filter((t) => now - t < PAIR_RATE_WINDOW_MS);
  if (recent.length >= PAIR_RATE_MAX_ATTEMPTS) {
    pairRateLimitMap.set(ip, recent);
    return false;
  }
  recent.push(now);
  pairRateLimitMap.set(ip, recent);
  return true;
}

// =============================================================================
// Per-Device Firebase Client Cache (Zero-IAM Architecture)
// =============================================================================

interface DeviceClientSession {
  app: FirebaseApp;
  auth: Auth;
  db: Firestore;
  uid: string;
  deviceId: string;
  keyHash: string;
  lastUsedMs: number;
}

const MAX_CACHED_DEVICE_SESSIONS = 20;
const deviceSessions = new Map<string, DeviceClientSession>();

async function evictOldestDeviceSessionIfNeeded(): Promise<void> {
  if (deviceSessions.size < MAX_CACHED_DEVICE_SESSIONS) return;
  let oldestKey: string | null = null;
  let oldestTime = Infinity;
  for (const [k, session] of deviceSessions.entries()) {
    if (session.lastUsedMs < oldestTime) {
      oldestTime = session.lastUsedMs;
      oldestKey = k;
    }
  }
  if (oldestKey) {
    const victim = deviceSessions.get(oldestKey);
    deviceSessions.delete(oldestKey);
    if (victim) {
      try {
        await deleteApp(victim.app);
      } catch {
        // Non-fatal cleanup
      }
    }
  }
}

function getDeviceEmail(deviceId: string): string {
  return `gw_${deviceId}@gateway.sendxbd.internal`;
}

async function getOrCreateDeviceSession(deviceKey: string): Promise<DeviceClientSession | null> {
  const match = /^gw_([a-f0-9]{16})_([a-f0-9]{48})$/.exec(deviceKey.trim());
  if (!match) return null;

  const deviceId = match[1];
  const keyHash = sha256Hex(deviceKey.trim());

  const cached = deviceSessions.get(keyHash);
  if (cached) {
    cached.lastUsedMs = Date.now();
    return cached;
  }

  await evictOldestDeviceSessionIfNeeded();

  const appName = `gw_client_${deviceId}_${crypto.randomBytes(4).toString('hex')}`;
  const devApp = initializeApp(firebaseConfig, appName);
  const devAuth = getAuth(devApp);
  const devDb =
    firebaseConfig.firestoreDatabaseId && firebaseConfig.firestoreDatabaseId !== '(default)'
      ? getFirestore(devApp, firebaseConfig.firestoreDatabaseId)
      : getFirestore(devApp);

  try {
    const cred = await signInWithEmailAndPassword(
      devAuth,
      getDeviceEmail(deviceId),
      deriveDevicePassword(deviceKey.trim())
    );
    const session: DeviceClientSession = {
      app: devApp,
      auth: devAuth,
      db: devDb,
      uid: cred.user.uid,
      deviceId,
      keyHash,
      lastUsedMs: Date.now(),
    };
    deviceSessions.set(keyHash, session);
    return session;
  } catch {
    try {
      await deleteApp(devApp);
    } catch {
      // Ignore
    }
    return null;
  }
}

interface StoredGatewayDevice {
  uid: string;
  deviceId: string;
  deviceName: string;
  maskedKey: string;
  keyHash: string;
  pairingToken: string;
  status: 'active' | 'disconnected';
  paused: boolean;
  remotePaused?: boolean;
  queuePaused: boolean;
  pauseReason?: string | null;
  sims: GatewaySimInfo[];
  todaySentCount: number;
  todayDate: string;
  lastAlertLevel: BundleAlertLevel;
  licenceId?: string | null;
  deviceFingerprint?: string | null;
}

interface AuthenticatedDeviceContext {
  session: DeviceClientSession;
  deviceRef: ReturnType<typeof doc>;
  deviceData: StoredGatewayDevice;
}

async function authenticateGatewayDevice(
  req: Request,
  res: Response,
  options: { requireUnpaused: boolean }
): Promise<AuthenticatedDeviceContext | null> {
  const rawKey = (req.header('X-Device-Key') ?? '').trim();
  if (!rawKey) {
    res.status(401).json({
      errorCode: 'MISSING_DEVICE_KEY',
      message: 'X-Device-Key হেডার অনুপস্থিত।',
    });
    return null;
  }

  const session = await getOrCreateDeviceSession(rawKey);
  if (!session) {
    res.status(401).json({
      errorCode: 'INVALID_DEVICE_KEY',
      message: 'অবৈধ X-Device-Key। পুনরায় ফোন পেয়ার করুন।',
    });
    return null;
  }

  try {
    const deviceRef = doc(session.db, 'gatewayDevices', session.uid);
    const deviceSnap = await getDocFromServer(deviceRef);
    if (!deviceSnap.exists()) {
      res.status(401).json({
        errorCode: 'DEVICE_NOT_FOUND',
        message: 'গেটওয়ে ডিভাইসটি পাওয়া যায়নি।',
      });
      return null;
    }

    const deviceData = deviceSnap.data() as StoredGatewayDevice;
    if (!timingSafeEqualStr(deviceData.keyHash, session.keyHash)) {
      res.status(401).json({
        errorCode: 'INVALID_DEVICE_KEY',
        message: 'ডিভাইস কী মেলেনি।',
      });
      return null;
    }

    if (deviceData.status !== 'active') {
      res.status(403).json({
        errorCode: 'DEVICE_DISCONNECTED',
        message: 'এই গেটওয়ে ফোনটি সংযোগ বিচ্ছিন্ন করা হয়েছে।',
      });
      return null;
    }

    if (options.requireUnpaused && deviceData.paused) {
      res.status(403).json({
        errorCode: 'DEVICE_PAUSED',
        message: 'এই গেটওয়ে ফোনটি সাময়িকভাবে বিরতিতে আছে।',
      });
      return null;
    }

    return { session, deviceRef, deviceData };
  } catch {
    res.status(401).json({
      errorCode: 'AUTH_CHECK_FAILED',
      message: 'ডিভাইস যাচাই করা সম্ভব হয়নি।',
    });
    return null;
  }
}

async function authenticateOptionalGatewayDevice(req: Request): Promise<
  | { status: 'none' }
  | { status: 'invalid'; httpStatus: number; errorCode: string; message: string }
  | { status: 'ok'; device: GatewayAuthInfo }
> {
  const rawKey = (req.header('X-Device-Key') ?? '').trim();
  if (!rawKey) return { status: 'none' };

  const session = await getOrCreateDeviceSession(rawKey);
  if (!session) {
    return {
      status: 'invalid',
      httpStatus: 401,
      errorCode: 'INVALID_DEVICE_KEY',
      message: 'অবৈধ X-Device-Key। পুনরায় ফোন পেয়ার করুন।',
    };
  }

  try {
    const deviceRef = doc(session.db, 'gatewayDevices', session.uid);
    const deviceSnap = await getDocFromServer(deviceRef);
    if (!deviceSnap.exists()) {
      return {
        status: 'invalid',
        httpStatus: 401,
        errorCode: 'DEVICE_NOT_FOUND',
        message: 'গেটওয়ে ডিভাইসটি পাওয়া যায়নি।',
      };
    }

    const deviceData = deviceSnap.data() as StoredGatewayDevice;
    if (!timingSafeEqualStr(deviceData.keyHash, session.keyHash)) {
      return {
        status: 'invalid',
        httpStatus: 401,
        errorCode: 'INVALID_DEVICE_KEY',
        message: 'ডিভাইস কী মেলেনি।',
      };
    }

    if (deviceData.status !== 'active') {
      return {
        status: 'invalid',
        httpStatus: 403,
        errorCode: 'DEVICE_DISCONNECTED',
        message: 'এই গেটওয়ে ফোনটি সংযোগ বিচ্ছিন্ন করা হয়েছে।',
      };
    }

    return {
      status: 'ok',
      device: {
        deviceUid: session.uid,
        deviceId: deviceData.deviceId,
        deviceName: deviceData.deviceName,
        licenceId: deviceData.licenceId ?? null,
        deviceFingerprint: deviceData.deviceFingerprint ?? null,
      },
    };
  } catch {
    return {
      status: 'invalid',
      httpStatus: 401,
      errorCode: 'AUTH_CHECK_FAILED',
      message: 'ডিভাইস যাচাই করা সম্ভব হয়নি।',
    };
  }
}

// =============================================================================
// Super Admin Firebase ID Token Verification (via Auth + Firestore REST API)
// =============================================================================

async function verifySuperAdminBearerToken(idToken: string): Promise<{ uid: string; email: string } | null> {
  const fbUser = await lookupFirebaseTokenUser(firebaseConfig, idToken);
  if (!fbUser) return null;

  try {
    const { db } = await getBackendService();
    const userSnap = await getDoc(doc(db, 'users', fbUser.uid));
    const userData = userSnap.exists() ? userSnap.data() : null;
    const storedRole = userData && typeof userData.role === 'string' ? userData.role : null;
    const sessionInvalidBeforeMs =
      userData && typeof userData.sessionInvalidBeforeMs === 'number'
        ? userData.sessionInvalidBeforeMs
        : null;

    const evalRes = evaluateServerAdminEligibility({
      email: fbUser.email,
      emailVerified: fbUser.emailVerified,
      storedRole,
      superAdminEmails: getEffectiveSuperAdminEmails(),
      verifiedProjectOwnerEmail: PROJECT_OWNER_GOOGLE_EMAIL,
      sessionInvalidBeforeMs,
      tokenAuthTimeMs: fbUser.authTimeMs,
    });

    if (evalRes.allowed) {
      return { uid: fbUser.uid, email: fbUser.email };
    }
    return null;
  } catch {
    return null;
  }
}

// =============================================================================
// Alert Settings & Stuck-Job Recovery Helpers
// =============================================================================

async function loadSimAlertSettings(devDb: Firestore) {
  try {
    const snap = await getDoc(doc(devDb, 'settings', 'simAlerts'));
    if (snap.exists()) {
      const data = snap.data() as {
        thresholdHigh?: number;
        thresholdMedium?: number;
        thresholdLow?: number;
        hardStopOnEmptyStock?: boolean;
      };
      return {
        thresholdHigh: typeof data.thresholdHigh === 'number' ? data.thresholdHigh : DEFAULT_SIM_ALERT_SETTINGS.thresholdHigh,
        thresholdMedium: typeof data.thresholdMedium === 'number' ? data.thresholdMedium : DEFAULT_SIM_ALERT_SETTINGS.thresholdMedium,
        thresholdLow: typeof data.thresholdLow === 'number' ? data.thresholdLow : DEFAULT_SIM_ALERT_SETTINGS.thresholdLow,
        hardStopOnEmptyStock:
          typeof data.hardStopOnEmptyStock === 'boolean'
            ? data.hardStopOnEmptyStock
            : DEFAULT_SIM_ALERT_SETTINGS.hardStopOnEmptyStock,
      };
    }
  } catch {
    // Fallback to defaults
  }
  return { ...DEFAULT_SIM_ALERT_SETTINGS };
}

async function recoverStuckJobs(devDb: Firestore, devUid: string): Promise<number> {
  const claimedSnap = await getDocs(
    query(collection(devDb, 'messages'), where('status', '==', 'claimed'), limit(40))
  );
  if (claimedSnap.empty) return 0;

  const nowMs = Date.now();
  let recovered = 0;

  for (const docSnap of claimedSnap.docs) {
    const data = docSnap.data();
    const claimedAtMs = toMillis(data.claimedAt);
    const stuckReturnCount = typeof data.stuckReturnCount === 'number' ? data.stuckReturnCount : 0;

    const decision = evaluateStuckJob({
      status: data.status as ExtendedSmsStatus,
      claimedAtMs,
      stuckReturnCount,
      nowMs,
    });

    if (decision.action === 'none') continue;

    const msgRef = doc(devDb, 'messages', docSnap.id);

    try {
      if (decision.action === 'requeue') {
        await runTransaction(devDb, async (tx) => {
          const fresh = await tx.get(msgRef);
          if (!fresh.exists() || fresh.data().status !== 'claimed') return;
          tx.update(msgRef, {
            status: 'pending',
            claimedByDeviceId: null,
            claimedByDeviceName: null,
            claimedAt: null,
            stuckReturnCount: decision.nextReturnCount,
            lastStuckNote: decision.noteBn,
            updatedAt: serverTimestamp(),
          });
        });
        recovered += 1;
      } else if (decision.action === 'fail_and_refund') {
        const userId = String(data.userId || '');
        const userRef = doc(devDb, 'users', userId);
        const refundLedgerRef = doc(devDb, 'wallets', userId, 'ledger', randomId('ref'));

        await runTransaction(devDb, async (tx) => {
          const freshMsg = await tx.get(msgRef);
          if (!freshMsg.exists() || freshMsg.data().status !== 'claimed') return;
          const freshData = freshMsg.data();
          const alreadyRefunded = Boolean(freshData.refunded);
          const userSnap = await tx.get(userRef);

          tx.update(msgRef, {
            status: 'failed',
            failedAt: serverTimestamp(),
            failureReason: decision.noteBn,
            lastStuckNote: decision.noteBn,
            refunded: true,
            updatedAt: serverTimestamp(),
          });

          if (!alreadyRefunded && userSnap.exists()) {
            const u = userSnap.data();
            const parts = typeof freshData.parts === 'number' ? freshData.parts : 1;
            const nextBalance = (typeof u.smsBalance === 'number' ? u.smsBalance : 0) + parts;
            const nextPending = Math.max(0, (typeof u.totalPending === 'number' ? u.totalPending : 0) - 1);

            tx.update(userRef, {
              smsBalance: nextBalance,
              totalPending: nextPending,
              updatedAt: serverTimestamp(),
            });

            tx.set(refundLedgerRef, {
              userId,
              type: 'credit',
              amount: parts,
              balanceAfter: nextBalance,
              reason: 'ব্যর্থ SMS ফেরত',
              createdBy: devUid,
              createdAt: serverTimestamp(),
            });
          }
        });
        void dispatchCustomerDeliveryWebhook(getBackendService, {
          userId,
          messageId: docSnap.id,
          to: String(data.recipient || ''),
          status: 'failed',
          parts: typeof data.parts === 'number' ? data.parts : 1,
          failureReason: decision.noteBn,
          refunded: true,
        });
        if (typeof data.campaignId === 'string' && data.campaignId) {
          void syncCampaignProgressById(devDb, data.campaignId);
        }
        recovered += 1;
      }
    } catch {
      // Contention on concurrent claim/report — safe to skip
    }
  }

  return recovered;
}

function buildBundleAlertMessageBn(
  deviceName: string,
  level: Exclude<BundleAlertLevel, 'ok'>,
  remaining: number,
  threshold: number,
  hardStop: boolean
): string {
  if (level === 'empty') {
    return hardStop
      ? `${deviceName}: SIM বান্ডেল শেষ (0 SMS)। হার্ড-স্টপ চালু থাকায় নতুন SMS পাঠানো বন্ধ আছে।`
      : `${deviceName}: SIM বান্ডেল শেষ (0 SMS)। অনুগ্রহ করে দ্রুত বান্ডেল রিচার্জ করুন।`;
  }
  return `${deviceName}: SIM বান্ডেল সতর্কতা সীমা (${threshold} SMS)-এর নিচে নেমেছে — অবশিষ্ট ${remaining} SMS।`;
}

// =============================================================================
// Express Server Setup
// =============================================================================

async function startServer() {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);

  // Allow larger backup JSON payloads strictly on owner-authenticated backup preview/restore endpoints
  app.use(
    ['/api/admin/backup/preview', '/api/admin/backup/restore'],
    express.json({ limit: '5mb' })
  );

  app.use(
    express.json({
      limit: '256kb',
      verify: (req, _res, buf) => {
        (req as RequestWithRawBody).rawBody = buf.toString('utf8');
      },
    })
  );

  // Global security headers, CSP (with per-website /recharge frame-ancestors), rate limits & maintenance guard
  app.use(createPrompt11Middleware(getBackendService));

  // Basic security headers for API responses
  app.use('/api', (_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'no-store');
    next();
  });

  // ---------------------------------------------------------------------------
  // 1. Admin / Permitted Staff Pairing Code Generator
  // ---------------------------------------------------------------------------
  app.post('/api/admin/pairing-code', async (req, res) => {
    const actor = await requireAdminActorOrSend(req, res, firebaseConfig, getBackendService, {
      permission: 'pairDisconnectPhone',
    });
    if (!actor) return;

    const code = String(crypto.randomInt(100000, 1000000));
    const pairingToken = crypto.randomBytes(32).toString('hex');
    const nowMs = Date.now();
    const expiresAtMs = nowMs + PAIRING_CODE_TTL_MS;

    const prevToken = activePairingSlot && !activePairingSlot.used ? activePairingSlot.pairingToken : null;

    // Immediately invalidates any previous active pairing code
    activePairingSlot = {
      code,
      pairingToken,
      expiresAtMs,
      used: false,
      inFlight: false,
      createdAtMs: nowMs,
    };

    try {
      const { db } = await getBackendService();
      if (prevToken) {
        try {
          await updateDoc(doc(db, 'pairingCodes', prevToken), {
            status: 'revoked',
            updatedAt: serverTimestamp(),
          });
        } catch {
          // Previous pairing code doc may already be used or missing
        }
      }

      await setDoc(doc(db, 'pairingCodes', pairingToken), {
        codeHint: `${code.slice(0, 2)}••••`,
        status: 'active',
        expiresAt: Timestamp.fromMillis(expiresAtMs),
        createdBy: actor.uid,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });

      await writeAdminAudit(db, {
        category: 'gateway',
        action: 'gateway_pairing_code_created',
        detailBn: `নতুন ৬ সংখ্যার ফোন পেয়ারিং কোড তৈরি হয়েছে (মেয়াদ ১০ মিনিট)।`,
        targetId: pairingToken.slice(0, 12),
        actorRole: actor.isOwner ? 'owner' : 'staff',
        adminUid: actor.uid,
        adminName: actor.name,
        adminEmail: actor.email,
      });
    } catch {
      res.status(500).json({
        errorCode: 'PAIRING_DOC_CREATE_FAILED',
        message: 'পেয়ারিং কোড সংরক্ষণ করা সম্ভব হয়নি।',
      });
      return;
    }

    const envUrl = (process.env.APP_URL ?? '').trim().replace(/\/+$/, '');
    const proto = (req.header('x-forwarded-proto') || req.protocol || 'http').split(',')[0].trim();
    const host = req.get('host') || 'localhost:3000';
    const serverUrl = envUrl && envUrl !== 'MY_APP_URL' ? envUrl : `${proto}://${host}`;

    const qrDataUrl = await QRCode.toDataURL(
      JSON.stringify({ serverUrl, code }),
      {
        width: 240,
        margin: 2,
        color: { dark: '#122622', light: '#FFFFFF' },
      }
    );

    res.json({
      code,
      pairingToken,
      expiresAtMs,
      serverUrl,
      qrDataUrl,
      ttlSeconds: Math.floor(PAIRING_CODE_TTL_MS / 1000),
    });
  });

  // ---------------------------------------------------------------------------
  // 2. POST /api/gateway/pair { code, deviceName, sims[] } -> { deviceKey, serverTime }
  // ---------------------------------------------------------------------------
  app.post('/api/gateway/pair', async (req, res) => {
    const clientIp = req.ip || 'unknown';
    if (!checkPairRateLimit(clientIp)) {
      res.status(429).json({
        errorCode: 'RATE_LIMITED',
        message: 'অনেকবার চেষ্টা করা হয়েছে। কয়েক মিনিট পর আবার চেষ্টা করুন।',
      });
      return;
    }

    const rawCode = typeof req.body?.code === 'string' ? req.body.code.trim() : '';
    const deviceName =
      typeof req.body?.deviceName === 'string' ? req.body.deviceName.trim().slice(0, 100) : '';
    const sims = sanitizeGatewaySims(req.body?.sims);

    if (!/^\d{6}$/.test(rawCode)) {
      res.status(400).json({
        errorCode: 'INVALID_CODE_FORMAT',
        message: 'সঠিক ৬ সংখ্যার পেয়ারিং কোড দিন।',
      });
      return;
    }

    if (!deviceName) {
      res.status(400).json({
        errorCode: 'INVALID_DEVICE_NAME',
        message: 'ডিভাইসের নাম প্রদান করা আবশ্যক।',
      });
      return;
    }

    const slot = activePairingSlot;
    if (!slot) {
      res.status(401).json({
        errorCode: 'NO_ACTIVE_CODE',
        message: 'কোনো সক্রিয় পেয়ারিং কোড নেই। অ্যাডমিন প্যানেল থেকে নতুন কোড তৈরি করুন।',
      });
      return;
    }

    if (slot.used || slot.inFlight) {
      res.status(401).json({
        errorCode: 'CODE_ALREADY_USED',
        message: 'এই পেয়ারিং কোডটি ইতিমধ্যে ব্যবহৃত হয়ে গেছে।',
      });
      return;
    }

    if (isPairingCodeExpired(slot.expiresAtMs)) {
      res.status(401).json({
        errorCode: 'CODE_EXPIRED',
        message: 'পেয়ারিং কোডের মেয়াদ (১০ মিনিট) শেষ হয়ে গেছে। নতুন কোড তৈরি করুন।',
      });
      return;
    }

    if (!timingSafeEqualStr(rawCode, slot.code)) {
      res.status(401).json({
        errorCode: 'INVALID_CODE',
        message: 'পেয়ারিং কোডটি সঠিক নয়।',
      });
      return;
    }

    slot.inFlight = true;

    const deviceId = crypto.randomBytes(8).toString('hex');
    const secret = crypto.randomBytes(24).toString('hex');
    const deviceKey = `gw_${deviceId}_${secret}`;
    const keyHash = sha256Hex(deviceKey);
    const maskedKey = maskDeviceKey(deviceKey);
    const todayDate = getTodayDateKey();

    await evictOldestDeviceSessionIfNeeded();

    const appName = `gw_pair_${deviceId}_${crypto.randomBytes(4).toString('hex')}`;
    const devApp = initializeApp(firebaseConfig, appName);
    const devAuth = getAuth(devApp);
    const devDb =
      firebaseConfig.firestoreDatabaseId && firebaseConfig.firestoreDatabaseId !== '(default)'
        ? getFirestore(devApp, firebaseConfig.firestoreDatabaseId)
        : getFirestore(devApp);

    try {
      const cred = await createUserWithEmailAndPassword(
        devAuth,
        getDeviceEmail(deviceId),
        deriveDevicePassword(deviceKey)
      );
      const devUid = cred.user.uid;

      const pairingRef = doc(devDb, 'pairingCodes', slot.pairingToken);
      const deviceRef = doc(devDb, 'gatewayDevices', devUid);

      await runTransaction(devDb, async (tx) => {
        const pairingSnap = await tx.get(pairingRef);
        if (!pairingSnap.exists()) {
          throw new Error('PAIRING_DOC_MISSING');
        }
        const pairingData = pairingSnap.data();
        if (pairingData.status !== 'active') {
          throw new Error('PAIRING_DOC_NOT_ACTIVE');
        }

        tx.update(pairingRef, {
          status: 'used',
          usedByDeviceUid: devUid,
          updatedAt: serverTimestamp(),
        });

        tx.set(deviceRef, {
          uid: devUid,
          deviceId,
          deviceName,
          maskedKey,
          keyHash,
          pairingToken: slot.pairingToken,
          status: 'active',
          paused: false,
          queuePaused: false,
          pauseReason: null,
          sims,
          todaySentCount: 0,
          todayDate,
          lastAlertLevel: 'ok',
          pairedAt: serverTimestamp(),
          lastSeenAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      });

      slot.used = true;
      slot.inFlight = false;

      deviceSessions.set(keyHash, {
        app: devApp,
        auth: devAuth,
        db: devDb,
        uid: devUid,
        deviceId,
        keyHash,
        lastUsedMs: Date.now(),
      });

      res.json({
        deviceKey,
        serverTime: new Date().toISOString(),
      });
    } catch (err) {
      slot.inFlight = false;
      try {
        await deleteApp(devApp);
      } catch {
        // Ignore cleanup failure
      }
      const errMsg = err instanceof Error ? err.message : '';
      if (errMsg === 'PAIRING_DOC_NOT_ACTIVE') {
        res.status(401).json({
          errorCode: 'CODE_REVOKED_OR_USED',
          message: 'এই পেয়ারিং কোডটি বাতিল বা ব্যবহৃত হয়ে গেছে।',
        });
        return;
      }
      res.status(500).json({
        errorCode: 'PAIRING_FAILED',
        message: 'ফোন পেয়ার করতে সমস্যা হয়েছে। অনুগ্রহ করে আবার চেষ্টা করুন।',
      });
    }
  });

  // ---------------------------------------------------------------------------
  // 3. POST /api/gateway/heartbeat { sims[], queuePaused, pauseReason }
  // ---------------------------------------------------------------------------
  app.post('/api/gateway/heartbeat', async (req, res) => {
    const authCtx = await authenticateGatewayDevice(req, res, { requireUnpaused: false });
    if (!authCtx) return;

    const { session, deviceRef, deviceData } = authCtx;
    const sims = sanitizeGatewaySims(req.body?.sims);
    const queuePaused = Boolean(req.body?.queuePaused);
    const pauseReason =
      typeof req.body?.pauseReason === 'string' && req.body.pauseReason.trim()
        ? req.body.pauseReason.trim().slice(0, 200)
        : null;

    try {
      const alertSettings = await loadSimAlertSettings(session.db);
      const totalBundleRemaining = sims.reduce((sum, s) => sum + s.bundleRemaining, 0);

      let nextAlertLevel: BundleAlertLevel = deviceData.lastAlertLevel || 'ok';
      let emitAlert = false;
      let crossedThreshold = 0;

      if (sims.length > 0) {
        nextAlertLevel = evaluateBundleAlertLevel(totalBundleRemaining, alertSettings);
        emitAlert = shouldEmitBundleAlert(deviceData.lastAlertLevel, nextAlertLevel);
        if (nextAlertLevel === 'high') crossedThreshold = alertSettings.thresholdHigh;
        else if (nextAlertLevel === 'medium') crossedThreshold = alertSettings.thresholdMedium;
        else if (nextAlertLevel === 'low') crossedThreshold = alertSettings.thresholdLow;
        else if (nextAlertLevel === 'empty') crossedThreshold = 0;
      }

      const todayDate = getTodayDateKey();
      const nextTodaySent = deviceData.todayDate === todayDate ? deviceData.todaySentCount : 0;

      await updateDoc(deviceRef, {
        sims,
        queuePaused,
        pauseReason,
        todaySentCount: nextTodaySent,
        todayDate,
        lastAlertLevel: nextAlertLevel,
        lastSeenAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });

      if (emitAlert && nextAlertLevel !== 'ok') {
        const alertId = randomId('alrt');
        await setDoc(doc(session.db, 'gatewayAlerts', alertId), {
          deviceId: deviceData.deviceId,
          deviceName: deviceData.deviceName,
          level: nextAlertLevel,
          bundleRemaining: totalBundleRemaining,
          threshold: crossedThreshold,
          messageBn: buildBundleAlertMessageBn(
            deviceData.deviceName,
            nextAlertLevel,
            totalBundleRemaining,
            crossedThreshold,
            alertSettings.hardStopOnEmptyStock
          ),
          createdAt: serverTimestamp(),
        });
      }

      const hardStopActive =
        sims.length > 0 && totalBundleRemaining <= 0 && alertSettings.hardStopOnEmptyStock;

      // Prompt 04: Check bound licence (unlicensed owner phones return { allowed: true } with no licence object)
      const licenceCheck = await checkGatewayDeviceLicence(getBackendService, {
        uid: session.uid,
        licenceId: deviceData.licenceId ?? null,
        deviceFingerprint: deviceData.deviceFingerprint ?? null,
      });

      // Prompt 04: Process optional inline commandAck & atomically deliver at most ONE pending remote command
      const remoteCommand = await syncRemoteCommandsOnHeartbeat(
        getBackendService,
        session.uid,
        req.body?.commandAck ?? null
      );

      // Prompt 09: Optional phone-reported bundles saved as pending confirmation only (never auto-money)
      if (Array.isArray(req.body?.reportedBundles) && req.body.reportedBundles.length > 0) {
        void getBackendService()
          .then(({ db: backendDb }) =>
            recordPendingPhoneBundlesFromHeartbeat(
              backendDb,
              {
                deviceUid: session.uid,
                deviceId: deviceData.deviceId,
                deviceName: deviceData.deviceName,
              },
              req.body.reportedBundles
            )
          )
          .catch(() => {
            // Non-fatal
          });
      }

      const responsePayload: Record<string, unknown> = {
        ok: true,
        serverTime: new Date().toISOString(),
        paused: deviceData.paused,
        remotePaused: Boolean(deviceData.remotePaused),
        bundleRemaining: totalBundleRemaining,
        alertLevel: nextAlertLevel,
        hardStopActive,
      };

      if (licenceCheck.licence) {
        responsePayload.licence = licenceCheck.licence;
      }

      if (remoteCommand) {
        responsePayload.remoteCommand = remoteCommand;
        responsePayload.command = remoteCommand.command;
        responsePayload.commandId = remoteCommand.commandId;
        if (remoteCommand.testNumber) {
          responsePayload.testNumber = remoteCommand.testNumber;
        }
      }

      res.json(responsePayload);
    } catch {
      res.status(500).json({
        errorCode: 'HEARTBEAT_FAILED',
        message: 'হার্টবিট আপডেট করা সম্ভব হয়নি।',
      });
    }
  });

  // ---------------------------------------------------------------------------
  // 4. POST /api/gateway/claim { } -> next job or null (atomic)
  // ---------------------------------------------------------------------------
  app.post('/api/gateway/claim', async (req, res) => {
    const authCtx = await authenticateGatewayDevice(req, res, { requireUnpaused: true });
    if (!authCtx) return;

    const { session, deviceRef, deviceData } = authCtx;

    try {
      const alertSettings = await loadSimAlertSettings(session.db);
      const totalBundleRemaining = (deviceData.sims ?? []).reduce(
        (sum, s) => sum + (s.bundleRemaining || 0),
        0
      );

      // Update lastSeenAt even if no jobs are handed out
      const touchLastSeen = async () => {
        try {
          await updateDoc(deviceRef, {
            lastSeenAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        } catch {
          // Non-fatal
        }
      };

      // Prompt 04: Licence check for licence-bound phones ONLY (unlicensed owner phones are completely unaffected)
      const licenceCheck = await checkGatewayDeviceLicence(getBackendService, {
        uid: session.uid,
        licenceId: deviceData.licenceId ?? null,
        deviceFingerprint: deviceData.deviceFingerprint ?? null,
      });
      if (!licenceCheck.allowed) {
        await touchLastSeen();
        res.status(403).json({
          job: null,
          licenceBlocked: true,
          errorCode: licenceCheck.errorCode || 'LICENCE_INVALID',
          message: licenceCheck.reasonBn || 'এই ফোনের লাইসেন্স সক্রিয় নেই।',
          licence: licenceCheck.licence,
        });
        return;
      }

      if (deviceData.remotePaused) {
        await touchLastSeen();
        res.json({
          job: null,
          remotePaused: true,
          message: 'এই গেটওয়ে ফোনটি রিমোট কমান্ডের মাধ্যমে বিরতিতে আছে।',
        });
        return;
      }

      if (deviceData.sims.length > 0 && totalBundleRemaining <= 0 && alertSettings.hardStopOnEmptyStock) {
        await touchLastSeen();
        res.json({
          job: null,
          hardStopActive: true,
          message: 'SIM বান্ডেল শেষ এবং হার্ড-স্টপ চালু থাকায় কাজ দেওয়া বন্ধ আছে।',
        });
        return;
      }

      if (deviceData.queuePaused) {
        await touchLastSeen();
        res.json({
          job: null,
          queuePaused: true,
        });
        return;
      }

      // First run stuck-job safety sweep (30-min timeout -> requeue max 2x -> fail & refund)
      await recoverStuckJobs(session.db, session.uid);

      // Fetch pending jobs (no orderBy to avoid composite index; sort in memory)
      const pendingSnap = await getDocs(
        query(collection(session.db, 'messages'), where('status', '==', 'pending'), limit(50))
      );

      if (pendingSnap.empty) {
        await touchLastSeen();
        res.json({ job: null });
        return;
      }

      const candidates = pendingSnap.docs.map((d) => {
        const data = d.data();
        return {
          id: d.id,
          priority: (data.priority === 'high' ? 'high' : 'normal') as MessagePriority,
          createdAtMs: toMillis(data.createdAt) ?? 0,
        };
      });

      const sorted = sortPendingJobsForClaim(candidates);

      for (const candidate of sorted) {
        const msgRef = doc(session.db, 'messages', candidate.id);
        let claimedPayload: {
          id: string;
          to: string;
          body: string;
          parts: number;
          priority: MessagePriority;
          customerName: string;
          websiteName: string | null;
          createdAt: string;
        } | null = null;

        try {
          claimedPayload = await runTransaction(session.db, async (tx) => {
            const msgSnap = await tx.get(msgRef);
            if (!msgSnap.exists()) return null;
            const m = msgSnap.data();
            if (m.status !== 'pending') return null;

            tx.update(msgRef, {
              status: 'claimed',
              claimedByDeviceId: session.uid,
              claimedByDeviceName: deviceData.deviceName,
              claimedAt: serverTimestamp(),
              updatedAt: serverTimestamp(),
            });

            tx.update(deviceRef, {
              lastSeenAt: serverTimestamp(),
              updatedAt: serverTimestamp(),
            });

            return {
              id: msgSnap.id,
              to: String(m.recipient),
              body: String(m.text),
              parts: Number(m.parts || 1),
              priority: (m.priority === 'high' ? 'high' : 'normal') as MessagePriority,
              customerName: String(m.userName || ''),
              websiteName: typeof m.websiteName === 'string' && m.websiteName ? m.websiteName : null,
              createdAt: toIsoString(m.createdAt),
            };
          });
        } catch {
          claimedPayload = null;
        }

        if (claimedPayload) {
          res.json({ job: claimedPayload });
          return;
        }
      }

      await touchLastSeen();
      res.json({ job: null });
    } catch {
      res.status(500).json({
        errorCode: 'CLAIM_FAILED',
        message: 'কিউ থেকে কাজ সংগ্রহ করা সম্ভব হয়নি।',
      });
    }
  });

  // ---------------------------------------------------------------------------
  // 5. POST /api/gateway/report { jobId, status, simSlot, simNumber, failureReason?, reportedAt }
  // ---------------------------------------------------------------------------
  app.post('/api/gateway/report', async (req, res) => {
    const authCtx = await authenticateGatewayDevice(req, res, { requireUnpaused: false });
    if (!authCtx) return;

    const { session, deviceRef } = authCtx;
    const jobId = typeof req.body?.jobId === 'string' ? req.body.jobId.trim() : '';
    const incomingStatus = req.body?.status as GatewayReportStatus;
    const simSlotRaw = req.body?.simSlot;
    const simSlot =
      typeof simSlotRaw === 'number' && Number.isInteger(simSlotRaw) && simSlotRaw >= 1 && simSlotRaw <= 4
        ? simSlotRaw
        : null;
    const simNumber =
      typeof req.body?.simNumber === 'string' && req.body.simNumber.trim()
        ? req.body.simNumber.trim().slice(0, 20)
        : null;
    const failureReasonRaw =
      typeof req.body?.failureReason === 'string' && req.body.failureReason.trim()
        ? req.body.failureReason.trim().slice(0, 240)
        : null;
    const explicitFailureCategory =
      typeof req.body?.failureCategory === 'string' && req.body.failureCategory.trim()
        ? req.body.failureCategory.trim().slice(0, 40)
        : null;

    if (!/^[a-zA-Z0-9_-]{1,128}$/.test(jobId)) {
      res.status(400).json({
        errorCode: 'INVALID_JOB_ID',
        message: 'সঠিক jobId প্রদান করুন।',
      });
      return;
    }

    if (incomingStatus !== 'sent' && incomingStatus !== 'delivered' && incomingStatus !== 'failed') {
      res.status(400).json({
        errorCode: 'INVALID_STATUS',
        message: 'অবস্থা অবশ্যই sent, delivered অথবা failed হতে হবে।',
      });
      return;
    }

    try {
      const msgRef = doc(session.db, 'messages', jobId);
      // Pre-read message to discover target userId so transaction can read both docs before writing
      const preSnap = await getDoc(msgRef);
      if (!preSnap.exists()) {
        res.status(404).json({
          errorCode: 'JOB_NOT_FOUND',
          message: 'এই jobId-এর কোনো SMS পাওয়া যায়নি।',
        });
        return;
      }

      const preData = preSnap.data();
      if (preData.claimedByDeviceId && preData.claimedByDeviceId !== session.uid) {
        res.status(403).json({
          errorCode: 'JOB_NOT_OWNED',
          message: 'এই কাজটি অন্য একটি গেটওয়ে ফোনের নামে বরাদ্দ রয়েছে।',
        });
        return;
      }

      const targetUserId = String(preData.userId);
      const userRef = doc(session.db, 'users', targetUserId);
      const refundLedgerRef = doc(session.db, 'wallets', targetUserId, 'ledger', randomId('ref'));
      const todayDate = getTodayDateKey();

      const result = await runTransaction(session.db, async (tx) => {
        const [msgSnap, userSnap, devSnap] = await Promise.all([
          tx.get(msgRef),
          tx.get(userRef),
          tx.get(deviceRef),
        ]);

        if (!msgSnap.exists()) {
          throw new Error('JOB_NOT_FOUND');
        }

        const msgData = msgSnap.data();
        if (msgData.claimedByDeviceId && msgData.claimedByDeviceId !== session.uid) {
          throw new Error('JOB_NOT_OWNED');
        }

        const currentStatus = msgData.status as ExtendedSmsStatus;
        const alreadyRefunded = Boolean(msgData.refunded);

        const decision = evaluateGatewayReport({
          currentStatus,
          alreadyRefunded,
          incomingStatus,
        });

        if (!decision.changed) {
          return {
            idempotent: true,
            status: currentStatus,
            refunded: alreadyRefunded,
            failureCategory: null,
          };
        }

        const resolvedFailureReason = decision.setFailedAt
          ? failureReasonRaw || 'গেটওয়ে ফোন থেকে SMS পাঠানো ব্যর্থ হয়েছে।'
          : null;
        const resolvedFailureCategory = decision.setFailedAt
          ? classifyFailureReason(resolvedFailureReason, explicitFailureCategory)
          : null;

        const msgUpdate: Record<string, unknown> = {
          status: decision.nextStatus,
          updatedAt: serverTimestamp(),
        };

        if (simSlot !== null) msgUpdate.simSlot = simSlot;
        if (simNumber !== null) msgUpdate.simNumber = simNumber;
        if (decision.setSentAt) msgUpdate.sentAt = serverTimestamp();
        if (decision.setDeliveredAt) msgUpdate.deliveredAt = serverTimestamp();
        if (decision.setFailedAt) {
          msgUpdate.failedAt = serverTimestamp();
          msgUpdate.failureReason = resolvedFailureReason;
          msgUpdate.failureCategory = resolvedFailureCategory;
        }
        if (decision.shouldRefund) {
          msgUpdate.refunded = true;
        }

        tx.update(msgRef, msgUpdate);

        if (userSnap.exists()) {
          const u = userSnap.data();
          const parts = typeof msgData.parts === 'number' ? msgData.parts : 1;
          const curBalance = typeof u.smsBalance === 'number' ? u.smsBalance : 0;
          const curSent = typeof u.totalSent === 'number' ? u.totalSent : 0;
          const curPending = typeof u.totalPending === 'number' ? u.totalPending : 0;

          const nextBalance = decision.shouldRefund ? curBalance + parts : curBalance;
          const nextSent = Math.max(
            0,
            curSent + (decision.shouldIncrementSent ? 1 : 0) - (decision.shouldDecrementSent ? 1 : 0)
          );
          const nextPending = Math.max(0, curPending - (decision.shouldDecrementPending ? 1 : 0));

          tx.update(userRef, {
            smsBalance: nextBalance,
            totalSent: nextSent,
            totalPending: nextPending,
            updatedAt: serverTimestamp(),
          });

          if (decision.shouldRefund) {
            tx.set(refundLedgerRef, {
              userId: targetUserId,
              type: 'credit',
              amount: parts,
              balanceAfter: nextBalance,
              reason: 'ব্যর্থ SMS ফেরত',
              createdBy: session.uid,
              createdAt: serverTimestamp(),
            });
          }
        }

        if (devSnap.exists()) {
          const d = devSnap.data() as StoredGatewayDevice;
          const baseToday = d.todayDate === todayDate ? d.todaySentCount || 0 : 0;
          const nextToday = baseToday + (decision.shouldIncrementDeviceTodaySent ? 1 : 0);

          tx.update(deviceRef, {
            todaySentCount: nextToday,
            todayDate,
            lastSeenAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        }

        return {
          idempotent: false,
          status: decision.nextStatus,
          refunded: decision.shouldRefund || alreadyRefunded,
          to: String(msgData.recipient || ''),
          parts: typeof msgData.parts === 'number' ? msgData.parts : 1,
          failureReason: resolvedFailureReason,
          failureCategory: resolvedFailureCategory,
        };
      });

      if (
        !result.idempotent &&
        (result.status === 'sent' || result.status === 'delivered' || result.status === 'failed')
      ) {
        void dispatchCustomerDeliveryWebhook(getBackendService, {
          userId: targetUserId,
          messageId: jobId,
          to: 'to' in result ? String(result.to) : String(preData.recipient || ''),
          status: result.status,
          parts: 'parts' in result ? Number(result.parts) : Number(preData.parts || 1),
          failureReason: 'failureReason' in result ? result.failureReason : null,
          refunded: result.refunded,
        });
      }

      if (!result.idempotent && typeof preData.campaignId === 'string' && preData.campaignId) {
        void syncCampaignProgressById(session.db, preData.campaignId);
      }

      if (
        !result.idempotent &&
        result.status === 'failed' &&
        'failureCategory' in result &&
        result.failureCategory === 'invalid_number'
      ) {
        void checkAndTriggerInvalidRateHealth(getBackendService, targetUserId);
      }

      res.json({
        ok: true,
        idempotent: result.idempotent,
        status: result.status,
        refunded: result.refunded,
      });
    } catch (err) {
      const code = err instanceof Error ? err.message : '';
      if (code === 'JOB_NOT_FOUND') {
        res.status(404).json({
          errorCode: 'JOB_NOT_FOUND',
          message: 'এই jobId-এর কোনো SMS পাওয়া যায়নি।',
        });
        return;
      }
      if (code === 'JOB_NOT_OWNED') {
        res.status(403).json({
          errorCode: 'JOB_NOT_OWNED',
          message: 'এই কাজটি অন্য একটি গেটওয়ে ফোনের নামে বরাদ্দ রয়েছে।',
        });
        return;
      }
      res.status(500).json({
        errorCode: 'REPORT_FAILED',
        message: 'ডেলিভারি রিপোর্ট সংরক্ষণ করা সম্ভব হয়নি।',
      });
    }
  });

  // Register Prompt 03 Payment, Customer Send API, Webhook, and Public Recharge routes
  registerPaymentAndApiRoutes({
    app,
    firebaseConfig,
    getBackendService,
    verifySuperAdminBearerToken,
  });

  // Register Prompt 04 Licence, Branding, Edition Mode, and Remote Phone Control routes
  registerLicenceAndBrandingRoutes({
    app,
    firebaseConfig,
    getBackendService,
    verifySuperAdminBearerToken,
    authenticateOptionalGatewayDevice,
  });

  // Register Prompt 05 Campaigns, Owner Alerts, Audit Logs, and Public CMS routes
  registerPrompt05Routes({
    app,
    firebaseConfig,
    getBackendService,
    verifyCustomerBearerToken: (idToken) =>
      verifyCustomerBearerToken(firebaseConfig, idToken, getBackendService),
    verifySuperAdminBearerToken,
  });

  // Register Prompt 07 Portal Session & All-Device Logout routes
  registerPortalAuthRoutes({
    app,
    firebaseConfig,
    getBackendService,
  });

  // Register Prompt 08 Delivery Intelligence, Abuse Protection & Support Tickets routes
  registerPrompt08Routes({
    app,
    firebaseConfig,
    getBackendService,
    verifyCustomerBearerToken: (idToken) =>
      verifyCustomerBearerToken(firebaseConfig, idToken, getBackendService),
    verifySuperAdminBearerToken,
    queueCampaignMessages,
  });

  // Register Prompt 09 Admin Staff RBAC, Complete Audit Trail & SIM Bundle Cost routes
  registerPrompt09Routes({
    app,
    firebaseConfig,
    getBackendService,
  });

  // Register Prompt 10 Dual-Portal PWA Manifests, Icons & Service Worker routes
  registerPwaRoutes({
    app,
    rootDir: __dirname,
    getBackendService,
  });

  // Register Prompt 11 Security Hardening, 2FA, Sessions, Backup/Restore, Status, Health & Launch Checklist routes
  registerPrompt11Routes({
    app,
    firebaseConfig,
    getBackendService,
  });

  // Register Prompt 12 Developer Sandbox, API Playground, Docs & Webhook Resend routes
  registerPrompt12Routes({
    app,
    firebaseConfig,
    getBackendService,
  });

  // Catch-all 404 for unknown /api routes
  app.use('/api', (_req, res) => {
    res.status(404).json({
      errorCode: 'NOT_FOUND',
      message: 'API এন্ডপয়েন্ট পাওয়া যায়নি।',
    });
  });

  // Security headers for /admin HTML pages (noindex, nofollow)
  app.use((req, res, next) => {
    if (req.path === '/admin' || req.path.startsWith('/admin/')) {
      res.setHeader('X-Robots-Tag', 'noindex, nofollow');
    }
    next();
  });

  // ---------------------------------------------------------------------------
  // Frontend Serving (Vite middleware in dev, dist in prod)
  // ---------------------------------------------------------------------------
  const injectPortalHtmlMeta = (html: string, pathname: string): string => {
    let out = html;
    const isAdmin = pathname === '/admin' || pathname.startsWith('/admin/');
    const isMerchant = pathname === '/login' || pathname.startsWith('/login/');
    const manifestHref = isAdmin
      ? '/manifest-admin.webmanifest'
      : isMerchant
        ? '/manifest-merchant.webmanifest'
        : '/manifest-public.webmanifest';

    out = out.replace(
      /<link\s+rel=["']manifest["'][^>]*>/i,
      `<link rel="manifest" id="app-manifest-link" href="${manifestHref}" />`
    );

    if (isAdmin && !/<meta\s+name=["']robots["']/i.test(out)) {
      out = out.replace(
        '<head>',
        '<head>\n    <meta name="robots" content="noindex, nofollow" />'
      );
    }
    return out;
  };

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });

    app.get(['/admin', '/admin/*', '/login', '/login/*', '/status', '/docs', '/docs/*'], async (req, res, next) => {
      if (req.path.includes('.') || req.path.startsWith('/@')) {
        next();
        return;
      }
      try {
        const rawHtml = fs.readFileSync(path.resolve(__dirname, 'index.html'), 'utf8');
        const withPortalMeta = injectPortalHtmlMeta(rawHtml, req.path);
        const transformed = await vite.transformIndexHtml(req.originalUrl, withPortalMeta);
        if (req.path === '/admin' || req.path.startsWith('/admin/')) {
          res.setHeader('X-Robots-Tag', 'noindex, nofollow');
        }
        res.status(200).setHeader('Content-Type', 'text/html').end(transformed);
      } catch (err) {
        next(err);
      }
    });

    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (req, res) => {
      const rawHtml = fs.readFileSync(path.join(distDir, 'index.html'), 'utf8');
      const withPortalMeta = injectPortalHtmlMeta(rawHtml, req.path);
      if (req.path === '/admin' || req.path.startsWith('/admin/')) {
        res.setHeader('X-Robots-Tag', 'noindex, nofollow');
      }
      res.status(200).setHeader('Content-Type', 'text/html').send(withPortalMeta);
    });
  }

  const PORT = 3000;
  app.listen(PORT, '0.0.0.0', () => {
    console.log(`SendX BD server listening on http://0.0.0.0:${PORT}`);

    // Background scheduled campaign executor (every 20s)
    setInterval(() => {
      void processDueScheduledCampaigns(getBackendService);
    }, 20_000);

    // Background owner proactive alert evaluator (every 60s)
    setInterval(async () => {
      try {
        const { db } = await getBackendService();
        await evaluateAndSyncOwnerAlerts(db);
      } catch {
        // Non-fatal
      }
    }, 60_000);
  });
}

startServer().catch((err) => {
  console.error('Failed to start SendX BD server:', err);
  process.exit(1);
});
