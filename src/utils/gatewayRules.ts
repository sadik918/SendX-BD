export const PAIRING_CODE_TTL_MS = 10 * 60 * 1000; // 10 minutes
export const STUCK_JOB_TIMEOUT_MS = 30 * 60 * 1000; // 30 minutes
export const MAX_STUCK_RETURNS = 2;
export const DEVICE_ONLINE_WINDOW_MS = 3 * 60 * 1000; // 3 minutes (heartbeat every 60s)

export type MessagePriority = 'high' | 'normal';
export type ExtendedSmsStatus = 'pending' | 'claimed' | 'sent' | 'delivered' | 'failed';
export type GatewayReportStatus = 'sent' | 'delivered' | 'failed';
export type BundleAlertLevel = 'ok' | 'high' | 'medium' | 'low' | 'empty';

export interface GatewaySimInfo {
  slot: number;
  operator: string;
  number: string;
  bundleRemaining: number;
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
  status: 'active' | 'disconnected',
  lastSeenMs: number | null,
  nowMs: number = Date.now()
): boolean {
  if (status !== 'active' || !lastSeenMs) return false;
  return nowMs - lastSeenMs <= DEVICE_ONLINE_WINDOW_MS;
}

export function isPairingCodeExpired(expiresAtMs: number, nowMs: number = Date.now()): boolean {
  return nowMs >= expiresAtMs;
}

export function maskDeviceKey(rawKey: string): string {
  const clean = rawKey.trim();
  if (clean.length <= 12) return `${clean.slice(0, 4)}••••${clean.slice(-3)}`;
  return `${clean.slice(0, 6)}••••••${clean.slice(-4)}`;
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
    const bundleExpiry = String(rec.bundleExpiry ?? '').trim().slice(0, 20);
    cleaned.push({ slot, operator, number, bundleRemaining, bundleExpiry });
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
