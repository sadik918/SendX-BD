// =============================================================================
// Prompt 08 Pure Logic: Delivery Intelligence, Abuse Protection & Support Rules
// =============================================================================

import type { ExtendedSmsStatus, GatewaySimInfo, MessagePriority } from './gatewayRules';
import type { SmsType } from './paymentApiRules';

export const DHAKA_UTC_OFFSET_MS = 6 * 60 * 60 * 1000;
export const LOW_DATA_SAMPLE_THRESHOLD = 20;
export const TOP_FAILING_CUSTOMER_MIN_SENDS = 50;
export const REPEATED_INVALID_MIN_FAILURES = 2;
export const TICKET_REOPEN_WINDOW_DAYS = 14;
export const TICKET_REOPEN_WINDOW_MS = TICKET_REOPEN_WINDOW_DAYS * 24 * 60 * 60 * 1000;

export type FailureCategory =
  | 'network_radio'
  | 'invalid_number'
  | 'bundle_finished'
  | 'cap_reached'
  | 'roaming'
  | 'duplicate_otp_guard'
  | 'opt_out_blocked'
  | 'server_other'
  | 'unknown';

export const FAILURE_CATEGORY_LABELS_BN: Record<FailureCategory, string> = {
  network_radio: 'নেটওয়ার্ক / সিগন্যাল ত্রুটি',
  invalid_number: 'ভুল বা অকার্যকর নম্বর',
  bundle_finished: 'SIM বান্ডেল শেষ',
  cap_reached: 'দৈনিক বা গেটওয়ে সীমা পূর্ণ',
  roaming: 'রোমিং / অপারেটর ব্লক',
  duplicate_otp_guard: 'ডুপ্লিকেট OTP সুরক্ষা',
  opt_out_blocked: 'Opt-Out তালিকাভুক্ত নম্বর',
  server_other: 'সার্ভার / টাইমআউট ত্রুটি',
  unknown: 'অজানা কারণ',
};

export const VALID_FAILURE_CATEGORIES: readonly FailureCategory[] = [
  'network_radio',
  'invalid_number',
  'bundle_finished',
  'cap_reached',
  'roaming',
  'duplicate_otp_guard',
  'opt_out_blocked',
  'server_other',
  'unknown',
] as const;

export function classifyFailureReason(
  reason: string | null | undefined,
  explicitCategory?: string | null
): FailureCategory {
  if (
    explicitCategory &&
    (VALID_FAILURE_CATEGORIES as readonly string[]).includes(explicitCategory) &&
    explicitCategory !== 'unknown'
  ) {
    return explicitCategory as FailureCategory;
  }

  const raw = (reason ?? '').trim().toLowerCase();
  if (!raw) return 'unknown';

  if (
    /invalid|bad.?number|wrong.?number|unknown.?subscriber|unallocated|not.?assigned|number.?format|msisdn|ভুল নম্বর|অকার্যকর|অবৈধ নম্বর|নম্বর সঠিক/.test(
      raw
    )
  ) {
    return 'invalid_number';
  }
  if (/bundle|no.?credit|insufficient.?balance|pack.?empty|out.?of.?sms|বান্ডেল শেষ|ব্যালেন্স শেষ|প্যাক শেষ/.test(raw)) {
    return 'bundle_finished';
  }
  if (/cap.?reached|daily.?limit|rate.?limit|quota|throttl|সীমা পূর্ণ|ক্যাপ/.test(raw)) {
    return 'cap_reached';
  }
  if (/roaming|operator.?block|dnd|barred|blacklisted|spam.?block|রোমিং|অপারেটর ব্লক/.test(raw)) {
    return 'roaming';
  }
  if (/duplicate.?otp|otp.?guard|recently.?sent|ডুপ্লিকেট/.test(raw)) {
    return 'duplicate_otp_guard';
  }
  if (/opt.?out|unsubscribe|অপ্ট-আউট|অপ্ট আউট/.test(raw)) {
    return 'opt_out_blocked';
  }
  if (
    /radio|signal|network|no.?service|airplane|generic.?failure|pdu|carrier|sim.?error|sim.?missing|নেটওয়ার্ক|সিগন্যাল/.test(
      raw
    )
  ) {
    return 'network_radio';
  }
  if (/stuck|server|timeout|timed.?out|claim.?expired|recover|আটকে|টাইমআউট|সার্ভার/.test(raw)) {
    return 'server_other';
  }

  return 'unknown';
}

export function normalizeBdDigits(phone: string | null | undefined): string {
  const digits = (phone ?? '').replace(/\D/g, '');
  if (!digits) return '';
  if (digits.startsWith('8801') && digits.length === 13) {
    return digits.slice(2);
  }
  if (digits.startsWith('1') && digits.length === 10) {
    return `0${digits}`;
  }
  return digits;
}

export type BdPrefixOperator =
  | 'Grameenphone'
  | 'Robi'
  | 'Airtel'
  | 'Banglalink'
  | 'Teletalk'
  | 'অন্যান্য';

export function detectBdOperatorFromPrefix(phone: string | null | undefined): BdPrefixOperator {
  const norm = normalizeBdDigits(phone);
  if (norm.startsWith('017') || norm.startsWith('013')) return 'Grameenphone';
  if (norm.startsWith('018')) return 'Robi';
  if (norm.startsWith('016')) return 'Airtel';
  if (norm.startsWith('019') || norm.startsWith('014')) return 'Banglalink';
  if (norm.startsWith('015')) return 'Teletalk';
  return 'অন্যান্য';
}

export function maskBdPhoneForDisplay(phone: string | null | undefined): string {
  const norm = normalizeBdDigits(phone);
  const raw = norm || (phone ?? '').trim();
  if (!raw) return '***';
  if (raw.length <= 5) {
    return `${raw.slice(0, 1)}***${raw.slice(-1)}`;
  }
  if (raw.length <= 7) {
    return `${raw.slice(0, 2)}***${raw.slice(-2)}`;
  }
  return `${raw.slice(0, 3)}****${raw.slice(-4)}`;
}

// =============================================================================
// Delivery Intelligence Aggregation
// =============================================================================

export type DeliveryRange = 'today' | '7d' | '30d';

export interface IntelligenceMessageInput {
  id: string;
  userId: string;
  userName: string;
  campaignId?: string | null;
  campaignName?: string | null;
  recipient: string;
  smsType?: SmsType | null;
  priority?: MessagePriority | null;
  status: ExtendedSmsStatus;
  parts: number;
  claimedByDeviceId?: string | null;
  claimedByDeviceName?: string | null;
  simSlot?: number | null;
  simNumber?: string | null;
  failureReason?: string | null;
  failureCategory?: string | null;
  createdAtMs: number | null;
  claimedAtMs?: number | null;
  sentAtMs?: number | null;
  deliveredAtMs?: number | null;
}

export interface IntelligenceDeviceInput {
  id: string;
  deviceId: string;
  deviceName: string;
  sims: GatewaySimInfo[];
}

export interface BreakdownBucket {
  key: string;
  label: string;
  subLabel?: string | null;
  total: number;
  sentAndDelivered: number;
  delivered: number;
  failed: number;
  pending: number;
  resolved: number;
  deliveryRatePct: number | null;
  lowData: boolean;
}

export interface FailureBreakdownRow {
  category: FailureCategory;
  labelBn: string;
  count: number;
  sharePct: number;
}

export interface ProblemCustomerRow {
  userId: string;
  userName: string;
  resolved: number;
  failed: number;
  failureRatePct: number;
}

export interface RepeatedInvalidNumberRow {
  maskedPhone: string;
  last4: string;
  prefixOperator: BdPrefixOperator;
  count: number;
}

export interface ProblemCampaignRow {
  campaignId: string;
  campaignName: string;
  userId: string;
  resolved: number;
  sentAndDelivered: number;
  failed: number;
  deliveryRatePct: number | null;
  lowData: boolean;
}

export interface DeliveryIntelligenceResult {
  range: DeliveryRange;
  totalMessages: number;
  sentAndDeliveredCount: number;
  deliveredCount: number;
  failedCount: number;
  pendingCount: number;
  resolvedCount: number;
  deliveryRatePct: number | null;
  lowData: boolean;
  avgClaimToSentSec: number | null;
  avgClaimToSentSampleCount: number;
  byDevice: BreakdownBucket[];
  bySim: BreakdownBucket[];
  byOperatorPrefix: BreakdownBucket[];
  byMessageType: BreakdownBucket[];
  hourlyDhaka: BreakdownBucket[];
  failureBreakdown: FailureBreakdownRow[];
  topFailingCustomers: ProblemCustomerRow[];
  repeatedInvalidNumbers: RepeatedInvalidNumberRow[];
  lowestDeliveryCampaigns: ProblemCampaignRow[];
}

function getDhakaDayStartUtcMs(utcMs: number): number {
  const d = new Date(utcMs + DHAKA_UTC_OFFSET_MS);
  return (
    Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), 0, 0, 0, 0) -
    DHAKA_UTC_OFFSET_MS
  );
}

interface MutableBucket {
  key: string;
  label: string;
  subLabel?: string | null;
  total: number;
  sentAndDelivered: number;
  delivered: number;
  failed: number;
  pending: number;
}

function addMessageToBucket(
  map: Map<string, MutableBucket>,
  key: string,
  label: string,
  status: ExtendedSmsStatus,
  subLabel?: string | null
): void {
  const existing = map.get(key) ?? {
    key,
    label,
    subLabel: subLabel ?? null,
    total: 0,
    sentAndDelivered: 0,
    delivered: 0,
    failed: 0,
    pending: 0,
  };
  existing.total += 1;
  if (status === 'sent' || status === 'delivered') {
    existing.sentAndDelivered += 1;
    if (status === 'delivered') existing.delivered += 1;
  } else if (status === 'failed') {
    existing.failed += 1;
  } else {
    existing.pending += 1;
  }
  map.set(key, existing);
}

function finalizeBuckets(buckets: Iterable<MutableBucket>, sortByVolume = true): BreakdownBucket[] {
  const list: BreakdownBucket[] = [];
  for (const b of buckets) {
    const resolved = b.sentAndDelivered + b.failed;
    const lowData = resolved < LOW_DATA_SAMPLE_THRESHOLD;
    const deliveryRatePct =
      !lowData && resolved > 0 ? Math.round((b.sentAndDelivered / resolved) * 100) : null;
    list.push({
      key: b.key,
      label: b.label,
      subLabel: b.subLabel ?? null,
      total: b.total,
      sentAndDelivered: b.sentAndDelivered,
      delivered: b.delivered,
      failed: b.failed,
      pending: b.pending,
      resolved,
      deliveryRatePct,
      lowData,
    });
  }
  if (sortByVolume) {
    list.sort((a, b) => b.total - a.total || a.label.localeCompare(b.label));
  }
  return list;
}

export function resolveMessageType(msg: {
  smsType?: SmsType | null;
  priority?: MessagePriority | null;
  campaignId?: string | null;
}): SmsType {
  if (msg.smsType === 'otp' || msg.smsType === 'alert' || msg.smsType === 'campaign') {
    return msg.smsType;
  }
  if (msg.priority === 'high') return 'otp';
  if (msg.campaignId) return 'campaign';
  return 'alert';
}

export function computeDeliveryIntelligence(params: {
  messages: IntelligenceMessageInput[];
  devices: IntelligenceDeviceInput[];
  range: DeliveryRange;
  nowMs?: number;
  singleUserMode?: boolean;
  targetUserId?: string | null;
}): DeliveryIntelligenceResult {
  const nowMs = params.nowMs ?? Date.now();
  const daysBack = params.range === 'today' ? 1 : params.range === '7d' ? 7 : 30;
  const windowStartUtcMs =
    getDhakaDayStartUtcMs(nowMs) - (daysBack - 1) * 24 * 60 * 60 * 1000;

  const deviceLookup = new Map<string, IntelligenceDeviceInput>();
  for (const d of params.devices) {
    deviceLookup.set(d.id, d);
    if (d.deviceId) deviceLookup.set(d.deviceId, d);
  }

  let totalMessages = 0;
  let sentAndDeliveredCount = 0;
  let deliveredCount = 0;
  let failedCount = 0;
  let pendingCount = 0;
  let latencySumMs = 0;
  let latencySamples = 0;

  const deviceBuckets = new Map<string, MutableBucket>();
  const simBuckets = new Map<string, MutableBucket>();
  const operatorBuckets = new Map<string, MutableBucket>();
  const typeBuckets = new Map<string, MutableBucket>();

  const hourlyMap = new Map<string, MutableBucket>();
  for (let h = 0; h < 24; h += 1) {
    const key = String(h).padStart(2, '0');
    hourlyMap.set(key, {
      key,
      label: `${key}:00`,
      total: 0,
      sentAndDelivered: 0,
      delivered: 0,
      failed: 0,
      pending: 0,
    });
  }

  const failureCatMap = new Map<FailureCategory, number>();
  const customerFailMap = new Map<string, { userId: string; userName: string; resolved: number; failed: number }>();
  const invalidNumMap = new Map<
    string,
    { maskedPhone: string; last4: string; prefixOperator: BdPrefixOperator; count: number }
  >();
  const campaignMap = new Map<
    string,
    { campaignId: string; campaignName: string; userId: string; resolved: number; sentAndDelivered: number; failed: number }
  >();

  for (const m of params.messages) {
    if (params.targetUserId && m.userId !== params.targetUserId) continue;
    if (m.createdAtMs === null || m.createdAtMs < windowStartUtcMs || m.createdAtMs > nowMs) {
      continue;
    }

    totalMessages += 1;
    if (m.status === 'sent' || m.status === 'delivered') {
      sentAndDeliveredCount += 1;
      if (m.status === 'delivered') deliveredCount += 1;
    } else if (m.status === 'failed') {
      failedCount += 1;
    } else {
      pendingCount += 1;
    }

    if (
      typeof m.claimedAtMs === 'number' &&
      typeof m.sentAtMs === 'number' &&
      m.sentAtMs >= m.claimedAtMs &&
      m.sentAtMs - m.claimedAtMs <= 24 * 60 * 60 * 1000
    ) {
      latencySumMs += m.sentAtMs - m.claimedAtMs;
      latencySamples += 1;
    }

    // 1. Device breakdown
    const devKey = m.claimedByDeviceId ? m.claimedByDeviceId : '__unassigned__';
    const matchedDev = m.claimedByDeviceId ? deviceLookup.get(m.claimedByDeviceId) : undefined;
    const devLabel = m.claimedByDeviceId
      ? matchedDev?.deviceName || m.claimedByDeviceName || m.claimedByDeviceId
      : m.status === 'pending' || m.status === 'claimed'
        ? 'অপেক্ষমাণ (ফোন বরাদ্দ হয়নি)'
        : 'ফোন তথ্যবিহীন';
    addMessageToBucket(deviceBuckets, devKey, devLabel, m.status);

    // 2. SIM slot/operator breakdown
    const simSlot = typeof m.simSlot === 'number' && Number.isFinite(m.simSlot) ? m.simSlot : null;
    const simNum = (m.simNumber ?? '').trim() || null;
    let simOp: string | null = null;
    if (matchedDev && Array.isArray(matchedDev.sims)) {
      const foundSim = matchedDev.sims.find(
        (s) => (simSlot !== null && s.slot === simSlot) || (simNum && normalizeBdDigits(s.number) === normalizeBdDigits(simNum))
      );
      if (foundSim?.operator) simOp = foundSim.operator;
    }
    if (!simOp && simNum) {
      const detected = detectBdOperatorFromPrefix(simNum);
      if (detected !== 'অন্যান্য') simOp = detected;
    }
    const simKey =
      simSlot !== null || simNum
        ? `${devKey}::slot-${simSlot ?? 'na'}::${simNum ?? 'na'}`
        : '__sim_unassigned__';
    const simLabel =
      simSlot !== null || simNum
        ? `SIM ${simSlot ?? '?'}${simOp ? ` · ${simOp}` : ''}`
        : 'SIM তথ্যবিহীন';
    const simSubLabel =
      simNum ? `${maskBdPhoneForDisplay(simNum)}${matchedDev ? ` (${matchedDev.deviceName})` : ''}` : matchedDev?.deviceName ?? null;
    addMessageToBucket(simBuckets, simKey, simLabel, m.status, simSubLabel);

    // 3. Recipient operator prefix breakdown
    const prefixOp = detectBdOperatorFromPrefix(m.recipient);
    addMessageToBucket(operatorBuckets, prefixOp, prefixOp, m.status);

    // 4. Message type breakdown
    const msgType = resolveMessageType(m);
    const typeLabel = msgType === 'otp' ? 'OTP' : msgType === 'campaign' ? 'ক্যাম্পেইন' : 'অ্যালার্ট';
    addMessageToBucket(typeBuckets, msgType, typeLabel, m.status);

    // 5. Hourly Asia/Dhaka breakdown
    const dhakaHour = new Date(m.createdAtMs + DHAKA_UTC_OFFSET_MS).getUTCHours();
    const hourKey = String(dhakaHour).padStart(2, '0');
    const hourBucket = hourlyMap.get(hourKey);
    if (hourBucket) {
      hourBucket.total += 1;
      if (m.status === 'sent' || m.status === 'delivered') {
        hourBucket.sentAndDelivered += 1;
        if (m.status === 'delivered') hourBucket.delivered += 1;
      } else if (m.status === 'failed') {
        hourBucket.failed += 1;
      } else {
        hourBucket.pending += 1;
      }
    }

    // 6. Failure classification + problem lists
    const isResolved = m.status === 'sent' || m.status === 'delivered' || m.status === 'failed';
    if (isResolved) {
      const cEntry = customerFailMap.get(m.userId) ?? {
        userId: m.userId,
        userName: m.userName || 'গ্রাহক',
        resolved: 0,
        failed: 0,
      };
      cEntry.resolved += 1;
      if (m.status === 'failed') cEntry.failed += 1;
      customerFailMap.set(m.userId, cEntry);

      if (m.campaignId) {
        const campEntry = campaignMap.get(m.campaignId) ?? {
          campaignId: m.campaignId,
          campaignName: m.campaignName || 'ক্যাম্পেইন',
          userId: m.userId,
          resolved: 0,
          sentAndDelivered: 0,
          failed: 0,
        };
        campEntry.resolved += 1;
        if (m.status === 'failed') campEntry.failed += 1;
        else campEntry.sentAndDelivered += 1;
        campaignMap.set(m.campaignId, campEntry);
      }
    }

    if (m.status === 'failed') {
      const cat = classifyFailureReason(m.failureReason, m.failureCategory);
      failureCatMap.set(cat, (failureCatMap.get(cat) ?? 0) + 1);

      if (cat === 'invalid_number') {
        const normKey = normalizeBdDigits(m.recipient) || m.recipient.trim();
        if (normKey) {
          const prev = invalidNumMap.get(normKey) ?? {
            maskedPhone: maskBdPhoneForDisplay(m.recipient),
            last4: normKey.slice(-4),
            prefixOperator: prefixOp,
            count: 0,
          };
          prev.count += 1;
          invalidNumMap.set(normKey, prev);
        }
      }
    }
  }

  const resolvedCount = sentAndDeliveredCount + failedCount;
  const lowData = resolvedCount < LOW_DATA_SAMPLE_THRESHOLD;
  const deliveryRatePct =
    !lowData && resolvedCount > 0
      ? Math.round((sentAndDeliveredCount / resolvedCount) * 100)
      : null;

  const failureBreakdown: FailureBreakdownRow[] = Array.from(failureCatMap.entries())
    .map(([category, count]) => ({
      category,
      labelBn: FAILURE_CATEGORY_LABELS_BN[category],
      count,
      sharePct: failedCount > 0 ? Math.round((count / failedCount) * 100) : 0,
    }))
    .sort((a, b) => b.count - a.count || a.labelBn.localeCompare(b.labelBn));

  const topFailingCustomers: ProblemCustomerRow[] =
    params.singleUserMode || params.targetUserId
      ? []
      : Array.from(customerFailMap.values())
          .filter((c) => c.resolved >= TOP_FAILING_CUSTOMER_MIN_SENDS && c.failed > 0)
          .map((c) => ({
            ...c,
            failureRatePct: Math.round((c.failed / c.resolved) * 100),
          }))
          .sort((a, b) => b.failureRatePct - a.failureRatePct || b.failed - a.failed)
          .slice(0, 10);

  const repeatedInvalidNumbers: RepeatedInvalidNumberRow[] = Array.from(invalidNumMap.values())
    .filter((n) => n.count >= REPEATED_INVALID_MIN_FAILURES)
    .sort((a, b) => b.count - a.count)
    .slice(0, 10);

  const lowestDeliveryCampaigns: ProblemCampaignRow[] = Array.from(campaignMap.values())
    .filter((c) => c.resolved > 0 && (c.resolved >= LOW_DATA_SAMPLE_THRESHOLD || c.failed > 0))
    .map((c) => {
      const isLow = c.resolved < LOW_DATA_SAMPLE_THRESHOLD;
      return {
        ...c,
        deliveryRatePct: !isLow ? Math.round((c.sentAndDelivered / c.resolved) * 100) : null,
        lowData: isLow,
      };
    })
    .sort((a, b) => {
      if (a.lowData !== b.lowData) return a.lowData ? 1 : -1;
      const aRate = a.deliveryRatePct ?? 100;
      const bRate = b.deliveryRatePct ?? 100;
      if (aRate !== bRate) return aRate - bRate;
      return b.failed - a.failed;
    })
    .slice(0, 10);

  return {
    range: params.range,
    totalMessages,
    sentAndDeliveredCount,
    deliveredCount,
    failedCount,
    pendingCount,
    resolvedCount,
    deliveryRatePct,
    lowData,
    avgClaimToSentSec:
      latencySamples > 0 ? Math.round((latencySumMs / latencySamples / 1000) * 10) / 10 : null,
    avgClaimToSentSampleCount: latencySamples,
    byDevice: finalizeBuckets(deviceBuckets.values(), true),
    bySim: finalizeBuckets(simBuckets.values(), true),
    byOperatorPrefix: finalizeBuckets(operatorBuckets.values(), true),
    byMessageType: finalizeBuckets(typeBuckets.values(), true),
    hourlyDhaka: finalizeBuckets(hourlyMap.values(), false),
    failureBreakdown,
    topFailingCustomers,
    repeatedInvalidNumbers,
    lowestDeliveryCampaigns,
  };
}

// =============================================================================
// Abuse Protection Pure Rules
// =============================================================================

export interface GlobalAbuseSettingsData {
  defaultMaxCampaignPartsPerDay: number;
  defaultMaxRecipientsPerCampaign: number;
  defaultMaxIdenticalCampaignPerHour: number;
  defaultMaxOtpPartsPerDay: number;
  newCustomerApprovalEnabled: boolean;
  minAccountAgeDays: number;
  minTotalSentCount: number;
  approvalRecipientThreshold: number;
  blockedWords: string[];
  invalidRateWarningThresholdPct: number;
  invalidRateMinSends24h: number;
  autoSuspendOnInvalidRate: boolean;
  cooldownHours: number;
}

export const DEFAULT_GLOBAL_ABUSE_SETTINGS: GlobalAbuseSettingsData = {
  defaultMaxCampaignPartsPerDay: 5000,
  defaultMaxRecipientsPerCampaign: 1000,
  defaultMaxIdenticalCampaignPerHour: 2,
  defaultMaxOtpPartsPerDay: 10000,
  newCustomerApprovalEnabled: false,
  minAccountAgeDays: 7,
  minTotalSentCount: 500,
  approvalRecipientThreshold: 200,
  blockedWords: [],
  invalidRateWarningThresholdPct: 30,
  invalidRateMinSends24h: 100,
  autoSuspendOnInvalidRate: false,
  cooldownHours: 24,
};

export interface CustomerAbuseOverrideData {
  maxCampaignPartsPerDay: number; // 0 = use global default
  maxRecipientsPerCampaign: number; // 0 = use global default
  maxIdenticalCampaignPerHour: number; // 0 = use global default
  maxOtpPartsPerDay: number; // 0 = use global default
  unlimited: boolean;
  isTrustedCustomer: boolean;
  sendingSuspended: boolean;
  sendingSuspendedReasonBn: string | null;
}

export interface EffectiveCustomerLimits {
  unlimited: boolean;
  isTrustedCustomer: boolean;
  sendingSuspended: boolean;
  sendingSuspendedReasonBn: string | null;
  maxCampaignPartsPerDay: number | null;
  maxRecipientsPerCampaign: number | null;
  maxIdenticalCampaignPerHour: number | null;
  maxOtpPartsPerDay: number | null;
  usingCustomOverrides: {
    maxCampaignPartsPerDay: boolean;
    maxRecipientsPerCampaign: boolean;
    maxIdenticalCampaignPerHour: boolean;
    maxOtpPartsPerDay: boolean;
  };
}

function posOrZero(n: unknown): number {
  if (typeof n !== 'number' || !Number.isFinite(n) || n <= 0) return 0;
  return Math.floor(n);
}

export function resolveEffectiveCustomerLimits(
  globalCfg: GlobalAbuseSettingsData,
  override?: Partial<CustomerAbuseOverrideData> | null
): EffectiveCustomerLimits {
  const unlimited = Boolean(override?.unlimited);
  const customCampaignDaily = posOrZero(override?.maxCampaignPartsPerDay);
  const customRecipients = posOrZero(override?.maxRecipientsPerCampaign);
  const customIdentical = posOrZero(override?.maxIdenticalCampaignPerHour);
  const customOtpDaily = posOrZero(override?.maxOtpPartsPerDay);

  if (unlimited) {
    return {
      unlimited: true,
      isTrustedCustomer: Boolean(override?.isTrustedCustomer),
      sendingSuspended: Boolean(override?.sendingSuspended),
      sendingSuspendedReasonBn: override?.sendingSuspendedReasonBn ?? null,
      maxCampaignPartsPerDay: null,
      maxRecipientsPerCampaign: null,
      maxIdenticalCampaignPerHour: null,
      maxOtpPartsPerDay: null,
      usingCustomOverrides: {
        maxCampaignPartsPerDay: false,
        maxRecipientsPerCampaign: false,
        maxIdenticalCampaignPerHour: false,
        maxOtpPartsPerDay: false,
      },
    };
  }

  return {
    unlimited: false,
    isTrustedCustomer: Boolean(override?.isTrustedCustomer),
    sendingSuspended: Boolean(override?.sendingSuspended),
    sendingSuspendedReasonBn: override?.sendingSuspendedReasonBn ?? null,
    maxCampaignPartsPerDay:
      customCampaignDaily > 0 ? customCampaignDaily : Math.max(1, globalCfg.defaultMaxCampaignPartsPerDay),
    maxRecipientsPerCampaign:
      customRecipients > 0 ? customRecipients : Math.max(1, globalCfg.defaultMaxRecipientsPerCampaign),
    maxIdenticalCampaignPerHour:
      customIdentical > 0 ? customIdentical : Math.max(1, globalCfg.defaultMaxIdenticalCampaignPerHour),
    maxOtpPartsPerDay:
      customOtpDaily > 0 ? customOtpDaily : Math.max(1, globalCfg.defaultMaxOtpPartsPerDay),
    usingCustomOverrides: {
      maxCampaignPartsPerDay: customCampaignDaily > 0,
      maxRecipientsPerCampaign: customRecipients > 0,
      maxIdenticalCampaignPerHour: customIdentical > 0,
      maxOtpPartsPerDay: customOtpDaily > 0,
    },
  };
}

export interface SendingLimitCheckResult {
  allowed: boolean;
  code:
    | 'OK'
    | 'SENDING_SUSPENDED'
    | 'MAX_RECIPIENTS_EXCEEDED'
    | 'DAILY_CAMPAIGN_LIMIT_EXCEEDED'
    | 'DAILY_OTP_LIMIT_EXCEEDED'
    | 'HOURLY_IDENTICAL_CAMPAIGN_EXCEEDED';
  messageBn: string;
  messageEn: string;
}

export function evaluateSendingLimits(params: {
  limits: EffectiveCustomerLimits;
  isOtpOrAlert: boolean;
  isCampaignOrBulk: boolean;
  recipientCount: number;
  partsToSend: number;
  usedCampaignPartsToday: number;
  usedOtpPartsToday: number;
  identicalCampaignsLastHour: number;
}): SendingLimitCheckResult {
  if (params.limits.sendingSuspended) {
    return {
      allowed: false,
      code: 'SENDING_SUSPENDED',
      messageBn:
        params.limits.sendingSuspendedReasonBn ||
        'অস্বাভাবিক ত্রুটি বা নীতিমালা লঙ্ঘনের কারণে আপনার SMS পাঠানো সাময়িকভাবে স্থগিত করা হয়েছে। সহায়তার জন্য সাপোর্ট টিকিট খুলুন।',
      messageEn: 'Sending is temporarily suspended for this account. Open a support ticket for assistance.',
    };
  }

  if (params.limits.unlimited) {
    return { allowed: true, code: 'OK', messageBn: '', messageEn: '' };
  }

  if (
    params.isCampaignOrBulk &&
    params.limits.maxRecipientsPerCampaign !== null &&
    params.recipientCount > params.limits.maxRecipientsPerCampaign
  ) {
    return {
      allowed: false,
      code: 'MAX_RECIPIENTS_EXCEEDED',
      messageBn: `প্রতি ক্যাম্পেইন/বাল্ক প্রেরণে সর্বোচ্চ ${params.limits.maxRecipientsPerCampaign} জন প্রাপক অনুমোদিত। কোনো SMS কাটা হয়নি।`,
      messageEn: `Recipient count exceeds maxRecipientsPerCampaign limit (${params.limits.maxRecipientsPerCampaign}). No SMS deducted.`,
    };
  }

  if (params.isOtpOrAlert) {
    if (
      params.limits.maxOtpPartsPerDay !== null &&
      params.usedOtpPartsToday + params.partsToSend > params.limits.maxOtpPartsPerDay
    ) {
      return {
        allowed: false,
        code: 'DAILY_OTP_LIMIT_EXCEEDED',
        messageBn: `দৈনিক OTP/অ্যালার্ট সীমা (${params.limits.maxOtpPartsPerDay} পার্ট) পূর্ণ হয়েছে। কোনো SMS কাটা হয়নি।`,
        messageEn: `Daily OTP/alert parts limit (${params.limits.maxOtpPartsPerDay}) exceeded. No SMS deducted.`,
      };
    }
  } else {
    if (
      params.limits.maxCampaignPartsPerDay !== null &&
      params.usedCampaignPartsToday + params.partsToSend > params.limits.maxCampaignPartsPerDay
    ) {
      return {
        allowed: false,
        code: 'DAILY_CAMPAIGN_LIMIT_EXCEEDED',
        messageBn: `দৈনিক সাধারণ/ক্যাম্পেইন SMS সীমা (${params.limits.maxCampaignPartsPerDay} পার্ট) পূর্ণ হয়েছে। কোনো SMS কাটা হয়নি।`,
        messageEn: `Daily campaign SMS parts limit (${params.limits.maxCampaignPartsPerDay}) exceeded. No SMS deducted.`,
      };
    }

    if (
      params.isCampaignOrBulk &&
      params.limits.maxIdenticalCampaignPerHour !== null &&
      params.identicalCampaignsLastHour >= params.limits.maxIdenticalCampaignPerHour
    ) {
      return {
        allowed: false,
        code: 'HOURLY_IDENTICAL_CAMPAIGN_EXCEEDED',
        messageBn: `একই ক্যাম্পেইন ঘণ্টায় সর্বোচ্চ ${params.limits.maxIdenticalCampaignPerHour} বার পাঠানো যায়। কোনো SMS কাটা হয়নি।`,
        messageEn: `Identical campaign hourly limit (${params.limits.maxIdenticalCampaignPerHour}) exceeded. No SMS deducted.`,
      };
    }
  }

  return { allowed: true, code: 'OK', messageBn: '', messageEn: '' };
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function findMatchingBlockedWord(
  text: string | null | undefined,
  blockedWords: readonly string[]
): string | null {
  const normText = (text ?? '').normalize('NFC').trim().toLowerCase();
  if (!normText || !Array.isArray(blockedWords) || blockedWords.length === 0) return null;

  for (const rawWord of blockedWords) {
    const cleanWord = (rawWord ?? '').normalize('NFC').trim();
    if (!cleanWord) continue;
    const normWord = cleanWord.toLowerCase();
    const isAsciiSingleWord = /^[a-z0-9_]+$/i.test(normWord);
    if (isAsciiSingleWord) {
      const re = new RegExp(`(^|[^a-z0-9_])${escapeRegExp(normWord)}(?=$|[^a-z0-9_])`, 'i');
      if (re.test(normText)) return cleanWord;
    } else if (normText.includes(normWord)) {
      return cleanWord;
    }
  }
  return null;
}

export function evaluateNewCustomerCampaignHold(params: {
  globalCfg: GlobalAbuseSettingsData;
  accountCreatedAtMs: number | null;
  totalSentCount: number;
  recipientCount: number;
  isTrustedCustomer: boolean;
  isOtpOrAlert: boolean;
  nowMs?: number;
}): { held: boolean; reasonBn: string | null } {
  if (!params.globalCfg.newCustomerApprovalEnabled) {
    return { held: false, reasonBn: null };
  }
  if (params.isTrustedCustomer || params.isOtpOrAlert) {
    return { held: false, reasonBn: null };
  }
  if (params.recipientCount <= params.globalCfg.approvalRecipientThreshold) {
    return { held: false, reasonBn: null };
  }

  const nowMs = params.nowMs ?? Date.now();
  const ageDays =
    params.accountCreatedAtMs !== null
      ? Math.max(0, (nowMs - params.accountCreatedAtMs) / (24 * 60 * 60 * 1000))
      : 0;

  if (ageDays < params.globalCfg.minAccountAgeDays) {
    return {
      held: true,
      reasonBn: `নতুন অ্যাকাউন্ট (${Math.floor(ageDays)} দিন) থেকে ${params.globalCfg.approvalRecipientThreshold}-এর বেশি প্রাপকের ক্যাম্পেইন অনুমোদনের জন্য অপেক্ষমাণ।`,
    };
  }
  if (params.totalSentCount < params.globalCfg.minTotalSentCount) {
    return {
      held: true,
      reasonBn: `মোট প্রেরণ ${params.globalCfg.minTotalSentCount}-এর কম হওয়ায় বড় ক্যাম্পেইন অনুমোদনের জন্য অপেক্ষমাণ।`,
    };
  }

  return { held: false, reasonBn: null };
}

export function filterGlobalOptOutRecipients<T>(
  items: readonly T[],
  getPhone: (item: T) => string,
  optedOutHashes: ReadonlySet<string>,
  hashPhoneFn: (normalizedPhone: string) => string,
  isOtpOrAlert: boolean
): { kept: T[]; excludedCount: number } {
  if (isOtpOrAlert || optedOutHashes.size === 0) {
    return { kept: [...items], excludedCount: 0 };
  }
  const kept: T[] = [];
  let excludedCount = 0;
  for (const item of items) {
    const norm = normalizeBdDigits(getPhone(item));
    const h = norm ? hashPhoneFn(norm) : '';
    if (h && optedOutHashes.has(h)) {
      excludedCount += 1;
    } else {
      kept.push(item);
    }
  }
  return { kept, excludedCount };
}

export function evaluateInvalidRateWarning(params: {
  resolved24h: number;
  invalidCount24h: number;
  thresholdPct: number;
  minSends24h: number;
}): { triggered: boolean; ratePct: number; resolved24h: number; invalidCount24h: number } {
  const ratePct =
    params.resolved24h > 0
      ? Math.round((params.invalidCount24h / params.resolved24h) * 1000) / 10
      : 0;
  const triggered =
    params.resolved24h >= Math.max(1, params.minSends24h) &&
    ratePct >= Math.max(1, params.thresholdPct);
  return {
    triggered,
    ratePct,
    resolved24h: params.resolved24h,
    invalidCount24h: params.invalidCount24h,
  };
}

// =============================================================================
// Support Ticket & Safe Preview Helpers
// =============================================================================

export type SupportTicketCategory = 'payment' | 'delivery' | 'api' | 'account' | 'other';
export type SupportTicketStatus = 'open' | 'replied' | 'closed';

export const SUPPORT_CATEGORY_LABELS_BN: Record<SupportTicketCategory, string> = {
  payment: 'পেমেন্ট',
  delivery: 'ডেলিভারি',
  api: 'API ও ওয়েবহুক',
  account: 'অ্যাকাউন্ট',
  other: 'অন্যান্য',
};

export const SUPPORT_CATEGORY_LABELS_EN: Record<SupportTicketCategory, string> = {
  payment: 'Payment',
  delivery: 'Delivery',
  api: 'API & Webhooks',
  account: 'Account',
  other: 'Other',
};

export const SUPPORT_STATUS_LABELS_BN: Record<SupportTicketStatus, string> = {
  open: 'খোলা',
  replied: 'উত্তর দেওয়া হয়েছে',
  closed: 'বন্ধ',
};

export const SUPPORT_STATUS_LABELS_EN: Record<SupportTicketStatus, string> = {
  open: 'Open',
  replied: 'Replied',
  closed: 'Closed',
};

export function canReopenClosedTicket(
  status: SupportTicketStatus,
  closedAtMs: number | null | undefined,
  nowMs: number = Date.now()
): { canReplyDirectly: boolean; expired: boolean; daysSinceClosed: number } {
  if (status !== 'closed') {
    return { canReplyDirectly: true, expired: false, daysSinceClosed: 0 };
  }
  if (typeof closedAtMs !== 'number' || !Number.isFinite(closedAtMs) || closedAtMs <= 0) {
    return { canReplyDirectly: true, expired: false, daysSinceClosed: 0 };
  }
  const elapsed = Math.max(0, nowMs - closedAtMs);
  const daysSinceClosed = Math.floor(elapsed / (24 * 60 * 60 * 1000));
  const expired = elapsed > TICKET_REOPEN_WINDOW_MS;
  return {
    canReplyDirectly: !expired,
    expired,
    daysSinceClosed,
  };
}

export function maskSecretsInText(input: string | null | undefined): string {
  if (!input) return '';
  return input
    .replace(/\b(sxb|sx|whsec|gw)_[A-Za-z0-9_\-]{4,}\b/gi, (_, prefix: string) => `${prefix}_****`)
    .replace(/\bBearer\s+[A-Za-z0-9._\-]{8,}\b/gi, 'Bearer ****');
}

export function getTodayDhakaDateKey(nowMs: number = Date.now()): string {
  const d = new Date(nowMs + DHAKA_UTC_OFFSET_MS);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function formatWaitingDurationBn(sinceMs: number | null, nowMs: number = Date.now()): string {
  if (sinceMs === null || !Number.isFinite(sinceMs)) return '—';
  const diffMin = Math.max(0, Math.floor((nowMs - sinceMs) / 60000));
  if (diffMin < 1) return 'এইমাত্র';
  if (diffMin < 60) return `${diffMin} মিনিট`;
  const hours = Math.floor(diffMin / 60);
  if (hours < 24) return `${hours} ঘণ্টা`;
  const days = Math.floor(hours / 24);
  return `${days} দিন`;
}
