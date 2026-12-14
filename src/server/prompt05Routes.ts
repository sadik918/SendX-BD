import crypto from 'node:crypto';
import type { Express, Request, Response } from 'express';
import {
  collection,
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
  writeBatch,
  type Firestore,
} from 'firebase/firestore';
import { DEFAULT_SIM_ALERT_SETTINGS } from '../config/appConfig';
import type { AdminAuditCategory } from '../types/models';
import type { ExtendedSmsStatus } from '../utils/gatewayRules';
import {
  computeCampaignBalancePlan,
  DEFAULT_PUBLIC_SITE_CONTENT,
  evaluateOwnerAlertConditions,
  parseDhakaDateTimeToUtcMs,
  prepareCampaignRecipients,
  summarizeCampaignProgressFromMessages,
  validateScheduleFutureMs,
  type BasicContactInfo,
  type CampaignStatusType,
  type FaqItem,
} from '../utils/prompt05Rules';
import {
  evaluateSingleUserSendOnServer,
  getEditionModeAndOwner,
  type BackendSvcContext,
} from './licenceAndBrandingRoutes';
import type { ServerFirebaseConfig } from './paymentAndApiRoutes';
import { enforceAbusePreSendCheck } from './prompt08Routes';
import { requireAdminActorOrSend } from './prompt09Routes';
import {
  checkTenantOperationalSendGate,
  getTenantSettingDoc,
  recordCrossTenantProbeAnd404,
  setTenantSettingDoc,
} from './prompt13Routes';
import { maskEmailForAudit } from '../utils/prompt09Rules';
import { evaluateTenantBoundary, normalizeTenantId } from '../utils/prompt13Rules';

function randomDocId(prefix: string): string {
  return `${prefix}_${crypto.randomBytes(10).toString('hex')}`;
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

export const DEFAULT_OWNER_ALERT_RULES = {
  offlineMinutesThreshold: 15,
  failureSpikePerHourThreshold: 20,
  licenceExpiryWarningDays: 7,
};

// =============================================================================
// Shared Helpers: Unified Admin Audit Log, Campaign Progress Sync & Owner Alerts
// =============================================================================

export async function writeAdminAudit(
  db: Firestore,
  entry: {
    category: AdminAuditCategory;
    action: string;
    detailBn: string;
    reason?: string | null;
    targetId?: string | null;
    targetLabel?: string | null;
    beforeValue?: string | null;
    afterValue?: string | null;
    actorRole?: 'owner' | 'staff';
    adminUid: string;
    adminName: string;
    adminEmail: string;
    tenantId?: string | null;
  }
): Promise<void> {
  try {
    const auditId = randomDocId('aud');
    const masked = maskEmailForAudit(entry.adminEmail);
    await setDoc(doc(db, 'adminAudits', auditId), {
      tenantId: normalizeTenantId(entry.tenantId),
      category: entry.category,
      action: entry.action.slice(0, 80),
      detailBn: entry.detailBn.slice(0, 400),
      reason: entry.reason ? entry.reason.slice(0, 300) : null,
      targetId: entry.targetId ? entry.targetId.slice(0, 128) : null,
      targetLabel: entry.targetLabel ? entry.targetLabel.slice(0, 160) : null,
      beforeValue: entry.beforeValue ? entry.beforeValue.slice(0, 240) : null,
      afterValue: entry.afterValue ? entry.afterValue.slice(0, 240) : null,
      actorRole: entry.actorRole === 'staff' ? 'staff' : 'owner',
      actorEmailMasked: masked,
      adminUid: entry.adminUid,
      adminName: entry.adminName.slice(0, 100),
      adminEmail: masked,
      createdAt: serverTimestamp(),
    });
  } catch {
    // Audit write should never crash primary operations
  }
}

export async function syncCampaignProgressById(db: Firestore, campaignId: string): Promise<void> {
  if (!campaignId) return;
  try {
    const campRef = doc(db, 'campaigns', campaignId);
    const campSnap = await getDoc(campRef);
    if (!campSnap.exists()) return;
    const campData = campSnap.data();
    const curStatus = String(campData.status) as CampaignStatusType;
    if (curStatus === 'scheduled' || curStatus === 'cancelled' || curStatus === 'failed_to_queue') {
      return;
    }

    const msgSnap = await getDocs(
      query(collection(db, 'messages'), where('campaignId', '==', campaignId), limit(600))
    );
    if (msgSnap.empty) return;

    const summary = summarizeCampaignProgressFromMessages(
      msgSnap.docs.map((d) => ({ status: d.data().status as ExtendedSmsStatus })),
      curStatus
    );

    await updateDoc(campRef, {
      pendingCount: summary.pendingCount,
      sentCount: summary.sentCount,
      deliveredCount: summary.deliveredCount,
      failedCount: summary.failedCount,
      status: summary.nextStatus,
      updatedAt: serverTimestamp(),
    });
  } catch {
    // Non-fatal
  }
}

export async function evaluateAndSyncOwnerAlerts(
  db: Firestore,
  nowMs: number = Date.now(),
  targetTenantId?: string | null
): Promise<number> {
  const scopedTid = normalizeTenantId(targetTenantId);

  // Load alert rules (scoped per tenant or platform)
  let rules = { ...DEFAULT_OWNER_ALERT_RULES };
  try {
    const ruleData = await getTenantSettingDoc(db, scopedTid, 'ownerAlertRules');
    if (ruleData) {
      const d = ruleData;
      rules = {
        offlineMinutesThreshold:
          typeof d.offlineMinutesThreshold === 'number' && d.offlineMinutesThreshold >= 1
            ? Math.floor(d.offlineMinutesThreshold)
            : DEFAULT_OWNER_ALERT_RULES.offlineMinutesThreshold,
        failureSpikePerHourThreshold:
          typeof d.failureSpikePerHourThreshold === 'number' && d.failureSpikePerHourThreshold >= 1
            ? Math.floor(d.failureSpikePerHourThreshold)
            : DEFAULT_OWNER_ALERT_RULES.failureSpikePerHourThreshold,
        licenceExpiryWarningDays:
          typeof d.licenceExpiryWarningDays === 'number' && d.licenceExpiryWarningDays >= 1
            ? Math.floor(d.licenceExpiryWarningDays)
            : DEFAULT_OWNER_ALERT_RULES.licenceExpiryWarningDays,
      };
    }
  } catch {
    // Use defaults
  }

  let simThresholds = {
    thresholdHigh: DEFAULT_SIM_ALERT_SETTINGS.thresholdHigh,
    thresholdMedium: DEFAULT_SIM_ALERT_SETTINGS.thresholdMedium,
    thresholdLow: DEFAULT_SIM_ALERT_SETTINGS.thresholdLow,
  };
  try {
    const sd = await getTenantSettingDoc(db, scopedTid, 'simAlerts');
    if (sd) {
      simThresholds = {
        thresholdHigh:
          typeof sd.thresholdHigh === 'number' ? sd.thresholdHigh : simThresholds.thresholdHigh,
        thresholdMedium:
          typeof sd.thresholdMedium === 'number' ? sd.thresholdMedium : simThresholds.thresholdMedium,
        thresholdLow:
          typeof sd.thresholdLow === 'number' ? sd.thresholdLow : simThresholds.thresholdLow,
      };
    }
  } catch {
    // Use defaults
  }

  const edition = await getEditionModeAndOwner(db, scopedTid);

  const [devSnap, usersSnap, msgSnap, purSnap, licSnap, campSnap, existingAlertSnap] =
    await Promise.all([
      scopedTid
        ? getDocs(query(collection(db, 'gatewayDevices'), where('tenantId', '==', scopedTid), limit(50)))
        : getDocs(query(collection(db, 'gatewayDevices'), limit(80))),
      scopedTid
        ? getDocs(query(collection(db, 'users'), where('tenantId', '==', scopedTid), limit(250)))
        : getDocs(query(collection(db, 'users'), limit(250))),
      scopedTid
        ? getDocs(query(collection(db, 'messages'), where('tenantId', '==', scopedTid), limit(200)))
        : getDocs(query(collection(db, 'messages'), where('status', '==', 'failed'), limit(150))),
      scopedTid
        ? getDocs(query(collection(db, 'purchases'), where('tenantId', '==', scopedTid), limit(100)))
        : getDocs(
            query(collection(db, 'purchases'), where('status', '==', 'amount_mismatch'), limit(50))
          ),
      scopedTid
        ? getDocs(query(collection(db, 'licences'), where('tenantId', '==', scopedTid), limit(20)))
        : getDocs(query(collection(db, 'licences'), where('status', '==', 'active'), limit(100))),
      scopedTid
        ? getDocs(query(collection(db, 'campaigns'), where('tenantId', '==', scopedTid), limit(100)))
        : getDocs(
            query(collection(db, 'campaigns'), where('status', '==', 'failed_to_queue'), limit(50))
          ),
      scopedTid
        ? getDocs(query(collection(db, 'ownerAlerts'), where('tenantId', '==', scopedTid), limit(100)))
        : getDocs(query(collection(db, 'ownerAlerts'), where('status', '==', 'active'), limit(100))),
    ]);

  const matchScope = (data: Record<string, unknown>) =>
    scopedTid ? normalizeTenantId(data.tenantId) === scopedTid : !normalizeTenantId(data.tenantId);

  const devices = devSnap.docs
    .filter((d) => matchScope(d.data()))
    .map((d) => {
      const data = d.data();
      const normalizedStatus: 'active' | 'disconnected' | 'blocked' =
        data.status === 'blocked' || data.blocked === true
          ? 'blocked'
          : data.status === 'disconnected'
            ? 'disconnected'
            : 'active';
      return {
        uid: d.id,
        deviceName: String(data.deviceName || 'Gateway Phone'),
        status: normalizedStatus,
        lastSeenAtMs: toMillisSafe(data.lastSeenAt),
        sims: Array.isArray(data.sims)
          ? data.sims.map((s: { bundleRemaining?: unknown }) => ({
              bundleRemaining: typeof s?.bundleRemaining === 'number' ? s.bundleRemaining : 0,
            }))
          : [],
      };
    });

  const totalCreditsSold = usersSnap.docs
    .filter((d) => matchScope(d.data()) && d.data().role === 'customer')
    .reduce((sum, d) => sum + Number(d.data().totalCreditsGiven || 0), 0);

  // Single source of truth: derive remaining SMS strictly from phone-synced gatewayDevices SIMs
  const activeDevicesWithSims = devices.filter((d) => d.status === 'active' && d.sims.length > 0);
  const manualSimStockRemaining =
    activeDevicesWithSims.length > 0
      ? activeDevicesWithSims.reduce(
          (sum, d) =>
            sum + d.sims.reduce((sSum, s) => sSum + Math.max(0, s.bundleRemaining || 0), 0),
          0
        )
      : null;

  const oneHourAgoMs = nowMs - 60 * 60 * 1000;
  const recentMessagesLastHour = msgSnap.docs
    .filter((d) => {
      const data = d.data();
      if (!matchScope(data) || data.status !== 'failed') return false;
      const refMs = toMillisSafe(data.failedAt) ?? toMillisSafe(data.createdAt);
      return refMs !== null && refMs >= oneHourAgoMs;
    })
    .map((d) => ({ status: d.data().status as ExtendedSmsStatus }));

  const mismatchPurchases = purSnap.docs
    .filter((d) => matchScope(d.data()) && d.data().status === 'amount_mismatch')
    .map((d) => {
      const data = d.data();
      return {
        id: d.id,
        reference: String(data.reference || d.id),
        userName: String(data.userName || 'গ্রাহক'),
        amountBdt: Number(data.amountBdt || 0),
        paidAmountBdt: typeof data.paidAmountBdt === 'number' ? data.paidAmountBdt : null,
      };
    });

  const licences = licSnap.docs
    .filter((d) => {
      const data = d.data();
      return data.status === 'active' && (scopedTid ? normalizeTenantId(data.tenantId) === scopedTid : true);
    })
    .map((d) => {
      const data = d.data();
      return {
        id: d.id,
        buyerName: String(data.buyerName || ''),
        boundDomain: String(data.boundDomain || ''),
        status: (data.status === 'revoked' ? 'revoked' : 'active') as 'active' | 'revoked',
        isLifetime: Boolean(data.isLifetime),
        expiresAtMs: toMillisSafe(data.expiresAt),
      };
    });

  const failedScheduledCampaigns = campSnap.docs
    .filter((d) => matchScope(d.data()) && d.data().status === 'failed_to_queue')
    .map((d) => {
      const data = d.data();
      return {
        id: d.id,
        name: String(data.name || 'ক্যাম্পেইন'),
        failureReason: typeof data.failureReason === 'string' ? data.failureReason : null,
      };
    });

  const evaluated = evaluateOwnerAlertConditions({
    nowMs,
    editionMode: edition.mode,
    offlineMinutesThreshold: rules.offlineMinutesThreshold,
    failureSpikePerHourThreshold: rules.failureSpikePerHourThreshold,
    licenceExpiryWarningDays: rules.licenceExpiryWarningDays,
    simThresholds,
    devices,
    totalCreditsSold,
    manualSimStockRemaining,
    recentMessagesLastHour,
    mismatchPurchases,
    licences,
    failedScheduledCampaigns,
  });

  const activeByConditionKey = new Map<string, { id: string; messageBn: string; severity: string }>();
  for (const d of existingAlertSnap.docs) {
    const data = d.data();
    if (!matchScope(data) || data.status !== 'active') continue;
    const key = String(data.conditionKey || '');
    if (key) {
      activeByConditionKey.set(key, {
        id: d.id,
        messageBn: String(data.messageBn || ''),
        severity: String(data.severity || 'warning'),
      });
    }
  }

  const nextConditionKeys = new Set(evaluated.map((e) => e.conditionKey));
  const batch = writeBatch(db);
  let writes = 0;

  // Resolve cleared alerts automatically (preserve Prompt 08 invalid_rate / support / campaign_approval alerts until resolved by their handlers)
  for (const [condKey, existing] of activeByConditionKey.entries()) {
    if (
      condKey.startsWith('invalid_rate_') ||
      condKey.startsWith('support_') ||
      condKey.startsWith('campaign_approval_')
    ) {
      continue;
    }
    if (!nextConditionKeys.has(condKey)) {
      batch.update(doc(db, 'ownerAlerts', existing.id), {
        status: 'resolved',
        resolvedAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      writes += 1;
    }
  }

  // Upsert 1 active alert per conditionKey
  for (const cond of evaluated) {
    const existing = activeByConditionKey.get(cond.conditionKey);
    if (existing) {
      if (existing.messageBn !== cond.messageBn || existing.severity !== cond.severity) {
        batch.update(doc(db, 'ownerAlerts', existing.id), {
          severity: cond.severity,
          titleBn: cond.titleBn,
          messageBn: cond.messageBn,
          targetTab: cond.targetTab,
          updatedAt: serverTimestamp(),
        });
        writes += 1;
      }
    } else {
      const alertId = randomDocId('oa');
      batch.set(doc(db, 'ownerAlerts', alertId), {
        tenantId: scopedTid,
        conditionKey: cond.conditionKey,
        type: cond.type,
        severity: cond.severity,
        titleBn: cond.titleBn,
        messageBn: cond.messageBn,
        targetTab: cond.targetTab,
        status: 'active',
        isRead: false,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
        resolvedAt: null,
      });
      writes += 1;
    }
  }

  if (writes > 0) {
    await batch.commit();
  }

  return evaluated.length;
}

// =============================================================================
// Campaign Queuing Helper (Used by both "Now" and Scheduled Execution)
// =============================================================================

export async function queueCampaignMessages(params: {
  db: Firestore;
  svcUid: string;
  campaignId: string;
  campaignName: string;
  userId: string;
  userName: string;
  tenantId?: string | null;
  recipients: Array<{
    phone: string;
    renderedText: string;
    encoding: 'gsm' | 'unicode';
    charCount: number;
    parts: number;
  }>;
}): Promise<void> {
  const { db, campaignId, campaignName, userId, userName, recipients } = params;
  const scopedTid = normalizeTenantId(params.tenantId);

  // Write messages in chunks <= 400 per Firestore batch
  const chunkSize = 400;
  for (let i = 0; i < recipients.length; i += chunkSize) {
    const slice = recipients.slice(i, i + chunkSize);
    const batch = writeBatch(db);
    for (const r of slice) {
      const msgId = randomDocId('msg');
      batch.set(doc(db, 'messages', msgId), {
        tenantId: scopedTid,
        userId,
        userName,
        websiteId: null,
        websiteName: null,
        campaignId,
        campaignName,
        smsType: 'campaign',
        source: 'panel',
        priority: 'normal',
        recipient: r.phone,
        text: r.renderedText,
        encoding: r.encoding,
        charCount: r.charCount,
        parts: r.parts,
        status: 'pending',
        refunded: false,
        stuckReturnCount: 0,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
    await batch.commit();
  }

  // Update user.totalPending cleanly
  const userRef = doc(db, 'users', userId);
  await runTransaction(db, async (tx) => {
    const uSnap = await tx.get(userRef);
    if (!uSnap.exists()) return;
    const curPending = Number(uSnap.data().totalPending || 0);
    tx.update(userRef, {
      totalPending: curPending + recipients.length,
      updatedAt: serverTimestamp(),
    });
  });

  await updateDoc(doc(db, 'campaigns', campaignId), {
    status: 'running',
    pendingCount: recipients.length,
    queuedAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });
}

let schedulerRunning = false;

export async function processDueScheduledCampaigns(
  getBackendService: () => Promise<BackendSvcContext>
): Promise<number> {
  if (schedulerRunning) return 0;
  schedulerRunning = true;

  try {
    const { db, uid: svcUid } = await getBackendService();
    const maintSnap = await getDoc(doc(db, 'settings', 'maintenance'));
    if (maintSnap.exists() && maintSnap.data().enabled === true) {
      return 0;
    }
    const nowMs = Date.now();
    const schedSnap = await getDocs(
      query(collection(db, 'campaigns'), where('status', '==', 'scheduled'), limit(30))
    );
    if (schedSnap.empty) return 0;

    let processed = 0;

    for (const docSnap of schedSnap.docs) {
      const data = docSnap.data();
      const scheduledAtMs = typeof data.scheduledAtMs === 'number' ? data.scheduledAtMs : null;
      if (!scheduledAtMs || scheduledAtMs > nowMs) continue;

      const campTenantId = normalizeTenantId(data.tenantId);
      const tenantMaint = await getTenantSettingDoc(db, campTenantId, 'maintenance');
      if (tenantMaint && tenantMaint.enabled === true) {
        continue;
      }

      const campRef = doc(db, 'campaigns', docSnap.id);

      // Atomically claim scheduled -> queuing
      const claimed = await runTransaction(db, async (tx) => {
        const fresh = await tx.get(campRef);
        if (!fresh.exists()) return null;
        const fd = fresh.data();
        if (fd.status !== 'scheduled') return null;
        tx.update(campRef, {
          status: 'queuing',
          updatedAt: serverTimestamp(),
        });
        return fd;
      });

      if (!claimed) continue;

      const claimedTenantId = normalizeTenantId(claimed.tenantId);
      const userId = String(claimed.userId || '');
      const userName = String(claimed.userName || 'গ্রাহক');
      const campaignName = String(claimed.name || 'ক্যাম্পেইন');
      const singleUserMode = Boolean(claimed.singleUserMode);
      const reservedParts = Number(claimed.reservedParts || 0);
      const recipients = Array.isArray(claimed.recipientsSnapshot)
        ? (claimed.recipientsSnapshot as Array<{
            phone: string;
            renderedText: string;
            encoding: 'gsm' | 'unicode';
            charCount: number;
            parts: number;
          }>)
        : [];

      try {
        if (singleUserMode) {
          const gate = await evaluateSingleUserSendOnServer(
            db,
            userId,
            'super_admin',
            claimedTenantId
          );
          if (!gate.allowed) {
            throw new Error(gate.reasonBn || 'SIM বান্ডেল শেষ থাকায় শিডিউল ক্যাম্পেইন কিউ করা যায়নি।');
          }
        }

        if (recipients.length === 0) {
          throw new Error('প্রাপকের তালিকা খালি।');
        }

        const estParts = recipients.reduce((s, r) => s + Math.max(1, r.parts || 1), 0);
        const opGate = await checkTenantOperationalSendGate(
          db,
          claimedTenantId,
          'campaign',
          estParts
        );
        if (!opGate.allowed) {
          throw new Error(opGate.messageBn || 'লাইসেন্স বা সীমার কারণে শিডিউল ক্যাম্পেইন স্থগিত আছে।');
        }

        const uSnapCheck = await getDoc(doc(db, 'users', userId));
        const uDataCheck = uSnapCheck.exists() ? uSnapCheck.data() : {};
        const abuseCheck = await enforceAbusePreSendCheck({
          db,
          tenantId: claimedTenantId,
          userId,
          isSingleUserOwner: singleUserMode,
          smsType: 'campaign',
          priority: 'normal',
          recipients,
          getPhone: (r) => r.phone,
          computeTotalPartsForKept: (kept) => kept.reduce((s, r) => s + Math.max(1, r.parts || 1), 0),
          sampleBodyText: String(claimed.messageBody || ''),
          isCampaignOrBulk: true,
          accountCreatedAtMs: toMillisSafe(uDataCheck.createdAt),
          totalSentCount: Number(uDataCheck.totalSent || 0),
        });

        if (!abuseCheck.ok) {
          throw new Error(abuseCheck.messageBn);
        }

        const finalRecipients = abuseCheck.keptRecipients;
        if (finalRecipients.length === 0) {
          throw new Error('গ্লোবাল Opt-Out তালিকার কারণে বৈধ কোনো প্রাপক অবশিষ্ট নেই।');
        }
        const finalTotalParts = finalRecipients.reduce((s, r) => s + Math.max(1, r.parts || 1), 0);
        const surplusParts = !singleUserMode ? Math.max(0, reservedParts - finalTotalParts) : 0;

        if (surplusParts > 0 || abuseCheck.globalOptOutExcludedCount > 0) {
          await runTransaction(db, async (tx) => {
            const uRef = doc(db, 'users', userId);
            const uSnap = await tx.get(uRef);
            tx.update(campRef, {
              totalRecipients: finalRecipients.length,
              globalOptOutExcludedCount:
                Number(claimed.globalOptOutExcludedCount || 0) + abuseCheck.globalOptOutExcludedCount,
              totalParts: finalTotalParts,
              reservedParts: singleUserMode ? 0 : finalTotalParts,
              recipientsSnapshot: finalRecipients,
              updatedAt: serverTimestamp(),
            });
            if (surplusParts > 0 && uSnap.exists()) {
              const curBal = Number(uSnap.data().smsBalance || 0);
              const nextBal = curBal + surplusParts;
              tx.update(uRef, {
                smsBalance: nextBal,
                updatedAt: serverTimestamp(),
              });
              tx.set(doc(db, 'wallets', userId, 'ledger', randomDocId('ref')), {
                tenantId: claimedTenantId,
                userId,
                type: 'credit',
                amount: surplusParts,
                balanceAfter: nextBal,
                reason: `গ্লোবাল Opt-Out বাদ ফেরত: ${campaignName}`,
                createdBy: svcUid,
                createdAt: serverTimestamp(),
              });
            }
          });
        }

        if (abuseCheck.heldForApproval) {
          await updateDoc(campRef, {
            status: 'pending_approval',
            approvalReasonBn: abuseCheck.approvalReasonBn,
            matchedBlockedWord: abuseCheck.matchedBlockedWord,
            updatedAt: serverTimestamp(),
          });
          processed += 1;
          continue;
        }

        await queueCampaignMessages({
          db,
          svcUid,
          campaignId: docSnap.id,
          campaignName,
          userId,
          userName,
          tenantId: claimedTenantId,
          recipients: finalRecipients,
        });
        processed += 1;
      } catch (err) {
        const reason =
          err instanceof Error ? err.message : 'শিডিউল করা ক্যাম্পেইন কিউ করা সম্ভব হয়নি।';

        // Refund reserved wallet parts if Provider mode
        await runTransaction(db, async (tx) => {
          const fresh = await tx.get(campRef);
          if (!fresh.exists()) return;
          const userRef = doc(db, 'users', userId);
          const uSnap = await tx.get(userRef);

          tx.update(campRef, {
            status: 'failed_to_queue',
            failureReason: reason.slice(0, 240),
            reservedParts: 0,
            updatedAt: serverTimestamp(),
          });

          if (!singleUserMode && reservedParts > 0 && uSnap.exists()) {
            const curBal = Number(uSnap.data().smsBalance || 0);
            const nextBal = curBal + reservedParts;
            tx.update(userRef, {
              smsBalance: nextBal,
              updatedAt: serverTimestamp(),
            });
            tx.set(doc(db, 'wallets', userId, 'ledger', randomDocId('ref')), {
              tenantId: claimedTenantId,
              userId,
              type: 'credit',
              amount: reservedParts,
              balanceAfter: nextBal,
              reason: `শিডিউল ক্যাম্পেইন ব্যর্থ ফেরত: ${campaignName}`,
              createdBy: svcUid,
              createdAt: serverTimestamp(),
            });
          }
        }).catch(() => {});

        await evaluateAndSyncOwnerAlerts(db, Date.now(), claimedTenantId).catch(() => {});
      }
    }

    return processed;
  } catch {
    return 0;
  } finally {
    schedulerRunning = false;
  }
}

// =============================================================================
// Route Registration
// =============================================================================

export function registerPrompt05Routes(params: {
  app: Express;
  firebaseConfig: ServerFirebaseConfig;
  getBackendService: () => Promise<BackendSvcContext>;
  verifyCustomerBearerToken: (idToken: string) => Promise<{ uid: string; email: string } | null>;
  verifySuperAdminBearerToken: (idToken: string) => Promise<{ uid: string; email: string } | null>;
}): void {
  const { app, firebaseConfig, getBackendService, verifyCustomerBearerToken, verifySuperAdminBearerToken } = params;

  const extractBearer = (req: Request): string => {
    const authHeader = req.header('Authorization') ?? '';
    return authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  };

  async function resolveUserName(db: Firestore, uid: string, fallback: string): Promise<string> {
    try {
      const snap = await getDoc(doc(db, 'users', uid));
      if (snap.exists() && typeof snap.data().name === 'string' && snap.data().name.trim()) {
        return snap.data().name.trim();
      }
    } catch {
      // Fallback
    }
    return fallback;
  }

  async function loadAccountContacts(db: Firestore, uid: string): Promise<BasicContactInfo[]> {
    const snap = await getDocs(
      query(collection(db, 'contacts'), where('userId', '==', uid), limit(1000))
    );
    return snap.docs.map((d) => {
      const data = d.data();
      return {
        id: d.id,
        name: String(data.name || ''),
        phone: String(data.phone || ''),
        groupIds: Array.isArray(data.groupIds) ? data.groupIds.map(String) : [],
        optedOut: Boolean(data.optedOut),
      };
    });
  }

  async function authenticateCampaignUser(
    req: Request,
    res: Response
  ): Promise<{ uid: string; email: string; role: 'customer' | 'super_admin' } | null> {
    const token = extractBearer(req);
    if (!token) {
      res.status(401).json({ ok: false, errorCode: 'UNAUTHORIZED', message: 'আগে লগইন করুন।' });
      return null;
    }

    const admin = await verifySuperAdminBearerToken(token);
    if (admin) {
      return { ...admin, role: 'super_admin' };
    }

    const cust = await verifyCustomerBearerToken(token);
    if (!cust) {
      res.status(401).json({ ok: false, errorCode: 'UNAUTHORIZED', message: 'লগইন সেশন সঠিক নয়।' });
      return null;
    }
    return { ...cust, role: 'customer' };
  }

  // ---------------------------------------------------------------------------
  // 1. CAMPAIGNS — CREATE (NOW OR SCHEDULED IN ASIA/DHAKA)
  // ---------------------------------------------------------------------------
  app.post('/api/campaigns', async (req, res) => {
    const actor = await authenticateCampaignUser(req, res);
    if (!actor) return;

    const name = typeof req.body?.name === 'string' ? req.body.name.trim().slice(0, 100) : '';
    const messageBody = typeof req.body?.messageBody === 'string' ? req.body.messageBody : '';
    const templateId =
      typeof req.body?.templateId === 'string' && req.body.templateId.trim()
        ? req.body.templateId.trim().slice(0, 128)
        : null;
    const selectedGroupIds: string[] = Array.isArray(req.body?.selectedGroupIds)
      ? req.body.selectedGroupIds.map(String).slice(0, 50)
      : [];
    const selectedContactIds: string[] = Array.isArray(req.body?.selectedContactIds)
      ? req.body.selectedContactIds.map(String).slice(0, 500)
      : [];
    const pastedNumbersText =
      typeof req.body?.pastedNumbersText === 'string' ? req.body.pastedNumbersText.slice(0, 20000) : '';
    const mode = req.body?.mode === 'scheduled' ? 'scheduled' : 'now';
    const scheduleDate = typeof req.body?.scheduleDate === 'string' ? req.body.scheduleDate : '';
    const scheduleTime = typeof req.body?.scheduleTime === 'string' ? req.body.scheduleTime : '';

    if (!name) {
      res.status(400).json({ ok: false, errorCode: 'INVALID_NAME', message: 'ক্যাম্পেইনের নাম লিখুন।' });
      return;
    }

    let scheduledAtMs: number | null = null;
    if (mode === 'scheduled') {
      scheduledAtMs = parseDhakaDateTimeToUtcMs(scheduleDate, scheduleTime);
      const schedCheck = validateScheduleFutureMs(scheduledAtMs);
      if (!schedCheck.valid) {
        res.status(400).json({
          ok: false,
          errorCode: 'INVALID_SCHEDULE',
          message: schedCheck.reasonBn || 'সঠিক শিডিউল সময় নির্বাচন করুন।',
        });
        return;
      }
    }

    try {
      const { db, uid: svcUid } = await getBackendService();
      const preUserSnap = await getDoc(doc(db, 'users', actor.uid));
      const preUserData = preUserSnap.exists() ? preUserSnap.data() : {};
      const userTenantId = normalizeTenantId(preUserData.tenantId);

      const edition = await getEditionModeAndOwner(db, userTenantId);

      if (edition.mode === 'single_user' && actor.role !== 'super_admin') {
        res.status(403).json({
          ok: false,
          errorCode: 'SINGLE_USER_BLOCKED',
          message: 'Single-User মোডে সাধারণ গ্রাহকের ক্যাম্পেইন পাঠানো বন্ধ আছে।',
        });
        return;
      }

      const singleUserOwnerMode = edition.mode === 'single_user' && actor.role === 'super_admin';

      if (singleUserOwnerMode && mode === 'now') {
        const gate = await evaluateSingleUserSendOnServer(
          db,
          actor.uid,
          'super_admin',
          userTenantId
        );
        if (!gate.allowed) {
          res.status(403).json({
            ok: false,
            errorCode: gate.errorCode || 'SEND_BLOCKED',
            message: gate.reasonBn || 'এই মুহূর্তে SMS পাঠানো বন্ধ আছে।',
          });
          return;
        }
      }

      const allContacts = await loadAccountContacts(db, actor.uid);
      const groupSet = new Set(selectedGroupIds);
      const contactSet = new Set(selectedContactIds);

      const selectedContacts = allContacts.filter(
        (c) => contactSet.has(c.id) || c.groupIds.some((gid) => groupSet.has(gid))
      );

      const prep = prepareCampaignRecipients({
        selectedContacts,
        pastedNumbersText,
        allAccountContacts: allContacts,
        messageBody,
      });

      if (!prep.valid) {
        res.status(400).json({
          ok: false,
          errorCode: 'INVALID_CAMPAIGN',
          message: prep.errorBn || 'ক্যাম্পেইনের তথ্য সঠিক নয়।',
        });
        return;
      }

      const opGate = await checkTenantOperationalSendGate(
        db,
        userTenantId,
        'campaign',
        prep.perRecipient.reduce((s, r) => s + Math.max(1, r.parts || 1), 0)
      );
      if (!opGate.allowed) {
        res.status(403).json({
          ok: false,
          errorCode: opGate.errorCode || 'TENANT_SEND_PAUSED',
          message: opGate.messageBn || 'এই মুহূর্তে ক্যাম্পেইন পাঠানো বন্ধ আছে।',
        });
        return;
      }

      const abuseCheck = await enforceAbusePreSendCheck({
        db,
        tenantId: userTenantId,
        userId: actor.uid,
        isSingleUserOwner: singleUserOwnerMode,
        smsType: 'campaign',
        priority: 'normal',
        recipients: prep.perRecipient,
        getPhone: (r) => r.phone,
        computeTotalPartsForKept: (kept) => kept.reduce((s, r) => s + Math.max(1, r.parts || 1), 0),
        sampleBodyText: messageBody.trim(),
        isCampaignOrBulk: true,
        accountCreatedAtMs: toMillisSafe(preUserData.createdAt),
        totalSentCount: Number(preUserData.totalSent || 0),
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
      const finalTotalParts = finalRecipients.reduce((s, r) => s + Math.max(1, r.parts || 1), 0);
      const finalStatus: CampaignStatusType = abuseCheck.heldForApproval
        ? 'pending_approval'
        : mode === 'scheduled'
          ? 'scheduled'
          : 'queuing';

      const campaignId = randomDocId('cmp');
      const campRef = doc(db, 'campaigns', campaignId);
      const userRef = doc(db, 'users', actor.uid);
      const ledgerRef = doc(db, 'wallets', actor.uid, 'ledger', randomDocId('cmp'));

      const txOutcome = await runTransaction(db, async (tx) => {
        const uSnap = await tx.get(userRef);
        if (!uSnap.exists()) {
          return { ok: false as const, status: 404, message: 'ব্যবহারকারীর অ্যাকাউন্ট পাওয়া যায়নি।' };
        }
        const uData = uSnap.data();
        if (!uData.isActive) {
          return { ok: false as const, status: 403, message: 'আপনার অ্যাকাউন্ট নিষ্ক্রিয় রয়েছে।' };
        }

        const currentBalance = Number(uData.smsBalance || 0);
        const plan = computeCampaignBalancePlan({
          currentBalance,
          previousReservedParts: 0,
          nextTotalParts: finalTotalParts,
          singleUserMode: singleUserOwnerMode,
        });

        if (!plan.allowed) {
          return {
            ok: false as const,
            status: 402,
            message: plan.reasonBn || 'পর্যাপ্ত SMS ব্যালেন্স নেই।',
          };
        }

        const userName = String(uData.name || actor.email);

        if (!singleUserOwnerMode && plan.balanceDelta > 0) {
          tx.update(userRef, {
            smsBalance: plan.balanceAfter,
            updatedAt: serverTimestamp(),
          });
          tx.set(ledgerRef, {
            tenantId: userTenantId,
            userId: actor.uid,
            type: 'debit',
            amount: plan.balanceDelta,
            balanceAfter: plan.balanceAfter,
            reason:
              abuseCheck.heldForApproval
                ? `অনুমোদন অপেক্ষমাণ ক্যাম্পেইন রিজার্ভ: ${name} (${finalRecipients.length} প্রাপক)`
                : mode === 'scheduled'
                  ? `শিডিউল ক্যাম্পেইন রিজার্ভ: ${name} (${finalRecipients.length} প্রাপক)`
                  : `ক্যাম্পেইন: ${name} (${finalRecipients.length} প্রাপক)`,
            createdBy: svcUid,
            createdAt: serverTimestamp(),
          });
        }

        tx.set(campRef, {
          tenantId: userTenantId,
          userId: actor.uid,
          userName,
          name,
          templateId,
          messageBody: messageBody.trim(),
          selectedGroupIds,
          selectedContactIds,
          pastedNumbersText,
          mode,
          status: finalStatus,
          singleUserMode: singleUserOwnerMode,
          totalRecipients: finalRecipients.length,
          optedOutExcludedCount: prep.optedOutExcludedCount,
          globalOptOutExcludedCount: abuseCheck.globalOptOutExcludedCount,
          duplicatesRemoved: prep.duplicatesRemoved,
          totalParts: finalTotalParts,
          reservedParts: singleUserOwnerMode ? 0 : finalTotalParts,
          pendingCount: !abuseCheck.heldForApproval && mode === 'now' ? finalRecipients.length : 0,
          sentCount: 0,
          deliveredCount: 0,
          failedCount: 0,
          scheduledAtMs,
          queuedAt: null,
          cancelledAt: null,
          failureReason: null,
          matchedBlockedWord: abuseCheck.matchedBlockedWord,
          approvalReasonBn: abuseCheck.approvalReasonBn,
          rejectionReasonBn: null,
          proposedReducedCount: null,
          approvedBy: null,
          recipientsSnapshot: finalRecipients.map((r) => ({
            phone: r.phone,
            name: r.name,
            renderedText: r.renderedText,
            encoding: r.encoding,
            charCount: r.charCount,
            parts: r.parts,
          })),
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });

        return { ok: true as const, userName };
      });

      if (!txOutcome.ok) {
        res.status(txOutcome.status).json({
          ok: false,
          errorCode: 'CAMPAIGN_REJECTED',
          message: txOutcome.message,
        });
        return;
      }

      if (abuseCheck.heldForApproval) {
        await setDoc(doc(db, 'ownerAlerts', randomDocId('oa')), {
          tenantId: userTenantId,
          conditionKey: `campaign_approval_${campaignId}`,
          type: 'campaign_approval_pending',
          severity: 'warning',
          titleBn: 'নতুন ক্যাম্পেইন অনুমোদনের অপেক্ষায়',
          messageBn: `${txOutcome.userName}-এর "${name}" (${finalRecipients.length} প্রাপক) অনুমোদনের অপেক্ষায় আছে।`,
          targetTab: 'abuse',
          status: 'active',
          isRead: false,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
          resolvedAt: null,
        }).catch(() => {});

        res.status(202).json({
          ok: true,
          campaignId,
          heldForApproval: true,
          status: 'pending_approval',
          totalRecipients: finalRecipients.length,
          totalParts: finalTotalParts,
          optedOutExcludedCount: prep.optedOutExcludedCount,
          globalOptOutExcludedCount: abuseCheck.globalOptOutExcludedCount,
          message:
            abuseCheck.approvalReasonBn ||
            'ক্যাম্পেইনটি অ্যাডমিন অনুমোদনের জন্য অপেক্ষমাণ রাখা হয়েছে (ব্যালেন্স রিজার্ভ আছে)।',
        });
        return;
      }

      if (mode === 'now') {
        await queueCampaignMessages({
          db,
          svcUid,
          campaignId,
          campaignName: name,
          userId: actor.uid,
          userName: txOutcome.userName,
          tenantId: userTenantId,
          recipients: finalRecipients,
        });
      }

      res.status(201).json({
        ok: true,
        campaignId,
        status: mode === 'scheduled' ? 'scheduled' : 'running',
        totalRecipients: finalRecipients.length,
        totalParts: finalTotalParts,
        optedOutExcludedCount: prep.optedOutExcludedCount,
        globalOptOutExcludedCount: abuseCheck.globalOptOutExcludedCount,
        message:
          mode === 'scheduled'
            ? 'ক্যাম্পেইনটি নির্ধারিত বাংলাদেশ সময়ের জন্য শিডিউল করা হয়েছে।'
            : `ক্যাম্পেইনটি শুরু হয়েছে এবং ${finalRecipients.length}টি SMS কিউতে "অপেক্ষমাণ" অবস্থায় যোগ হয়েছে।`,
      });
    } catch {
      res.status(500).json({
        ok: false,
        errorCode: 'CAMPAIGN_CREATE_FAILED',
        message: 'ক্যাম্পেইন তৈরি করা সম্ভব হয়নি।',
      });
    }
  });

  // ---------------------------------------------------------------------------
  // 2. CAMPAIGNS — EDIT SCHEDULED CAMPAIGN
  // ---------------------------------------------------------------------------
  app.put('/api/campaigns/:id', async (req, res) => {
    const actor = await authenticateCampaignUser(req, res);
    if (!actor) return;

    const campaignId = String(req.params.id || '').trim();
    if (!/^[a-zA-Z0-9_-]{1,128}$/.test(campaignId)) {
      res.status(400).json({ ok: false, errorCode: 'INVALID_ID', message: 'সঠিক ক্যাম্পেইন ID নয়।' });
      return;
    }

    const name = typeof req.body?.name === 'string' ? req.body.name.trim().slice(0, 100) : '';
    const messageBody = typeof req.body?.messageBody === 'string' ? req.body.messageBody : '';
    const templateId =
      typeof req.body?.templateId === 'string' && req.body.templateId.trim()
        ? req.body.templateId.trim().slice(0, 128)
        : null;
    const selectedGroupIds: string[] = Array.isArray(req.body?.selectedGroupIds)
      ? req.body.selectedGroupIds.map(String).slice(0, 50)
      : [];
    const selectedContactIds: string[] = Array.isArray(req.body?.selectedContactIds)
      ? req.body.selectedContactIds.map(String).slice(0, 500)
      : [];
    const pastedNumbersText =
      typeof req.body?.pastedNumbersText === 'string' ? req.body.pastedNumbersText.slice(0, 20000) : '';
    const scheduleDate = typeof req.body?.scheduleDate === 'string' ? req.body.scheduleDate : '';
    const scheduleTime = typeof req.body?.scheduleTime === 'string' ? req.body.scheduleTime : '';

    if (!name) {
      res.status(400).json({ ok: false, errorCode: 'INVALID_NAME', message: 'ক্যাম্পেইনের নাম লিখুন।' });
      return;
    }

    const scheduledAtMs = parseDhakaDateTimeToUtcMs(scheduleDate, scheduleTime);
    const schedCheck = validateScheduleFutureMs(scheduledAtMs);
    if (!schedCheck.valid) {
      res.status(400).json({
        ok: false,
        errorCode: 'INVALID_SCHEDULE',
        message: schedCheck.reasonBn || 'সঠিক শিডিউল সময় নির্বাচন করুন।',
      });
      return;
    }

    try {
      const { db, uid: svcUid } = await getBackendService();
      const preUserSnap = await getDoc(doc(db, 'users', actor.uid));
      const preUserData = preUserSnap.exists() ? preUserSnap.data() : {};
      const userTenantId = normalizeTenantId(preUserData.tenantId);

      const edition = await getEditionModeAndOwner(db, userTenantId);
      const singleUserOwnerMode = edition.mode === 'single_user' && actor.role === 'super_admin';

      const allContacts = await loadAccountContacts(db, actor.uid);
      const groupSet = new Set(selectedGroupIds);
      const contactSet = new Set(selectedContactIds);
      const selectedContacts = allContacts.filter(
        (c) => contactSet.has(c.id) || c.groupIds.some((gid) => groupSet.has(gid))
      );

      const prep = prepareCampaignRecipients({
        selectedContacts,
        pastedNumbersText,
        allAccountContacts: allContacts,
        messageBody,
      });

      if (!prep.valid) {
        res.status(400).json({
          ok: false,
          errorCode: 'INVALID_CAMPAIGN',
          message: prep.errorBn || 'ক্যাম্পেইনের তথ্য সঠিক নয়।',
        });
        return;
      }

      const opGate = await checkTenantOperationalSendGate(
        db,
        userTenantId,
        'campaign',
        prep.perRecipient.reduce((s, r) => s + Math.max(1, r.parts || 1), 0)
      );
      if (!opGate.allowed) {
        res.status(403).json({
          ok: false,
          errorCode: opGate.errorCode || 'TENANT_SEND_PAUSED',
          message: opGate.messageBn || 'এই মুহূর্তে ক্যাম্পেইন সংশোধন বা পাঠানো বন্ধ আছে।',
        });
        return;
      }

      const abuseCheck = await enforceAbusePreSendCheck({
        db,
        tenantId: userTenantId,
        userId: actor.uid,
        isSingleUserOwner: singleUserOwnerMode,
        smsType: 'campaign',
        priority: 'normal',
        recipients: prep.perRecipient,
        getPhone: (r) => r.phone,
        computeTotalPartsForKept: (kept) => kept.reduce((s, r) => s + Math.max(1, r.parts || 1), 0),
        sampleBodyText: messageBody.trim(),
        isCampaignOrBulk: true,
        accountCreatedAtMs: toMillisSafe(preUserData.createdAt),
        totalSentCount: Number(preUserData.totalSent || 0),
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
      const finalTotalParts = finalRecipients.reduce((s, r) => s + Math.max(1, r.parts || 1), 0);

      const campRef = doc(db, 'campaigns', campaignId);
      const userRef = doc(db, 'users', actor.uid);
      const ledgerRef = doc(db, 'wallets', actor.uid, 'ledger', randomDocId('ced'));

      const txRes = await runTransaction(db, async (tx) => {
        const [campSnap, uSnap] = await Promise.all([tx.get(campRef), tx.get(userRef)]);
        if (!campSnap.exists()) {
          return { ok: false as const, status: 404, message: 'ক্যাম্পেইন পাওয়া যায়নি।' };
        }
        const camp = campSnap.data();
        if (camp.userId !== actor.uid) {
          return { ok: false as const, status: 403, message: 'অনুমোদিত নয়।' };
        }
        if (camp.status !== 'scheduled') {
          return {
            ok: false as const,
            status: 400,
            message: 'শুধুমাত্র নির্ধারিত (শিডিউলড) ক্যাম্পেইন সম্পাদনা করা যাবে।',
          };
        }

        const singleUserMode = Boolean(camp.singleUserMode);
        const prevReserved = Number(camp.reservedParts || 0);
        const currentBalance = uSnap.exists() ? Number(uSnap.data().smsBalance || 0) : 0;

        const plan = computeCampaignBalancePlan({
          currentBalance,
          previousReservedParts: prevReserved,
          nextTotalParts: finalTotalParts,
          singleUserMode,
        });

        if (!plan.allowed) {
          return { ok: false as const, status: 402, message: plan.reasonBn || 'পর্যাপ্ত ব্যালেন্স নেই।' };
        }

        if (!singleUserMode && plan.balanceDelta !== 0 && uSnap.exists()) {
          tx.update(userRef, {
            smsBalance: plan.balanceAfter,
            updatedAt: serverTimestamp(),
          });
          tx.set(ledgerRef, {
            tenantId: userTenantId,
            userId: actor.uid,
            type: plan.balanceDelta > 0 ? 'debit' : 'credit',
            amount: Math.abs(plan.balanceDelta),
            balanceAfter: plan.balanceAfter,
            reason: `শিডিউল ক্যাম্পেইন সংশোধন: ${name}`,
            createdBy: svcUid,
            createdAt: serverTimestamp(),
          });
        }

        tx.update(campRef, {
          name,
          templateId,
          messageBody: messageBody.trim(),
          selectedGroupIds,
          selectedContactIds,
          pastedNumbersText,
          status: abuseCheck.heldForApproval ? 'pending_approval' : 'scheduled',
          totalRecipients: finalRecipients.length,
          optedOutExcludedCount: prep.optedOutExcludedCount,
          globalOptOutExcludedCount: abuseCheck.globalOptOutExcludedCount,
          duplicatesRemoved: prep.duplicatesRemoved,
          totalParts: finalTotalParts,
          reservedParts: singleUserMode ? 0 : finalTotalParts,
          scheduledAtMs,
          matchedBlockedWord: abuseCheck.matchedBlockedWord,
          approvalReasonBn: abuseCheck.approvalReasonBn,
          recipientsSnapshot: finalRecipients.map((r) => ({
            phone: r.phone,
            name: r.name,
            renderedText: r.renderedText,
            encoding: r.encoding,
            charCount: r.charCount,
            parts: r.parts,
          })),
          updatedAt: serverTimestamp(),
        });

        return { ok: true as const, held: abuseCheck.heldForApproval };
      });

      if (!txRes.ok) {
        res.status(txRes.status).json({ ok: false, errorCode: 'EDIT_FAILED', message: txRes.message });
        return;
      }

      res.json({
        ok: true,
        heldForApproval: txRes.held,
        message: txRes.held
          ? 'ক্যাম্পেইন আপডেট হয়েছে এবং নীতিমালা পর্যালোচনার জন্য অ্যাডমিন অনুমোদনের অপেক্ষায় রাখা হয়েছে।'
          : 'শিডিউল করা ক্যাম্পেইন আপডেট হয়েছে।',
      });
    } catch {
      res.status(500).json({
        ok: false,
        errorCode: 'EDIT_ERROR',
        message: 'ক্যাম্পেইন আপডেট করা সম্ভব হয়নি।',
      });
    }
  });

  // ---------------------------------------------------------------------------
  // 3. CAMPAIGNS — CANCEL SCHEDULED CAMPAIGN (+ FULL REFUND)
  // ---------------------------------------------------------------------------
  app.post('/api/campaigns/:id/cancel', async (req, res) => {
    const actor = await authenticateCampaignUser(req, res);
    if (!actor) return;

    const campaignId = String(req.params.id || '').trim();
    if (!/^[a-zA-Z0-9_-]{1,128}$/.test(campaignId)) {
      res.status(400).json({ ok: false, errorCode: 'INVALID_ID', message: 'সঠিক ক্যাম্পেইন ID নয়।' });
      return;
    }

    try {
      const { db, uid: svcUid } = await getBackendService();
      const campRef = doc(db, 'campaigns', campaignId);

      const txRes = await runTransaction(db, async (tx) => {
        const campSnap = await tx.get(campRef);
        if (!campSnap.exists()) {
          return { ok: false as const, status: 404, message: 'ক্যাম্পেইন পাওয়া যায়নি।' };
        }
        const camp = campSnap.data();
        if (camp.userId !== actor.uid && actor.role !== 'super_admin') {
          return { ok: false as const, status: 403, message: 'অনুমোদিত নয়।' };
        }
        if (camp.status !== 'scheduled') {
          return {
            ok: false as const,
            status: 400,
            message: 'শুধুমাত্র অপেক্ষমাণ শিডিউল ক্যাম্পেইন বাতিল করা যাবে।',
          };
        }

        const ownerId = String(camp.userId);
        const campTenantId = normalizeTenantId(camp.tenantId);
        const singleUserMode = Boolean(camp.singleUserMode);
        const reservedParts = Number(camp.reservedParts || 0);
        const userRef = doc(db, 'users', ownerId);
        const uSnap = await tx.get(userRef);

        tx.update(campRef, {
          status: 'cancelled',
          reservedParts: 0,
          cancelledAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });

        if (!singleUserMode && reservedParts > 0 && uSnap.exists()) {
          const curBal = Number(uSnap.data().smsBalance || 0);
          const nextBal = curBal + reservedParts;
          tx.update(userRef, {
            smsBalance: nextBal,
            updatedAt: serverTimestamp(),
          });
          tx.set(doc(db, 'wallets', ownerId, 'ledger', randomDocId('can')), {
            tenantId: campTenantId,
            userId: ownerId,
            type: 'credit',
            amount: reservedParts,
            balanceAfter: nextBal,
            reason: `শিডিউল ক্যাম্পেইন বাতিল ফেরত: ${String(camp.name || '')}`,
            createdBy: svcUid,
            createdAt: serverTimestamp(),
          });
        }

        return { ok: true as const, refunded: singleUserMode ? 0 : reservedParts };
      });

      if (!txRes.ok) {
        res.status(txRes.status).json({ ok: false, errorCode: 'CANCEL_FAILED', message: txRes.message });
        return;
      }

      res.json({
        ok: true,
        message:
          txRes.refunded > 0
            ? `ক্যাম্পেইন বাতিল হয়েছে এবং ${txRes.refunded} SMS ওয়ালেটে ফেরত দেওয়া হয়েছে।`
            : 'শিডিউল করা ক্যাম্পেইন বাতিল হয়েছে।',
      });
    } catch {
      res.status(500).json({
        ok: false,
        errorCode: 'CANCEL_ERROR',
        message: 'ক্যাম্পেইন বাতিল করা সম্ভব হয়নি।',
      });
    }
  });

  // ---------------------------------------------------------------------------
  // 4. OWNER PROACTIVE ALERTS & RULES
  // ---------------------------------------------------------------------------
  app.post('/api/admin/alerts/evaluate', async (req, res) => {
    const actor = await requireAdminActorOrSend(req, res, firebaseConfig, getBackendService, {
      anyOfPermissions: ['viewDashboard', 'viewGatewayPhones', 'campaignApproval'],
    });
    if (!actor) return;

    try {
      const { db } = await getBackendService();
      const activeCount = await evaluateAndSyncOwnerAlerts(db, Date.now(), actor.tenantId);
      res.json({ ok: true, activeCount });
    } catch {
      res.status(500).json({
        ok: false,
        errorCode: 'ALERT_EVAL_FAILED',
        message: 'সিস্টেম অ্যালার্ট যাচাই করা যায়নি।',
      });
    }
  });

  app.post('/api/admin/alerts/:id/read', async (req, res) => {
    const actor = await requireAdminActorOrSend(req, res, firebaseConfig, getBackendService, {
      anyOfPermissions: ['viewDashboard', 'viewGatewayPhones', 'campaignApproval'],
    });
    if (!actor) return;

    const alertId = String(req.params.id || '').trim();
    if (!/^[a-zA-Z0-9_-]{1,128}$/.test(alertId)) {
      res.status(400).json({ ok: false, errorCode: 'INVALID_ID', message: 'সঠিক অ্যালার্ট ID নয়।' });
      return;
    }

    try {
      const { db } = await getBackendService();
      const alertRef = doc(db, 'ownerAlerts', alertId);
      const alertSnap = await getDoc(alertRef);
      if (!alertSnap.exists()) {
        res.status(404).json({ ok: false, errorCode: 'NOT_FOUND', message: 'তথ্য পাওয়া যায়নি।' });
        return;
      }
      const boundary = evaluateTenantBoundary(actor.tenantId, alertSnap.data().tenantId);
      if (!boundary.allowed) {
        await recordCrossTenantProbeAnd404(db, res, {
          actorUid: actor.uid,
          actorEmail: actor.email,
          actorTenantId: actor.tenantId,
          targetResource: `ownerAlerts/${alertId}`,
          targetTenantId: normalizeTenantId(alertSnap.data().tenantId),
        });
        return;
      }
      await updateDoc(alertRef, {
        isRead: true,
        updatedAt: serverTimestamp(),
      });
      res.json({ ok: true });
    } catch {
      res.status(500).json({ ok: false, errorCode: 'UPDATE_FAILED', message: 'আপডেট করা যায়নি।' });
    }
  });

  app.post('/api/admin/alerts/mark-all-read', async (req, res) => {
    const actor = await requireAdminActorOrSend(req, res, firebaseConfig, getBackendService, {
      anyOfPermissions: ['viewDashboard', 'viewGatewayPhones', 'campaignApproval'],
    });
    if (!actor) return;

    try {
      const { db } = await getBackendService();
      const snap = actor.tenantId
        ? await getDocs(
            query(collection(db, 'ownerAlerts'), where('tenantId', '==', actor.tenantId), limit(150))
          )
        : await getDocs(
            query(collection(db, 'ownerAlerts'), where('isRead', '==', false), limit(100))
          );
      const matchingDocs = snap.docs.filter((d) => {
        const data = d.data();
        const tid = normalizeTenantId(data.tenantId);
        return (actor.tenantId ? tid === actor.tenantId : !tid) && data.isRead === false;
      });
      if (matchingDocs.length > 0) {
        const batch = writeBatch(db);
        for (const d of matchingDocs) {
          batch.update(d.ref, { isRead: true, updatedAt: serverTimestamp() });
        }
        await batch.commit();
      }
      res.json({ ok: true });
    } catch {
      res.status(500).json({ ok: false, errorCode: 'UPDATE_FAILED', message: 'আপডেট করা যায়নি।' });
    }
  });

  app.post('/api/admin/alert-rules', async (req, res) => {
    const actor = await requireAdminActorOrSend(req, res, firebaseConfig, getBackendService, {
      ownerOnly: true,
    });
    if (!actor) return;

    const offlineMinutesThreshold = Math.max(
      1,
      Math.min(1440, Math.floor(Number(req.body?.offlineMinutesThreshold ?? 15)))
    );
    const failureSpikePerHourThreshold = Math.max(
      1,
      Math.min(10000, Math.floor(Number(req.body?.failureSpikePerHourThreshold ?? 20)))
    );
    const licenceExpiryWarningDays = Math.max(
      1,
      Math.min(90, Math.floor(Number(req.body?.licenceExpiryWarningDays ?? 7)))
    );

    try {
      const { db } = await getBackendService();
      await setTenantSettingDoc(db, actor.tenantId, 'ownerAlertRules', {
        offlineMinutesThreshold,
        failureSpikePerHourThreshold,
        licenceExpiryWarningDays,
        updatedAt: serverTimestamp(),
      });
      await evaluateAndSyncOwnerAlerts(db, Date.now(), actor.tenantId);
      await writeAdminAudit(db, {
        tenantId: actor.tenantId,
        category: 'security',
        action: 'alert_rules_updated',
        detailBn: `অ্যালার্ট নিয়ম আপডেট করা হয়েছে (অফলাইন: ${offlineMinutesThreshold}মি, ব্যর্থতা: ${failureSpikePerHourThreshold}/ঘণ্টা, লাইসেন্স: ${licenceExpiryWarningDays}দিন)।`,
        actorRole: 'owner',
        adminUid: actor.uid,
        adminName: actor.name,
        adminEmail: actor.email,
      });
      res.json({ ok: true, message: 'অ্যালার্ট নিয়ম সংরক্ষিত হয়েছে।' });
    } catch {
      res.status(500).json({
        ok: false,
        errorCode: 'RULES_SAVE_FAILED',
        message: 'অ্যালার্ট নিয়ম সংরক্ষণ করা যায়নি।',
      });
    }
  });

  // ---------------------------------------------------------------------------
  // 5. UNIFIED ADMIN AUDIT LOG ENDPOINT
  // ---------------------------------------------------------------------------
  app.post('/api/admin/audit', async (req, res) => {
    const actor = await requireAdminActorOrSend(req, res, firebaseConfig, getBackendService, {});
    if (!actor) return;

    const rawCat = String(req.body?.category || 'customer');
    const validCategories: AdminAuditCategory[] = [
      'money',
      'customer',
      'licence',
      'edition',
      'branding',
      'gateway',
      'abuse',
      'support',
      'staff',
      'auth',
      'simstock',
      'plans',
      'export',
      'security',
      'provider',
    ];
    const category = validCategories.includes(rawCat as AdminAuditCategory)
      ? (rawCat as AdminAuditCategory)
      : 'customer';
    const action = typeof req.body?.action === 'string' ? req.body.action.trim() : '';
    const detailBn = typeof req.body?.detailBn === 'string' ? req.body.detailBn.trim() : '';
    const reason =
      typeof req.body?.reason === 'string' && req.body.reason.trim() ? req.body.reason.trim() : null;
    const targetId =
      typeof req.body?.targetId === 'string' && req.body.targetId.trim()
        ? req.body.targetId.trim()
        : null;

    if (!action || !detailBn) {
      res.status(400).json({ ok: false, errorCode: 'INVALID_AUDIT', message: 'অডিট তথ্য অসম্পূর্ণ।' });
      return;
    }

    try {
      const { db } = await getBackendService();
      await writeAdminAudit(db, {
        tenantId: actor.tenantId,
        category,
        action,
        detailBn,
        reason,
        targetId,
        actorRole: actor.isOwner ? 'owner' : 'staff',
        adminUid: actor.uid,
        adminName: actor.name,
        adminEmail: actor.email,
      });
      res.status(201).json({ ok: true });
    } catch {
      res.status(500).json({ ok: false, errorCode: 'AUDIT_FAILED', message: 'অডিট সংরক্ষণ ব্যর্থ।' });
    }
  });

  // ---------------------------------------------------------------------------
  // 6. PUBLIC CMS (FAQ + TERMS / PRIVACY / REFUND) — OWNER ONLY (SCOPED)
  // ---------------------------------------------------------------------------
  app.post('/api/admin/public-site', async (req, res) => {
    const actor = await requireAdminActorOrSend(req, res, firebaseConfig, getBackendService, {
      ownerOnly: true,
    });
    if (!actor) return;

    const rawFaqs = Array.isArray(req.body?.faqs) ? req.body.faqs : [];
    const faqs: FaqItem[] = rawFaqs
      .slice(0, 30)
      .map((item: { id?: unknown; question?: unknown; answer?: unknown }, idx: number) => ({
        id:
          typeof item?.id === 'string' && item.id.trim()
            ? item.id.trim().slice(0, 64)
            : `faq_${idx + 1}`,
        question: typeof item?.question === 'string' ? item.question.trim().slice(0, 240) : '',
        answer: typeof item?.answer === 'string' ? item.answer.trim().slice(0, 2000) : '',
      }))
      .filter((f: FaqItem) => f.question.length > 0 && f.answer.length > 0);

    const termsText =
      typeof req.body?.termsText === 'string' && req.body.termsText.trim()
        ? req.body.termsText.trim().slice(0, 12000)
        : DEFAULT_PUBLIC_SITE_CONTENT.termsText;
    const privacyText =
      typeof req.body?.privacyText === 'string' && req.body.privacyText.trim()
        ? req.body.privacyText.trim().slice(0, 12000)
        : DEFAULT_PUBLIC_SITE_CONTENT.privacyText;
    const refundText =
      typeof req.body?.refundText === 'string' && req.body.refundText.trim()
        ? req.body.refundText.trim().slice(0, 12000)
        : DEFAULT_PUBLIC_SITE_CONTENT.refundText;

    try {
      const { db } = await getBackendService();
      await setTenantSettingDoc(db, actor.tenantId, 'publicSite', {
        faqs,
        termsText,
        privacyText,
        refundText,
        updatedAt: serverTimestamp(),
      });

      await writeAdminAudit(db, {
        tenantId: actor.tenantId,
        category: 'branding',
        action: 'public_cms_updated',
        detailBn: `পাবলিক FAQ (${faqs.length}টি) এবং নীতিমালা পেজ আপডেট করা হয়েছে।`,
        actorRole: 'owner',
        adminUid: actor.uid,
        adminName: actor.name,
        adminEmail: actor.email,
      });

      res.json({ ok: true, message: 'পাবলিক FAQ ও নীতিমালা পেজ সংরক্ষিত হয়েছে।' });
    } catch {
      res.status(500).json({
        ok: false,
        errorCode: 'CMS_SAVE_FAILED',
        message: 'পাবলিক কন্টেন্ট সংরক্ষণ করা সম্ভব হয়নি।',
      });
    }
  });
}
