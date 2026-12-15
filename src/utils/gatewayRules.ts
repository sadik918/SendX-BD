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

// =============================================================================
// Prompt 20: Gateway Phone Info Normalization, Single-Phone Dedupe & Connection Log
// =============================================================================

export const MAX_GATEWAY_CONNECTION_LOG_EVENTS = 20;

export type GatewayConnectionEventType =
  | 'paired'
  | 'offline'
  | 'reconnected'
  | 'paused'
  | 'resumed'
  | 'disconnected'
  | 'blocked'
  | 'unblocked';

export interface GatewayConnectionLogEntry {
  id: string;
  event: GatewayConnectionEventType;
  labelBn: string;
  timestampMs: number;
  noteBn?: string | null;
}

export interface NormalizedGatewayPhoneInfo {
  installationId: string | null;
  deviceFingerprint: string | null;
  model: string | null;
  manufacturer: string | null;
  androidVersion: string | null;
  appVersion: string | null;
  batteryLevel: number | null;
  batteryCharging: boolean | null;
  networkType: string | null;
  totalSentCount: number | null;
}

export function extractFlexibleTimestampMs(ts: unknown): number | null {
  if (ts === null || ts === undefined) return null;
  if (typeof ts === 'number') {
    if (!Number.isFinite(ts) || ts <= 0) return null;
    return ts < 1e12 ? Math.floor(ts * 1000) : Math.floor(ts);
  }
  if (ts instanceof Date) {
    const ms = ts.getTime();
    return Number.isFinite(ms) && ms > 0 ? ms : null;
  }
  if (typeof ts === 'string') {
    const trimmed = ts.trim();
    if (!trimmed) return null;
    if (/^\d+$/.test(trimmed)) {
      const n = Number(trimmed);
      if (Number.isFinite(n) && n > 0) {
        return n < 1e12 ? Math.floor(n * 1000) : Math.floor(n);
      }
    }
    const parsed = Date.parse(trimmed);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
  }
  if (typeof ts === 'object') {
    const obj = ts as Record<string, unknown>;
    if (typeof obj.toMillis === 'function') {
      const ms = Number((obj.toMillis as () => number)());
      return Number.isFinite(ms) && ms > 0 ? ms : null;
    }
    const sec =
      typeof obj.seconds === 'number'
        ? obj.seconds
        : typeof obj._seconds === 'number'
          ? obj._seconds
          : null;
    const ns =
      typeof obj.nanoseconds === 'number'
        ? obj.nanoseconds
        : typeof obj._nanoseconds === 'number'
          ? obj._nanoseconds
          : 0;
    if (sec !== null && Number.isFinite(sec) && sec > 0) {
      return Math.floor(sec * 1000 + Math.floor(ns / 1_000_000));
    }
  }
  return null;
}

export function formatGatewayDateTimeBn(ts: unknown): string {
  const ms = extractFlexibleTimestampMs(ts);
  if (!ms) return '—';
  return new Intl.DateTimeFormat('en-GB', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  }).format(new Date(ms));
}

export function getConnectionEventLabelBn(event: GatewayConnectionEventType): string {
  switch (event) {
    case 'paired':
      return 'সংযুক্ত হয়েছে';
    case 'offline':
      return 'অফলাইন হয়েছে';
    case 'reconnected':
      return 'আবার সংযুক্ত';
    case 'paused':
      return 'সাময়িক বন্ধ';
    case 'resumed':
      return 'চালু';
    case 'disconnected':
      return 'বিচ্ছিন্ন';
    case 'blocked':
      return 'ব্লক';
    case 'unblocked':
      return 'আনব্লক';
  }
}

function readNestedSources(raw: Record<string, unknown>): Record<string, unknown>[] {
  const sources: Record<string, unknown>[] = [raw];
  for (const key of ['deviceInfo', 'telemetry', 'phoneInfo', 'device', 'meta']) {
    const sub = raw[key];
    if (sub && typeof sub === 'object' && !Array.isArray(sub)) {
      sources.push(sub as Record<string, unknown>);
    }
  }
  return sources;
}

function pickCleanString(
  sources: readonly Record<string, unknown>[],
  keys: readonly string[],
  maxLen: number
): string | null {
  for (const src of sources) {
    for (const key of keys) {
      const val = src[key];
      if (typeof val === 'string') {
        const trimmed = val.trim();
        if (trimmed) return trimmed.slice(0, maxLen);
      } else if (typeof val === 'number' && Number.isFinite(val)) {
        return String(val).slice(0, maxLen);
      }
    }
  }
  return null;
}

function pickCleanNumber(
  sources: readonly Record<string, unknown>[],
  keys: readonly string[],
  min: number,
  max: number
): number | null {
  for (const src of sources) {
    for (const key of keys) {
      const raw = src[key];
      if (raw === null || raw === undefined || raw === '') continue;
      const num = typeof raw === 'number' ? raw : Number(String(raw).replace(/%/g, '').trim());
      if (Number.isFinite(num) && num >= min && num <= max) {
        return Math.round(num);
      }
    }
  }
  return null;
}

function pickCleanBoolean(
  sources: readonly Record<string, unknown>[],
  keys: readonly string[]
): boolean | null {
  for (const src of sources) {
    for (const key of keys) {
      const val = src[key];
      if (typeof val === 'boolean') return val;
      if (val === 'true') return true;
      if (val === 'false') return false;
    }
  }
  return null;
}

/**
 * Normalizes phone hardware/OS/app telemetry from flat or nested Android/Worker fields.
 * Never invents missing metrics: unreported values stay null (displayed honestly as "—").
 */
export function extractGatewayPhoneInfo(
  raw: Record<string, unknown> | object | null | undefined
): NormalizedGatewayPhoneInfo {
  if (!raw || typeof raw !== 'object') {
    return {
      installationId: null,
      deviceFingerprint: null,
      model: null,
      manufacturer: null,
      androidVersion: null,
      appVersion: null,
      batteryLevel: null,
      batteryCharging: null,
      networkType: null,
      totalSentCount: null,
    };
  }

  const sources = readNestedSources(raw as Record<string, unknown>);
  const installationId = pickCleanString(
    sources,
    ['installationId', 'installId', 'appInstallationId', 'instanceId'],
    128
  );
  const deviceFingerprint = pickCleanString(
    sources,
    ['deviceFingerprint', 'androidId', 'hardwareId', 'fingerprint'],
    160
  );
  const manufacturer = pickCleanString(sources, ['manufacturer', 'brand', 'oem'], 60);
  const rawModel = pickCleanString(
    sources,
    ['model', 'deviceModel', 'phoneModel', 'modelName'],
    100
  );

  let model: string | null = rawModel;
  if (rawModel && manufacturer) {
    const lowModel = rawModel.toLowerCase();
    const lowBrand = manufacturer.toLowerCase();
    if (!lowModel.startsWith(lowBrand)) {
      model = `${manufacturer} ${rawModel}`.slice(0, 100);
    }
  } else if (!rawModel && manufacturer) {
    model = manufacturer;
  }

  const rawAndroid = pickCleanString(
    sources,
    ['androidVersion', 'osVersion', 'androidRelease', 'releaseVersion', 'platformVersion'],
    40
  );
  const sdkInt = pickCleanNumber(sources, ['sdkInt', 'androidSdk', 'apiLevel'], 1, 99);
  const androidVersion = rawAndroid
    ? /^android/i.test(rawAndroid)
      ? rawAndroid
      : `Android ${rawAndroid}`
    : sdkInt !== null
      ? `SDK ${sdkInt}`
      : null;

  const rawAppVersion = pickCleanString(
    sources,
    ['appVersion', 'appVersionName', 'versionName', 'apkVersion'],
    40
  );
  const appVersionCode = pickCleanNumber(
    sources,
    ['appVersionCode', 'versionCode'],
    1,
    10_000_000
  );
  const appVersion = rawAppVersion
    ? appVersionCode !== null && !rawAppVersion.includes(`(${appVersionCode})`)
      ? `${rawAppVersion} (${appVersionCode})`
      : rawAppVersion
    : appVersionCode !== null
      ? `build ${appVersionCode}`
      : null;

  const batteryLevel = pickCleanNumber(
    sources,
    ['batteryLevel', 'battery', 'batteryPct', 'batteryPercent'],
    0,
    100
  );
  const batteryCharging = pickCleanBoolean(sources, [
    'batteryCharging',
    'isCharging',
    'charging',
  ]);
  const networkType = pickCleanString(
    sources,
    ['networkType', 'connectionType', 'netType', 'network'],
    40
  );
  const totalSentCount = pickCleanNumber(
    sources,
    ['totalSentCount', 'totalSent', 'lifetimeSentCount'],
    0,
    100_000_000
  );

  return {
    installationId,
    deviceFingerprint,
    model,
    manufacturer,
    androidVersion,
    appVersion,
    batteryLevel,
    batteryCharging,
    networkType,
    totalSentCount,
  };
}

/**
 * Extracts normalized phone metadata for persistence on server pair/heartbeat routes.
 */
export function sanitizeGatewayPhonePayload(
  body: unknown
): Record<string, string | number | boolean> {
  const info = extractGatewayPhoneInfo(body as Record<string, unknown>);
  const out: Record<string, string | number | boolean> = {};
  if (info.installationId) out.installationId = info.installationId;
  if (info.deviceFingerprint) out.deviceFingerprint = info.deviceFingerprint;
  if (info.model) out.model = info.model;
  if (info.manufacturer) out.manufacturer = info.manufacturer;
  if (info.androidVersion) out.androidVersion = info.androidVersion;
  if (info.appVersion) out.appVersion = info.appVersion;
  if (info.batteryLevel !== null) out.batteryLevel = info.batteryLevel;
  if (info.batteryCharging !== null) out.batteryCharging = info.batteryCharging;
  if (info.networkType) out.networkType = info.networkType;
  return out;
}

export function sanitizeGatewayConnectionLog(rawLog: unknown): GatewayConnectionLogEntry[] {
  if (!Array.isArray(rawLog)) return [];
  const validEvents = new Set<GatewayConnectionEventType>([
    'paired',
    'offline',
    'reconnected',
    'paused',
    'resumed',
    'disconnected',
    'blocked',
    'unblocked',
  ]);
  const entries: GatewayConnectionLogEntry[] = [];
  for (const item of rawLog) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const ev = typeof rec.event === 'string' ? (rec.event.trim() as GatewayConnectionEventType) : null;
    if (!ev || !validEvents.has(ev)) continue;
    const timestampMs =
      extractFlexibleTimestampMs(rec.timestampMs ?? rec.timestamp ?? rec.createdAt ?? rec.at) ?? null;
    if (!timestampMs) continue;
    const labelBn =
      typeof rec.labelBn === 'string' && rec.labelBn.trim()
        ? rec.labelBn.trim().slice(0, 60)
        : getConnectionEventLabelBn(ev);
    const id =
      typeof rec.id === 'string' && rec.id.trim()
        ? rec.id.trim().slice(0, 80)
        : `${ev}_${timestampMs}`;
    const noteBn =
      typeof rec.noteBn === 'string' && rec.noteBn.trim()
        ? rec.noteBn.trim().slice(0, 160)
        : null;
    entries.push({
      id,
      event: ev,
      labelBn,
      timestampMs,
      ...(noteBn ? { noteBn } : {}),
    });
  }
  return mergeGatewayConnectionLogs(entries);
}

/**
 * Merges and deduplicates connection log entries, sorted newest-first and capped at 20.
 */
export function mergeGatewayConnectionLogs(
  ...logs: ReadonlyArray<ReadonlyArray<GatewayConnectionLogEntry> | undefined | null>
): GatewayConnectionLogEntry[] {
  const flat: GatewayConnectionLogEntry[] = [];
  for (const list of logs) {
    if (!Array.isArray(list)) continue;
    for (const entry of list) {
      if (!entry || !Number.isFinite(entry.timestampMs) || entry.timestampMs <= 0) continue;
      flat.push({
        id: entry.id || `${entry.event}_${entry.timestampMs}`,
        event: entry.event,
        labelBn: entry.labelBn || getConnectionEventLabelBn(entry.event),
        timestampMs: Math.floor(entry.timestampMs),
        ...(entry.noteBn ? { noteBn: entry.noteBn } : {}),
      });
    }
  }

  flat.sort((a, b) => b.timestampMs - a.timestampMs);

  const deduped: GatewayConnectionLogEntry[] = [];
  for (const item of flat) {
    const duplicate = deduped.some(
      (existing) =>
        existing.event === item.event && Math.abs(existing.timestampMs - item.timestampMs) < 10_000
    );
    if (!duplicate) {
      deduped.push(item);
    }
    if (deduped.length >= MAX_GATEWAY_CONNECTION_LOG_EVENTS) break;
  }
  return deduped;
}

/**
 * Appends a single status transition to the log ONLY when status meaningfully changes.
 * Never duplicates consecutive 'offline' events while still offline.
 */
export function appendGatewayConnectionLog(
  existingLog: ReadonlyArray<GatewayConnectionLogEntry> | undefined | null,
  params: {
    event: GatewayConnectionEventType;
    timestampMs: number;
    noteBn?: string | null;
  }
): GatewayConnectionLogEntry[] {
  const existing = mergeGatewayConnectionLogs(existingLog);
  const latest = existing[0] ?? null;

  if (latest) {
    // Avoid recording the same transition twice back-to-back within 10s
    if (latest.event === params.event && Math.abs(latest.timestampMs - params.timestampMs) < 10_000) {
      return existing;
    }
    // Never log 'offline' twice consecutively without an online/paired/resumed transition in between
    if (params.event === 'offline' && latest.event === 'offline') {
      return existing;
    }
  }

  const nextEntry: GatewayConnectionLogEntry = {
    id: `${params.event}_${Math.floor(params.timestampMs)}`,
    event: params.event,
    labelBn: getConnectionEventLabelBn(params.event),
    timestampMs: Math.floor(params.timestampMs),
    ...(params.noteBn ? { noteBn: params.noteBn } : {}),
  };

  return mergeGatewayConnectionLogs([nextEntry], existing);
}

/**
 * Evaluates whether an active unpaused phone has gone offline after missing heartbeats
 * (lastSeenMs + DEVICE_ONLINE_WINDOW_MS <= nowMs) and records an 'offline' transition ONCE
 * without modifying lastSeenAt or auto-disconnecting.
 */
export function buildEffectiveConnectionLogWithOfflineDetection(params: {
  existingLog?: ReadonlyArray<GatewayConnectionLogEntry> | null;
  pairedAtMs?: number | null;
  lastSeenMs?: number | null;
  blockedAtMs?: number | null;
  status: GatewayDeviceStatus;
  paused: boolean;
  blocked?: boolean;
  nowMs?: number;
}): {
  log: GatewayConnectionLogEntry[];
  newlyDetectedOfflineEvent: GatewayConnectionLogEntry | null;
} {
  const nowMs = params.nowMs ?? Date.now();
  let log = mergeGatewayConnectionLogs(params.existingLog);

  // Backfill initial paired event if no 'paired' event exists yet and pairedAtMs is genuinely recorded
  if (
    params.pairedAtMs &&
    Number.isFinite(params.pairedAtMs) &&
    params.pairedAtMs > 0 &&
    !log.some((e) => e.event === 'paired')
  ) {
    log = appendGatewayConnectionLog(log, {
      event: 'paired',
      timestampMs: params.pairedAtMs,
    });
  }

  if (
    (params.status === 'blocked' || params.blocked === true) &&
    params.blockedAtMs &&
    !log.some((e) => e.event === 'blocked')
  ) {
    log = appendGatewayConnectionLog(log, {
      event: 'blocked',
      timestampMs: params.blockedAtMs,
    });
  }

  const isUnpausedActive =
    params.status === 'active' && !params.paused && params.blocked !== true;

  if (isUnpausedActive && params.lastSeenMs && Number.isFinite(params.lastSeenMs)) {
    const offlineAtMs = Math.floor(params.lastSeenMs + DEVICE_ONLINE_WINDOW_MS);
    if (nowMs >= offlineAtMs) {
      const latestAfterLastSeen = log.find((e) => e.timestampMs >= params.lastSeenMs!);
      const alreadyRecordedForThisGap =
        log[0]?.event === 'offline' || latestAfterLastSeen?.event === 'offline';
      if (!alreadyRecordedForThisGap) {
        const offlineEv: GatewayConnectionLogEntry = {
          id: `offline_${offlineAtMs}`,
          event: 'offline',
          labelBn: getConnectionEventLabelBn('offline'),
          timestampMs: offlineAtMs,
        };
        log = appendGatewayConnectionLog(log, offlineEv);
        return { log, newlyDetectedOfflineEvent: offlineEv };
      }
    }
  }

  return { log, newlyDetectedOfflineEvent: null };
}

function normalizeIdentityToken(raw: string | null | undefined): string {
  return (raw || '').trim().toLowerCase();
}

function normalizeModelToken(raw: string | null | undefined): string {
  return (raw || '').trim().toLowerCase().replace(/\s+/g, ' ');
}

function normalizeSimPhoneDigits(raw: string | null | undefined): string {
  const digits = (raw || '').replace(/\D/g, '');
  if (!digits) return '';
  if (digits.startsWith('880') && digits.length >= 13) {
    return digits.slice(-11);
  }
  if (digits.length >= 10) {
    return digits.slice(-11);
  }
  return '';
}

export interface DedupeGatewayDeviceCandidate {
  id: string;
  uid: string;
  deviceId?: string | null;
  installationId?: string | null;
  deviceFingerprint?: string | null;
  deviceName?: string | null;
  model?: string | null;
  manufacturer?: string | null;
  androidVersion?: string | null;
  appVersion?: string | null;
  batteryLevel?: number | null;
  batteryCharging?: boolean | null;
  networkType?: string | null;
  deviceInfo?: Record<string, unknown> | null;
  sims?: GatewaySimInfo[];
  status: GatewayDeviceStatus;
  paused: boolean;
  blocked?: boolean;
  blockedAt?: unknown;
  blockedAtMs?: number | null;
  pairedAt?: unknown;
  pairedAtMs?: number | null;
  firstPairedAt?: unknown;
  firstPairedAtMs?: number | null;
  lastSeenAt?: unknown;
  lastSeenAtMs?: number | null;
  updatedAt?: unknown;
  updatedAtMs?: number | null;
  todaySentCount?: number;
  todayDate?: string;
  totalSentCount?: number | null;
  connectionLog?: GatewayConnectionLogEntry[];
  archived?: boolean;
  mergedIntoUid?: string | null;
  mergedUids?: string[];
  tenantId?: string | null;
  maskedKey: string;
  keyHash: string;
  pairingToken: string;
  queuePaused: boolean;
  pauseReason?: string | null;
  remotePaused?: boolean;
  remotePauseUpdatedAt?: unknown;
  licenceId?: string | null;
  licenceEdition?: 'single_user' | 'provider' | null;
  licenceStatus?: 'active' | 'expired' | 'revoked' | null;
  licenceExpiryIso?: string | null;
  lastAlertLevel: BundleAlertLevel;
}

interface DeviceIdentityProfile<T extends DedupeGatewayDeviceCandidate> {
  doc: T;
  info: NormalizedGatewayPhoneInfo;
  tenantKey: string;
  instId: string;
  fp: string;
  devId: string;
  modelKey: string;
  simDigits: string[];
  recencyMs: number;
  earliestPairedMs: number | null;
  lastSeenMs: number | null;
  pairedAtMs: number | null;
  updatedAtMs: number | null;
  blockedAtMs: number | null;
}

function buildDeviceIdentityProfile<T extends DedupeGatewayDeviceCandidate>(
  doc: T
): DeviceIdentityProfile<T> {
  const info = extractGatewayPhoneInfo(doc);
  const rawTid = typeof doc.tenantId === 'string' ? doc.tenantId.trim() : '';
  const tenantKey =
    !rawTid || rawTid === 'default' || rawTid === 'platform' || rawTid === 'null' ? '' : rawTid;

  const instId = normalizeIdentityToken(info.installationId ?? doc.installationId);
  const fp = normalizeIdentityToken(info.deviceFingerprint ?? doc.deviceFingerprint);
  const devId = normalizeIdentityToken(doc.deviceId);
  const modelKey = normalizeModelToken(info.model ?? doc.model);
  const simDigits = (Array.isArray(doc.sims) ? doc.sims : [])
    .map((s) => normalizeSimPhoneDigits(s?.number))
    .filter((n) => Boolean(n));

  const pairedAtMs = doc.pairedAtMs ?? extractFlexibleTimestampMs(doc.pairedAt);
  const firstPairedAtMs = doc.firstPairedAtMs ?? extractFlexibleTimestampMs(doc.firstPairedAt);
  const lastSeenMs = doc.lastSeenAtMs ?? extractFlexibleTimestampMs(doc.lastSeenAt);
  const updatedAtMs = doc.updatedAtMs ?? extractFlexibleTimestampMs(doc.updatedAt);
  const blockedAtMs = doc.blockedAtMs ?? extractFlexibleTimestampMs(doc.blockedAt);

  const pairedCandidates = [firstPairedAtMs, pairedAtMs].filter(
    (v): v is number => typeof v === 'number' && v > 0
  );
  const earliestPairedMs = pairedCandidates.length > 0 ? Math.min(...pairedCandidates) : null;
  const recencyMs = Math.max(lastSeenMs ?? 0, pairedAtMs ?? 0, updatedAtMs ?? 0);

  return {
    doc,
    info,
    tenantKey,
    instId,
    fp,
    devId,
    modelKey,
    simDigits,
    recencyMs,
    earliestPairedMs,
    lastSeenMs,
    pairedAtMs,
    updatedAtMs,
    blockedAtMs,
  };
}

function isSamePhysicalGatewayPhone<T extends DedupeGatewayDeviceCandidate>(
  a: DeviceIdentityProfile<T>,
  b: DeviceIdentityProfile<T>
): boolean {
  if (a.tenantKey !== b.tenantKey) return false;

  // Conflict guards: never merge two phones with conflicting explicit installation/hardware IDs
  if (a.instId && b.instId && a.instId !== b.instId) return false;
  if (a.fp && b.fp && a.fp !== b.fp) return false;

  // 1. Explicit mergedInto link
  const aMergedTarget = (a.doc.mergedIntoUid || '').trim();
  const bMergedTarget = (b.doc.mergedIntoUid || '').trim();
  if (aMergedTarget && aMergedTarget === b.doc.uid) return true;
  if (bMergedTarget && bMergedTarget === a.doc.uid) return true;

  // 2. Same installationId or deviceFingerprint (stable across re-pairs)
  if (a.instId && b.instId && a.instId === b.instId) return true;
  if (a.fp && b.fp && a.fp === b.fp) return true;

  // 3. Same deviceId
  if (a.devId && b.devId && a.devId === b.devId) return true;

  // 4. Fallback when deviceId is missing on an older record OR re-paired without installationId:
  // cautiously require BOTH exact normalized model AND at least one matching SIM phone number
  if ((!a.devId || !b.devId || (!a.instId && !a.fp && !b.instId && !b.fp)) && a.modelKey && b.modelKey && a.modelKey === b.modelKey) {
    if (a.simDigits.length > 0 && b.simDigits.length > 0) {
      const shareSim = a.simDigits.some((num) => b.simDigits.includes(num));
      if (shareSim) return true;
    }
  }

  return false;
}

/**
 * Deduplicates gatewayDevices so each physical phone renders at most ONE card.
 * Merges old duplicate docs into the newest record, preserving the earliest first-paired date,
 * freshest phone info/SIMs, combined sent counters, and unified connection log (max 20).
 */
export function dedupeGatewayDevices<T extends DedupeGatewayDeviceCandidate>(
  devices: readonly T[],
  todayDateKey: string = getTodayDateKey()
): Array<T & {
  model: string | null;
  manufacturer: string | null;
  androidVersion: string | null;
  appVersion: string | null;
  batteryLevel: number | null;
  batteryCharging: boolean | null;
  networkType: string | null;
  installationId: string | null;
  deviceFingerprint: string | null;
  todaySentCount: number;
  todayDate: string;
  totalSentCount: number | null;
  firstPairedAtMs: number | null;
  lastSeenAtMs: number | null;
  pairedAtMs: number | null;
  connectionLog: GatewayConnectionLogEntry[];
  mergedUids: string[];
}> {
  if (!Array.isArray(devices) || devices.length === 0) return [];

  const profiles = devices.map((d) => buildDeviceIdentityProfile(d));
  const groups: DeviceIdentityProfile<T>[][] = [];

  for (const prof of profiles) {
    const existingGroup = groups.find((grp) => grp.some((member) => isSamePhysicalGatewayPhone(member, prof)));
    if (existingGroup) {
      existingGroup.push(prof);
    } else {
      groups.push([prof]);
    }
  }

  const mergedResults = groups.map((grp) => {
    const nonArchived = grp.filter((p) => p.doc.archived !== true && !p.doc.mergedIntoUid);
    const pool = nonArchived.length > 0 ? nonArchived : grp;

    const sortedPool = [...pool].sort((a, b) => {
      if (b.recencyMs !== a.recencyMs) return b.recencyMs - a.recencyMs;
      const aActive = a.doc.status === 'active' ? 1 : 0;
      const bActive = b.doc.status === 'active' ? 1 : 0;
      return bActive - aActive;
    });

    const canonical = sortedPool[0];
    const allSortedDesc = [...grp].sort((a, b) => b.recencyMs - a.recencyMs);

    // Preserve earliest paired timestamp across all records for this physical phone
    const allEarliestPaired = grp
      .map((p) => p.earliestPairedMs)
      .filter((v): v is number => typeof v === 'number' && v > 0);
    const firstPairedAtMs = allEarliestPaired.length > 0 ? Math.min(...allEarliestPaired) : null;

    const earliestDoc =
      allEarliestPaired.length > 0
        ? grp.find((p) => p.earliestPairedMs === firstPairedAtMs) ?? canonical
        : canonical;

    const pickFirstStr = (getter: (p: DeviceIdentityProfile<T>) => string | null | undefined): string | null => {
      for (const p of allSortedDesc) {
        const val = getter(p);
        if (typeof val === 'string' && val.trim()) return val.trim();
      }
      return null;
    };

    const pickFirstNum = (getter: (p: DeviceIdentityProfile<T>) => number | null | undefined): number | null => {
      for (const p of allSortedDesc) {
        const val = getter(p);
        if (typeof val === 'number' && Number.isFinite(val)) return val;
      }
      return null;
    };

    const pickFirstBool = (getter: (p: DeviceIdentityProfile<T>) => boolean | null | undefined): boolean | null => {
      for (const p of allSortedDesc) {
        const val = getter(p);
        if (typeof val === 'boolean') return val;
      }
      return null;
    };

    const bestSims =
      allSortedDesc.find((p) => Array.isArray(p.doc.sims) && p.doc.sims.length > 0)?.doc.sims ??
      canonical.doc.sims ??
      [];

    // Combine todaySentCount across merged docs on todayDateKey (separate device keys claim disjoint jobs)
    const todaySentCount = grp.reduce((sum, p) => {
      if (p.doc.todayDate === todayDateKey && typeof p.doc.todaySentCount === 'number') {
        return sum + Math.max(0, p.doc.todaySentCount);
      }
      return sum;
    }, 0);

    const trackedTotals = grp
      .map((p) => p.info.totalSentCount)
      .filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
    const totalSentCount =
      trackedTotals.length > 0 ? trackedTotals.reduce((a, b) => a + b, 0) : null;

    const mergedLogs = mergeGatewayConnectionLogs(
      ...grp.map((p) => sanitizeGatewayConnectionLog(p.doc.connectionLog))
    );

    const mergedUids = Array.from(
      new Set(
        grp.flatMap((p) => [
          p.doc.uid,
          ...(Array.isArray(p.doc.mergedUids) ? p.doc.mergedUids : []),
        ])
      )
    );

    const canonicalName =
      (canonical.doc.deviceName || '').trim() ||
      pickFirstStr((p) => p.doc.deviceName) ||
      pickFirstStr((p) => p.info.model) ||
      'গেটওয়ে ফোন';

    return {
      ...canonical.doc,
      deviceName: canonicalName,
      sims: bestSims,
      todaySentCount,
      todayDate: canonical.doc.todayDate || todayDateKey,
      firstPairedAt: earliestDoc.doc.firstPairedAt ?? earliestDoc.doc.pairedAt ?? canonical.doc.pairedAt ?? null,
      firstPairedAtMs,
      pairedAtMs: canonical.pairedAtMs,
      lastSeenAtMs: canonical.lastSeenMs,
      model: pickFirstStr((p) => p.info.model),
      manufacturer: pickFirstStr((p) => p.info.manufacturer),
      androidVersion: pickFirstStr((p) => p.info.androidVersion),
      appVersion: pickFirstStr((p) => p.info.appVersion),
      batteryLevel: pickFirstNum((p) => p.info.batteryLevel),
      batteryCharging: pickFirstBool((p) => p.info.batteryCharging),
      networkType: pickFirstStr((p) => p.info.networkType),
      installationId: pickFirstStr((p) => p.info.installationId),
      deviceFingerprint: pickFirstStr((p) => p.info.deviceFingerprint),
      totalSentCount,
      connectionLog: mergedLogs,
      mergedUids,
    };
  });

  // Sort final cards newest-activity-first
  return mergedResults.sort((a, b) => {
    const aMs = a.lastSeenAtMs ?? a.pairedAtMs ?? a.firstPairedAtMs ?? 0;
    const bMs = b.lastSeenAtMs ?? b.pairedAtMs ?? b.firstPairedAtMs ?? 0;
    return bMs - aMs;
  });
}

// =============================================================================
// Prompt 27: Last Connected Gateway Phone Selector & Safe Stale-Record Cleanup Planner
// =============================================================================

export const STALE_GATEWAY_OFFLINE_THRESHOLD_MS = 24 * 60 * 60 * 1000; // 24 hours

/**
 * Selects the single most relevant "last connected" gateway phone to highlight on the dashboard.
 * Priority:
 * 1. Currently online active phone (most recently seen)
 * 2. Active/paused phone (most recently seen, even if currently offline — info stays visible)
 * 3. Most recently seen disconnected non-blocked phone
 * 4. Fallback to most recently seen device if only blocked devices exist
 */
export function selectLastConnectedGatewayDevice<T extends DedupeGatewayDeviceCandidate>(
  devices: readonly T[],
  nowMs: number = Date.now(),
  todayDateKey: string = getTodayDateKey(new Date(nowMs))
): (ReturnType<typeof dedupeGatewayDevices<T>>[number]) | null {
  const deduped = dedupeGatewayDevices(devices, todayDateKey);
  if (deduped.length === 0) return null;

  const score = (d: (typeof deduped)[number]): number => {
    const lastSeenMs = d.lastSeenAtMs ?? extractFlexibleTimestampMs(d.lastSeenAt);
    const display = resolveGatewayDisplayStatus(d, lastSeenMs, nowMs);
    if (display === 'online') return 5;
    if (display === 'paused') return 4;
    if (display === 'offline') return 3;
    if (display === 'disconnected') return 2;
    return 1; // blocked
  };

  return [...deduped].sort((a, b) => {
    const sDiff = score(b) - score(a);
    if (sDiff !== 0) return sDiff;
    const aMs = a.lastSeenAtMs ?? a.pairedAtMs ?? a.firstPairedAtMs ?? 0;
    const bMs = b.lastSeenAtMs ?? b.pairedAtMs ?? b.firstPairedAtMs ?? 0;
    return bMs - aMs;
  })[0] ?? null;
}

export interface GatewayCleanupPlan<T extends DedupeGatewayDeviceCandidate> {
  totalRawCount: number;
  keepDevices: T[];
  removeDevices: T[];
  keepUids: string[];
  removeUids: string[];
  duplicateCount: number;
  staleCount: number;
  removableCount: number;
}

/**
 * Computes a safe, deterministic cleanup plan over RAW `gatewayDevices` records.
 * Guarantees:
 * - NEVER marks any currently online device for removal.
 * - Keeps the canonical newest record for every currently online or recently active physical phone.
 * - If no phone is currently online, ALWAYS preserves the single most recently connected real phone
 *   so the dashboard & gateway page never lose the last real phone's info.
 * - Marks duplicate records (same physical phone), archived/merged docs, disconnected legacy docs,
 *   and stale >24h-offline ghost docs (when a fresher real phone exists) for removal.
 * - Only touches `gatewayDevices` — never SMS, payments, or user records.
 */
export function planGatewayDeviceCleanup<T extends DedupeGatewayDeviceCandidate>(
  rawDevices: readonly T[],
  nowMs: number = Date.now()
): GatewayCleanupPlan<T> {
  if (!Array.isArray(rawDevices) || rawDevices.length === 0) {
    return {
      totalRawCount: 0,
      keepDevices: [],
      removeDevices: [],
      keepUids: [],
      removeUids: [],
      duplicateCount: 0,
      staleCount: 0,
      removableCount: 0,
    };
  }

  const profiles = rawDevices.map((d) => buildDeviceIdentityProfile(d));
  const groups: DeviceIdentityProfile<T>[][] = [];

  for (const prof of profiles) {
    const existingGroup = groups.find((grp) =>
      grp.some((member) => isSamePhysicalGatewayPhone(member, prof))
    );
    if (existingGroup) {
      existingGroup.push(prof);
    } else {
      groups.push([prof]);
    }
  }

  const removeSet = new Set<string>();
  let duplicateCount = 0;
  let staleCount = 0;

  interface GroupCanonical<U extends DedupeGatewayDeviceCandidate> {
    canonical: DeviceIdentityProfile<U>;
    isOnlineNow: boolean;
    isBlocked: boolean;
    isDisconnected: boolean;
    isArchived: boolean;
    isRecentlyActive: boolean;
  }

  const groupCanonicals: GroupCanonical<T>[] = [];

  for (const grp of groups) {
    const sorted = [...grp].sort((a, b) => {
      const aOnline = isDeviceOnline(a.doc.status, a.lastSeenMs, nowMs) ? 1 : 0;
      const bOnline = isDeviceOnline(b.doc.status, b.lastSeenMs, nowMs) ? 1 : 0;
      if (bOnline !== aOnline) return bOnline - aOnline;

      const aLive = a.doc.archived !== true && !a.doc.mergedIntoUid ? 1 : 0;
      const bLive = b.doc.archived !== true && !b.doc.mergedIntoUid ? 1 : 0;
      if (bLive !== aLive) return bLive - aLive;

      if (b.recencyMs !== a.recencyMs) return b.recencyMs - a.recencyMs;

      const aActive = a.doc.status === 'active' ? 1 : 0;
      const bActive = b.doc.status === 'active' ? 1 : 0;
      return bActive - aActive;
    });

    const canonical = sorted[0];

    // All non-canonical records in this physical phone group are duplicates (unless themselves online, which we never delete)
    for (let i = 1; i < sorted.length; i += 1) {
      const dup = sorted[i];
      const dupOnline = isDeviceOnline(dup.doc.status, dup.lastSeenMs, nowMs);
      if (!dupOnline) {
        removeSet.add(dup.doc.uid);
        duplicateCount += 1;
      }
    }

    const isOnlineNow = isDeviceOnline(canonical.doc.status, canonical.lastSeenMs, nowMs);
    const isBlocked = isGatewayDeviceBlocked(canonical.doc);
    const isDisconnected = canonical.doc.status === 'disconnected';
    const isArchived = canonical.doc.archived === true || Boolean(canonical.doc.mergedIntoUid);
    const isRecentlyActive =
      canonical.doc.status === 'active' &&
      !isBlocked &&
      !isArchived &&
      canonical.lastSeenMs !== null &&
      nowMs - canonical.lastSeenMs <= STALE_GATEWAY_OFFLINE_THRESHOLD_MS;

    groupCanonicals.push({
      canonical,
      isOnlineNow,
      isBlocked,
      isDisconnected,
      isArchived,
      isRecentlyActive,
    });
  }

  // Decide which canonical group reps are real current phones vs stale historical/ghost entries
  const freshOrOnlineCanonicals = groupCanonicals.filter(
    (g) => g.isOnlineNow || g.isRecentlyActive
  );

  // If no phone is online or active within 24h, preserve the single most recently seen non-blocked phone
  let fallbackPreservedUid: string | null = null;
  if (freshOrOnlineCanonicals.length === 0) {
    const candidates = groupCanonicals
      .filter((g) => !g.isBlocked)
      .sort((a, b) => {
        const aActive = a.canonical.doc.status === 'active' ? 1 : 0;
        const bActive = b.canonical.doc.status === 'active' ? 1 : 0;
        if (bActive !== aActive) return bActive - aActive;
        return b.canonical.recencyMs - a.canonical.recencyMs;
      });
    fallbackPreservedUid = candidates[0]?.canonical.doc.uid ?? groupCanonicals[0]?.canonical.doc.uid ?? null;
  }

  for (const g of groupCanonicals) {
    const uid = g.canonical.doc.uid;
    // Never remove currently online phones, blocked phones (security state), or the fallback preserved real phone
    if (g.isOnlineNow || g.isBlocked || uid === fallbackPreservedUid) {
      continue;
    }

    const isStaleCanonical =
      g.isArchived ||
      g.isDisconnected ||
      (!g.isRecentlyActive && (freshOrOnlineCanonicals.length > 0 || fallbackPreservedUid !== null));

    if (isStaleCanonical) {
      removeSet.add(uid);
      staleCount += 1;
    }
  }

  const keepDevices = rawDevices.filter((d) => !removeSet.has(d.uid));
  const removeDevices = rawDevices.filter((d) => removeSet.has(d.uid));

  return {
    totalRawCount: rawDevices.length,
    keepDevices,
    removeDevices,
    keepUids: keepDevices.map((d) => d.uid),
    removeUids: removeDevices.map((d) => d.uid),
    duplicateCount,
    staleCount,
    removableCount: removeDevices.length,
  };
}


