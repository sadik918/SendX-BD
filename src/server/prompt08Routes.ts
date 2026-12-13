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
  writeBatch,
  type Firestore,
} from 'firebase/firestore';
import {
  canonicalizeBdPhone,
  resolveSmsPriority,
  type SmsType,
} from '../utils/paymentApiRules';
import { analyzeSmsText } from '../utils/smsUtils';
import type { MessagePriority } from '../utils/gatewayRules';
import {
  canReopenClosedTicket,
  classifyFailureReason,
  DEFAULT_GLOBAL_ABUSE_SETTINGS,
  evaluateInvalidRateWarning,
  evaluateNewCustomerCampaignHold,
  evaluateSendingLimits,
  filterGlobalOptOutRecipients,
  findMatchingBlockedWord,
  getTodayDhakaDateKey,
  maskBdPhoneForDisplay,
  maskSecretsInText,
  normalizeBdDigits,
  resolveEffectiveCustomerLimits,
  resolveMessageType,
  type CustomerAbuseOverrideData,
  type EffectiveCustomerLimits,
  type GlobalAbuseSettingsData,
  type SupportTicketCategory,
  type SupportTicketStatus,
} from '../utils/prompt08Rules';
import {
  evaluateSingleUserSendOnServer,
  getEditionModeAndOwner,
  type BackendSvcContext,
} from './licenceAndBrandingRoutes';
import type { ServerFirebaseConfig } from './paymentAndApiRoutes';
import { writeAdminAudit } from './prompt05Routes';
import { requireAdminActorOrSend } from './prompt09Routes';
import { validateMandatoryReason } from '../utils/prompt09Rules';
import {
  checkTenantOperationalSendGate,
  getEffectiveAbuseSettingsForTenant,
  getTenantSettingDoc,
  recordCrossTenantProbeAnd404,
  setTenantSettingDoc,
} from './prompt13Routes';
import {
  enforcePlatformAbuseFloor,
  evaluateTenantBoundary,
  normalizeTenantId,
} from '../utils/prompt13Rules';

function randomDocId(prefix: string): string {
  return `${prefix}_${crypto.randomBytes(10).toString('hex')}`;
}

export function sha256HexPrompt08(value: string): string {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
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
// Shared Server-Side Abuse Protection Loaders & Enforcers
// =============================================================================

export async function loadGlobalAbuseSettings(
  db: Firestore,
  tenantId?: string | null
): Promise<GlobalAbuseSettingsData> {
  try {
    const d = await getTenantSettingDoc(db, normalizeTenantId(tenantId), 'abuseProtection');
    if (!d) return { ...DEFAULT_GLOBAL_ABUSE_SETTINGS };
    const posInt = (val: unknown, fallback: number, min = 1, max = 5_000_000) =>
      typeof val === 'number' && Number.isFinite(val) && val >= min
        ? Math.min(max, Math.floor(val))
        : fallback;

    return {
      defaultMaxCampaignPartsPerDay: posInt(
        d.defaultMaxCampaignPartsPerDay,
        DEFAULT_GLOBAL_ABUSE_SETTINGS.defaultMaxCampaignPartsPerDay
      ),
      defaultMaxRecipientsPerCampaign: posInt(
        d.defaultMaxRecipientsPerCampaign,
        DEFAULT_GLOBAL_ABUSE_SETTINGS.defaultMaxRecipientsPerCampaign
      ),
      defaultMaxIdenticalCampaignPerHour: posInt(
        d.defaultMaxIdenticalCampaignPerHour,
        DEFAULT_GLOBAL_ABUSE_SETTINGS.defaultMaxIdenticalCampaignPerHour
      ),
      defaultMaxOtpPartsPerDay: posInt(
        d.defaultMaxOtpPartsPerDay,
        DEFAULT_GLOBAL_ABUSE_SETTINGS.defaultMaxOtpPartsPerDay
      ),
      newCustomerApprovalEnabled:
        typeof d.newCustomerApprovalEnabled === 'boolean'
          ? d.newCustomerApprovalEnabled
          : DEFAULT_GLOBAL_ABUSE_SETTINGS.newCustomerApprovalEnabled,
      minAccountAgeDays: posInt(d.minAccountAgeDays, DEFAULT_GLOBAL_ABUSE_SETTINGS.minAccountAgeDays, 0, 3650),
      minTotalSentCount: posInt(d.minTotalSentCount, DEFAULT_GLOBAL_ABUSE_SETTINGS.minTotalSentCount, 0, 1_000_000),
      approvalRecipientThreshold: posInt(
        d.approvalRecipientThreshold,
        DEFAULT_GLOBAL_ABUSE_SETTINGS.approvalRecipientThreshold,
        1,
        500_000
      ),
      blockedWords: Array.isArray(d.blockedWords)
        ? d.blockedWords.map((w) => String(w).trim()).filter(Boolean).slice(0, 500)
        : [],
      invalidRateWarningThresholdPct: posInt(
        d.invalidRateWarningThresholdPct,
        DEFAULT_GLOBAL_ABUSE_SETTINGS.invalidRateWarningThresholdPct,
        1,
        100
      ),
      invalidRateMinSends24h: posInt(
        d.invalidRateMinSends24h,
        DEFAULT_GLOBAL_ABUSE_SETTINGS.invalidRateMinSends24h,
        1,
        100_000
      ),
      autoSuspendOnInvalidRate:
        typeof d.autoSuspendOnInvalidRate === 'boolean'
          ? d.autoSuspendOnInvalidRate
          : DEFAULT_GLOBAL_ABUSE_SETTINGS.autoSuspendOnInvalidRate,
      cooldownHours: posInt(d.cooldownHours, DEFAULT_GLOBAL_ABUSE_SETTINGS.cooldownHours, 1, 720),
    };
  } catch {
    return { ...DEFAULT_GLOBAL_ABUSE_SETTINGS };
  }
}

export async function loadCustomerAbuseOverride(
  db: Firestore,
  userId: string
): Promise<CustomerAbuseOverrideData & { lastInvalidRateWarnAtMs: number | null }> {
  try {
    const snap = await getDoc(doc(db, 'customerAbuseLimits', userId));
    if (!snap.exists()) {
      return {
        maxCampaignPartsPerDay: 0,
        maxRecipientsPerCampaign: 0,
        maxIdenticalCampaignPerHour: 0,
        maxOtpPartsPerDay: 0,
        unlimited: false,
        isTrustedCustomer: false,
        sendingSuspended: false,
        sendingSuspendedReasonBn: null,
        lastInvalidRateWarnAtMs: null,
      };
    }
    const d = snap.data();
    const nonNeg = (v: unknown) =>
      typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.floor(v) : 0;

    return {
      maxCampaignPartsPerDay: nonNeg(d.maxCampaignPartsPerDay),
      maxRecipientsPerCampaign: nonNeg(d.maxRecipientsPerCampaign),
      maxIdenticalCampaignPerHour: nonNeg(d.maxIdenticalCampaignPerHour),
      maxOtpPartsPerDay: nonNeg(d.maxOtpPartsPerDay),
      unlimited: Boolean(d.unlimited),
      isTrustedCustomer: Boolean(d.isTrustedCustomer),
      sendingSuspended: Boolean(d.sendingSuspended),
      sendingSuspendedReasonBn:
        typeof d.sendingSuspendedReasonBn === 'string' && d.sendingSuspendedReasonBn.trim()
          ? d.sendingSuspendedReasonBn.trim()
          : null,
      lastInvalidRateWarnAtMs:
        typeof d.lastInvalidRateWarnAtMs === 'number' ? d.lastInvalidRateWarnAtMs : null,
    };
  } catch {
    return {
      maxCampaignPartsPerDay: 0,
      maxRecipientsPerCampaign: 0,
      maxIdenticalCampaignPerHour: 0,
      maxOtpPartsPerDay: 0,
      unlimited: false,
      isTrustedCustomer: false,
      sendingSuspended: false,
      sendingSuspendedReasonBn: null,
      lastInvalidRateWarnAtMs: null,
    };
  }
}

export async function loadGlobalOptOutHashSet(
  db: Firestore,
  tenantId?: string | null
): Promise<Set<string>> {
  try {
    const scopedTid = normalizeTenantId(tenantId);
    const snap = scopedTid
      ? await getDocs(
          query(collection(db, 'globalOptOuts'), where('tenantId', '==', scopedTid), limit(5000))
        )
      : await getDocs(query(collection(db, 'globalOptOuts'), limit(5000)));
    const set = new Set<string>();
    for (const d of snap.docs) {
      const data = d.data();
      if (!evaluateTenantBoundary(scopedTid, data.tenantId).allowed) continue;
      const h = data.phoneHash;
      if (typeof h === 'string' && h) set.add(h);
    }
    return set;
  } catch {
    return new Set<string>();
  }
}

export async function computeCustomerUsageStats(
  db: Firestore,
  userId: string,
  candidateBodyText?: string | null,
  nowMs: number = Date.now()
): Promise<{
  usedCampaignPartsToday: number;
  usedOtpPartsToday: number;
  identicalCampaignsLastHour: number;
}> {
  const todayKey = getTodayDhakaDateKey(nowMs);
  const oneHourAgoMs = nowMs - 60 * 60 * 1000;
  const candidateNormHash = candidateBodyText
    ? sha256HexPrompt08(candidateBodyText.normalize('NFC').trim().replace(/\s+/g, ' '))
    : null;

  const [msgSnap, campSnap] = await Promise.all([
    getDocs(query(collection(db, 'messages'), where('userId', '==', userId), limit(1500))),
    getDocs(query(collection(db, 'campaigns'), where('userId', '==', userId), limit(300))),
  ]);

  let usedCampaignPartsToday = 0;
  let usedOtpPartsToday = 0;
  let identicalCampaignsLastHour = 0;
  const msgCampaignIdsToday = new Set<string>();

  for (const d of msgSnap.docs) {
    const data = d.data();
    const createdMs = toMillisSafe(data.createdAt);
    if (createdMs === null) continue;

    if (typeof data.campaignId === 'string' && data.campaignId) {
      if (getTodayDhakaDateKey(createdMs) === todayKey) {
        msgCampaignIdsToday.add(data.campaignId);
      }
    }

    if (getTodayDhakaDateKey(createdMs) === todayKey) {
      const parts = typeof data.parts === 'number' && data.parts > 0 ? Math.floor(data.parts) : 1;
      const t = resolveMessageType({
        smsType: data.smsType as SmsType | undefined,
        priority: data.priority as MessagePriority | undefined,
        campaignId: typeof data.campaignId === 'string' ? data.campaignId : null,
      });
      if (t === 'otp' || t === 'alert') {
        usedOtpPartsToday += parts;
      } else {
        usedCampaignPartsToday += parts;
      }
    }
  }

  for (const d of campSnap.docs) {
    const data = d.data();
    const status = String(data.status || '');
    if (status === 'cancelled' || status === 'rejected' || status === 'failed_to_queue') {
      continue;
    }
    const createdMs = toMillisSafe(data.createdAt);
    if (createdMs !== null && getTodayDhakaDateKey(createdMs) === todayKey) {
      // Include held/scheduled campaigns not yet converted into message rows
      if (
        (status === 'pending_approval' || status === 'reduced_pending_confirm' || status === 'scheduled') &&
        !msgCampaignIdsToday.has(d.id)
      ) {
        const parts = Number(data.totalParts || 0);
        if (parts > 0) usedCampaignPartsToday += parts;
      }
    }

    if (candidateNormHash && createdMs !== null && createdMs >= oneHourAgoMs) {
      const bodyNormHash = sha256HexPrompt08(
        String(data.messageBody || '').normalize('NFC').trim().replace(/\s+/g, ' ')
      );
      if (bodyNormHash === candidateNormHash) {
        identicalCampaignsLastHour += 1;
      }
    }
  }

  return {
    usedCampaignPartsToday,
    usedOtpPartsToday,
    identicalCampaignsLastHour,
  };
}

export interface AbuseCheckOutcome<T> {
  ok: true;
  keptRecipients: T[];
  globalOptOutExcludedCount: number;
  heldForApproval: boolean;
  approvalReasonBn: string | null;
  matchedBlockedWord: string | null;
  limits: EffectiveCustomerLimits;
  usage: {
    usedCampaignPartsToday: number;
    usedOtpPartsToday: number;
    identicalCampaignsLastHour: number;
  };
}

export interface AbuseCheckBlocked {
  ok: false;
  httpStatus: number;
  errorCode: string;
  messageBn: string;
  messageEn: string;
}

export async function enforceAbusePreSendCheck<T>(params: {
  db: Firestore;
  userId: string;
  tenantId?: string | null;
  isSingleUserOwner: boolean;
  smsType: SmsType;
  priority: MessagePriority;
  recipients: readonly T[];
  getPhone: (item: T) => string;
  computeTotalPartsForKept: (kept: T[]) => number;
  sampleBodyText: string;
  isCampaignOrBulk: boolean;
  accountCreatedAtMs: number | null;
  totalSentCount: number;
}): Promise<AbuseCheckOutcome<T> | AbuseCheckBlocked> {
  const isOtpOrAlert = params.priority === 'high' || params.smsType === 'otp' || params.smsType === 'alert';
  const scopedTid = normalizeTenantId(params.tenantId);

  const [globalCfg, override, optOutSet] = await Promise.all([
    getEffectiveAbuseSettingsForTenant(params.db, scopedTid),
    loadCustomerAbuseOverride(params.db, params.userId),
    isOtpOrAlert ? Promise.resolve(new Set<string>()) : loadGlobalOptOutHashSet(params.db, scopedTid),
  ]);

  const limits = resolveEffectiveCustomerLimits(globalCfg, override);

  // Filter global opt-out list first (only applies to campaigns / bulk / normal promotional SMS)
  const { kept, excludedCount } = filterGlobalOptOutRecipients(
    params.recipients,
    params.getPhone,
    optOutSet,
    (normPhone) => sha256HexPrompt08(normPhone),
    isOtpOrAlert
  );

  if (kept.length === 0) {
    return {
      ok: false,
      httpStatus: 400,
      errorCode: 'ALL_RECIPIENTS_OPTED_OUT',
      messageBn:
        'প্রদত্ত সব নম্বরই গ্লোবাল Opt-Out তালিকায় থাকায় কোনো SMS পাঠানো যাবে না। কোনো ব্যালেন্স কাটা হয়নি।',
      messageEn: 'All provided recipients are on the global opt-out list. No SMS deducted.',
    };
  }

  const partsToSend = params.computeTotalPartsForKept(kept);
  const usage = await computeCustomerUsageStats(
    params.db,
    params.userId,
    params.isCampaignOrBulk ? params.sampleBodyText : null
  );

  // Single-user owner still enforces suspension if ever set, otherwise owner bypasses customer limits
  if (!params.isSingleUserOwner) {
    const limitResult = evaluateSendingLimits({
      limits,
      isOtpOrAlert,
      isCampaignOrBulk: params.isCampaignOrBulk,
      recipientCount: kept.length,
      partsToSend,
      usedCampaignPartsToday: usage.usedCampaignPartsToday,
      usedOtpPartsToday: usage.usedOtpPartsToday,
      identicalCampaignsLastHour: usage.identicalCampaignsLastHour,
    });

    if (!limitResult.allowed) {
      return {
        ok: false,
        httpStatus: limitResult.code === 'SENDING_SUSPENDED' ? 403 : 429,
        errorCode: limitResult.code,
        messageBn: limitResult.messageBn,
        messageEn: limitResult.messageEn,
      };
    }
  }

  // Blocked words & New-customer approval hold apply ONLY to non-OTP/non-alert sends in Provider mode
  let matchedBlockedWord: string | null = null;
  let approvalReasonBn: string | null = null;

  if (!isOtpOrAlert && !params.isSingleUserOwner) {
    matchedBlockedWord = findMatchingBlockedWord(params.sampleBodyText, globalCfg.blockedWords);
    if (matchedBlockedWord) {
      approvalReasonBn =
        'বার্তার বিষয়বস্তু পর্যালোচনার জন্য অ্যাডমিন অনুমোদনের অপেক্ষায় রয়েছে।';
    } else if (params.isCampaignOrBulk) {
      const holdEval = evaluateNewCustomerCampaignHold({
        globalCfg,
        accountCreatedAtMs: params.accountCreatedAtMs,
        totalSentCount: params.totalSentCount,
        recipientCount: kept.length,
        isTrustedCustomer: limits.isTrustedCustomer,
        isOtpOrAlert: false,
      });
      if (holdEval.held) {
        approvalReasonBn =
          holdEval.reasonBn ||
          'নতুন অ্যাকাউন্ট নীতিমালা অনুযায়ী ক্যাম্পেইনটি অ্যাডমিন অনুমোদনের অপেক্ষায় রয়েছে।';
      }
    }
  }

  return {
    ok: true,
    keptRecipients: kept,
    globalOptOutExcludedCount: excludedCount,
    heldForApproval: Boolean(approvalReasonBn),
    approvalReasonBn,
    matchedBlockedWord,
    limits,
    usage,
  };
}

// =============================================================================
// Proactive Owner Alert + Customer Notification + Optional Auto-Suspend on Invalid Rate
// =============================================================================

export async function checkAndTriggerInvalidRateHealth(
  getBackendService: () => Promise<BackendSvcContext>,
  userId: string
): Promise<void> {
  if (!userId) return;
  try {
    const { db } = await getBackendService();
    const nowMs = Date.now();
    const userSnap = await getDoc(doc(db, 'users', userId));
    if (!userSnap.exists()) return;
    const u = userSnap.data();
    if (u.role === 'super_admin') return;
    const userTenantId = normalizeTenantId(u.tenantId);

    const [globalCfg, override, msgSnap] = await Promise.all([
      getEffectiveAbuseSettingsForTenant(db, userTenantId),
      loadCustomerAbuseOverride(db, userId),
      getDocs(query(collection(db, 'messages'), where('userId', '==', userId), limit(1000))),
    ]);

    const cutoffMs = nowMs - 24 * 60 * 60 * 1000;
    let resolved24h = 0;
    let invalidCount24h = 0;

    for (const d of msgSnap.docs) {
      const m = d.data();
      const createdMs = toMillisSafe(m.createdAt);
      if (createdMs === null || createdMs < cutoffMs) continue;
      const st = String(m.status || '');
      if (st === 'sent' || st === 'delivered') {
        resolved24h += 1;
      } else if (st === 'failed') {
        resolved24h += 1;
        const cat = classifyFailureReason(
          typeof m.failureReason === 'string' ? m.failureReason : null,
          typeof m.failureCategory === 'string' ? m.failureCategory : null
        );
        if (cat === 'invalid_number') {
          invalidCount24h += 1;
        }
      }
    }

    const evalRes = evaluateInvalidRateWarning({
      resolved24h,
      invalidCount24h,
      thresholdPct: globalCfg.invalidRateWarningThresholdPct,
      minSends24h: globalCfg.invalidRateMinSends24h,
    });

    if (!evalRes.triggered) return;

    const cooldownMs = Math.max(1, globalCfg.cooldownHours) * 60 * 60 * 1000;
    if (
      override.lastInvalidRateWarnAtMs &&
      nowMs - override.lastInvalidRateWarnAtMs < cooldownMs
    ) {
      return;
    }

    const customerName = String(u.name || u.email || 'গ্রাহক');
    const shouldSuspend = globalCfg.autoSuspendOnInvalidRate;
    const suspendReason = shouldSuspend
      ? `গত ২৪ ঘণ্টায় ভুল নম্বরের হার ${evalRes.ratePct}% (${evalRes.invalidCount24h}/${evalRes.resolved24h}) ছাড়ানোয় স্বয়ংক্রিয়ভাবে প্রেরণ সাময়িক স্থগিত করা হয়েছে।`
      : override.sendingSuspendedReasonBn;

    // 1. Update customerAbuseLimits cooldown + optional suspend
    await setDoc(
      doc(db, 'customerAbuseLimits', userId),
      {
        tenantId: userTenantId,
        userId,
        maxCampaignPartsPerDay: override.maxCampaignPartsPerDay,
        maxRecipientsPerCampaign: override.maxRecipientsPerCampaign,
        maxIdenticalCampaignPerHour: override.maxIdenticalCampaignPerHour,
        maxOtpPartsPerDay: override.maxOtpPartsPerDay,
        unlimited: override.unlimited,
        isTrustedCustomer: override.isTrustedCustomer,
        sendingSuspended: shouldSuspend ? true : override.sendingSuspended,
        sendingSuspendedReasonBn: suspendReason ?? null,
        lastInvalidRateWarnAtMs: nowMs,
        updatedAt: serverTimestamp(),
      },
      { merge: true }
    );

    // 2. Deduplicated Owner Alert (1 active alert per conditionKey)
    const condKey = `invalid_rate_${userId}`;
    const existingAlertSnap = await getDocs(
      query(collection(db, 'ownerAlerts'), where('conditionKey', '==', condKey), limit(1))
    );
    const alertTitle = shouldSuspend
      ? 'উচ্চ ভুল নম্বরের হারে গ্রাহক স্থগিত'
      : 'গ্রাহকের ভুল নম্বরের হার বেশি';
    const alertMsg = `${customerName}: গত ২৪ ঘণ্টায় ভুল নম্বরের হার ${evalRes.ratePct}% (${evalRes.invalidCount24h}/${evalRes.resolved24h})।${shouldSuspend ? ' স্বয়ংক্রিয়ভাবে পাঠানো স্থগিত হয়েছে।' : ''}`;

    if (existingAlertSnap.empty) {
      await setDoc(doc(db, 'ownerAlerts', randomDocId('oa')), {
        tenantId: userTenantId,
        conditionKey: condKey,
        type: 'invalid_rate_spike',
        severity: shouldSuspend ? 'critical' : 'warning',
        titleBn: alertTitle,
        messageBn: alertMsg,
        targetTab: 'customers',
        status: 'active',
        isRead: false,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
        resolvedAt: null,
      });
    } else {
      await updateDoc(existingAlertSnap.docs[0].ref, {
        tenantId: userTenantId,
        status: 'active',
        severity: shouldSuspend ? 'critical' : 'warning',
        titleBn: alertTitle,
        messageBn: alertMsg,
        isRead: false,
        resolvedAt: null,
        updatedAt: serverTimestamp(),
      });
    }

    // 3. Customer warning notification
    await setDoc(doc(db, 'customerNotifications', randomDocId('cn')), {
      tenantId: userTenantId,
      userId,
      type: 'abuse_warning',
      titleBn: shouldSuspend
        ? 'ভুল নম্বরের হার বেশি — পাঠানো স্থগিত'
        : 'সতর্কতা: ভুল নম্বরের হার বেশি',
      messageBn: shouldSuspend
        ? `গত ২৪ ঘণ্টায় আপনার প্রেরিত বার্তার ${evalRes.ratePct}% ভুল নম্বর হিসেবে ব্যর্থ হয়েছে, তাই পাঠানো সাময়িক স্থগিত হয়েছে। অনুগ্রহ করে প্রাপক তালিকা যাচাই করুন বা সাপোর্ট টিকিট খুলুন।`
        : `গত ২৪ ঘণ্টায় আপনার প্রেরিত বার্তার ${evalRes.ratePct}% ভুল নম্বর হিসেবে ব্যর্থ হয়েছে (${evalRes.invalidCount24h}/${evalRes.resolved24h})। অনুগ্রহ করে সঠিক নম্বর যাচাই করে পাঠান।`,
      targetTab: shouldSuspend ? 'support' : 'dashboard',
      isRead: false,
      createdAt: serverTimestamp(),
      readAt: null,
    });
  } catch {
    // Non-fatal background check
  }
}

// =============================================================================
// Route Registration
// =============================================================================

export function registerPrompt08Routes(params: {
  app: Express;
  firebaseConfig: ServerFirebaseConfig;
  getBackendService: () => Promise<BackendSvcContext>;
  verifyCustomerBearerToken: (idToken: string) => Promise<{ uid: string; email: string } | null>;
  verifySuperAdminBearerToken: (idToken: string) => Promise<{ uid: string; email: string } | null>;
  queueCampaignMessages: (opts: {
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
  }) => Promise<void>;
}): void {
  const {
    app,
    firebaseConfig,
    getBackendService,
    verifyCustomerBearerToken,
    verifySuperAdminBearerToken,
    queueCampaignMessages,
  } = params;

  const extractBearer = (req: Request): string => {
    const h = req.header('Authorization') ?? '';
    return h.startsWith('Bearer ') ? h.slice(7).trim() : '';
  };

  async function authenticateMerchantOrOwner(
    req: Request,
    res: Response
  ): Promise<{ uid: string; email: string; role: 'customer' | 'super_admin' } | null> {
    const token = extractBearer(req);
    if (!token) {
      res.status(401).json({ ok: false, errorCode: 'UNAUTHORIZED', message: 'আগে লগইন করুন।' });
      return null;
    }
    const admin = await verifySuperAdminBearerToken(token);
    if (admin) return { ...admin, role: 'super_admin' };
    const cust = await verifyCustomerBearerToken(token);
    if (!cust) {
      res.status(401).json({ ok: false, errorCode: 'UNAUTHORIZED', message: 'লগইন সেশন সঠিক নয়।' });
      return null;
    }
    return { ...cust, role: 'customer' };
  }

  async function resolveAdminName(db: Firestore, uid: string, fallback: string): Promise<string> {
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

  async function upsertPendingApprovalOwnerAlert(
    db: Firestore,
    campaignName: string,
    userName: string,
    tenantId?: string | null
  ): Promise<void> {
    try {
      await setDoc(doc(db, 'ownerAlerts', randomDocId('oa')), {
        tenantId: normalizeTenantId(tenantId),
        conditionKey: `campaign_approval_${Date.now()}`,
        type: 'campaign_approval_pending',
        severity: 'warning',
        titleBn: 'নতুন ক্যাম্পেইন অনুমোদনের অপেক্ষায়',
        messageBn: `${userName}-এর "${campaignName}" ক্যাম্পেইন অনুমোদনের জন্য অপেক্ষমাণ আছে।`,
        targetTab: 'abuse',
        status: 'active',
        isRead: false,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
        resolvedAt: null,
      });
    } catch {
      // Non-fatal
    }
  }

  // ---------------------------------------------------------------------------
  // 1. CUSTOMER PANEL DIRECT SEND (Replaces direct browser Firestore write!)
  // ---------------------------------------------------------------------------
  app.post('/api/customer/sms/send', async (req, res) => {
    const actor = await authenticateMerchantOrOwner(req, res);
    if (!actor) return;

    const toRaw = typeof req.body?.to === 'string' ? req.body.to.trim() : '';
    const messageRaw = typeof req.body?.text === 'string'
      ? req.body.text.trim()
      : typeof req.body?.message === 'string'
        ? req.body.message.trim()
        : '';
    const websiteIdRaw = typeof req.body?.websiteId === 'string' ? req.body.websiteId.trim() : '';
    const rawType = typeof req.body?.type === 'string'
      ? req.body.type
      : req.body?.priority === 'high'
        ? 'otp'
        : 'alert';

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
        message: 'SMS বার্তাটি অনুমোদিত সীমার চেয়ে বড়।',
      });
      return;
    }

    // Panel sends either priority 'high' ('otp') or 'normal' ('alert' vs 'campaign').
    // Allow explicit campaign/promotional type on panel or default high->otp, normal->campaign
    const { smsType, priority } = resolveSmsPriority(
      req.body?.type ? rawType : req.body?.priority === 'high' ? 'otp' : 'campaign'
    );

    try {
      const { db, uid: svcUid } = await getBackendService();
      const userRef = doc(db, 'users', actor.uid);
      const userSnap = await getDoc(userRef);
      if (!userSnap.exists()) {
        res.status(404).json({ ok: false, errorCode: 'NOT_FOUND', message: 'অ্যাকাউন্ট পাওয়া যায়নি।' });
        return;
      }
      const userData = userSnap.data();
      const userTenantId = normalizeTenantId(userData.tenantId);

      const edition = await getEditionModeAndOwner(db, userTenantId);

      if (edition.mode === 'single_user' && actor.role !== 'super_admin' && actor.uid !== edition.ownerUid) {
        res.status(403).json({
          ok: false,
          errorCode: 'SINGLE_USER_BLOCKED',
          message: 'Single-User মোডে শুধুমাত্র মালিক SMS পাঠাতে পারবেন।',
        });
        return;
      }

      const singleUserOwnerMode =
        edition.mode === 'single_user' &&
        (actor.role === 'super_admin' || (Boolean(userTenantId) && actor.uid === edition.ownerUid));
      if (singleUserOwnerMode) {
        const gate = await evaluateSingleUserSendOnServer(
          db,
          actor.uid,
          actor.role === 'super_admin' ? 'super_admin' : 'customer',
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

      const tenantGate = await checkTenantOperationalSendGate(db, userTenantId, smsType, analysis.parts);
      if (!tenantGate.allowed) {
        res.status(403).json({
          ok: false,
          errorCode: tenantGate.errorCode || 'TENANT_SEND_BLOCKED',
          message: tenantGate.messageBn || 'এই মুহূর্তে SMS পাঠানো বন্ধ আছে।',
        });
        return;
      }

      // Enforce limits, opt-out, suspension, and blocked words server-side
      const abuseCheck = await enforceAbusePreSendCheck({
        db,
        userId: actor.uid,
        tenantId: userTenantId,
        isSingleUserOwner: singleUserOwnerMode,
        smsType,
        priority,
        recipients: [phoneCheck.normalized],
        getPhone: (p) => p,
        computeTotalPartsForKept: () => analysis.parts,
        sampleBodyText: messageRaw,
        isCampaignOrBulk: false,
        accountCreatedAtMs: toMillisSafe(userData.createdAt),
        totalSentCount: Number(userData.totalSent || 0),
      });

      if (!abuseCheck.ok) {
        res.status(abuseCheck.httpStatus).json({
          ok: false,
          errorCode: abuseCheck.errorCode,
          message: abuseCheck.messageBn,
        });
        return;
      }

      let resolvedWebsiteId: string | null = null;
      let resolvedWebsiteName: string | null = null;
      if (websiteIdRaw && /^[a-zA-Z0-9_-]{1,128}$/.test(websiteIdRaw)) {
        const wSnap = await getDoc(doc(db, 'websites', websiteIdRaw));
        if (wSnap.exists() && wSnap.data().userId === actor.uid) {
          resolvedWebsiteId = wSnap.id;
          resolvedWebsiteName = String(wSnap.data().name);
        }
      }

      // If held due to blocked word -> store as pending_approval campaign so Super Admin reviews & approves/rejects
      if (abuseCheck.heldForApproval) {
        const campId = randomDocId('cmp');
        const ledgerRef = doc(db, 'wallets', actor.uid, 'ledger', randomDocId('hold'));
        const txHold = await runTransaction(db, async (tx) => {
          const uSnap = await tx.get(userRef);
          if (!uSnap.exists()) throw new Error('ACCOUNT_NOT_FOUND');
          const u = uSnap.data();
          if (u.isActive !== true) throw new Error('ACCOUNT_DISABLED');

          const curBal = Number(u.smsBalance || 0);
          if (!singleUserOwnerMode && curBal < analysis.parts) {
            throw new Error(`INSUFFICIENT_BALANCE:${curBal}`);
          }
          const nextBal = singleUserOwnerMode ? curBal : curBal - analysis.parts;
          if (!singleUserOwnerMode) {
            tx.update(userRef, { smsBalance: nextBal, updatedAt: serverTimestamp() });
            tx.set(ledgerRef, {
              tenantId: userTenantId,
              userId: actor.uid,
              type: 'debit',
              amount: analysis.parts,
              balanceAfter: nextBal,
              reason: `পর্যালোচনার জন্য রিজার্ভ (${phoneCheck.normalized})`,
              createdBy: svcUid,
              createdAt: serverTimestamp(),
            });
          }
          tx.set(doc(db, 'campaigns', campId), {
            tenantId: userTenantId,
            userId: actor.uid,
            userName: String(u.name || actor.email),
            name: `প্যানেল বার্তা (${phoneCheck.normalized})`,
            templateId: null,
            messageBody: messageRaw,
            selectedGroupIds: [],
            selectedContactIds: [],
            pastedNumbersText: phoneCheck.normalized,
            mode: 'now',
            status: 'pending_approval',
            singleUserMode: singleUserOwnerMode,
            totalRecipients: 1,
            optedOutExcludedCount: 0,
            globalOptOutExcludedCount: 0,
            duplicatesRemoved: 0,
            totalParts: analysis.parts,
            reservedParts: singleUserOwnerMode ? 0 : analysis.parts,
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
          return { balanceAfter: nextBal, userName: String(u.name || actor.email) };
        });

        await upsertPendingApprovalOwnerAlert(
          db,
          `প্যানেল বার্তা (${phoneCheck.normalized})`,
          txHold.userName,
          userTenantId
        );

        res.status(202).json({
          ok: true,
          heldForApproval: true,
          campaignId: campId,
          status: 'pending_approval',
          balanceAfter: txHold.balanceAfter,
          message:
            'বার্তাটি নীতিমালা পর্যালোচনার জন্য অ্যাডমিন অনুমোদনের অপেক্ষায় রাখা হয়েছে (ব্যালেন্স রিজার্ভ করা হয়েছে)।',
        });
        return;
      }

      // Queue normally into messages collection
      const msgId = randomDocId('msg');
      const ledgerRef = doc(db, 'wallets', actor.uid, 'ledger', randomDocId('pnl'));
      const txRes = await runTransaction(db, async (tx) => {
        const uSnap = await tx.get(userRef);
        if (!uSnap.exists()) throw new Error('ACCOUNT_NOT_FOUND');
        const u = uSnap.data();
        if (u.isActive !== true) throw new Error('ACCOUNT_DISABLED');

        const curBal = Number(u.smsBalance || 0);
        if (!singleUserOwnerMode && curBal < analysis.parts) {
          throw new Error(`INSUFFICIENT_BALANCE:${curBal}`);
        }
        const balanceAfter = singleUserOwnerMode ? curBal : curBal - analysis.parts;
        const nextPending = Number(u.totalPending || 0) + 1;

        tx.update(userRef, {
          ...(singleUserOwnerMode ? {} : { smsBalance: balanceAfter }),
          totalPending: nextPending,
          updatedAt: serverTimestamp(),
        });

        tx.set(doc(db, 'messages', msgId), {
          tenantId: userTenantId,
          userId: actor.uid,
          userName: String(u.name || actor.email),
          websiteId: resolvedWebsiteId,
          websiteName: resolvedWebsiteName,
          smsType,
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

        if (!singleUserOwnerMode) {
          tx.set(ledgerRef, {
            tenantId: userTenantId,
            userId: actor.uid,
            type: 'debit',
            amount: analysis.parts,
            balanceAfter,
            reason: `SMS পাঠানো (${phoneCheck.normalized})`,
            createdBy: svcUid,
            createdAt: serverTimestamp(),
          });
        }

        return { balanceAfter };
      });

      res.status(201).json({
        ok: true,
        heldForApproval: false,
        messageId: msgId,
        status: 'pending',
        parts: analysis.parts,
        balanceAfter: txRes.balanceAfter,
        message: 'SMS কিউতে "অপেক্ষমাণ" অবস্থায় যোগ করা হয়েছে।',
      });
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
      res.status(500).json({
        ok: false,
        errorCode: 'PANEL_SEND_FAILED',
        message: 'SMS কিউ করা সম্ভব হয়নি।',
      });
    }
  });

  // ---------------------------------------------------------------------------
  // 2. CUSTOMER ABUSE STATUS (Own Daily Usage vs Limits & Suspension State)
  // ---------------------------------------------------------------------------
  app.get('/api/customer/abuse-status', async (req, res) => {
    const actor = await authenticateMerchantOrOwner(req, res);
    if (!actor) return;

    try {
      const { db } = await getBackendService();
      const uSnap = await getDoc(doc(db, 'users', actor.uid));
      const userTenantId = uSnap.exists() ? normalizeTenantId(uSnap.data().tenantId) : null;
      const [globalCfg, override, usage] = await Promise.all([
        getEffectiveAbuseSettingsForTenant(db, userTenantId),
        loadCustomerAbuseOverride(db, actor.uid),
        computeCustomerUsageStats(db, actor.uid),
      ]);
      const effectiveLimits = resolveEffectiveCustomerLimits(globalCfg, override);

      // NEVER return blockedWords or internal admin thresholds to customer!
      res.json({
        ok: true,
        unlimited: effectiveLimits.unlimited,
        isTrustedCustomer: effectiveLimits.isTrustedCustomer,
        sendingSuspended: effectiveLimits.sendingSuspended,
        sendingSuspendedReasonBn: effectiveLimits.sendingSuspendedReasonBn,
        limits: {
          maxCampaignPartsPerDay: effectiveLimits.maxCampaignPartsPerDay,
          maxRecipientsPerCampaign: effectiveLimits.maxRecipientsPerCampaign,
          maxIdenticalCampaignPerHour: effectiveLimits.maxIdenticalCampaignPerHour,
          maxOtpPartsPerDay: effectiveLimits.maxOtpPartsPerDay,
        },
        usage: {
          usedCampaignPartsToday: usage.usedCampaignPartsToday,
          usedOtpPartsToday: usage.usedOtpPartsToday,
        },
      });
    } catch {
      res.status(500).json({ ok: false, errorCode: 'ABUSE_STATUS_FAILED', message: 'তথ্য লোড করা যায়নি।' });
    }
  });

  // ---------------------------------------------------------------------------
  // 3. CUSTOMER NOTIFICATIONS (Mark read)
  // ---------------------------------------------------------------------------
  app.post('/api/customer/notifications/:id/read', async (req, res) => {
    const actor = await authenticateMerchantOrOwner(req, res);
    if (!actor) return;

    const notifId = String(req.params.id || '').trim();
    if (!/^[a-zA-Z0-9_-]{1,128}$/.test(notifId)) {
      res.status(400).json({ ok: false, errorCode: 'INVALID_ID', message: 'সঠিক ID নয়।' });
      return;
    }

    try {
      const { db } = await getBackendService();
      const ref = doc(db, 'customerNotifications', notifId);
      const snap = await getDoc(ref);
      if (!snap.exists() || snap.data().userId !== actor.uid) {
        res.status(404).json({ ok: false, errorCode: 'NOT_FOUND', message: 'নোটিফিকেশন পাওয়া যায়নি।' });
        return;
      }
      await updateDoc(ref, { isRead: true, readAt: serverTimestamp() });
      res.json({ ok: true });
    } catch {
      res.status(500).json({ ok: false, errorCode: 'UPDATE_FAILED', message: 'আপডেট করা যায়নি।' });
    }
  });

  // ---------------------------------------------------------------------------
  // 4. CUSTOMER CONFIRM OR DECLINE REDUCED CAMPAIGN
  // ---------------------------------------------------------------------------
  app.post('/api/customer/campaigns/:id/confirm-reduce', async (req, res) => {
    const actor = await authenticateMerchantOrOwner(req, res);
    if (!actor) return;

    const campaignId = String(req.params.id || '').trim();
    if (!/^[a-zA-Z0-9_-]{1,128}$/.test(campaignId)) {
      res.status(400).json({ ok: false, errorCode: 'INVALID_ID', message: 'সঠিক ক্যাম্পেইন ID নয়।' });
      return;
    }

    try {
      const { db, uid: svcUid } = await getBackendService();
      const campRef = doc(db, 'campaigns', campaignId);
      const userRef = doc(db, 'users', actor.uid);

      const preCampSnap = await getDoc(campRef);
      if (preCampSnap.exists()) {
        const preCamp = preCampSnap.data();
        const preTid = normalizeTenantId(preCamp.tenantId);
        if (preCamp.mode !== 'scheduled') {
          const gate = await checkTenantOperationalSendGate(
            db,
            preTid,
            'campaign',
            Math.max(1, Number(preCamp.totalParts || 1))
          );
          if (!gate.allowed) {
            res.status(403).json({
              ok: false,
              errorCode: gate.errorCode || 'TENANT_SEND_BLOCKED',
              message: gate.messageBn || 'এই মুহূর্তে SMS পাঠানো বন্ধ আছে।',
            });
            return;
          }
        }
      }

      const txRes = await runTransaction(db, async (tx) => {
        const [campSnap, uSnap] = await Promise.all([tx.get(campRef), tx.get(userRef)]);
        if (!campSnap.exists()) return { ok: false as const, status: 404, message: 'ক্যাম্পেইন পাওয়া যায়নি।' };
        const camp = campSnap.data();
        const campTid = normalizeTenantId(camp.tenantId);
        if (camp.userId !== actor.uid) return { ok: false as const, status: 403, message: 'অনুমোদিত নয়।' };
        if (camp.status !== 'reduced_pending_confirm') {
          return { ok: false as const, status: 400, message: 'এই ক্যাম্পেইনটি নিশ্চিতকরণের অপেক্ষায় নেই।' };
        }

        const proposedCount = Math.max(1, Number(camp.proposedReducedCount || 0));
        const allRecipients = Array.isArray(camp.recipientsSnapshot)
          ? (camp.recipientsSnapshot as Array<{
              phone: string;
              name: string;
              renderedText: string;
              encoding: 'gsm' | 'unicode';
              charCount: number;
              parts: number;
            }>)
          : [];
        const trimmed = allRecipients.slice(0, proposedCount);
        if (trimmed.length === 0) {
          return { ok: false as const, status: 400, message: 'প্রাপকের তালিকা খালি।' };
        }

        const singleUserMode = Boolean(camp.singleUserMode);
        const newParts = trimmed.reduce((sum, r) => sum + Math.max(1, Number(r.parts || 1)), 0);
        const prevReserved = Number(camp.reservedParts || 0);
        const refundDiff = !singleUserMode && prevReserved > newParts ? prevReserved - newParts : 0;
        const mode = camp.mode === 'scheduled' ? 'scheduled' : 'now';

        if (refundDiff > 0 && uSnap.exists()) {
          const curBal = Number(uSnap.data().smsBalance || 0);
          const nextBal = curBal + refundDiff;
          tx.update(userRef, { smsBalance: nextBal, updatedAt: serverTimestamp() });
          tx.set(doc(db, 'wallets', actor.uid, 'ledger', randomDocId('red')), {
            tenantId: campTid,
            userId: actor.uid,
            type: 'credit',
            amount: refundDiff,
            balanceAfter: nextBal,
            reason: `কম প্রাপকে অনুমোদিত ক্যাম্পেইন সমন্বয় ফেরত: ${String(camp.name || '')}`,
            createdBy: svcUid,
            createdAt: serverTimestamp(),
          });
        }

        tx.update(campRef, {
          status: mode === 'scheduled' ? 'scheduled' : 'queuing',
          totalRecipients: trimmed.length,
          totalParts: newParts,
          reservedParts: singleUserMode ? 0 : newParts,
          pendingCount: mode === 'now' ? trimmed.length : 0,
          recipientsSnapshot: trimmed,
          updatedAt: serverTimestamp(),
        });

        return {
          ok: true as const,
          mode,
          campTid,
          trimmed,
          campaignName: String(camp.name || 'ক্যাম্পেইন'),
          userName: String(camp.userName || 'গ্রাহক'),
          refundDiff,
        };
      });

      if (!txRes.ok) {
        res.status(txRes.status).json({ ok: false, errorCode: 'CONFIRM_FAILED', message: txRes.message });
        return;
      }

      if (txRes.mode === 'now') {
        await queueCampaignMessages({
          db,
          svcUid,
          campaignId,
          campaignName: txRes.campaignName,
          userId: actor.uid,
          userName: txRes.userName,
          tenantId: txRes.campTid,
          recipients: txRes.trimmed,
        });
      }

      res.json({
        ok: true,
        message:
          txRes.refundDiff > 0
            ? `${txRes.trimmed.length} জন প্রাপকের জন্য ক্যাম্পেইন নিশ্চিত হয়েছে এবং অতিরিক্ত ${txRes.refundDiff} SMS ফেরত দেওয়া হয়েছে।`
            : `${txRes.trimmed.length} জন প্রাপকের জন্য ক্যাম্পেইন নিশ্চিত হয়েছে।`,
      });
    } catch {
      res.status(500).json({ ok: false, errorCode: 'CONFIRM_ERROR', message: 'নিশ্চিত করা সম্ভব হয়নি।' });
    }
  });

  app.post('/api/customer/campaigns/:id/decline-reduce', async (req, res) => {
    const actor = await authenticateMerchantOrOwner(req, res);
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
        if (!campSnap.exists()) return { ok: false as const, status: 404, message: 'ক্যাম্পেইন পাওয়া যায়নি।' };
        const camp = campSnap.data();
        if (camp.userId !== actor.uid) return { ok: false as const, status: 403, message: 'অনুমোদিত নয়।' };
        if (camp.status !== 'reduced_pending_confirm' && camp.status !== 'pending_approval') {
          return { ok: false as const, status: 400, message: 'এই ক্যাম্পেইনটি বাতিলযোগ্য অবস্থায় নেই।' };
        }

        const singleUserMode = Boolean(camp.singleUserMode);
        const reserved = Number(camp.reservedParts || 0);
        const userRef = doc(db, 'users', actor.uid);
        const uSnap = await tx.get(userRef);

        tx.update(campRef, {
          status: 'cancelled',
          reservedParts: 0,
          cancelledAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });

        if (!singleUserMode && reserved > 0 && uSnap.exists()) {
          const curBal = Number(uSnap.data().smsBalance || 0);
          const nextBal = curBal + reserved;
          tx.update(userRef, { smsBalance: nextBal, updatedAt: serverTimestamp() });
          tx.set(doc(db, 'wallets', actor.uid, 'ledger', randomDocId('dec')), {
            tenantId: normalizeTenantId(camp.tenantId),
            userId: actor.uid,
            type: 'credit',
            amount: reserved,
            balanceAfter: nextBal,
            reason: `পর্যালোচনাধীন ক্যাম্পেইন বাতিল ফেরত: ${String(camp.name || '')}`,
            createdBy: svcUid,
            createdAt: serverTimestamp(),
          });
        }
        return { ok: true as const, refunded: singleUserMode ? 0 : reserved };
      });

      if (!txRes.ok) {
        res.status(txRes.status).json({ ok: false, errorCode: 'DECLINE_FAILED', message: txRes.message });
        return;
      }

      res.json({
        ok: true,
        message:
          txRes.refunded > 0
            ? `ক্যাম্পেইন বাতিল করা হয়েছে এবং ${txRes.refunded} SMS ওয়ালেটে ফেরত দেওয়া হয়েছে।`
            : 'ক্যাম্পেইন বাতিল করা হয়েছে।',
      });
    } catch {
      res.status(500).json({ ok: false, errorCode: 'DECLINE_ERROR', message: 'বাতিল করা সম্ভব হয়নি।' });
    }
  });

  // ---------------------------------------------------------------------------
  // 5. SUPER ADMIN — ABUSE SETTINGS, CUSTOMER LIMITS, GLOBAL OPT-OUT & APPROVAL QUEUE
  // ---------------------------------------------------------------------------
  app.get('/api/admin/abuse/settings', async (req, res) => {
    const admin = await requireAdminActorOrSend(req, res, firebaseConfig, getBackendService, {
      anyOfPermissions: ['manageBlockedWordsOptOut', 'campaignApproval', 'viewCustomers'],
    });
    if (!admin) return;

    try {
      const { db } = await getBackendService();
      const settings = await getEffectiveAbuseSettingsForTenant(db, admin.tenantId);
      res.json({ ok: true, settings });
    } catch {
      res.status(500).json({ ok: false, errorCode: 'LOAD_FAILED', message: 'সেটিংস লোড করা যায়নি।' });
    }
  });

  app.post('/api/admin/abuse/settings', async (req, res) => {
    const admin = await requireAdminActorOrSend(req, res, firebaseConfig, getBackendService, {
      permission: 'manageBlockedWordsOptOut',
    });
    if (!admin) return;

    const body = req.body ?? {};
    const posInt = (v: unknown, fb: number, min = 1, max = 5_000_000) => {
      const n = Number(v);
      return Number.isFinite(n) && n >= min ? Math.min(max, Math.floor(n)) : fb;
    };

    const blockedWords: string[] = Array.isArray(body.blockedWords)
      ? Array.from(
          new Set<string>(
            body.blockedWords
              .map((w: unknown) => String(w || '').normalize('NFC').trim().slice(0, 80))
              .filter(Boolean)
          )
        ).slice(0, 500)
      : [];

    const nextSettings: GlobalAbuseSettingsData = {
      defaultMaxCampaignPartsPerDay: posInt(
        body.defaultMaxCampaignPartsPerDay,
        DEFAULT_GLOBAL_ABUSE_SETTINGS.defaultMaxCampaignPartsPerDay
      ),
      defaultMaxRecipientsPerCampaign: posInt(
        body.defaultMaxRecipientsPerCampaign,
        DEFAULT_GLOBAL_ABUSE_SETTINGS.defaultMaxRecipientsPerCampaign
      ),
      defaultMaxIdenticalCampaignPerHour: posInt(
        body.defaultMaxIdenticalCampaignPerHour,
        DEFAULT_GLOBAL_ABUSE_SETTINGS.defaultMaxIdenticalCampaignPerHour
      ),
      defaultMaxOtpPartsPerDay: posInt(
        body.defaultMaxOtpPartsPerDay,
        DEFAULT_GLOBAL_ABUSE_SETTINGS.defaultMaxOtpPartsPerDay
      ),
      newCustomerApprovalEnabled: Boolean(body.newCustomerApprovalEnabled),
      minAccountAgeDays: posInt(body.minAccountAgeDays, 7, 0, 3650),
      minTotalSentCount: posInt(body.minTotalSentCount, 500, 0, 1_000_000),
      approvalRecipientThreshold: posInt(body.approvalRecipientThreshold, 200, 1, 500_000),
      blockedWords,
      invalidRateWarningThresholdPct: posInt(body.invalidRateWarningThresholdPct, 30, 1, 100),
      invalidRateMinSends24h: posInt(body.invalidRateMinSends24h, 100, 1, 100_000),
      autoSuspendOnInvalidRate: Boolean(body.autoSuspendOnInvalidRate),
      cooldownHours: posInt(body.cooldownHours, 24, 1, 720),
    };

    try {
      const { db } = await getBackendService();
      let savedSettings = nextSettings;
      if (admin.tenantId) {
        const platformSettings = await loadGlobalAbuseSettings(db, null);
        savedSettings = enforcePlatformAbuseFloor(platformSettings, nextSettings);
        await setTenantSettingDoc(db, admin.tenantId, 'abuseProtection', {
          ...savedSettings,
          updatedAt: serverTimestamp(),
        });
      } else {
        await setTenantSettingDoc(db, null, 'abuseProtection', {
          ...savedSettings,
          updatedAt: serverTimestamp(),
        });
      }

      await writeAdminAudit(db, {
        tenantId: admin.tenantId,
        category: 'abuse',
        action: 'abuse_settings_updated',
        detailBn: `অপব্যবহার সুরক্ষা নিয়ম আপডেট করা হয়েছে (দৈনিক ক্যাম্পেইন: ${savedSettings.defaultMaxCampaignPartsPerDay}, OTP: ${savedSettings.defaultMaxOtpPartsPerDay}, ব্লক শব্দ: ${savedSettings.blockedWords.length}টি)।`,
        targetId: 'abuseProtection',
        actorRole: admin.isOwner ? 'owner' : 'staff',
        adminUid: admin.uid,
        adminName: admin.name,
        adminEmail: admin.email,
      });

      res.json({ ok: true, settings: savedSettings, message: 'সুরক্ষা নিয়ম সংরক্ষিত হয়েছে।' });
    } catch {
      res.status(500).json({ ok: false, errorCode: 'SAVE_FAILED', message: 'সেটিংস সংরক্ষণ করা যায়নি।' });
    }
  });

  app.get('/api/admin/abuse/customers-usage', async (req, res) => {
    const admin = await requireAdminActorOrSend(req, res, firebaseConfig, getBackendService, {
      anyOfPermissions: ['viewCustomers', 'manageBlockedWordsOptOut', 'campaignApproval'],
    });
    if (!admin) return;

    try {
      const { db } = await getBackendService();
      const todayKey = getTodayDhakaDateKey();
      const [msgSnap, limitsSnap] = await Promise.all([
        admin.tenantId
          ? getDocs(query(collection(db, 'messages'), where('tenantId', '==', admin.tenantId), limit(3000)))
          : getDocs(query(collection(db, 'messages'), limit(3000))),
        admin.tenantId
          ? getDocs(
              query(collection(db, 'customerAbuseLimits'), where('tenantId', '==', admin.tenantId), limit(500))
            )
          : getDocs(query(collection(db, 'customerAbuseLimits'), limit(500))),
      ]);

      const usageByUser: Record<string, { campaignPartsToday: number; otpPartsToday: number }> = {};
      for (const d of msgSnap.docs) {
        const m = d.data();
        if (!evaluateTenantBoundary(admin.tenantId, m.tenantId).allowed) continue;
        const uid = String(m.userId || '');
        if (!uid) continue;
        const ms = toMillisSafe(m.createdAt);
        if (ms === null || getTodayDhakaDateKey(ms) !== todayKey) continue;
        const parts = typeof m.parts === 'number' && m.parts > 0 ? Math.floor(m.parts) : 1;
        const t = resolveMessageType({
          smsType: m.smsType as SmsType | undefined,
          priority: m.priority as MessagePriority | undefined,
          campaignId: typeof m.campaignId === 'string' ? m.campaignId : null,
        });
        if (!usageByUser[uid]) usageByUser[uid] = { campaignPartsToday: 0, otpPartsToday: 0 };
        if (t === 'otp' || t === 'alert') usageByUser[uid].otpPartsToday += parts;
        else usageByUser[uid].campaignPartsToday += parts;
      }

      const overridesByUser: Record<string, CustomerAbuseOverrideData> = {};
      for (const d of limitsSnap.docs) {
        const data = d.data();
        if (!evaluateTenantBoundary(admin.tenantId, data.tenantId).allowed) continue;
        overridesByUser[d.id] = {
          maxCampaignPartsPerDay: Number(data.maxCampaignPartsPerDay || 0),
          maxRecipientsPerCampaign: Number(data.maxRecipientsPerCampaign || 0),
          maxIdenticalCampaignPerHour: Number(data.maxIdenticalCampaignPerHour || 0),
          maxOtpPartsPerDay: Number(data.maxOtpPartsPerDay || 0),
          unlimited: Boolean(data.unlimited),
          isTrustedCustomer: Boolean(data.isTrustedCustomer),
          sendingSuspended: Boolean(data.sendingSuspended),
          sendingSuspendedReasonBn:
            typeof data.sendingSuspendedReasonBn === 'string' ? data.sendingSuspendedReasonBn : null,
        };
      }

      res.json({ ok: true, usageByUser, overridesByUser });
    } catch {
      res.status(500).json({ ok: false, errorCode: 'USAGE_LOAD_FAILED', message: 'ব্যবহারের তথ্য লোড করা যায়নি।' });
    }
  });

  app.post('/api/admin/abuse/customers/:uid', async (req, res) => {
    const admin = await requireAdminActorOrSend(req, res, firebaseConfig, getBackendService, {
      permission: 'manageBlockedWordsOptOut',
    });
    if (!admin) return;

    const targetUid = String(req.params.uid || '').trim();
    if (!/^[a-zA-Z0-9_-]{1,128}$/.test(targetUid)) {
      res.status(400).json({ ok: false, errorCode: 'INVALID_ID', message: 'সঠিক গ্রাহক ID নয়।' });
      return;
    }

    const nonNeg = (v: unknown) => {
      const n = Number(v);
      return Number.isFinite(n) && n > 0 ? Math.min(5_000_000, Math.floor(n)) : 0;
    };

    const body = req.body ?? {};
    const unlimited = Boolean(body.unlimited);
    const isTrustedCustomer = Boolean(body.isTrustedCustomer);
    const sendingSuspended = Boolean(body.sendingSuspended);
    const auditReasonCheck = validateMandatoryReason(
      body.reason ?? body.sendingSuspendedReasonBn,
      4
    );
    if (!auditReasonCheck.ok) {
      res.status(400).json({
        ok: false,
        errorCode: 'REASON_REQUIRED',
        message: auditReasonCheck.errorBn,
      });
      return;
    }
    const sendingSuspendedReasonBn =
      typeof body.sendingSuspendedReasonBn === 'string' && body.sendingSuspendedReasonBn.trim()
        ? body.sendingSuspendedReasonBn.trim().slice(0, 240)
        : sendingSuspended
          ? 'অ্যাডমিন কর্তৃক SMS পাঠানো সাময়িকভাবে স্থগিত করা হয়েছে।'
          : null;

    const payload = {
      userId: targetUid,
      maxCampaignPartsPerDay: nonNeg(body.maxCampaignPartsPerDay),
      maxRecipientsPerCampaign: nonNeg(body.maxRecipientsPerCampaign),
      maxIdenticalCampaignPerHour: nonNeg(body.maxIdenticalCampaignPerHour),
      maxOtpPartsPerDay: nonNeg(body.maxOtpPartsPerDay),
      unlimited,
      isTrustedCustomer,
      sendingSuspended,
      sendingSuspendedReasonBn,
      updatedAt: serverTimestamp(),
    };

    try {
      const { db } = await getBackendService();
      const [prevOverride, userSnap] = await Promise.all([
        loadCustomerAbuseOverride(db, targetUid),
        getDoc(doc(db, 'users', targetUid)),
      ]);
      if (!userSnap.exists()) {
        res.status(404).json({ ok: false, errorCode: 'NOT_FOUND', message: 'গ্রাহক পাওয়া যায়নি।' });
        return;
      }

      const userData = userSnap.data();
      if (!evaluateTenantBoundary(admin.tenantId, userData.tenantId).allowed) {
        await recordCrossTenantProbeAnd404(db, res, {
          actorUid: admin.uid,
          actorEmail: admin.email,
          actorTenantId: admin.tenantId,
          targetResource: `users/${targetUid}`,
          targetTenantId: normalizeTenantId(userData.tenantId),
        });
        return;
      }
      const targetTenantId = normalizeTenantId(userData.tenantId);

      await setDoc(
        doc(db, 'customerAbuseLimits', targetUid),
        {
          ...payload,
          tenantId: targetTenantId,
        },
        { merge: true }
      );

      const custName = String(userData.name || userData.email || targetUid);

      const notes: string[] = [];
      if (prevOverride.isTrustedCustomer !== isTrustedCustomer) {
        notes.push(isTrustedCustomer ? 'বিশ্বস্ত গ্রাহক ব্যাজ চালু' : 'বিশ্বস্ত গ্রাহক ব্যাজ বন্ধ');
      }
      if (prevOverride.unlimited !== unlimited) {
        notes.push(unlimited ? 'সীমাহীন সীমা চালু' : 'সীমাহীন সীমা বন্ধ');
      }
      if (prevOverride.sendingSuspended !== sendingSuspended) {
        notes.push(sendingSuspended ? 'প্রেরণ সাময়িক স্থগিত' : 'প্রেরণ স্থগিতাদেশ প্রত্যাহার');
        await setDoc(doc(db, 'customerNotifications', randomDocId('cn')), {
          tenantId: targetTenantId,
          userId: targetUid,
          type: 'account_status',
          titleBn: sendingSuspended ? 'SMS পাঠানো স্থগিত' : 'SMS পাঠানো পুনরায় চালু',
          messageBn: sendingSuspended
            ? 'আপনার অ্যাকাউন্ট থেকে SMS পাঠানো সাময়িকভাবে স্থগিত করা হয়েছে। সহায়তার জন্য সাপোর্ট টিকিট খুলুন।'
            : 'আপনার অ্যাকাউন্টের SMS পাঠানো পুনরায় চালু করা হয়েছে।',
          targetTab: 'support',
          isRead: false,
          createdAt: serverTimestamp(),
          readAt: null,
        });
      }

      await writeAdminAudit(db, {
        tenantId: admin.tenantId,
        category: 'abuse',
        action: 'customer_abuse_limits_updated',
        detailBn: `${custName}-এর প্রেরণ সীমা ও অবস্থা আপডেট করা হয়েছে${notes.length > 0 ? ` (${notes.join(', ')})` : ''}।`,
        reason: auditReasonCheck.value,
        targetId: targetUid,
        targetLabel: custName,
        beforeValue: `দৈনিক:${prevOverride.maxCampaignPartsPerDay || 'ডিফল্ট'}/OTP:${prevOverride.maxOtpPartsPerDay || 'ডিফল্ট'}/স্থগিত:${prevOverride.sendingSuspended ? 'হ্যাঁ' : 'না'}`,
        afterValue: `দৈনিক:${payload.maxCampaignPartsPerDay || 'ডিফল্ট'}/OTP:${payload.maxOtpPartsPerDay || 'ডিফল্ট'}/স্থগিত:${sendingSuspended ? 'হ্যাঁ' : 'না'}`,
        actorRole: admin.isOwner ? 'owner' : 'staff',
        adminUid: admin.uid,
        adminName: admin.name,
        adminEmail: admin.email,
      });

      res.json({ ok: true, message: 'গ্রাহকের প্রেরণ সীমা আপডেট হয়েছে।' });
    } catch {
      res.status(500).json({ ok: false, errorCode: 'UPDATE_FAILED', message: 'আপডেট করা যায়নি।' });
    }
  });

  app.get('/api/admin/abuse/opt-outs', async (req, res) => {
    const admin = await requireAdminActorOrSend(req, res, firebaseConfig, getBackendService, {
      anyOfPermissions: ['manageBlockedWordsOptOut', 'campaignApproval'],
    });
    if (!admin) return;

    try {
      const { db } = await getBackendService();
      const snap = admin.tenantId
        ? await getDocs(
            query(collection(db, 'globalOptOuts'), where('tenantId', '==', admin.tenantId), limit(500))
          )
        : await getDocs(query(collection(db, 'globalOptOuts'), limit(500)));
      const items = snap.docs
        .filter((d) => evaluateTenantBoundary(admin.tenantId, d.data().tenantId).allowed)
        .map((d) => {
          const data = d.data();
          return {
            id: d.id,
            maskedPhone: String(data.maskedPhone || ''),
            reason: typeof data.reason === 'string' ? data.reason : null,
            addedByName: String(data.addedByName || 'অ্যাডমিন'),
            createdAtMs: toMillisSafe(data.createdAt),
          };
        })
        .sort((a, b) => (b.createdAtMs ?? 0) - (a.createdAtMs ?? 0));

      res.json({ ok: true, items });
    } catch {
      res.status(500).json({ ok: false, errorCode: 'LOAD_FAILED', message: 'তালিকা লোড করা যায়নি।' });
    }
  });

  app.post('/api/admin/abuse/opt-outs', async (req, res) => {
    const admin = await requireAdminActorOrSend(req, res, firebaseConfig, getBackendService, {
      permission: 'manageBlockedWordsOptOut',
    });
    if (!admin) return;

    const phoneRaw = typeof req.body?.phone === 'string' ? req.body.phone.trim() : '';
    const reason =
      typeof req.body?.reason === 'string' && req.body.reason.trim()
        ? req.body.reason.trim().slice(0, 160)
        : null;

    const phoneCheck = canonicalizeBdPhone(phoneRaw);
    if (!phoneCheck.valid) {
      res.status(400).json({
        ok: false,
        errorCode: 'INVALID_PHONE',
        message: 'সঠিক বাংলাদেশী নম্বর লিখুন (যেমন: 01712345678)।',
      });
      return;
    }

    const norm = normalizeBdDigits(phoneCheck.normalized);
    const phoneHash = sha256HexPrompt08(norm);
    const maskedPhone = maskBdPhoneForDisplay(norm);
    const entryId = admin.tenantId
      ? `opt_${admin.tenantId.slice(0, 8)}_${phoneHash.slice(0, 24)}`
      : `opt_${phoneHash.slice(0, 32)}`;

    try {
      const { db } = await getBackendService();
      await setDoc(doc(db, 'globalOptOuts', entryId), {
        tenantId: admin.tenantId,
        phoneHash,
        maskedPhone,
        reason,
        addedBy: admin.uid,
        addedByName: admin.name,
        createdAt: serverTimestamp(),
      });

      await writeAdminAudit(db, {
        tenantId: admin.tenantId,
        category: 'abuse',
        action: 'global_opt_out_added',
        detailBn: `গ্লোবাল Opt-Out তালিকায় ${maskedPhone} যোগ করা হয়েছে।`,
        reason,
        targetId: entryId,
        actorRole: admin.isOwner ? 'owner' : 'staff',
        adminUid: admin.uid,
        adminName: admin.name,
        adminEmail: admin.email,
      });

      res.status(201).json({ ok: true, id: entryId, maskedPhone, message: 'গ্লোবাল Opt-Out তালিকায় যুক্ত হয়েছে।' });
    } catch {
      res.status(500).json({ ok: false, errorCode: 'SAVE_FAILED', message: 'যোগ করা যায়নি।' });
    }
  });

  app.delete('/api/admin/abuse/opt-outs/:id', async (req, res) => {
    const admin = await requireAdminActorOrSend(req, res, firebaseConfig, getBackendService, {
      permission: 'manageBlockedWordsOptOut',
    });
    if (!admin) return;

    const entryId = String(req.params.id || '').trim();
    if (!/^[a-zA-Z0-9_-]{1,128}$/.test(entryId)) {
      res.status(400).json({ ok: false, errorCode: 'INVALID_ID', message: 'সঠিক ID নয়।' });
      return;
    }

    try {
      const { db } = await getBackendService();
      const ref = doc(db, 'globalOptOuts', entryId);
      const snap = await getDoc(ref);
      if (!snap.exists()) {
        res.status(404).json({ ok: false, errorCode: 'NOT_FOUND', message: 'তালিকায় পাওয়া যায়নি।' });
        return;
      }
      if (!evaluateTenantBoundary(admin.tenantId, snap.data().tenantId).allowed) {
        await recordCrossTenantProbeAnd404(db, res, {
          actorUid: admin.uid,
          actorEmail: admin.email,
          actorTenantId: admin.tenantId,
          targetResource: `globalOptOuts/${entryId}`,
          targetTenantId: normalizeTenantId(snap.data().tenantId),
        });
        return;
      }
      const maskedPhone = String(snap.data().maskedPhone || entryId);
      await deleteDoc(ref);

      await writeAdminAudit(db, {
        tenantId: admin.tenantId,
        category: 'abuse',
        action: 'global_opt_out_removed',
        detailBn: `গ্লোবাল Opt-Out তালিকা থেকে ${maskedPhone} অপসারণ করা হয়েছে।`,
        targetId: entryId,
        actorRole: admin.isOwner ? 'owner' : 'staff',
        adminUid: admin.uid,
        adminName: admin.name,
        adminEmail: admin.email,
      });

      res.json({ ok: true, message: 'তালিকা থেকে অপসারণ করা হয়েছে।' });
    } catch {
      res.status(500).json({ ok: false, errorCode: 'DELETE_FAILED', message: 'অপসারণ করা যায়নি।' });
    }
  });

  // Campaign Review Actions (Approve, Reject + Full Refund, Propose Reduced Count)
  app.post('/api/admin/campaigns/:id/approve', async (req, res) => {
    const admin = await requireAdminActorOrSend(req, res, firebaseConfig, getBackendService, {
      permission: 'campaignApproval',
    });
    if (!admin) return;

    const campaignId = String(req.params.id || '').trim();
    if (!/^[a-zA-Z0-9_-]{1,128}$/.test(campaignId)) {
      res.status(400).json({ ok: false, errorCode: 'INVALID_ID', message: 'সঠিক ক্যাম্পেইন ID নয়।' });
      return;
    }

    try {
      const { db, uid: svcUid } = await getBackendService();
      const campRef = doc(db, 'campaigns', campaignId);
      const claim = await runTransaction(db, async (tx) => {
        const snap = await tx.get(campRef);
        if (!snap.exists()) return { ok: false as const, status: 404, message: 'ক্যাম্পেইন পাওয়া যায়নি।' };
        const d = snap.data();
        const campTid = normalizeTenantId(d.tenantId);
        if (!evaluateTenantBoundary(admin.tenantId, campTid).allowed) {
          return { ok: false as const, crossTenant: true as const, targetTenantId: campTid };
        }
        if (d.status !== 'pending_approval') {
          return { ok: false as const, status: 400, message: 'শুধুমাত্র অনুমোদনের অপেক্ষমাণ ক্যাম্পেইন অনুমোদন করা যাবে।' };
        }
        const mode = d.mode === 'scheduled' ? 'scheduled' : 'now';
        const recipients = Array.isArray(d.recipientsSnapshot) ? d.recipientsSnapshot : [];
        tx.update(campRef, {
          status: mode === 'scheduled' ? 'scheduled' : 'queuing',
          approvedBy: admin.uid,
          updatedAt: serverTimestamp(),
        });
        return {
          ok: true as const,
          mode,
          campTid,
          recipients,
          userId: String(d.userId || ''),
          userName: String(d.userName || 'গ্রাহক'),
          name: String(d.name || 'ক্যাম্পেইন'),
        };
      });

      if (!claim.ok) {
        if ('crossTenant' in claim && claim.crossTenant) {
          await recordCrossTenantProbeAnd404(db, res, {
            actorUid: admin.uid,
            actorEmail: admin.email,
            actorTenantId: admin.tenantId,
            targetResource: `campaigns/${campaignId}`,
            targetTenantId: claim.targetTenantId,
          });
          return;
        }
        res.status(claim.status).json({ ok: false, errorCode: 'APPROVE_FAILED', message: claim.message });
        return;
      }

      if (claim.mode === 'now' && claim.recipients.length > 0) {
        await queueCampaignMessages({
          db,
          svcUid,
          campaignId,
          campaignName: claim.name,
          userId: claim.userId,
          userName: claim.userName,
          tenantId: claim.campTid,
          recipients: claim.recipients,
        });
      }

      await setDoc(doc(db, 'customerNotifications', randomDocId('cn')), {
        tenantId: claim.campTid,
        userId: claim.userId,
        type: 'campaign_review',
        titleBn: 'ক্যাম্পেইন অনুমোদিত হয়েছে',
        messageBn: `আপনার "${claim.name}" ক্যাম্পেইনটি অনুমোদিত হয়েছে এবং ${claim.mode === 'scheduled' ? 'শিডিউল অনুযায়ী কিউ হবে' : 'SMS কিউতে পাঠানো হয়েছে'}।`,
        targetTab: 'campaigns',
        isRead: false,
        createdAt: serverTimestamp(),
        readAt: null,
      });

      await writeAdminAudit(db, {
        tenantId: admin.tenantId,
        category: 'abuse',
        action: 'campaign_approved',
        detailBn: `${claim.userName}-এর "${claim.name}" ক্যাম্পেইন অনুমোদন করা হয়েছে।`,
        targetId: campaignId,
        actorRole: admin.isOwner ? 'owner' : 'staff',
        adminUid: admin.uid,
        adminName: admin.name,
        adminEmail: admin.email,
      });

      res.json({ ok: true, message: 'ক্যাম্পেইন অনুমোদিত এবং কিউ করা হয়েছে।' });
    } catch {
      res.status(500).json({ ok: false, errorCode: 'APPROVE_ERROR', message: 'অনুমোদন করা যায়নি।' });
    }
  });

  app.post('/api/admin/campaigns/:id/reject', async (req, res) => {
    const admin = await requireAdminActorOrSend(req, res, firebaseConfig, getBackendService, {
      permission: 'campaignApproval',
    });
    if (!admin) return;

    const campaignId = String(req.params.id || '').trim();
    const reasonCheck = validateMandatoryReason(req.body?.reason, 4);
    if (!/^[a-zA-Z0-9_-]{1,128}$/.test(campaignId)) {
      res.status(400).json({ ok: false, errorCode: 'INVALID_ID', message: 'সঠিক ক্যাম্পেইন ID নয়।' });
      return;
    }
    if (!reasonCheck.ok) {
      res.status(400).json({ ok: false, errorCode: 'REASON_REQUIRED', message: reasonCheck.errorBn });
      return;
    }
    const reason = reasonCheck.value;

    try {
      const { db, uid: svcUid } = await getBackendService();
      const campRef = doc(db, 'campaigns', campaignId);
      const txRes = await runTransaction(db, async (tx) => {
        const snap = await tx.get(campRef);
        if (!snap.exists()) return { ok: false as const, status: 404, message: 'ক্যাম্পেইন পাওয়া যায়নি।' };
        const d = snap.data();
        const campTid = normalizeTenantId(d.tenantId);
        if (!evaluateTenantBoundary(admin.tenantId, campTid).allowed) {
          return { ok: false as const, crossTenant: true as const, targetTenantId: campTid };
        }
        if (d.status !== 'pending_approval' && d.status !== 'reduced_pending_confirm') {
          return { ok: false as const, status: 400, message: 'এই ক্যাম্পেইনটি পর্যালোচনার অবস্থায় নেই।' };
        }
        const ownerId = String(d.userId || '');
        const singleUserMode = Boolean(d.singleUserMode);
        const reserved = Number(d.reservedParts || 0);
        const userRef = doc(db, 'users', ownerId);
        const uSnap = await tx.get(userRef);

        tx.update(campRef, {
          status: 'rejected',
          rejectionReasonBn: reason,
          reservedParts: 0,
          pendingCount: 0,
          approvedBy: admin.uid,
          updatedAt: serverTimestamp(),
        });

        if (!singleUserMode && reserved > 0 && uSnap.exists()) {
          const curBal = Number(uSnap.data().smsBalance || 0);
          const nextBal = curBal + reserved;
          tx.update(userRef, { smsBalance: nextBal, updatedAt: serverTimestamp() });
          tx.set(doc(db, 'wallets', ownerId, 'ledger', randomDocId('rej')), {
            tenantId: campTid,
            userId: ownerId,
            type: 'credit',
            amount: reserved,
            balanceAfter: nextBal,
            reason: `ক্যাম্পেইন প্রত্যাখ্যাত ফেরত: ${String(d.name || '')}`,
            createdBy: svcUid,
            createdAt: serverTimestamp(),
          });
        }

        return {
          ok: true as const,
          campTid,
          ownerId,
          userName: String(d.userName || 'গ্রাহক'),
          name: String(d.name || 'ক্যাম্পেইন'),
          refunded: singleUserMode ? 0 : reserved,
        };
      });

      if (!txRes.ok) {
        if ('crossTenant' in txRes && txRes.crossTenant) {
          await recordCrossTenantProbeAnd404(db, res, {
            actorUid: admin.uid,
            actorEmail: admin.email,
            actorTenantId: admin.tenantId,
            targetResource: `campaigns/${campaignId}`,
            targetTenantId: txRes.targetTenantId,
          });
          return;
        }
        res.status(txRes.status).json({ ok: false, errorCode: 'REJECT_FAILED', message: txRes.message });
        return;
      }

      await setDoc(doc(db, 'customerNotifications', randomDocId('cn')), {
        tenantId: txRes.campTid,
        userId: txRes.ownerId,
        type: 'campaign_review',
        titleBn: 'ক্যাম্পেইন প্রত্যাখ্যাত হয়েছে',
        messageBn: `আপনার "${txRes.name}" ক্যাম্পেইনটি প্রত্যাখ্যাত হয়েছে (কারণ: ${reason})${txRes.refunded > 0 ? `। ${txRes.refunded} SMS আপনার ওয়ালেটে ফেরত দেওয়া হয়েছে।` : '।'}`,
        targetTab: 'campaigns',
        isRead: false,
        createdAt: serverTimestamp(),
        readAt: null,
      });

      await writeAdminAudit(db, {
        tenantId: admin.tenantId,
        category: 'abuse',
        action: 'campaign_rejected',
        detailBn: `${txRes.userName}-এর "${txRes.name}" ক্যাম্পেইন প্রত্যাখ্যান করে ${txRes.refunded} SMS ফেরত দেওয়া হয়েছে।`,
        reason,
        targetId: campaignId,
        actorRole: admin.isOwner ? 'owner' : 'staff',
        adminUid: admin.uid,
        adminName: admin.name,
        adminEmail: admin.email,
      });

      res.json({ ok: true, message: 'ক্যাম্পেইন প্রত্যাখ্যাত হয়েছে এবং সম্পূর্ণ ব্যালেন্স ফেরত দেওয়া হয়েছে।' });
    } catch {
      res.status(500).json({ ok: false, errorCode: 'REJECT_ERROR', message: 'প্রত্যাখ্যান করা যায়নি।' });
    }
  });

  app.post('/api/admin/campaigns/:id/propose-reduce', async (req, res) => {
    const admin = await requireAdminActorOrSend(req, res, firebaseConfig, getBackendService, {
      permission: 'campaignApproval',
    });
    if (!admin) return;

    const campaignId = String(req.params.id || '').trim();
    const reducedCount = Math.floor(Number(req.body?.reducedCount || 0));
    if (!/^[a-zA-Z0-9_-]{1,128}$/.test(campaignId)) {
      res.status(400).json({ ok: false, errorCode: 'INVALID_ID', message: 'সঠিক ক্যাম্পেইন ID নয়।' });
      return;
    }

    try {
      const { db } = await getBackendService();
      const campRef = doc(db, 'campaigns', campaignId);
      const snap = await getDoc(campRef);
      if (!snap.exists()) {
        res.status(404).json({ ok: false, errorCode: 'NOT_FOUND', message: 'ক্যাম্পেইন পাওয়া যায়নি।' });
        return;
      }
      const d = snap.data();
      const campTid = normalizeTenantId(d.tenantId);
      if (!evaluateTenantBoundary(admin.tenantId, campTid).allowed) {
        await recordCrossTenantProbeAnd404(db, res, {
          actorUid: admin.uid,
          actorEmail: admin.email,
          actorTenantId: admin.tenantId,
          targetResource: `campaigns/${campaignId}`,
          targetTenantId: campTid,
        });
        return;
      }
      if (d.status !== 'pending_approval') {
        res.status(400).json({ ok: false, errorCode: 'INVALID_STATUS', message: 'শুধুমাত্র অপেক্ষমাণ ক্যাম্পেইনে সংখ্যা কমানো প্রস্তাব করা যাবে।' });
        return;
      }
      const totalRec = Number(d.totalRecipients || 0);
      if (reducedCount < 1 || reducedCount >= totalRec) {
        res.status(400).json({
          ok: false,
          errorCode: 'INVALID_REDUCED_COUNT',
          message: `কম প্রাপক সংখ্যা অবশ্যই ১ থেকে ${Math.max(1, totalRec - 1)}-এর মধ্যে হতে হবে।`,
        });
        return;
      }

      await updateDoc(campRef, {
        status: 'reduced_pending_confirm',
        proposedReducedCount: reducedCount,
        approvedBy: admin.uid,
        updatedAt: serverTimestamp(),
      });

      await setDoc(doc(db, 'customerNotifications', randomDocId('cn')), {
        tenantId: campTid,
        userId: String(d.userId || ''),
        type: 'campaign_review',
        titleBn: 'ক্যাম্পেইন প্রাপক সংখ্যা সমন্বয় প্রস্তাব',
        messageBn: `"${String(d.name || 'ক্যাম্পেইন')}" প্রথম ${reducedCount} জন প্রাপকের জন্য অনুমোদিত হয়েছে। ক্যাম্পেইন পাতায় গিয়ে নিশ্চিত করলে বাকি SMS স্বয়ংক্রিয়ভাবে ফেরত হবে।`,
        targetTab: 'campaigns',
        isRead: false,
        createdAt: serverTimestamp(),
        readAt: null,
      });

      await writeAdminAudit(db, {
        tenantId: admin.tenantId,
        category: 'abuse',
        action: 'campaign_reduced_proposed',
        detailBn: `"${String(d.name || '')}" ক্যাম্পেইন প্রথম ${reducedCount} জনে অনুমোদনের প্রস্তাব পাঠানো হয়েছে।`,
        targetId: campaignId,
        actorRole: admin.isOwner ? 'owner' : 'staff',
        adminUid: admin.uid,
        adminName: admin.name,
        adminEmail: admin.email,
      });

      res.json({ ok: true, message: `প্রথম ${reducedCount} জনের জন্য গ্রাহকের নিশ্চিতকরণের অনুরোধ পাঠানো হয়েছে।` });
    } catch {
      res.status(500).json({ ok: false, errorCode: 'PROPOSE_FAILED', message: 'প্রস্তাব পাঠানো যায়নি।' });
    }
  });

  // ---------------------------------------------------------------------------
  // 6. SUPPORT TICKETS (Customer & Super Admin, hidden in Single-User mode)
  // ---------------------------------------------------------------------------
  app.post('/api/customer/tickets', async (req, res) => {
    const actor = await authenticateMerchantOrOwner(req, res);
    if (!actor) return;

    const categoryRaw = String(req.body?.category || 'other') as SupportTicketCategory;
    const validCategories: SupportTicketCategory[] = ['payment', 'delivery', 'api', 'account', 'other'];
    const category = validCategories.includes(categoryRaw) ? categoryRaw : 'other';
    const subject = typeof req.body?.subject === 'string' ? req.body.subject.trim().slice(0, 140) : '';
    const message = typeof req.body?.message === 'string' ? req.body.message.trim().slice(0, 4000) : '';
    const relatedTicketId =
      typeof req.body?.relatedTicketId === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(req.body.relatedTicketId.trim())
        ? req.body.relatedTicketId.trim()
        : null;

    if (!subject || !message) {
      res.status(400).json({ ok: false, errorCode: 'INVALID_TICKET', message: 'বিষয় এবং বিস্তারিত বার্তা লিখুন।' });
      return;
    }

    try {
      const { db } = await getBackendService();
      const uSnap = await getDoc(doc(db, 'users', actor.uid));
      const userTenantId = uSnap.exists() ? normalizeTenantId(uSnap.data().tenantId) : null;
      const edition = await getEditionModeAndOwner(db, userTenantId);
      if (edition.mode === 'single_user') {
        res.status(403).json({
          ok: false,
          errorCode: 'SINGLE_USER_MODE',
          message: 'Single-User মোডে সাপোর্ট টিকিট বন্ধ আছে।',
        });
        return;
      }

      const uName = uSnap.exists() ? String(uSnap.data().name || actor.email) : actor.email;
      const uEmail = uSnap.exists() ? String(uSnap.data().email || actor.email) : actor.email;

      const ticketId = randomDocId('tkt');
      const msgId = randomDocId('tmsg');
      const safePreview = maskSecretsInText(message).slice(0, 140);

      const batch = writeBatch(db);
      batch.set(doc(db, 'supportTickets', ticketId), {
        tenantId: userTenantId,
        userId: actor.uid,
        userName: uName,
        userEmail: uEmail,
        category,
        subject,
        status: 'open',
        relatedTicketId,
        unreadByAdmin: true,
        unreadByCustomer: false,
        lastMessagePreview: safePreview,
        lastSenderRole: 'customer',
        messageCount: 1,
        closedAt: null,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      batch.set(doc(db, 'supportTickets', ticketId, 'messages', msgId), {
        tenantId: userTenantId,
        ticketId,
        userId: actor.uid,
        senderRole: 'customer',
        senderUid: actor.uid,
        senderName: uName,
        body: message,
        createdAt: serverTimestamp(),
      });
      await batch.commit();

      // Upsert single open-tickets alert for owner
      await setDoc(doc(db, 'ownerAlerts', randomDocId('oa')), {
        tenantId: userTenantId,
        conditionKey: `support_ticket_${ticketId}`,
        type: 'support_ticket',
        severity: 'warning',
        titleBn: 'নতুন সাপোর্ট টিকিট',
        messageBn: `${uName}: "${maskSecretsInText(subject).slice(0, 100)}"`,
        targetTab: 'support',
        status: 'active',
        isRead: false,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
        resolvedAt: null,
      }).catch(() => {});

      res.status(201).json({ ok: true, ticketId, message: 'আপনার সাপোর্ট টিকিট জমা হয়েছে।' });
    } catch {
      res.status(500).json({ ok: false, errorCode: 'TICKET_CREATE_FAILED', message: 'টিকিট তৈরি করা যায়নি।' });
    }
  });

  app.post('/api/customer/tickets/:id/reply', async (req, res) => {
    const actor = await authenticateMerchantOrOwner(req, res);
    if (!actor) return;

    const ticketId = String(req.params.id || '').trim();
    const message = typeof req.body?.message === 'string' ? req.body.message.trim().slice(0, 4000) : '';
    if (!/^[a-zA-Z0-9_-]{1,128}$/.test(ticketId) || !message) {
      res.status(400).json({ ok: false, errorCode: 'INVALID_REPLY', message: 'উত্তরের বার্তা লিখুন।' });
      return;
    }

    try {
      const { db } = await getBackendService();
      const tRef = doc(db, 'supportTickets', ticketId);
      const tSnap = await getDoc(tRef);
      if (!tSnap.exists() || tSnap.data().userId !== actor.uid) {
        res.status(404).json({ ok: false, errorCode: 'NOT_FOUND', message: 'টিকিট পাওয়া যায়নি।' });
        return;
      }

      const td = tSnap.data();
      const ticketTid = normalizeTenantId(td.tenantId);
      const edition = await getEditionModeAndOwner(db, ticketTid);
      if (edition.mode === 'single_user') {
        res.status(403).json({ ok: false, errorCode: 'SINGLE_USER_MODE', message: 'Single-User মোডে সাপোর্ট টিকিট বন্ধ আছে।' });
        return;
      }

      const status = String(td.status || 'open') as SupportTicketStatus;
      const closedAtMs = toMillisSafe(td.closedAt);
      const reopenCheck = canReopenClosedTicket(status, closedAtMs);

      if (!reopenCheck.canReplyDirectly) {
        res.status(400).json({
          ok: false,
          errorCode: 'REOPEN_WINDOW_EXPIRED',
          message: 'বন্ধ হওয়ার ১৪ দিন পর এই টিকিটে সরাসরি উত্তর দেওয়া যাবে না। অনুগ্রহ করে নতুন টিকিট খুলুন।',
        });
        return;
      }

      const senderName = String(td.userName || actor.email);
      const safePreview = maskSecretsInText(message).slice(0, 140);
      const batch = writeBatch(db);
      batch.set(doc(db, 'supportTickets', ticketId, 'messages', randomDocId('tmsg')), {
        tenantId: ticketTid,
        ticketId,
        userId: actor.uid,
        senderRole: 'customer',
        senderUid: actor.uid,
        senderName,
        body: message,
        createdAt: serverTimestamp(),
      });
      batch.update(tRef, {
        status: 'open',
        closedAt: null,
        unreadByAdmin: true,
        unreadByCustomer: false,
        lastMessagePreview: safePreview,
        lastSenderRole: 'customer',
        messageCount: Number(td.messageCount || 1) + 1,
        updatedAt: serverTimestamp(),
      });
      await batch.commit();

      await setDoc(doc(db, 'ownerAlerts', randomDocId('oa')), {
        tenantId: ticketTid,
        conditionKey: `support_reply_${ticketId}_${Date.now()}`,
        type: 'support_ticket',
        severity: 'warning',
        titleBn: 'সাপোর্ট টিকিটে গ্রাহকের উত্তর',
        messageBn: `${senderName}: "${maskSecretsInText(String(td.subject || '')).slice(0, 90)}"`,
        targetTab: 'support',
        status: 'active',
        isRead: false,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
        resolvedAt: null,
      }).catch(() => {});

      res.json({ ok: true, message: 'আপনার উত্তর পাঠানো হয়েছে।' });
    } catch {
      res.status(500).json({ ok: false, errorCode: 'REPLY_FAILED', message: 'উত্তর পাঠানো যায়নি।' });
    }
  });

  app.post('/api/customer/tickets/:id/read', async (req, res) => {
    const actor = await authenticateMerchantOrOwner(req, res);
    if (!actor) return;

    const ticketId = String(req.params.id || '').trim();
    if (!/^[a-zA-Z0-9_-]{1,128}$/.test(ticketId)) {
      res.status(400).json({ ok: false, errorCode: 'INVALID_ID', message: 'সঠিক ID নয়।' });
      return;
    }

    try {
      const { db } = await getBackendService();
      const tRef = doc(db, 'supportTickets', ticketId);
      const tSnap = await getDoc(tRef);
      if (tSnap.exists() && tSnap.data().userId === actor.uid && tSnap.data().unreadByCustomer) {
        await updateDoc(tRef, { unreadByCustomer: false, updatedAt: serverTimestamp() });
      }
      res.json({ ok: true });
    } catch {
      res.status(500).json({ ok: false, errorCode: 'UPDATE_FAILED', message: 'আপডেট করা যায়নি।' });
    }
  });

  app.post('/api/admin/tickets/:id/read', async (req, res) => {
    const admin = await requireAdminActorOrSend(req, res, firebaseConfig, getBackendService, {
      permission: 'replySupportTickets',
    });
    if (!admin) return;

    const ticketId = String(req.params.id || '').trim();
    if (!/^[a-zA-Z0-9_-]{1,128}$/.test(ticketId)) {
      res.status(400).json({ ok: false, errorCode: 'INVALID_ID', message: 'সঠিক ID নয়।' });
      return;
    }

    try {
      const { db } = await getBackendService();
      const tRef = doc(db, 'supportTickets', ticketId);
      const tSnap = await getDoc(tRef);
      if (!tSnap.exists()) {
        res.status(404).json({ ok: false, errorCode: 'NOT_FOUND', message: 'টিকিট পাওয়া যায়নি।' });
        return;
      }
      if (!evaluateTenantBoundary(admin.tenantId, tSnap.data().tenantId).allowed) {
        await recordCrossTenantProbeAnd404(db, res, {
          actorUid: admin.uid,
          actorEmail: admin.email,
          actorTenantId: admin.tenantId,
          targetResource: `supportTickets/${ticketId}`,
          targetTenantId: normalizeTenantId(tSnap.data().tenantId),
        });
        return;
      }
      if (tSnap.data().unreadByAdmin) {
        await updateDoc(tRef, { unreadByAdmin: false, updatedAt: serverTimestamp() });
      }
      res.json({ ok: true });
    } catch {
      res.status(500).json({ ok: false, errorCode: 'UPDATE_FAILED', message: 'আপডেট করা যায়নি।' });
    }
  });

  app.post('/api/admin/tickets/:id/reply', async (req, res) => {
    const admin = await requireAdminActorOrSend(req, res, firebaseConfig, getBackendService, {
      permission: 'replySupportTickets',
    });
    if (!admin) return;

    const ticketId = String(req.params.id || '').trim();
    const message = typeof req.body?.message === 'string' ? req.body.message.trim().slice(0, 4000) : '';
    const nextStatusRaw = req.body?.nextStatus as SupportTicketStatus | undefined;
    const nextStatus: SupportTicketStatus =
      nextStatusRaw === 'closed' || nextStatusRaw === 'open' ? nextStatusRaw : 'replied';

    if (!/^[a-zA-Z0-9_-]{1,128}$/.test(ticketId) || !message) {
      res.status(400).json({ ok: false, errorCode: 'INVALID_REPLY', message: 'উত্তরের বার্তা লিখুন।' });
      return;
    }

    try {
      const { db } = await getBackendService();
      const tRef = doc(db, 'supportTickets', ticketId);
      const tSnap = await getDoc(tRef);
      if (!tSnap.exists()) {
        res.status(404).json({ ok: false, errorCode: 'NOT_FOUND', message: 'টিকিট পাওয়া যায়নি।' });
        return;
      }
      const td = tSnap.data();
      const ticketTid = normalizeTenantId(td.tenantId);
      if (!evaluateTenantBoundary(admin.tenantId, ticketTid).allowed) {
        await recordCrossTenantProbeAnd404(db, res, {
          actorUid: admin.uid,
          actorEmail: admin.email,
          actorTenantId: admin.tenantId,
          targetResource: `supportTickets/${ticketId}`,
          targetTenantId: ticketTid,
        });
        return;
      }
      const adminName = admin.name;
      const safePreview = maskSecretsInText(message).slice(0, 140);

      const batch = writeBatch(db);
      batch.set(doc(db, 'supportTickets', ticketId, 'messages', randomDocId('tmsg')), {
        tenantId: ticketTid,
        ticketId,
        userId: String(td.userId || ''),
        senderRole: 'super_admin',
        senderUid: admin.uid,
        senderName: adminName,
        body: message,
        createdAt: serverTimestamp(),
      });
      batch.update(tRef, {
        status: nextStatus,
        closedAt: nextStatus === 'closed' ? serverTimestamp() : null,
        unreadByAdmin: false,
        unreadByCustomer: true,
        lastMessagePreview: safePreview,
        lastSenderRole: 'super_admin',
        messageCount: Number(td.messageCount || 1) + 1,
        updatedAt: serverTimestamp(),
      });
      batch.set(doc(db, 'customerNotifications', randomDocId('cn')), {
        tenantId: ticketTid,
        userId: String(td.userId || ''),
        type: 'support_reply',
        titleBn: 'সাপোর্ট টিকিটে নতুন উত্তর',
        messageBn: `"${maskSecretsInText(String(td.subject || '')).slice(0, 80)}" টিকিটে সাপোর্ট টিম উত্তর দিয়েছে।`,
        targetTab: 'support',
        isRead: false,
        createdAt: serverTimestamp(),
        readAt: null,
      });
      await batch.commit();

      await writeAdminAudit(db, {
        tenantId: admin.tenantId,
        category: 'support',
        action: 'ticket_replied',
        detailBn: `${String(td.userName || 'গ্রাহক')}-এর সাপোর্ট টিকিটে উত্তর দেওয়া হয়েছে (${nextStatus})।`,
        targetId: ticketId,
        actorRole: admin.isOwner ? 'owner' : 'staff',
        adminUid: admin.uid,
        adminName,
        adminEmail: admin.email,
      });

      res.json({ ok: true, message: 'উত্তর পাঠানো হয়েছে।' });
    } catch {
      res.status(500).json({ ok: false, errorCode: 'REPLY_FAILED', message: 'উত্তর পাঠানো যায়নি।' });
    }
  });

  app.post('/api/admin/tickets/:id/status', async (req, res) => {
    const admin = await requireAdminActorOrSend(req, res, firebaseConfig, getBackendService, {
      permission: 'replySupportTickets',
    });
    if (!admin) return;

    const ticketId = String(req.params.id || '').trim();
    const statusRaw = String(req.body?.status || '') as SupportTicketStatus;
    if (
      !/^[a-zA-Z0-9_-]{1,128}$/.test(ticketId) ||
      (statusRaw !== 'open' && statusRaw !== 'replied' && statusRaw !== 'closed')
    ) {
      res.status(400).json({ ok: false, errorCode: 'INVALID_STATUS', message: 'সঠিক অবস্থা নির্বাচন করুন।' });
      return;
    }

    try {
      const { db } = await getBackendService();
      const tRef = doc(db, 'supportTickets', ticketId);
      const tSnap = await getDoc(tRef);
      if (!tSnap.exists()) {
        res.status(404).json({ ok: false, errorCode: 'NOT_FOUND', message: 'টিকিট পাওয়া যায়নি।' });
        return;
      }
      if (!evaluateTenantBoundary(admin.tenantId, tSnap.data().tenantId).allowed) {
        await recordCrossTenantProbeAnd404(db, res, {
          actorUid: admin.uid,
          actorEmail: admin.email,
          actorTenantId: admin.tenantId,
          targetResource: `supportTickets/${ticketId}`,
          targetTenantId: normalizeTenantId(tSnap.data().tenantId),
        });
        return;
      }

      const prevStatus = String(tSnap.data().status || 'open');
      await updateDoc(tRef, {
        status: statusRaw,
        closedAt: statusRaw === 'closed' ? serverTimestamp() : null,
        unreadByAdmin: false,
        updatedAt: serverTimestamp(),
      });

      await writeAdminAudit(db, {
        tenantId: admin.tenantId,
        category: 'support',
        action: 'ticket_status_changed',
        detailBn: `সাপোর্ট টিকিট (${ticketId}) অবস্থা "${statusRaw}" করা হয়েছে।`,
        targetId: ticketId,
        beforeValue: prevStatus,
        afterValue: statusRaw,
        actorRole: admin.isOwner ? 'owner' : 'staff',
        adminUid: admin.uid,
        adminName: admin.name,
        adminEmail: admin.email,
      });

      res.json({ ok: true, message: 'টিকিটের অবস্থা আপডেট হয়েছে।' });
    } catch {
      res.status(500).json({ ok: false, errorCode: 'STATUS_FAILED', message: 'অবস্থা আপডেট করা যায়নি।' });
    }
  });

  app.post('/api/admin/tickets/:id/internal-note', async (req, res) => {
    const admin = await requireAdminActorOrSend(req, res, firebaseConfig, getBackendService, {
      permission: 'replySupportTickets',
    });
    if (!admin) return;

    const ticketId = String(req.params.id || '').trim();
    const note = typeof req.body?.note === 'string' ? req.body.note.trim().slice(0, 2000) : '';
    if (!/^[a-zA-Z0-9_-]{1,128}$/.test(ticketId) || !note) {
      res.status(400).json({ ok: false, errorCode: 'INVALID_NOTE', message: 'অভ্যন্তরীণ নোট লিখুন।' });
      return;
    }

    try {
      const { db } = await getBackendService();
      const tSnap = await getDoc(doc(db, 'supportTickets', ticketId));
      if (!tSnap.exists()) {
        res.status(404).json({ ok: false, errorCode: 'NOT_FOUND', message: 'টিকিট পাওয়া যায়নি।' });
        return;
      }
      const ticketTid = normalizeTenantId(tSnap.data().tenantId);
      if (!evaluateTenantBoundary(admin.tenantId, ticketTid).allowed) {
        await recordCrossTenantProbeAnd404(db, res, {
          actorUid: admin.uid,
          actorEmail: admin.email,
          actorTenantId: admin.tenantId,
          targetResource: `supportTickets/${ticketId}`,
          targetTenantId: ticketTid,
        });
        return;
      }

      const noteId = randomDocId('tnote');
      await setDoc(doc(db, 'supportInternalNotes', noteId), {
        tenantId: ticketTid,
        ticketId,
        note,
        adminUid: admin.uid,
        adminName: admin.name,
        createdAt: serverTimestamp(),
      });

      // Audit existence ONLY — never store internal note text in audit log or exports
      await writeAdminAudit(db, {
        tenantId: admin.tenantId,
        category: 'support',
        action: 'ticket_internal_note_added',
        detailBn: `সাপোর্ট টিকিট (${ticketId})-এ একটি অভ্যন্তরীণ নোট যোগ করা হয়েছে।`,
        targetId: ticketId,
        actorRole: admin.isOwner ? 'owner' : 'staff',
        adminUid: admin.uid,
        adminName: admin.name,
        adminEmail: admin.email,
      });

      res.status(201).json({ ok: true, noteId, message: 'অভ্যন্তরীণ নোট সংরক্ষিত হয়েছে (শুধুমাত্র অ্যাডমিনের জন্য)।' });
    } catch {
      res.status(500).json({ ok: false, errorCode: 'NOTE_FAILED', message: 'নোট সংরক্ষণ করা যায়নি।' });
    }
  });
}
