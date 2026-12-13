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
import { DEFAULT_SIM_ALERT_SETTINGS } from '../config/appConfig';
import { canonicalizeBdPhone, validateSafeExternalUrl } from '../utils/paymentApiRules';
import {
  DEFAULT_ACCENT_PRESET,
  DEFAULT_BRAND_NAME,
  evaluateDeviceLicenceForClaim,
  evaluateLicenceActivation,
  evaluateSingleUserSendGate,
  getEffectiveLicenceStatus,
  getEffectiveRemoteCommandStatus,
  isValidLicenceDomain,
  maskLicenceKey,
  maskPhoneNumberForLog,
  normalizeLicenceDomain,
  resolveAccentPreset,
  validateBrandLogoValue,
  type BoundLicencePhone,
  type EditionMode,
  type LicenceEdition,
  type RemoteCommandStatus,
  type RemoteCommandType,
} from '../utils/prompt04Rules';
import { analyzeSmsText } from '../utils/smsUtils';
import type { ServerFirebaseConfig } from './paymentAndApiRoutes';
import { writeAdminAudit } from './prompt05Routes';
import { requireAdminActorOrSend } from './prompt09Routes';
import {
  checkTenantOperationalSendGate,
  getTenantAndLicenceContext,
  getTenantSettingDoc,
  recordCrossTenantProbeAnd404,
  setTenantSettingDoc,
} from './prompt13Routes';
import {
  evaluateEditionMigrationEligibility,
  evaluateTenantBoundary,
  extractLicenceLimits,
  normalizeTenantId,
  sanitizeAllowedDomainsList,
  sanitizePositiveOrZeroInt,
} from '../utils/prompt13Rules';

export interface BackendSvcContext {
  db: Firestore;
  uid: string;
}

export interface GatewayAuthInfo {
  deviceUid: string;
  deviceId: string;
  deviceName: string;
  tenantId?: string | null;
  licenceId?: string | null;
  deviceFingerprint?: string | null;
}

function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

function randomDocId(prefix: string): string {
  return `${prefix}_${crypto.randomBytes(10).toString('hex')}`;
}

function generateStrongLicenceKey(): string {
  // High-entropy unguessable key, prefix SXBLIC so masked first-6 is clean and identifiable
  const raw = crypto.randomBytes(20).toString('hex').toUpperCase();
  return `SXBLIC-${raw.slice(0, 8)}-${raw.slice(8, 16)}-${raw.slice(16, 24)}-${raw.slice(24, 32)}-${raw.slice(32, 40)}`;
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

function parseExpiryDateEndOfDayMs(dateStr: string): number | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr.trim())) return null;
  const [y, m, d] = dateStr.trim().split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d, 23, 59, 59, 999));
  if (Number.isNaN(dt.getTime())) return null;
  return dt.getTime();
}

// =============================================================================
// Shared Helpers for server.ts & paymentAndApiRoutes.ts
// =============================================================================

export async function getEditionModeAndOwner(
  db: Firestore,
  tenantId?: string | null
): Promise<{
  mode: EditionMode;
  ownerUid: string | null;
}> {
  const scopedTid = normalizeTenantId(tenantId);
  try {
    const d = await getTenantSettingDoc(db, scopedTid, 'edition');
    if (d) {
      return {
        mode: d.mode === 'single_user' ? 'single_user' : 'provider',
        ownerUid: typeof d.ownerUid === 'string' && d.ownerUid ? d.ownerUid : null,
      };
    }
  } catch {
    // Default safely to provider mode — never lock out the platform
  }
  return { mode: 'provider', ownerUid: null };
}

export async function evaluateSingleUserSendOnServer(
  db: Firestore,
  userId: string,
  userRole: string,
  tenantId?: string | null
): Promise<{ allowed: boolean; skipWalletDeduction: boolean; errorCode?: string; reasonBn?: string }> {
  const scopedTid = normalizeTenantId(tenantId);
  const edition = await getEditionModeAndOwner(db, scopedTid);
  if (edition.mode !== 'single_user') {
    return { allowed: true, skipWalletDeduction: false };
  }

  const isOwnerOrAdmin =
    userRole === 'super_admin' || (edition.ownerUid !== null && edition.ownerUid === userId);

  if (!isOwnerOrAdmin) {
    return evaluateSingleUserSendGate({
      editionMode: 'single_user',
      isOwnerOrAdmin: false,
      hardStopOnEmptyStock: true,
      activePhoneReportedSimsCount: 0,
      activePhoneBundleRemaining: 0,
      simStockRemaining: 0,
      hasManualSimStock: false,
    });
  }

  // Load SIM alert settings + active gateway devices + manual SIM stock to enforce honest bundle hard-stop
  let hardStopOnEmptyStock = DEFAULT_SIM_ALERT_SETTINGS.hardStopOnEmptyStock;
  try {
    const alertData = await getTenantSettingDoc(db, scopedTid, 'simAlerts');
    if (alertData && typeof alertData.hardStopOnEmptyStock === 'boolean') {
      hardStopOnEmptyStock = alertData.hardStopOnEmptyStock;
    }
  } catch {
    // Use default
  }

  let activePhoneReportedSimsCount = 0;
  let activePhoneBundleRemaining = 0;
  try {
    const devSnap = scopedTid
      ? await getDocs(
          query(collection(db, 'gatewayDevices'), where('tenantId', '==', scopedTid), limit(25))
        )
      : await getDocs(
          query(collection(db, 'gatewayDevices'), where('status', '==', 'active'), limit(25))
        );
    for (const d of devSnap.docs) {
      const dd = d.data();
      if (dd.status !== 'active') continue;
      if (!evaluateTenantBoundary(scopedTid, dd.tenantId).allowed) continue;
      const sims = Array.isArray(dd.sims) ? dd.sims : [];
      activePhoneReportedSimsCount += sims.length;
      for (const s of sims) {
        if (s && typeof s.bundleRemaining === 'number') {
          activePhoneBundleRemaining += Math.max(0, s.bundleRemaining);
        }
      }
    }
  } catch {
    // Non-fatal
  }

  let hasManualSimStock = false;
  let simStockRemaining = 0;
  if (activePhoneReportedSimsCount === 0) {
    try {
      const stockSnap = scopedTid
        ? await getDocs(
            query(collection(db, 'simStock'), where('tenantId', '==', scopedTid), limit(100))
          )
        : await getDocs(query(collection(db, 'simStock'), limit(100)));
      const scopedStock = stockSnap.docs.filter((s) =>
        evaluateTenantBoundary(scopedTid, s.data().tenantId).allowed
      );
      if (scopedStock.length > 0) {
        hasManualSimStock = true;
        for (const s of scopedStock) {
          const d = s.data();
          const bought = typeof d.totalSmsBought === 'number' ? d.totalSmsBought : 0;
          const sent = typeof d.sentSmsCount === 'number' ? d.sentSmsCount : 0;
          simStockRemaining += Math.max(0, bought - sent);
        }
      }
    } catch {
      // Non-fatal
    }
  }

  return evaluateSingleUserSendGate({
    editionMode: 'single_user',
    isOwnerOrAdmin: true,
    hardStopOnEmptyStock,
    activePhoneReportedSimsCount,
    activePhoneBundleRemaining,
    simStockRemaining,
    hasManualSimStock,
  });
}

/**
 * Checks a paired gateway device's licence binding against live Firestore licence state.
 * CRITICAL SAFETY: If deviceData.licenceId is missing/null (the owner's own unlicensed phone),
 * returns { allowed: true } with no licence restriction.
 */
export async function checkGatewayDeviceLicence(
  getBackendService: () => Promise<BackendSvcContext>,
  deviceData: {
    uid: string;
    licenceId?: string | null;
    deviceFingerprint?: string | null;
  }
): Promise<{
  allowed: boolean;
  licence?: {
    edition: LicenceEdition;
    expiryDate: string | null;
    status: 'active' | 'expired' | 'revoked';
    reason?: string;
  };
  errorCode?: 'LICENCE_REVOKED' | 'LICENCE_EXPIRED' | 'LICENCE_UNBOUND';
  reasonBn?: string;
}> {
  if (!deviceData.licenceId) {
    return { allowed: true };
  }

  try {
    const { db } = await getBackendService();
    const licRef = doc(db, 'licences', deviceData.licenceId);
    const licSnap = await getDoc(licRef);

    if (!licSnap.exists()) {
      return {
        allowed: false,
        errorCode: 'LICENCE_UNBOUND',
        reasonBn: 'এই ফোনের লাইসেন্সটি পাওয়া যায়নি বা বাতিল করা হয়েছে।',
        licence: {
          edition: 'single_user',
          expiryDate: null,
          status: 'revoked',
          reason: 'লাইসেন্সটি পাওয়া যায়নি।',
        },
      };
    }

    const lic = licSnap.data();
    const edition: LicenceEdition = lic.edition === 'provider' ? 'provider' : 'single_user';
    const isLifetime = Boolean(lic.isLifetime);
    const expiresAtMs = toMillisSafe(lic.expiresAt);
    const boundPhones = Array.isArray(lic.boundPhones) ? (lic.boundPhones as BoundLicencePhone[]) : [];

    const evalRes = evaluateDeviceLicenceForClaim({
      licenceId: deviceData.licenceId,
      deviceFingerprint: deviceData.deviceFingerprint ?? null,
      licence: {
        status: lic.status === 'revoked' ? 'revoked' : 'active',
        isLifetime,
        expiresAtMs,
        boundDomain: String(lic.boundDomain || ''),
        allowedPhones: Number(lic.allowedPhones || 1),
        boundPhones,
      },
    });

    const expiryIso = isLifetime || expiresAtMs === null ? null : new Date(expiresAtMs).toISOString();
    const effectiveStatus = evalRes.licencePayload?.status ?? getEffectiveLicenceStatus({
      status: lic.status === 'revoked' ? 'revoked' : 'active',
      isLifetime,
      expiresAtMs,
    });

    // Keep cached licenceStatus on gatewayDevice reasonably fresh
    try {
      await updateDoc(doc(db, 'gatewayDevices', deviceData.uid), {
        licenceEdition: edition,
        licenceStatus: effectiveStatus,
        licenceExpiryIso: expiryIso,
        updatedAt: serverTimestamp(),
      });
    } catch {
      // Non-fatal
    }

    return {
      allowed: evalRes.allowed,
      errorCode: evalRes.errorCode,
      reasonBn: evalRes.reasonBn,
      licence: {
        edition,
        expiryDate: expiryIso,
        status: effectiveStatus,
        ...(evalRes.reasonBn ? { reason: evalRes.reasonBn } : {}),
      },
    };
  } catch {
    // Fail-safe: only block if licenceId was explicitly set and unreadable
    return {
      allowed: false,
      errorCode: 'LICENCE_UNBOUND',
      reasonBn: 'লাইসেন্স যাচাই করতে সমস্যা হয়েছে। একটু পর আবার চেষ্টা করুন।',
    };
  }
}

/**
 * Processes optional command acknowledgement from heartbeat AND atomically claims at most ONE
 * pending remote command to return to the phone in the heartbeat response.
 * Each commandId is handed out AT MOST ONCE (pending -> sent).
 */
export async function syncRemoteCommandsOnHeartbeat(
  getBackendService: () => Promise<BackendSvcContext>,
  deviceUid: string,
  commandAck?: {
    commandId?: unknown;
    ok?: unknown;
    resultNote?: unknown;
    remotePaused?: unknown;
  } | null
): Promise<{
  command: RemoteCommandType;
  commandId: string;
  testNumber?: string;
} | null> {
  try {
    const { db } = await getBackendService();

    // 1. Handle inline commandAck if sent in heartbeat body
    if (commandAck && typeof commandAck.commandId === 'string' && commandAck.commandId.trim()) {
      await acknowledgeDeviceCommand(db, deviceUid, {
        commandId: commandAck.commandId.trim(),
        ok: Boolean(commandAck.ok ?? true),
        resultNote: typeof commandAck.resultNote === 'string' ? commandAck.resultNote.trim() : null,
        remotePaused: typeof commandAck.remotePaused === 'boolean' ? commandAck.remotePaused : undefined,
      });
    }

    // 2. Fetch active commands for this device (no composite index needed)
    const cmdSnap = await getDocs(
      query(collection(db, 'gatewayCommands'), where('deviceUid', '==', deviceUid), limit(40))
    );
    if (cmdSnap.empty) return null;

    const nowMs = Date.now();
    const pendingCandidates: Array<{ id: string; createdAtMs: number; command: RemoteCommandType }> = [];

    for (const d of cmdSnap.docs) {
      const data = d.data();
      const rawStatus = String(data.status) as RemoteCommandStatus;
      const createdAtMs = toMillisSafe(data.createdAt);
      const sentAtMs = toMillisSafe(data.sentAt);
      const eff = getEffectiveRemoteCommandStatus({
        status: rawStatus,
        createdAtMs,
        sentAtMs,
        nowMs,
      });

      if (eff === 'timed_out' && rawStatus !== 'timed_out' && rawStatus !== 'completed') {
        try {
          await updateDoc(d.ref, {
            status: 'timed_out',
            resultNote: data.resultNote || '১০ মিনিটের মধ্যে ফোন থেকে সাড়া পাওয়া যায়নি।',
            updatedAt: serverTimestamp(),
          });
          // Clean up any temporary test_sms number secret
          if (data.command === 'test_sms') {
            await deleteDoc(doc(db, 'serverSecrets', `gwcmd_${d.id}`)).catch(() => {});
          }
        } catch {
          // Non-fatal
        }
        continue;
      }

      if (rawStatus === 'pending') {
        pendingCandidates.push({
          id: d.id,
          createdAtMs: createdAtMs ?? nowMs,
          command: data.command as RemoteCommandType,
        });
      }
    }

    if (pendingCandidates.length === 0) return null;

    // Oldest pending command first
    pendingCandidates.sort((a, b) => a.createdAtMs - b.createdAtMs);

    for (const cand of pendingCandidates) {
      const cmdRef = doc(db, 'gatewayCommands', cand.id);
      const claimed = await runTransaction(db, async (tx) => {
        const snap = await tx.get(cmdRef);
        if (!snap.exists()) return null;
        const d = snap.data();
        if (d.status !== 'pending' || d.deviceUid !== deviceUid) return null;

        tx.update(cmdRef, {
          status: 'sent',
          sentAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });

        return {
          commandId: String(d.commandId || snap.id),
          command: d.command as RemoteCommandType,
        };
      });

      if (claimed) {
        let testNumber: string | undefined;
        if (claimed.command === 'test_sms') {
          try {
            const secretRef = doc(db, 'serverSecrets', `gwcmd_${claimed.commandId}`);
            const secretSnap = await getDoc(secretRef);
            if (secretSnap.exists() && typeof secretSnap.data().testNumber === 'string') {
              testNumber = secretSnap.data().testNumber;
            }
            // Delete secret after one-time delivery so raw number is never kept unnecessarily
            await deleteDoc(secretRef).catch(() => {});
          } catch {
            // Non-fatal
          }
        }

        return testNumber ? { ...claimed, testNumber } : claimed;
      }
    }

    return null;
  } catch {
    return null;
  }
}

async function acknowledgeDeviceCommand(
  db: Firestore,
  deviceUid: string,
  ack: {
    commandId: string;
    ok: boolean;
    resultNote: string | null;
    remotePaused?: boolean;
  }
): Promise<{ found: boolean; alreadyCompleted?: boolean }> {
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(ack.commandId)) {
    return { found: false };
  }
  const cmdRef = doc(db, 'gatewayCommands', ack.commandId);
  const devRef = doc(db, 'gatewayDevices', deviceUid);

  const txOutcome = await runTransaction(db, async (tx) => {
    const snap = await tx.get(cmdRef);
    if (!snap.exists()) return { found: false as const };
    const d = snap.data();
    if (d.deviceUid !== deviceUid) return { found: false as const };
    if (d.status === 'completed') {
      return { found: true as const, alreadyCompleted: true };
    }

    const defaultNote = ack.ok ? 'ফোনে সফলভাবে সম্পন্ন হয়েছে।' : 'ফোনে কমান্ড কার্যকর হয়নি।';
    const note = (ack.resultNote || defaultNote).slice(0, 240);

    tx.update(cmdRef, {
      status: 'completed',
      resultNote: note,
      completedAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });

    // Update remotePaused state on device when pause/resume acknowledged
    if (typeof ack.remotePaused === 'boolean') {
      tx.update(devRef, {
        remotePaused: ack.remotePaused,
        remotePauseUpdatedAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else if (d.command === 'pause' && ack.ok) {
      tx.update(devRef, {
        remotePaused: true,
        remotePauseUpdatedAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else if (d.command === 'resume' && ack.ok) {
      tx.update(devRef, {
        remotePaused: false,
        remotePauseUpdatedAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }

    return { found: true as const, alreadyCompleted: false, command: d.command };
  });

  if (txOutcome.found && !txOutcome.alreadyCompleted) {
    await deleteDoc(doc(db, 'serverSecrets', `gwcmd_${ack.commandId}`)).catch(() => {});
  }

  return txOutcome;
}

// =============================================================================
// Route Registration
// =============================================================================

export function registerLicenceAndBrandingRoutes(params: {
  app: Express;
  firebaseConfig: ServerFirebaseConfig;
  getBackendService: () => Promise<BackendSvcContext>;
  verifySuperAdminBearerToken: (idToken: string) => Promise<{ uid: string; email: string } | null>;
  authenticateOptionalGatewayDevice: (req: Request) => Promise<
    | { status: 'none' }
    | { status: 'invalid'; httpStatus: number; errorCode: string; message: string }
    | { status: 'ok'; device: GatewayAuthInfo }
  >;
}): void {
  const { app, firebaseConfig, getBackendService, authenticateOptionalGatewayDevice } =
    params;

  const requireOwner = (req: Request, res: Response) =>
    requireAdminActorOrSend(req, res, firebaseConfig, getBackendService, { ownerOnly: true });
  const requirePlatformOwner = (req: Request, res: Response) =>
    requireAdminActorOrSend(req, res, firebaseConfig, getBackendService, {
      ownerOnly: true,
      platformOwnerOnly: true,
    });

  async function resolveAdminName(db: Firestore, admin: { uid: string; email: string; name?: string }): Promise<string> {
    if (admin.name && admin.name.trim()) return admin.name.trim();
    try {
      const snap = await getDoc(doc(db, 'users', admin.uid));
      if (snap.exists() && typeof snap.data().name === 'string' && snap.data().name.trim()) {
        return snap.data().name.trim();
      }
    } catch {
      // Fallback
    }
    return admin.email;
  }

  // ---------------------------------------------------------------------------
  // 1. PLATFORM SUPER ADMIN (OWNER ONLY) — LICENCE MANAGEMENT
  // ---------------------------------------------------------------------------

  app.post('/api/admin/licences', async (req, res) => {
    const admin = await requirePlatformOwner(req, res);
    if (!admin) return;

    const buyerName = typeof req.body?.buyerName === 'string' ? req.body.buyerName.trim().slice(0, 100) : '';
    const buyerContact =
      typeof req.body?.buyerContact === 'string' && req.body.buyerContact.trim()
        ? req.body.buyerContact.trim().slice(0, 120)
        : null;
    const edition: LicenceEdition =
      req.body?.edition === 'provider' ? 'provider' : 'single_user';
    const rawDomain = typeof req.body?.boundDomain === 'string' ? req.body.boundDomain.trim() : '';
    const isLifetime = Boolean(req.body?.isLifetime);
    const expiryDateStr =
      typeof req.body?.expiryDate === 'string' ? req.body.expiryDate.trim() : '';
    const allowedPhonesRaw = Number(req.body?.allowedPhones ?? (edition === 'single_user' ? 1 : 2));
    const allowedPhones = Number.isFinite(allowedPhonesRaw)
      ? Math.max(1, Math.min(50, Math.floor(allowedPhonesRaw)))
      : 1;
    const maxCustomers = sanitizePositiveOrZeroInt(
      req.body?.maxCustomers,
      edition === 'single_user' ? 0 : 100
    );
    const maxWebsitesPerCustomer = sanitizePositiveOrZeroInt(req.body?.maxWebsitesPerCustomer, 5);
    const monthlySmsCap = sanitizePositiveOrZeroInt(req.body?.monthlySmsCap, 0);
    const supportLevelNote =
      typeof req.body?.supportLevelNote === 'string' && req.body.supportLevelNote.trim()
        ? req.body.supportLevelNote.trim().slice(0, 200)
        : null;
    const priceRaw = req.body?.pricePaidBdt;
    const pricePaidBdt =
      priceRaw !== undefined && priceRaw !== null && String(priceRaw).trim() !== ''
        ? Math.max(0, Math.round(Number(priceRaw)))
        : null;
    const note =
      typeof req.body?.note === 'string' && req.body.note.trim()
        ? req.body.note.trim().slice(0, 400)
        : null;

    if (!buyerName) {
      res.status(400).json({ ok: false, errorCode: 'INVALID_BUYER', message: 'ক্রেতার নাম লিখুন।' });
      return;
    }

    if (!isValidLicenceDomain(rawDomain)) {
      res.status(400).json({
        ok: false,
        errorCode: 'INVALID_DOMAIN',
        message: 'সঠিক ডোমেইন লিখুন (যেমন: myshopbd.com)।',
      });
      return;
    }

    let expiresAtMs: number | null = null;
    if (!isLifetime) {
      expiresAtMs = parseExpiryDateEndOfDayMs(expiryDateStr);
      if (!expiresAtMs) {
        res.status(400).json({
          ok: false,
          errorCode: 'INVALID_EXPIRY',
          message: 'সঠিক মেয়াদোত্তীর্ণের তারিখ নির্বাচন করুন অথবা আজীবন চালু করুন।',
        });
        return;
      }
    }

    if (pricePaidBdt !== null && !Number.isFinite(pricePaidBdt)) {
      res.status(400).json({ ok: false, errorCode: 'INVALID_PRICE', message: 'সঠিক মূল্য লিখুন।' });
      return;
    }

    try {
      const { db } = await getBackendService();
      const adminName = await resolveAdminName(db, admin);
      const licenceId = randomDocId('lic');
      const rawKey = generateStrongLicenceKey();
      const keyHash = sha256Hex(rawKey);
      const maskedKey = maskLicenceKey(rawKey);
      const boundDomain = normalizeLicenceDomain(rawDomain);
      const allowedDomains = sanitizeAllowedDomainsList(boundDomain, req.body?.allowedDomains);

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
        pricePaidBdt,
        note,
        maskedKey,
        keyHash,
        status: 'active',
        boundPhones: [],
        createdBy: admin.uid,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });

      await setDoc(doc(db, 'licenceAudits', randomDocId('laud')), {
        licenceId,
        action: 'created',
        actorType: 'admin',
        actorId: admin.uid,
        actorName: adminName,
        reason: null,
        detailBn: `${buyerName}-এর জন্য ${edition === 'single_user' ? 'Single-User' : 'Provider'} লাইসেন্স তৈরি হয়েছে (${boundDomain}, সর্বোচ্চ ${allowedPhones}টি ফোন)।`,
        createdAt: serverTimestamp(),
      });

      await writeAdminAudit(db, {
        category: 'licence',
        action: 'licence_created',
        detailBn: `${buyerName}-এর জন্য ${edition === 'single_user' ? 'Single-User' : 'Provider'} লাইসেন্স তৈরি হয়েছে (${boundDomain})।`,
        targetId: licenceId,
        adminUid: admin.uid,
        adminName,
        adminEmail: admin.email,
      });

      // Plain key is returned ONCE here and NEVER stored in plaintext
      res.status(201).json({
        ok: true,
        licenceId,
        licenceKey: rawKey,
        maskedKey,
        boundDomain,
        allowedDomains,
        edition,
        isLifetime,
        expiresAtIso: expiresAtMs ? new Date(expiresAtMs).toISOString() : null,
        allowedPhones,
        maxCustomers,
        maxWebsitesPerCustomer,
        monthlySmsCap,
      });
    } catch {
      res.status(500).json({
        ok: false,
        errorCode: 'LICENCE_CREATE_FAILED',
        message: 'লাইসেন্স তৈরি করা সম্ভব হয়নি।',
      });
    }
  });

  app.post('/api/admin/licences/:id/extend', async (req, res) => {
    const admin = await requirePlatformOwner(req, res);
    if (!admin) return;

    const licenceId = String(req.params.id || '').trim();
    const isLifetime = Boolean(req.body?.isLifetime);
    const expiryDateStr = typeof req.body?.expiryDate === 'string' ? req.body.expiryDate.trim() : '';
    const reason =
      typeof req.body?.reason === 'string' && req.body.reason.trim()
        ? req.body.reason.trim().slice(0, 240)
        : null;

    if (!/^[a-zA-Z0-9_-]{1,128}$/.test(licenceId)) {
      res.status(400).json({ ok: false, errorCode: 'INVALID_ID', message: 'সঠিক লাইসেন্স ID নয়।' });
      return;
    }

    let expiresAtMs: number | null = null;
    if (!isLifetime) {
      expiresAtMs = parseExpiryDateEndOfDayMs(expiryDateStr);
      if (!expiresAtMs) {
        res.status(400).json({
          ok: false,
          errorCode: 'INVALID_EXPIRY',
          message: 'সঠিক নতুন মেয়াদোত্তীর্ণের তারিখ নির্বাচন করুন।',
        });
        return;
      }
    }

    try {
      const { db } = await getBackendService();
      const licRef = doc(db, 'licences', licenceId);
      const snap = await getDoc(licRef);
      if (!snap.exists()) {
        res.status(404).json({ ok: false, errorCode: 'NOT_FOUND', message: 'লাইসেন্স পাওয়া যায়নি।' });
        return;
      }

      const adminName = await resolveAdminName(db, admin);
      await updateDoc(licRef, {
        isLifetime,
        expiresAt: expiresAtMs ? Timestamp.fromMillis(expiresAtMs) : null,
        updatedAt: serverTimestamp(),
      });

      await setDoc(doc(db, 'licenceAudits', randomDocId('laud')), {
        licenceId,
        action: 'extended',
        actorType: 'admin',
        actorId: admin.uid,
        actorName: adminName,
        reason,
        detailBn: isLifetime
          ? 'লাইসেন্সের মেয়াদ আজীবন (Lifetime) করা হয়েছে।'
          : `লাইসেন্সের মেয়াদ ${expiryDateStr} পর্যন্ত বাড়ানো হয়েছে।`,
        createdAt: serverTimestamp(),
      });

      await writeAdminAudit(db, {
        category: 'licence',
        action: 'licence_extended',
        detailBn: isLifetime
          ? `${String(snap.data().buyerName || 'লাইসেন্স')} — মেয়াদ আজীবন করা হয়েছে।`
          : `${String(snap.data().buyerName || 'লাইসেন্স')} — মেয়াদ ${expiryDateStr} পর্যন্ত বাড়ানো হয়েছে।`,
        reason,
        targetId: licenceId,
        adminUid: admin.uid,
        adminName,
        adminEmail: admin.email,
      });

      res.json({ ok: true, message: 'লাইসেন্সের মেয়াদ আপডেট হয়েছে।' });
    } catch {
      res.status(500).json({ ok: false, errorCode: 'EXTEND_FAILED', message: 'মেয়াদ বাড়ানো সম্ভব হয়নি।' });
    }
  });

  app.post('/api/admin/licences/:id/revoke', async (req, res) => {
    const admin = await requirePlatformOwner(req, res);
    if (!admin) return;

    const licenceId = String(req.params.id || '').trim();
    const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim().slice(0, 240) : '';
    if (!/^[a-zA-Z0-9_-]{1,128}$/.test(licenceId)) {
      res.status(400).json({ ok: false, errorCode: 'INVALID_ID', message: 'সঠিক লাইসেন্স ID নয়।' });
      return;
    }
    if (reason.length < 3) {
      res.status(400).json({
        ok: false,
        errorCode: 'REASON_REQUIRED',
        message: 'লাইসেন্স বন্ধ করার কারণ লিখুন (কমপক্ষে ৩ অক্ষর)।',
      });
      return;
    }

    try {
      const { db } = await getBackendService();
      const licRef = doc(db, 'licences', licenceId);
      const snap = await getDoc(licRef);
      if (!snap.exists()) {
        res.status(404).json({ ok: false, errorCode: 'NOT_FOUND', message: 'লাইসেন্স পাওয়া যায়নি।' });
        return;
      }

      const adminName = await resolveAdminName(db, admin);
      const licData = snap.data();
      await updateDoc(licRef, {
        status: 'revoked',
        updatedAt: serverTimestamp(),
      });

      // Reflect revoked status immediately on any bound gateway devices (never deletes any data)
      const boundPhones = Array.isArray(licData.boundPhones)
        ? (licData.boundPhones as BoundLicencePhone[])
        : [];
      for (const p of boundPhones) {
        if (p.deviceUid) {
          await updateDoc(doc(db, 'gatewayDevices', p.deviceUid), {
            licenceStatus: 'revoked',
            updatedAt: serverTimestamp(),
          }).catch(() => {});
        }
      }

      await setDoc(doc(db, 'licenceAudits', randomDocId('laud')), {
        licenceId,
        action: 'revoked',
        actorType: 'admin',
        actorId: admin.uid,
        actorName: adminName,
        reason,
        detailBn: `লাইসেন্সটি বন্ধ করা হয়েছে। কারণ: ${reason}`,
        createdAt: serverTimestamp(),
      });

      await writeAdminAudit(db, {
        category: 'licence',
        action: 'licence_revoked',
        detailBn: `${String(licData.buyerName || 'লাইসেন্স')} (${String(licData.boundDomain || '')}) লাইসেন্সটি বন্ধ করা হয়েছে।`,
        reason,
        targetId: licenceId,
        adminUid: admin.uid,
        adminName,
        adminEmail: admin.email,
      });

      res.json({ ok: true, message: 'লাইসেন্সটি বন্ধ করা হয়েছে। কোনো গ্রাহক বা রিপোর্ট ডেটা মুছে ফেলা হয়নি।' });
    } catch {
      res.status(500).json({ ok: false, errorCode: 'REVOKE_FAILED', message: 'লাইসেন্স বন্ধ করা যায়নি।' });
    }
  });

  app.post('/api/admin/licences/:id/reactivate', async (req, res) => {
    const admin = await requirePlatformOwner(req, res);
    if (!admin) return;

    const licenceId = String(req.params.id || '').trim();
    const reason =
      typeof req.body?.reason === 'string' && req.body.reason.trim()
        ? req.body.reason.trim().slice(0, 240)
        : null;
    if (!/^[a-zA-Z0-9_-]{1,128}$/.test(licenceId)) {
      res.status(400).json({ ok: false, errorCode: 'INVALID_ID', message: 'সঠিক লাইসেন্স ID নয়।' });
      return;
    }

    try {
      const { db } = await getBackendService();
      const licRef = doc(db, 'licences', licenceId);
      const snap = await getDoc(licRef);
      if (!snap.exists()) {
        res.status(404).json({ ok: false, errorCode: 'NOT_FOUND', message: 'লাইসেন্স পাওয়া যায়নি।' });
        return;
      }

      const adminName = await resolveAdminName(db, admin);
      const licData = snap.data();
      await updateDoc(licRef, {
        status: 'active',
        updatedAt: serverTimestamp(),
      });

      const eff = getEffectiveLicenceStatus({
        status: 'active',
        isLifetime: Boolean(licData.isLifetime),
        expiresAtMs: toMillisSafe(licData.expiresAt),
      });

      const boundPhones = Array.isArray(licData.boundPhones)
        ? (licData.boundPhones as BoundLicencePhone[])
        : [];
      for (const p of boundPhones) {
        if (p.deviceUid) {
          await updateDoc(doc(db, 'gatewayDevices', p.deviceUid), {
            licenceStatus: eff,
            updatedAt: serverTimestamp(),
          }).catch(() => {});
        }
      }

      await setDoc(doc(db, 'licenceAudits', randomDocId('laud')), {
        licenceId,
        action: 'reactivated',
        actorType: 'admin',
        actorId: admin.uid,
        actorName: adminName,
        reason,
        detailBn: reason ? `লাইসেন্স পুনরায় চালু করা হয়েছে। মন্তব্য: ${reason}` : 'লাইসেন্স পুনরায় চালু করা হয়েছে।',
        createdAt: serverTimestamp(),
      });

      await writeAdminAudit(db, {
        category: 'licence',
        action: 'licence_reactivated',
        detailBn: `${String(licData.buyerName || 'লাইসেন্স')} লাইসেন্সটি পুনরায় চালু করা হয়েছে।`,
        reason,
        targetId: licenceId,
        adminUid: admin.uid,
        adminName,
        adminEmail: admin.email,
      });

      res.json({ ok: true, message: 'লাইসেন্স পুনরায় চালু করা হয়েছে।' });
    } catch {
      res.status(500).json({ ok: false, errorCode: 'REACTIVATE_FAILED', message: 'লাইসেন্স চালু করা যায়নি।' });
    }
  });

  app.post('/api/admin/licences/:id/reset-binding', async (req, res) => {
    const admin = await requirePlatformOwner(req, res);
    if (!admin) return;

    const licenceId = String(req.params.id || '').trim();
    const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim().slice(0, 240) : '';
    if (!/^[a-zA-Z0-9_-]{1,128}$/.test(licenceId)) {
      res.status(400).json({ ok: false, errorCode: 'INVALID_ID', message: 'সঠিক লাইসেন্স ID নয়।' });
      return;
    }
    if (reason.length < 3) {
      res.status(400).json({
        ok: false,
        errorCode: 'REASON_REQUIRED',
        message: 'ফোন বাইন্ডিং রিসেট করার কারণ লিখুন (কমপক্ষে ৩ অক্ষর)।',
      });
      return;
    }

    try {
      const { db } = await getBackendService();
      const licRef = doc(db, 'licences', licenceId);
      const snap = await getDoc(licRef);
      if (!snap.exists()) {
        res.status(404).json({ ok: false, errorCode: 'NOT_FOUND', message: 'লাইসেন্স পাওয়া যায়নি।' });
        return;
      }

      const licData = snap.data();
      const prevPhones = Array.isArray(licData.boundPhones)
        ? (licData.boundPhones as BoundLicencePhone[])
        : [];
      const adminName = await resolveAdminName(db, admin);

      await updateDoc(licRef, {
        boundPhones: [],
        updatedAt: serverTimestamp(),
      });

      // Immediately mark any previously bound devices as revoked/unbound (their licenceId remains linked so claim refuses them immediately)
      for (const p of prevPhones) {
        if (p.deviceUid) {
          await updateDoc(doc(db, 'gatewayDevices', p.deviceUid), {
            licenceStatus: 'revoked',
            updatedAt: serverTimestamp(),
          }).catch(() => {});
        }
      }

      await setDoc(doc(db, 'licenceAudits', randomDocId('laud')), {
        licenceId,
        action: 'binding_reset',
        actorType: 'admin',
        actorId: admin.uid,
        actorName: adminName,
        reason,
        detailBn: `ফোন বাইন্ডিং রিসেট করা হয়েছে (${prevPhones.length}টি পুরোনো ফোন বিচ্ছিন্ন)। কারণ: ${reason}`,
        createdAt: serverTimestamp(),
      });

      await writeAdminAudit(db, {
        category: 'licence',
        action: 'licence_binding_reset',
        detailBn: `${String(licData.buyerName || 'লাইসেন্স')}-এর ফোন বাইন্ডিং রিসেট করা হয়েছে (${prevPhones.length}টি ফোন বিচ্ছিন্ন)।`,
        reason,
        targetId: licenceId,
        adminUid: admin.uid,
        adminName,
        adminEmail: admin.email,
      });

      res.json({
        ok: true,
        message: 'ফোন বাইন্ডিং রিসেট হয়েছে। পুরোনো ফোনের অনুমোদন সাথে সাথে বন্ধ হয়েছে এবং নতুন ফোন যুক্ত করা যাবে।',
      });
    } catch {
      res.status(500).json({
        ok: false,
        errorCode: 'RESET_BINDING_FAILED',
        message: 'ফোন বাইন্ডিং রিসেট করা সম্ভব হয়নি।',
      });
    }
  });

  app.post('/api/admin/licences/:id/note', async (req, res) => {
    const admin = await requirePlatformOwner(req, res);
    if (!admin) return;

    const licenceId = String(req.params.id || '').trim();
    const note =
      typeof req.body?.note === 'string' && req.body.note.trim()
        ? req.body.note.trim().slice(0, 400)
        : null;
    if (!/^[a-zA-Z0-9_-]{1,128}$/.test(licenceId)) {
      res.status(400).json({ ok: false, errorCode: 'INVALID_ID', message: 'সঠিক লাইসেন্স ID নয়।' });
      return;
    }

    try {
      const { db } = await getBackendService();
      const licRef = doc(db, 'licences', licenceId);
      const snap = await getDoc(licRef);
      if (!snap.exists()) {
        res.status(404).json({ ok: false, errorCode: 'NOT_FOUND', message: 'লাইসেন্স পাওয়া যায়নি।' });
        return;
      }

      const adminName = await resolveAdminName(db, admin);
      await updateDoc(licRef, {
        note,
        updatedAt: serverTimestamp(),
      });

      await setDoc(doc(db, 'licenceAudits', randomDocId('laud')), {
        licenceId,
        action: 'note_updated',
        actorType: 'admin',
        actorId: admin.uid,
        actorName: adminName,
        reason: null,
        detailBn: note ? 'ক্রেতার নোট আপডেট করা হয়েছে।' : 'ক্রেতার নোট মুছে ফেলা হয়েছে।',
        createdAt: serverTimestamp(),
      });

      res.json({ ok: true, message: 'নোট সংরক্ষিত হয়েছে।' });
    } catch {
      res.status(500).json({ ok: false, errorCode: 'NOTE_UPDATE_FAILED', message: 'নোট সংরক্ষণ করা যায়নি।' });
    }
  });

  // ---------------------------------------------------------------------------
  // 2. ANDROID GATEWAY — LICENCE ACTIVATION & CONFIG API
  // ---------------------------------------------------------------------------

  app.post('/api/gateway/licence/activate', async (req, res) => {
    const deviceAuth = await authenticateOptionalGatewayDevice(req);
    if (deviceAuth.status === 'invalid') {
      res.status(deviceAuth.httpStatus).json({
        ok: false,
        errorCode: deviceAuth.errorCode,
        message: deviceAuth.message,
      });
      return;
    }

    const rawKey = typeof req.body?.licenceKey === 'string' ? req.body.licenceKey.trim() : '';
    const domainRaw = typeof req.body?.domain === 'string' ? req.body.domain.trim() : '';
    const deviceFingerprint =
      typeof req.body?.deviceFingerprint === 'string'
        ? req.body.deviceFingerprint.trim().slice(0, 160)
        : '';
    const deviceName =
      typeof req.body?.deviceName === 'string' && req.body.deviceName.trim()
        ? req.body.deviceName.trim().slice(0, 100)
        : deviceAuth.status === 'ok'
          ? deviceAuth.device.deviceName
          : 'Android Gateway';

    if (!rawKey || rawKey.length < 10) {
      res.status(401).json({
        ok: false,
        errorCode: 'invalid_key',
        message: 'লাইসেন্স কী সঠিক নয়।',
      });
      return;
    }
    if (!deviceFingerprint) {
      res.status(400).json({
        ok: false,
        errorCode: 'invalid_fingerprint',
        message: 'ডিভাইস ফিঙ্গারপ্রিন্ট প্রদান করা আবশ্যক।',
      });
      return;
    }

    try {
      const { db } = await getBackendService();
      const keyHash = sha256Hex(rawKey);

      const licSnap = await getDocs(
        query(collection(db, 'licences'), where('keyHash', '==', keyHash), limit(1))
      );

      if (licSnap.empty) {
        res.status(401).json({
          ok: false,
          errorCode: 'invalid_key',
          message: 'লাইসেন্স কী সঠিক নয়।',
        });
        return;
      }

      const licRef = licSnap.docs[0].ref;
      const pairedDeviceUid = deviceAuth.status === 'ok' ? deviceAuth.device.deviceUid : null;

      const txRes = await runTransaction(db, async (tx) => {
        const fresh = await tx.get(licRef);
        if (!fresh.exists()) {
          return {
            ok: false as const,
            errorCode: 'invalid_key' as const,
            messageBn: 'লাইসেন্স কী সঠিক নয়।',
          };
        }

        const lic = fresh.data();
        const isLifetime = Boolean(lic.isLifetime);
        const expiresAtMs = toMillisSafe(lic.expiresAt);
        const edition: LicenceEdition = lic.edition === 'provider' ? 'provider' : 'single_user';
        const limits = extractLicenceLimits(lic);
        const allowedPhones = limits.allowedPhones;
        const boundPhones = Array.isArray(lic.boundPhones)
          ? (lic.boundPhones as BoundLicencePhone[])
          : [];

        const normalizedIncomingDomain = normalizeLicenceDomain(domainRaw);
        const allowedDomainList = sanitizeAllowedDomainsList(
          String(lic.boundDomain || ''),
          lic.allowedDomains
        );
        const matchedDomain =
          normalizedIncomingDomain && allowedDomainList.includes(normalizedIncomingDomain)
            ? normalizedIncomingDomain
            : String(lic.boundDomain || '');

        const evalRes = evaluateLicenceActivation({
          licence: {
            status: lic.status === 'revoked' ? 'revoked' : 'active',
            isLifetime,
            expiresAtMs,
            boundDomain: matchedDomain,
            allowedPhones,
            boundPhones,
          },
          domain: domainRaw,
          deviceFingerprint,
        });

        if (!evalRes.ok) {
          return {
            ok: false as const,
            errorCode: evalRes.errorCode,
            messageBn: evalRes.messageBn,
          };
        }

        const nowIso = new Date().toISOString();
        const updatedPhones: BoundLicencePhone[] = evalRes.alreadyBoundToSamePhone
          ? boundPhones.map((p) =>
              p.fingerprint === deviceFingerprint
                ? { ...p, deviceName, deviceUid: pairedDeviceUid ?? p.deviceUid }
                : p
            )
          : [
              ...boundPhones,
              {
                fingerprint: deviceFingerprint,
                deviceName,
                deviceUid: pairedDeviceUid,
                boundAtIso: nowIso,
              },
            ];

        tx.update(licRef, {
          boundPhones: updatedPhones,
          updatedAt: serverTimestamp(),
        });

        const expiryDate =
          isLifetime || expiresAtMs === null ? null : new Date(expiresAtMs).toISOString();

        if (pairedDeviceUid) {
          tx.update(doc(db, 'gatewayDevices', pairedDeviceUid), {
            licenceId: fresh.id,
            licenceEdition: edition,
            licenceStatus: 'active',
            licenceExpiryIso: expiryDate,
            deviceFingerprint,
            updatedAt: serverTimestamp(),
          });
        }

        return {
          ok: true as const,
          licenceId: fresh.id,
          edition,
          limits,
          expiryDate,
          allowedPhones,
          alreadyBoundToSamePhone: evalRes.alreadyBoundToSamePhone,
        };
      });

      if (!txRes.ok) {
        const httpStatus = txRes.errorCode === 'invalid_key' ? 401 : 403;
        res.status(httpStatus).json({
          ok: false,
          errorCode: txRes.errorCode,
          message: txRes.messageBn,
        });
        return;
      }

      // Record activation audit entry
      await setDoc(doc(db, 'licenceAudits', randomDocId('laud')), {
        licenceId: txRes.licenceId,
        action: 'activated',
        actorType: 'device',
        actorId: pairedDeviceUid || deviceFingerprint.slice(0, 32),
        actorName: deviceName,
        reason: null,
        detailBn: txRes.alreadyBoundToSamePhone
          ? `${deviceName} পুনরায় সক্রিয়তা যাচাই করেছে।`
          : `${deviceName} লাইসেন্সের সাথে যুক্ত হয়েছে।`,
        createdAt: serverTimestamp(),
      }).catch(() => {});

      res.json({
        edition: txRes.edition,
        limits: txRes.limits,
        expiryDate: txRes.expiryDate,
        allowedPhones: txRes.allowedPhones,
        status: 'active',
      });
    } catch {
      res.status(500).json({
        ok: false,
        errorCode: 'activation_failed',
        message: 'লাইসেন্স সক্রিয় করা সম্ভব হয়নি।',
      });
    }
  });

  app.get('/api/gateway/config', async (req, res) => {
    const deviceAuth = await authenticateOptionalGatewayDevice(req);
    if (deviceAuth.status === 'none') {
      res.status(401).json({
        errorCode: 'MISSING_DEVICE_KEY',
        message: 'X-Device-Key হেডার অনুপস্থিত।',
      });
      return;
    }
    if (deviceAuth.status === 'invalid') {
      res.status(deviceAuth.httpStatus).json({
        errorCode: deviceAuth.errorCode,
        message: deviceAuth.message,
      });
      return;
    }

    try {
      const { db } = await getBackendService();
      const devTenantId = normalizeTenantId(deviceAuth.device.tenantId);
      const [brandData, editionData] = await Promise.all([
        getTenantSettingDoc(db, devTenantId, 'branding'),
        getTenantSettingDoc(db, devTenantId, 'edition'),
      ]);

      const brand = brandData || {};
      const edition = editionData || {};

      const preset = resolveAccentPreset(
        typeof brand.accentColor === 'string' ? brand.accentColor : undefined
      );

      // Build response strictly omitting invalid or missing values — never invent values!
      const payload: Record<string, string> = {
        brandName:
          typeof brand.brandName === 'string' && brand.brandName.trim()
            ? brand.brandName.trim()
            : DEFAULT_BRAND_NAME,
        accentColor: preset.primary,
        edition: edition.mode === 'single_user' ? 'single_user' : 'provider',
      };

      if (typeof brand.logoUrl === 'string' && brand.logoUrl.trim()) {
        const logoCheck = validateBrandLogoValue(brand.logoUrl);
        if (logoCheck.valid) {
          payload.logoUrl = brand.logoUrl.trim();
        }
      }

      if (typeof brand.minAppVersion === 'string' && brand.minAppVersion.trim()) {
        payload.minAppVersion = brand.minAppVersion.trim();
      }
      if (typeof brand.latestVersion === 'string' && brand.latestVersion.trim()) {
        payload.latestVersion = brand.latestVersion.trim();
      }

      const supportParts: string[] = [];
      if (typeof brand.supportPhone === 'string' && brand.supportPhone.trim()) {
        supportParts.push(brand.supportPhone.trim());
      }
      if (typeof brand.supportEmail === 'string' && brand.supportEmail.trim()) {
        supportParts.push(brand.supportEmail.trim());
      }
      if (supportParts.length > 0) {
        payload.supportContact = supportParts.join(' · ');
      }

      res.json(payload);
    } catch {
      res.status(500).json({
        errorCode: 'CONFIG_LOAD_FAILED',
        message: 'গেটওয়ে কনফিগারেশন লোড করা যায়নি।',
      });
    }
  });

  // Dedicated command acknowledgement endpoint (also supported inline in /api/gateway/heartbeat)
  app.post('/api/gateway/command-ack', async (req, res) => {
    const deviceAuth = await authenticateOptionalGatewayDevice(req);
    if (deviceAuth.status === 'none') {
      res.status(401).json({
        errorCode: 'MISSING_DEVICE_KEY',
        message: 'X-Device-Key হেডার অনুপস্থিত।',
      });
      return;
    }
    if (deviceAuth.status === 'invalid') {
      res.status(deviceAuth.httpStatus).json({
        errorCode: deviceAuth.errorCode,
        message: deviceAuth.message,
      });
      return;
    }

    const commandId = typeof req.body?.commandId === 'string' ? req.body.commandId.trim() : '';
    const ok = Boolean(req.body?.ok ?? true);
    const resultNote =
      typeof req.body?.resultNote === 'string' && req.body.resultNote.trim()
        ? req.body.resultNote.trim().slice(0, 240)
        : null;
    const remotePaused =
      typeof req.body?.remotePaused === 'boolean' ? req.body.remotePaused : undefined;

    if (!commandId) {
      res.status(400).json({ errorCode: 'INVALID_COMMAND_ID', message: 'commandId আবশ্যক।' });
      return;
    }

    try {
      const { db } = await getBackendService();
      const result = await acknowledgeDeviceCommand(db, deviceAuth.device.deviceUid, {
        commandId,
        ok,
        resultNote,
        remotePaused,
      });

      if (!result.found) {
        res.status(404).json({ errorCode: 'COMMAND_NOT_FOUND', message: 'কমান্ডটি পাওয়া যায়নি।' });
        return;
      }

      res.json({ ok: true, idempotent: Boolean(result.alreadyCompleted) });
    } catch {
      res.status(500).json({ errorCode: 'ACK_FAILED', message: 'কমান্ড আপডেট করা যায়নি।' });
    }
  });

  // ---------------------------------------------------------------------------
  // 3. SUPER ADMIN — PHONE REMOTE CONTROL COMMANDS
  // ---------------------------------------------------------------------------

  app.post('/api/admin/gateway/:deviceUid/commands', async (req, res) => {
    const admin = await requireAdminActorOrSend(req, res, firebaseConfig, getBackendService, {
      permission: 'remotePhoneCommands',
    });
    if (!admin) return;

    const deviceUid = String(req.params.deviceUid || '').trim();
    const command = req.body?.command as RemoteCommandType;
    const rawTestNumber = typeof req.body?.testNumber === 'string' ? req.body.testNumber.trim() : '';

    if (!/^[a-zA-Z0-9_-]{1,128}$/.test(deviceUid)) {
      res.status(400).json({ ok: false, errorCode: 'INVALID_DEVICE', message: 'সঠিক ডিভাইস ID নয়।' });
      return;
    }

    if (
      command !== 'pause' &&
      command !== 'resume' &&
      command !== 'sync_now' &&
      command !== 'test_sms'
    ) {
      res.status(400).json({ ok: false, errorCode: 'INVALID_COMMAND', message: 'অবৈধ রিমোট কমান্ড।' });
      return;
    }

    let normalizedTestNumber: string | null = null;
    let maskedTestNumber: string | null = null;
    if (command === 'test_sms') {
      const check = canonicalizeBdPhone(rawTestNumber);
      if (!check.valid) {
        res.status(400).json({
          ok: false,
          errorCode: 'INVALID_PHONE',
          message: 'টেস্ট SMS-এর জন্য সঠিক বাংলাদেশী নম্বর দিন (যেমন: 01712345678)।',
        });
        return;
      }
      normalizedTestNumber = check.normalized;
      maskedTestNumber = maskPhoneNumberForLog(check.normalized);
    }

    try {
      const { db } = await getBackendService();
      const devSnap = await getDoc(doc(db, 'gatewayDevices', deviceUid));
      if (!devSnap.exists()) {
        res.status(404).json({ ok: false, errorCode: 'DEVICE_NOT_FOUND', message: 'গেটওয়ে ফোন পাওয়া যায়নি।' });
        return;
      }
      const dev = devSnap.data();
      if (!evaluateTenantBoundary(admin.tenantId, dev.tenantId).allowed) {
        await recordCrossTenantProbeAnd404(db, res, {
          actorUid: admin.uid,
          actorEmail: admin.email,
          actorTenantId: admin.tenantId,
          targetResource: `gatewayDevices/${deviceUid}`,
          targetTenantId: normalizeTenantId(dev.tenantId),
        });
        return;
      }
      if (dev.status !== 'active') {
        res.status(400).json({
          ok: false,
          errorCode: 'DEVICE_DISCONNECTED',
          message: 'সংযোগ বিচ্ছিন্ন ফোনে রিমোট কমান্ড পাঠানো যাবে না।',
        });
        return;
      }

      const adminName = await resolveAdminName(db, admin);
      const commandId = randomDocId('cmd');

      // Store raw testNumber ONLY in serverSecrets so command history/logs NEVER expose full recipient numbers
      if (command === 'test_sms' && normalizedTestNumber) {
        await setDoc(doc(db, 'serverSecrets', `gwcmd_${commandId}`), {
          commandId,
          deviceUid,
          tenantId: admin.tenantId,
          testNumber: normalizedTestNumber,
          createdAt: serverTimestamp(),
        });
      }

      await setDoc(doc(db, 'gatewayCommands', commandId), {
        commandId,
        tenantId: admin.tenantId,
        deviceUid,
        deviceId: String(dev.deviceId || ''),
        deviceName: String(dev.deviceName || ''),
        command,
        testNumberMasked: maskedTestNumber,
        status: 'pending',
        resultNote: null,
        sentAt: null,
        completedAt: null,
        createdBy: admin.uid,
        createdByName: adminName,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });

      await writeAdminAudit(db, {
        tenantId: admin.tenantId,
        category: 'gateway',
        action: `remote_command_${command}`,
        detailBn: `${String(dev.deviceName || 'গেটওয়ে ফোন')}-এ "${command}" রিমোট কমান্ড পাঠানো হয়েছে${maskedTestNumber ? ` (${maskedTestNumber})` : ''}।`,
        targetId: deviceUid,
        actorRole: admin.isOwner ? 'owner' : 'staff',
        adminUid: admin.uid,
        adminName,
        adminEmail: admin.email,
      });

      res.status(201).json({
        ok: true,
        commandId,
        command,
        status: 'pending',
        testNumberMasked: maskedTestNumber,
        message: 'রিমোট কমান্ড কিউ হয়েছে। পরবর্তী হার্টবিটে ফোনে পৌঁছে যাবে।',
      });
    } catch {
      res.status(500).json({
        ok: false,
        errorCode: 'COMMAND_CREATE_FAILED',
        message: 'রিমোট কমান্ড তৈরি করা সম্ভব হয়নি।',
      });
    }
  });

  app.post('/api/admin/gateway/:deviceUid/commands/:commandId/resend', async (req, res) => {
    const admin = await requireAdminActorOrSend(req, res, firebaseConfig, getBackendService, {
      permission: 'remotePhoneCommands',
    });
    if (!admin) return;

    const deviceUid = String(req.params.deviceUid || '').trim();
    const oldCommandId = String(req.params.commandId || '').trim();
    const rawTestNumber = typeof req.body?.testNumber === 'string' ? req.body.testNumber.trim() : '';

    if (!/^[a-zA-Z0-9_-]{1,128}$/.test(deviceUid) || !/^[a-zA-Z0-9_-]{1,128}$/.test(oldCommandId)) {
      res.status(400).json({ ok: false, errorCode: 'INVALID_ID', message: 'সঠিক ID নয়।' });
      return;
    }

    try {
      const { db } = await getBackendService();
      const oldSnap = await getDoc(doc(db, 'gatewayCommands', oldCommandId));
      if (!oldSnap.exists() || oldSnap.data().deviceUid !== deviceUid) {
        res.status(404).json({ ok: false, errorCode: 'NOT_FOUND', message: 'পূর্বের কমান্ড পাওয়া যায়নি।' });
        return;
      }

      const oldCmd = oldSnap.data();
      if (!evaluateTenantBoundary(admin.tenantId, oldCmd.tenantId).allowed) {
        await recordCrossTenantProbeAnd404(db, res, {
          actorUid: admin.uid,
          actorEmail: admin.email,
          actorTenantId: admin.tenantId,
          targetResource: `gatewayCommands/${oldCommandId}`,
          targetTenantId: normalizeTenantId(oldCmd.tenantId),
        });
        return;
      }
      const command = oldCmd.command as RemoteCommandType;
      const effStatus = getEffectiveRemoteCommandStatus({
        status: oldCmd.status as RemoteCommandStatus,
        createdAtMs: toMillisSafe(oldCmd.createdAt),
        sentAtMs: toMillisSafe(oldCmd.sentAt),
      });

      if (effStatus !== 'timed_out') {
        res.status(400).json({
          ok: false,
          errorCode: 'NOT_TIMED_OUT',
          message: 'শুধুমাত্র সাড়া না পাওয়া (১০ মিনিট অতিক্রান্ত) কমান্ড নতুন করে পাঠানো যাবে।',
        });
        return;
      }

      let normalizedTestNumber: string | null = null;
      let maskedTestNumber: string | null = null;
      if (command === 'test_sms') {
        const check = canonicalizeBdPhone(rawTestNumber);
        if (!check.valid) {
          res.status(400).json({
            ok: false,
            errorCode: 'INVALID_PHONE',
            message: 'পুনরায় টেস্ট SMS পাঠাতে সঠিক নম্বরটি পুনরায় লিখুন।',
          });
          return;
        }
        normalizedTestNumber = check.normalized;
        maskedTestNumber = maskPhoneNumberForLog(check.normalized);
      }

      // Mark old command explicitly timed_out if still in sent/pending in DB
      if (oldCmd.status !== 'timed_out') {
        await updateDoc(oldSnap.ref, {
          status: 'timed_out',
          updatedAt: serverTimestamp(),
        }).catch(() => {});
      }

      const adminName = await resolveAdminName(db, admin);
      const newCommandId = randomDocId('cmd'); // ALWAYS a brand new commandId!

      if (command === 'test_sms' && normalizedTestNumber) {
        await setDoc(doc(db, 'serverSecrets', `gwcmd_${newCommandId}`), {
          commandId: newCommandId,
          deviceUid,
          tenantId: admin.tenantId,
          testNumber: normalizedTestNumber,
          createdAt: serverTimestamp(),
        });
      }

      await setDoc(doc(db, 'gatewayCommands', newCommandId), {
        commandId: newCommandId,
        tenantId: admin.tenantId,
        deviceUid,
        deviceId: String(oldCmd.deviceId || ''),
        deviceName: String(oldCmd.deviceName || ''),
        command,
        testNumberMasked: maskedTestNumber,
        status: 'pending',
        resultNote: null,
        sentAt: null,
        completedAt: null,
        createdBy: admin.uid,
        createdByName: adminName,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });

      res.status(201).json({
        ok: true,
        commandId: newCommandId,
        command,
        status: 'pending',
        message: 'নতুন Command ID-সহ কমান্ড পুনরায় কিউ করা হয়েছে।',
      });
    } catch {
      res.status(500).json({ ok: false, errorCode: 'RESEND_FAILED', message: 'কমান্ড পুনরায় পাঠানো যায়নি।' });
    }
  });

  // ---------------------------------------------------------------------------
  // 4. SUPER ADMIN — BRANDING SETTINGS & RESET
  // ---------------------------------------------------------------------------

  app.post('/api/admin/branding', async (req, res) => {
    const admin = await requireOwner(req, res);
    if (!admin) return;

    const brandNameRaw =
      typeof req.body?.brandName === 'string' ? req.body.brandName.trim().slice(0, 60) : '';
    const accentColorRaw =
      typeof req.body?.accentColor === 'string' ? req.body.accentColor.trim() : '';
    const logoUrlRaw = typeof req.body?.logoUrl === 'string' ? req.body.logoUrl.trim() : '';
    const supportPhone =
      typeof req.body?.supportPhone === 'string' ? req.body.supportPhone.trim().slice(0, 40) : '';
    const supportEmail =
      typeof req.body?.supportEmail === 'string' ? req.body.supportEmail.trim().slice(0, 120) : '';
    const minAppVersion =
      typeof req.body?.minAppVersion === 'string' ? req.body.minAppVersion.trim().slice(0, 32) : '';
    const latestVersion =
      typeof req.body?.latestVersion === 'string' ? req.body.latestVersion.trim().slice(0, 32) : '';
    const seoTitleRaw =
      typeof req.body?.seoTitle === 'string' ? req.body.seoTitle.trim().slice(0, 120) : undefined;
    const seoDescriptionRaw =
      typeof req.body?.seoDescription === 'string'
        ? req.body.seoDescription.trim().slice(0, 300)
        : undefined;
    const ogImageUrlRaw =
      typeof req.body?.ogImageUrl === 'string' ? req.body.ogImageUrl.trim() : undefined;

    if (!brandNameRaw) {
      res.status(400).json({ ok: false, errorCode: 'INVALID_BRAND_NAME', message: 'ব্র্যান্ডের নাম লিখুন।' });
      return;
    }

    if (logoUrlRaw) {
      const logoCheck = validateBrandLogoValue(logoUrlRaw);
      if (!logoCheck.valid) {
        res.status(400).json({
          ok: false,
          errorCode: 'INVALID_LOGO',
          message: logoCheck.reasonBn || 'লোগো ফরম্যাট সঠিক নয়।',
        });
        return;
      }
    }

    if (ogImageUrlRaw && ogImageUrlRaw.length > 0) {
      const ogCheck = validateSafeExternalUrl(ogImageUrlRaw);
      if (!ogCheck.valid) {
        res.status(400).json({
          ok: false,
          errorCode: 'INVALID_OG_IMAGE',
          message: ogCheck.reasonBn || 'OG ছবি URL অবশ্যই https:// হতে হবে।',
        });
        return;
      }
    }

    const preset = resolveAccentPreset(accentColorRaw);

    try {
      const { db } = await getBackendService();
      const prev = (await getTenantSettingDoc(db, admin.tenantId, 'branding')) || {};

      // CRITICAL: An empty logo field NEVER wipes an existing uploaded logo!
      const finalLogoUrl = logoUrlRaw
        ? logoUrlRaw
        : typeof prev.logoUrl === 'string' && prev.logoUrl
          ? prev.logoUrl
          : null;

      const finalSeoTitle =
        seoTitleRaw !== undefined
          ? seoTitleRaw || null
          : typeof prev.seoTitle === 'string' && prev.seoTitle
            ? prev.seoTitle
            : null;
      const finalSeoDescription =
        seoDescriptionRaw !== undefined
          ? seoDescriptionRaw || null
          : typeof prev.seoDescription === 'string' && prev.seoDescription
            ? prev.seoDescription
            : null;
      const finalOgImageUrl =
        ogImageUrlRaw !== undefined
          ? ogImageUrlRaw || null
          : typeof prev.ogImageUrl === 'string' && prev.ogImageUrl
            ? prev.ogImageUrl
            : null;

      await setTenantSettingDoc(db, admin.tenantId, 'branding', {
        brandName: brandNameRaw,
        logoUrl: finalLogoUrl,
        logoSavedAt: logoUrlRaw ? serverTimestamp() : prev.logoSavedAt ?? null,
        accentColor: preset.primary,
        accentHover: preset.hover,
        accentSoft: preset.soft,
        supportPhone,
        supportEmail,
        minAppVersion,
        latestVersion,
        seoTitle: finalSeoTitle,
        seoDescription: finalSeoDescription,
        ogImageUrl: finalOgImageUrl,
        updatedAt: serverTimestamp(),
      });

      if (admin.tenantId) {
        await updateDoc(doc(db, 'tenants', admin.tenantId), {
          brandName: brandNameRaw,
          updatedAt: serverTimestamp(),
        }).catch(() => {});
      }

      const adminName = await resolveAdminName(db, admin);
      await writeAdminAudit(db, {
        tenantId: admin.tenantId,
        category: 'branding',
        action: 'branding_updated',
        detailBn: `ব্র্যান্ডিং ও SEO সেটিংস আপডেট হয়েছে (${brandNameRaw}, রং: ${preset.primary})।`,
        adminUid: admin.uid,
        adminName,
        adminEmail: admin.email,
      });

      res.json({
        ok: true,
        message: 'ব্র্যান্ডিং সেটিংস নিরাপদে সংরক্ষিত হয়েছে।',
        branding: {
          brandName: brandNameRaw,
          logoUrl: finalLogoUrl,
          accentColor: preset.primary,
          accentHover: preset.hover,
          accentSoft: preset.soft,
          supportPhone,
          supportEmail,
          minAppVersion,
          latestVersion,
          seoTitle: finalSeoTitle,
          seoDescription: finalSeoDescription,
          ogImageUrl: finalOgImageUrl,
        },
      });
    } catch {
      res.status(500).json({
        ok: false,
        errorCode: 'BRANDING_SAVE_FAILED',
        message: 'ব্র্যান্ডিং সেটিংস সংরক্ষণ করা সম্ভব হয়নি।',
      });
    }
  });

  app.post('/api/admin/branding/reset', async (req, res) => {
    const admin = await requireOwner(req, res);
    if (!admin) return;

    try {
      const { db } = await getBackendService();
      const prev = (await getTenantSettingDoc(db, admin.tenantId, 'branding')) || {};

      await setTenantSettingDoc(db, admin.tenantId, 'branding', {
        brandName: DEFAULT_BRAND_NAME,
        logoUrl: null,
        logoSavedAt: null,
        accentColor: DEFAULT_ACCENT_PRESET.primary,
        accentHover: DEFAULT_ACCENT_PRESET.hover,
        accentSoft: DEFAULT_ACCENT_PRESET.soft,
        supportPhone: typeof prev.supportPhone === 'string' ? prev.supportPhone : '',
        supportEmail: typeof prev.supportEmail === 'string' ? prev.supportEmail : '',
        minAppVersion: typeof prev.minAppVersion === 'string' ? prev.minAppVersion : '',
        latestVersion: typeof prev.latestVersion === 'string' ? prev.latestVersion : '',
        seoTitle: typeof prev.seoTitle === 'string' ? prev.seoTitle : null,
        seoDescription: typeof prev.seoDescription === 'string' ? prev.seoDescription : null,
        ogImageUrl: typeof prev.ogImageUrl === 'string' ? prev.ogImageUrl : null,
        updatedAt: serverTimestamp(),
      });

      if (admin.tenantId) {
        await updateDoc(doc(db, 'tenants', admin.tenantId), {
          brandName: DEFAULT_BRAND_NAME,
          updatedAt: serverTimestamp(),
        }).catch(() => {});
      }

      const adminName = await resolveAdminName(db, admin);
      await writeAdminAudit(db, {
        tenantId: admin.tenantId,
        category: 'branding',
        action: 'branding_reset',
        detailBn: 'ব্র্যান্ডিং SendX BD-এর মূল নাম, লোগো ও Deep Teal রঙে ফিরিয়ে আনা হয়েছে।',
        adminUid: admin.uid,
        adminName,
        adminEmail: admin.email,
      });

      res.json({
        ok: true,
        message: 'SendX BD-এর মূল ব্র্যান্ড, লোগো ও Deep Teal রঙে ফিরিয়ে আনা হয়েছে।',
      });
    } catch {
      res.status(500).json({
        ok: false,
        errorCode: 'BRANDING_RESET_FAILED',
        message: 'আসল ব্র্যান্ডে ফেরা সম্ভব হয়নি।',
      });
    }
  });

  // ---------------------------------------------------------------------------
  // 5. OWNER — EDITION MODE (Provider vs Single-User, guarded against downgrade)
  // ---------------------------------------------------------------------------

  app.post('/api/admin/edition', async (req, res) => {
    const admin = await requireOwner(req, res);
    if (!admin) return;

    const nextMode: EditionMode =
      req.body?.mode === 'single_user' ? 'single_user' : 'provider';

    try {
      const { db } = await getBackendService();
      const prevSnapData = await getTenantSettingDoc(db, admin.tenantId, 'edition');
      const prevMode: EditionMode =
        prevSnapData && prevSnapData.mode === 'single_user' ? 'single_user' : 'provider';

      if (admin.tenantId && prevMode !== nextMode) {
        const custSnap = await getDocs(
          query(collection(db, 'users'), where('tenantId', '==', admin.tenantId), limit(10))
        );
        const customerCount = custSnap.docs.filter((d) => d.data().role === 'customer').length;
        const migCheck = evaluateEditionMigrationEligibility({
          fromEdition: prevMode,
          toEdition: nextMode,
          existingCustomerCount: customerCount,
        });
        if (!migCheck.ok) {
          res.status(409).json({
            ok: false,
            errorCode: 'MIGRATION_BLOCKED_CUSTOMERS_EXIST',
            message: migCheck.messageBn || 'গ্রাহক থাকায় Single-User মোডে পরিবর্তন করা যাবে না।',
          });
          return;
        }
      }

      const adminName = await resolveAdminName(db, admin);

      await setTenantSettingDoc(db, admin.tenantId, 'edition', {
        mode: nextMode,
        ownerUid: admin.uid,
        updatedBy: admin.uid,
        updatedAt: serverTimestamp(),
      });

      if (admin.tenantId) {
        const tCtx = await getTenantAndLicenceContext(db, admin.tenantId);
        await updateDoc(doc(db, 'tenants', admin.tenantId), {
          edition: nextMode,
          updatedAt: serverTimestamp(),
        }).catch(() => {});
        if (tCtx.tenant?.licenceId) {
          await updateDoc(doc(db, 'licences', tCtx.tenant.licenceId), {
            edition: nextMode,
            updatedAt: serverTimestamp(),
          }).catch(() => {});
        }
      }

      await setDoc(doc(db, 'editionAudits', randomDocId('eaud')), {
        tenantId: admin.tenantId,
        previousMode: prevMode,
        newMode: nextMode,
        adminUid: admin.uid,
        adminName,
        adminEmail: admin.email,
        createdAt: serverTimestamp(),
      });

      await writeAdminAudit(db, {
        tenantId: admin.tenantId,
        category: 'edition',
        action: 'edition_switched',
        detailBn: `সিস্টেম মোড "${prevMode}" থেকে "${nextMode}"-এ পরিবর্তন করা হয়েছে।`,
        adminUid: admin.uid,
        adminName,
        adminEmail: admin.email,
      });

      res.json({
        ok: true,
        mode: nextMode,
        message:
          nextMode === 'single_user'
            ? 'Single-User মোড চালু হয়েছে। কোনো গ্রাহক ডেটা মুছে ফেলা হয়নি — যেকোনো সময় Provider মোডে ফিরে যেতে পারবেন।'
            : 'Provider (সাধারণ) মোড চালু হয়েছে। আপনার সব গ্রাহক, প্ল্যান ও রিচার্জ সুবিধা পুনরায় সক্রিয় হয়েছে।',
      });
    } catch {
      res.status(500).json({
        ok: false,
        errorCode: 'EDITION_SAVE_FAILED',
        message: 'এডিশন মোড পরিবর্তন করা সম্ভব হয়নি।',
      });
    }
  });

  // ---------------------------------------------------------------------------
  // 6. OWNER DIRECT SEND IN SINGLE-USER MODE (No wallet block, SIM hard-stop enforced)
  // ---------------------------------------------------------------------------

  app.post('/api/owner/single-user-send', async (req, res) => {
    const admin = await requireOwner(req, res);
    if (!admin) return;

    const toRaw = typeof req.body?.to === 'string' ? req.body.to.trim() : '';
    const messageRaw = typeof req.body?.message === 'string' ? req.body.message.trim() : '';
    const websiteName =
      typeof req.body?.websiteName === 'string' && req.body.websiteName.trim()
        ? req.body.websiteName.trim().slice(0, 80)
        : null;
    const priority = req.body?.priority === 'high' ? 'high' : 'normal';

    const phoneCheck = canonicalizeBdPhone(toRaw);
    if (!phoneCheck.valid) {
      res.status(400).json({
        ok: false,
        errorCode: 'INVALID_PHONE',
        message: 'সঠিক বাংলাদেশী মোবাইল নম্বর লিখুন (যেমন: 01712345678)।',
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
        message: 'SMS বার্তাটি খুব বড়।',
      });
      return;
    }

    try {
      const { db } = await getBackendService();
      const opGate = await checkTenantOperationalSendGate(
        db,
        admin.tenantId,
        priority === 'high' ? 'otp' : 'alert',
        analysis.parts
      );
      if (!opGate.allowed) {
        res.status(403).json({
          ok: false,
          errorCode: opGate.errorCode || 'TENANT_SEND_PAUSED',
          message: opGate.messageBn || 'এই মুহূর্তে SMS পাঠানো বন্ধ আছে।',
        });
        return;
      }

      const gate = await evaluateSingleUserSendOnServer(
        db,
        admin.uid,
        'super_admin',
        admin.tenantId
      );
      if (!gate.allowed) {
        res.status(403).json({
          ok: false,
          errorCode: gate.errorCode || 'SEND_BLOCKED',
          message: gate.reasonBn || 'এই মুহূর্তে SMS পাঠানো বন্ধ আছে।',
        });
        return;
      }

      const adminName = await resolveAdminName(db, admin);
      const msgId = randomDocId('msg');
      const userRef = doc(db, 'users', admin.uid);

      await runTransaction(db, async (tx) => {
        const uSnap = await tx.get(userRef);
        const curPending = uSnap.exists() ? Number(uSnap.data().totalPending || 0) : 0;
        if (uSnap.exists()) {
          tx.update(userRef, {
            totalPending: curPending + 1,
            updatedAt: serverTimestamp(),
          });
        }
        tx.set(doc(db, 'messages', msgId), {
          tenantId: admin.tenantId,
          userId: admin.uid,
          userName: adminName,
          websiteId: null,
          websiteName,
          smsType: priority === 'high' ? 'otp' : 'alert',
          source: 'panel',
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
      });

      res.status(201).json({
        ok: true,
        messageId: msgId,
        parts: analysis.parts,
        message: `বার্তাটি কিউতে "অপেক্ষমাণ" হিসেবে যোগ হয়েছে (${analysis.parts} পার্ট — Single-User মোডে ওয়ালেট ব্যালেন্স কাটা হয়নি)।`,
      });
    } catch {
      res.status(500).json({
        ok: false,
        errorCode: 'SEND_FAILED',
        message: 'SMS কিউ করতে সমস্যা হয়েছে।',
      });
    }
  });

  // Expose helper ISO utility cleanly if ever needed
  void toIsoSafe;
}
