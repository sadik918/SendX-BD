export const PAIRING_CODE_TTL_MS = 10 * 60 * 1000; // 10 minutes
export const STUCK_JOB_TIMEOUT_MS = 30 * 60 * 1000; // 30 minutes
export const MAX_STUCK_RETURNS = 2;
export const DEVICE_ONLINE_WINDOW_MS = 6 * 60 * 1000; // 6 minutes (matches Worker heartbeat tolerance)

export type GatewayDeviceStatus = 'active' | 'disconnected' | 'blocked';
export type GatewayDisplayStatus = 'online' | 'paused' | 'offline' | 'disconnected' | 'blocked';
export type MessagePriority = 'high' | 'normal';
export type ExtendedSmsStatus = 'pending' | 'claimed' | 'sent' | 'delivered' | 'failed';
export type GatewayReportStatus = 'sent' | 'delivered' | 'failed';
export type BundleAlertLevel = 'ok' | 'high' | 'medium' | 'low' | 'empty';

export interface GatewaySimInfo {
  slot: number;
  operator: string;
  number: string;
  bundleRemaining: number;
  bundleTotal?: number;
  bundleExpiry: string;
}

export interface ClaimableJobCandidate {
  id: string;
  priority: MessagePriority;
  createdAtMs: number;
}

/**
 * Sorts pending jobs so priority ('high' = OTP/alert) always comes before 'normal' (campaign),
 * and within the same priority, oldest job comes first.
 */
export function sortPendingJobsForClaim<T extends ClaimableJobCandidate>(jobs: T[]): T[] {
  return [...jobs].sort((a, b) => {
    const aPrio = a.priority === 'high' ? 0 : 1;
    const bPrio = b.priority === 'high' ? 0 : 1;
    if (aPrio !== bPrio) return aPrio - bPrio;
    return a.createdAtMs - b.createdAtMs;
  });
}

export interface ReportDecision {
  changed: boolean;
  nextStatus: ExtendedSmsStatus;
  shouldIncrementSent: boolean;
  shouldDecrementSent: boolean;
  shouldDecrementPending: boolean;
  shouldIncrementDeviceTodaySent: boolean;
  shouldRefund: boolean;
  setSentAt: boolean;
  setDeliveredAt: boolean;
  setFailedAt: boolean;
}

/**
 * Pure idempotent state-machine for POST /api/gateway/report.
 * Guarantees:
 * - Duplicate reports change nothing and never double-count.
 * - Terminal states ('delivered', 'failed') are never reverted or re-processed.
 * - A failed message is refunded to the customer wallet at most ONCE.
 */
export function evaluateGatewayReport(params: {
  currentStatus: ExtendedSmsStatus;
  alreadyRefunded: boolean;
  incomingStatus: GatewayReportStatus;
}): ReportDecision {
  const { currentStatus, alreadyRefunded, incomingStatus } = params;

  const noOp: ReportDecision = {
    changed: false,
    nextStatus: currentStatus,
    shouldIncrementSent: false,
    shouldDecrementSent: false,
    shouldDecrementPending: false,
    shouldIncrementDeviceTodaySent: false,
    shouldRefund: false,
    setSentAt: false,
    setDeliveredAt: false,
    setFailedAt: false,
  };

  // Terminal states or identical duplicate reports are strictly idempotent no-ops
  if (currentStatus === 'delivered' || currentStatus === 'failed' || currentStatus === incomingStatus) {
    return noOp;
  }

  // Only claimed or sent jobs can be reported by a gateway phone
  if (currentStatus === 'pending') {
    return noOp;
  }

  if (currentStatus === 'claimed' && incomingStatus === 'sent') {
    return {
      changed: true,
      nextStatus: 'sent',
      shouldIncrementSent: true,
      shouldDecrementSent: false,
      shouldDecrementPending: true,
      shouldIncrementDeviceTodaySent: true,
      shouldRefund: false,
      setSentAt: true,
      setDeliveredAt: false,
      setFailedAt: false,
    };
  }

  if (currentStatus === 'claimed' && incomingStatus === 'delivered') {
    return {
      changed: true,
      nextStatus: 'delivered',
      shouldIncrementSent: true,
      shouldDecrementSent: false,
      shouldDecrementPending: true,
      shouldIncrementDeviceTodaySent: true,
      shouldRefund: false,
      setSentAt: true,
      setDeliveredAt: true,
      setFailedAt: false,
    };
  }

  if (currentStatus === 'sent' && incomingStatus === 'delivered') {
    return {
      changed: true,
      nextStatus: 'delivered',
      shouldIncrementSent: false,
      shouldDecrementSent: false,
      shouldDecrementPending: false,
      shouldIncrementDeviceTodaySent: false,
      shouldRefund: false,
      setSentAt: false,
      setDeliveredAt: true,
      setFailedAt: false,
    };
  }

  if (incomingStatus === 'failed') {
    const wasClaimed = currentStatus === 'claimed';
    const wasSent = currentStatus === 'sent';
    return {
      changed: true,
      nextStatus: 'failed',
      shouldIncrementSent: false,
      shouldDecrementSent: wasSent,
      shouldDecrementPending: wasClaimed,
      shouldIncrementDeviceTodaySent: false,
      shouldRefund: !alreadyRefunded,
      setSentAt: false,
      setDeliveredAt: false,
      setFailedAt: true,
    };
  }

  return noOp;
}

export interface StuckJobAction {
  action: 'none' | 'requeue' | 'fail_and_refund';
  nextReturnCount: number;
  noteBn: string | null;
}

/**
 * Evaluates a claimed job against the 30-minute stuck-job timeout.
 * - Up to 2 returns -> requeue as 'pending'
 * - After 2 returns (3rd timeout) -> mark 'failed' and refund customer once
 */
export function evaluateStuckJob(params: {
  status: ExtendedSmsStatus;
  claimedAtMs: number | null;
  stuckReturnCount: number;
  nowMs: number;
}): StuckJobAction {
  if (params.status !== 'claimed' || !params.claimedAtMs) {
    return { action: 'none', nextReturnCount: params.stuckReturnCount, noteBn: null };
  }

  if (params.nowMs - params.claimedAtMs < STUCK_JOB_TIMEOUT_MS) {
    return { action: 'none', nextReturnCount: params.stuckReturnCount, noteBn: null };
  }

  if (params.stuckReturnCount < MAX_STUCK_RETURNS) {
    const nextCount = params.stuckReturnCount + 1;
    return {
      action: 'requeue',
      nextReturnCount: nextCount,
      noteBn: `৩০ মিনিটে রিপোর্ট না আসায় পুনরায় কিউতে ফেরত (${nextCount}/${MAX_STUCK_RETURNS})`,
    };
  }

  return {
    action: 'fail_and_refund',
    nextReturnCount: params.stuckReturnCount,
    noteBn: 'গেটওয়ে ফোন থেকে সময়মতো রিপোর্ট না আসায় ব্যর্থ (২ বার পুনরায় চেষ্টার পর ফেরত)',
  };
}

export function evaluateBundleAlertLevel(
  totalBundleRemaining: number,
  thresholds: { thresholdHigh: number; thresholdMedium: number; thresholdLow: number }
): BundleAlertLevel {
  if (totalBundleRemaining <= 0) return 'empty';
  if (totalBundleRemaining <= thresholds.thresholdLow) return 'low';
  if (totalBundleRemaining <= thresholds.thresholdMedium) return 'medium';
  if (totalBundleRemaining <= thresholds.thresholdHigh) return 'high';
  return 'ok';
}

const ALERT_SEVERITY: Record<BundleAlertLevel, number> = {
  ok: 0,
  high: 1,
  medium: 2,
  low: 3,
  empty: 4,
};

/**
 * Returns true if bundle remaining crossed into a worse alert tier than previously recorded.
 */
export function shouldEmitBundleAlert(
  previousLevel: BundleAlertLevel | undefined | null,
  currentLevel: BundleAlertLevel
): boolean {
  if (currentLevel === 'ok') return false;
  const prevSeverity = previousLevel ? ALERT_SEVERITY[previousLevel] : 0;
  return ALERT_SEVERITY[currentLevel] > prevSeverity;
}

export function isDeviceOnline(
  status: GatewayDeviceStatus,
  lastSeenMs: number | null,
  nowMs: number = Date.now()
): boolean {
  if (status !== 'active' || !lastSeenMs) return false;
  return nowMs - lastSeenMs <= DEVICE_ONLINE_WINDOW_MS;
}

export function isGatewayDeviceBlocked(device: {
  status: GatewayDeviceStatus;
  blocked?: boolean;
}): boolean {
  return device.status === 'blocked' || device.blocked === true;
}

export function resolveGatewayDisplayStatus(
  device: {
    status: GatewayDeviceStatus;
    paused: boolean;
    blocked?: boolean;
  },
  lastSeenMs: number | null,
  nowMs: number = Date.now()
): GatewayDisplayStatus {
  if (isGatewayDeviceBlocked(device)) return 'blocked';
  if (device.status === 'disconnected') return 'disconnected';
  if (device.paused) return 'paused';
  return isDeviceOnline(device.status, lastSeenMs, nowMs) ? 'online' : 'offline';
}

export function getGatewayDisplayStatusLabelBn(status: GatewayDisplayStatus): string {
  switch (status) {
    case 'online':
      return 'অনলাইন';
    case 'paused':
      return 'সাময়িক বন্ধ';
    case 'offline':
      return 'অফলাইন';
    case 'disconnected':
      return 'বিচ্ছিন্ন';
    case 'blocked':
      return 'ব্লক করা';
  }
}

export function maskSimPhoneNumber(rawNumber: string | null | undefined): string {
  const clean = (rawNumber || '').trim();
  if (!clean) return 'নম্বর অজানা';
  const digits = clean.replace(/\s+/g, '');
  if (digits.length <= 6) return `${digits.slice(0, 2)}••••`;
  return `${digits.slice(0, 3)}••••${digits.slice(-4)}`;
}

export function isPairingCodeExpired(expiresAtMs: number, nowMs: number = Date.now()): boolean {
  return nowMs >= expiresAtMs;
}

export function maskDeviceKey(rawKey: string): string {
  const clean = rawKey.trim();
  if (clean.length <= 12) return `${clean.slice(0, 4)}••••${clean.slice(-3)}`;
  return `${clean.slice(0, 6)}••••••${clean.slice(-4)}`;
}

export interface PhoneSyncedBundleDeviceInput {
  status: GatewayDeviceStatus;
  blocked?: boolean;
  lastSeenAt?: { toMillis?: () => number } | null;
  lastSeenAtMs?: number | null;
  sims?: ReadonlyArray<{ bundleRemaining?: number; bundleTotal?: number }>;
}

export interface PhoneSyncedBundleSummary {
  /** Remaining SMS synced solely from gateway phone heartbeats. Null when no phone has ever synced SIM bundle data. */
  remainingSms: number | null;
  /** Total bundle SMS synced from phone SIMs (if reported by phone). */
  totalSms: number | null;
  hasSyncedData: boolean;
  anyPhoneOnline: boolean;
  lastSyncedMs: number | null;
  contributingDeviceCount: number;
  alertLevel: BundleAlertLevel;
}

function extractDeviceLastSeenMs(dev: PhoneSyncedBundleDeviceInput): number | null {
  if (typeof dev.lastSeenAtMs === 'number' && Number.isFinite(dev.lastSeenAtMs)) {
    return dev.lastSeenAtMs;
  }
  if (dev.lastSeenAt && typeof dev.lastSeenAt.toMillis === 'function') {
    return dev.lastSeenAt.toMillis();
  }
  return null;
}

/**
 * Single Source of Truth for Remaining SMS across Dashboard, SIM Stock, Gateway Health, Alerts, and Profit.
 * Derives STRICTLY from gatewayDevices[].sims[].bundleRemaining synced by Android phone heartbeats.
 * Never invents or falls back to a separate web SIM stock counter.
 */
export function computePhoneSyncedBundleSummary(
  devices: readonly PhoneSyncedBundleDeviceInput[],
  thresholds: { thresholdHigh: number; thresholdMedium: number; thresholdLow: number },
  nowMs: number = Date.now()
): PhoneSyncedBundleSummary {
  const nonBlocked = devices.filter((d) => !isGatewayDeviceBlocked(d));
  const activeWithSims = nonBlocked.filter(
    (d) => d.status === 'active' && Array.isArray(d.sims) && d.sims.length > 0
  );

  // If no active device has SIM data (e.g., device disconnected temporarily), fall back to the most
  // recently synced non-blocked device's last heartbeat snapshot rather than inventing a number.
  let contributing: PhoneSyncedBundleDeviceInput[] = activeWithSims;
  if (contributing.length === 0) {
    const anyWithSims = nonBlocked
      .filter((d) => Array.isArray(d.sims) && d.sims.length > 0)
      .sort((a, b) => (extractDeviceLastSeenMs(b) ?? 0) - (extractDeviceLastSeenMs(a) ?? 0));
    if (anyWithSims.length > 0) {
      contributing = [anyWithSims[0]];
    }
  }

  if (contributing.length === 0) {
    const latestSeen = nonBlocked.reduce<number | null>((max, d) => {
      const ms = extractDeviceLastSeenMs(d);
      if (ms === null) return max;
      return max === null || ms > max ? ms : max;
    }, null);
    return {
      remainingSms: null,
      totalSms: null,
      hasSyncedData: false,
      anyPhoneOnline: nonBlocked.some((d) =>
        isDeviceOnline(d.status, extractDeviceLastSeenMs(d), nowMs)
      ),
      lastSyncedMs: latestSeen,
      contributingDeviceCount: 0,
      alertLevel: 'ok',
    };
  }

  let remainingSum = 0;
  let totalSum = 0;
  let hasAnyTotal = false;
  let lastSyncedMs: number | null = null;
  let anyPhoneOnline = false;

  for (const dev of contributing) {
    const seenMs = extractDeviceLastSeenMs(dev);
    if (seenMs !== null && (lastSyncedMs === null || seenMs > lastSyncedMs)) {
      lastSyncedMs = seenMs;
    }
    if (isDeviceOnline(dev.status, seenMs, nowMs)) {
      anyPhoneOnline = true;
    }
    for (const sim of dev.sims ?? []) {
      const rem = Number(sim.bundleRemaining);
      if (Number.isFinite(rem) && rem > 0) {
        remainingSum += Math.floor(rem);
      }
      const tot = Number(sim.bundleTotal);
      if (Number.isFinite(tot) && tot > 0) {
        totalSum += Math.floor(tot);
        hasAnyTotal = true;
      }
    }
  }

  return {
    remainingSms: remainingSum,
    totalSms: hasAnyTotal ? totalSum : null,
    hasSyncedData: true,
    anyPhoneOnline,
    lastSyncedMs,
    contributingDeviceCount: contributing.length,
    alertLevel: evaluateBundleAlertLevel(remainingSum, thresholds),
  };
}

export function sanitizeGatewaySims(rawSims: unknown): GatewaySimInfo[] {
  if (!Array.isArray(rawSims)) return [];
  const cleaned: GatewaySimInfo[] = [];
  for (const item of rawSims.slice(0, 4)) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const slotNum = Number(rec.slot);
    const slot = Number.isInteger(slotNum) && slotNum >= 1 && slotNum <= 4 ? slotNum : cleaned.length + 1;
    const operator = String(rec.operator ?? 'Unknown').trim().slice(0, 40) || 'Unknown';
    const number = String(rec.number ?? '').trim().slice(0, 20);
    const remNum = Number(rec.bundleRemaining);
    const bundleRemaining = Number.isFinite(remNum) && remNum >= 0 ? Math.floor(remNum) : 0;
    const totalNum = Number(rec.bundleTotal);
    const bundleTotal = Number.isFinite(totalNum) && totalNum > 0 ? Math.floor(totalNum) : undefined;
    const bundleExpiry = String(rec.bundleExpiry ?? '').trim().slice(0, 20);
    cleaned.push({
      slot,
      operator,
      number,
      bundleRemaining,
      ...(bundleTotal !== undefined ? { bundleTotal } : {}),
      bundleExpiry,
    });
  }
  return cleaned;
}

export function getStatusLabelBn(status: ExtendedSmsStatus): string {
  switch (status) {
    case 'pending':
      return 'অপেক্ষমাণ';
    case 'claimed':
      return 'পাঠানো হচ্ছে';
    case 'sent':
      return 'পাঠানো হয়েছে';
    case 'delivered':
      return 'ডেলিভারি হয়েছে';
    case 'failed':
      return 'ব্যর্থ';
  }
}

export function getTodayDateKey(now: Date = new Date()): string {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}
