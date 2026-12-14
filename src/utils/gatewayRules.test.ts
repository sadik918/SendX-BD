import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computePhoneSyncedBundleSummary,
  DEVICE_ONLINE_WINDOW_MS,
  evaluateBundleAlertLevel,
  evaluateGatewayReport,
  evaluateStuckJob,
  getGatewayDisplayStatusLabelBn,
  isDeviceOnline,
  isGatewayDeviceBlocked,
  isPairingCodeExpired,
  maskDeviceKey,
  maskSimPhoneNumber,
  PAIRING_CODE_TTL_MS,
  resolveGatewayDisplayStatus,
  sanitizeGatewaySims,
  shouldEmitBundleAlert,
  sortPendingJobsForClaim,
  STUCK_JOB_TIMEOUT_MS,
} from './gatewayRules';

test('Job claim ordering: priority (high) before normal, then oldest first', () => {
  const sorted = sortPendingJobsForClaim([
    { id: 'c2', priority: 'normal', createdAtMs: 200 },
    { id: 'c1', priority: 'normal', createdAtMs: 100 },
    { id: 'otp2', priority: 'high', createdAtMs: 300 },
    { id: 'otp1', priority: 'high', createdAtMs: 150 },
  ]);
  assert.deepEqual(
    sorted.map((j) => j.id),
    ['otp1', 'otp2', 'c1', 'c2']
  );
});

test('Idempotent report state machine: pending -> claimed -> sent -> delivered & duplicate no-ops', () => {
  const sent = evaluateGatewayReport({
    currentStatus: 'claimed',
    alreadyRefunded: false,
    incomingStatus: 'sent',
  });
  assert.equal(sent.changed, true);
  assert.equal(sent.nextStatus, 'sent');
  assert.equal(sent.shouldIncrementSent, true);
  assert.equal(sent.shouldDecrementPending, true);
  assert.equal(sent.shouldIncrementDeviceTodaySent, true);
  assert.equal(sent.shouldRefund, false);

  // Duplicate 'sent' report changes nothing
  const dupSent = evaluateGatewayReport({
    currentStatus: 'sent',
    alreadyRefunded: false,
    incomingStatus: 'sent',
  });
  assert.equal(dupSent.changed, false);
  assert.equal(dupSent.shouldIncrementSent, false);
  assert.equal(dupSent.shouldIncrementDeviceTodaySent, false);

  // Transition sent -> delivered does NOT double-count sent
  const delivered = evaluateGatewayReport({
    currentStatus: 'sent',
    alreadyRefunded: false,
    incomingStatus: 'delivered',
  });
  assert.equal(delivered.changed, true);
  assert.equal(delivered.nextStatus, 'delivered');
  assert.equal(delivered.shouldIncrementSent, false);
  assert.equal(delivered.setDeliveredAt, true);

  // Duplicate delivered or late failed after delivered is a no-op
  const dupDelivered = evaluateGatewayReport({
    currentStatus: 'delivered',
    alreadyRefunded: false,
    incomingStatus: 'delivered',
  });
  assert.equal(dupDelivered.changed, false);

  const lateFailed = evaluateGatewayReport({
    currentStatus: 'delivered',
    alreadyRefunded: false,
    incomingStatus: 'failed',
  });
  assert.equal(lateFailed.changed, false);
  assert.equal(lateFailed.shouldRefund, false);
});

test('Failed report refunds customer exactly once', () => {
  const firstFail = evaluateGatewayReport({
    currentStatus: 'claimed',
    alreadyRefunded: false,
    incomingStatus: 'failed',
  });
  assert.equal(firstFail.changed, true);
  assert.equal(firstFail.nextStatus, 'failed');
  assert.equal(firstFail.shouldRefund, true);
  assert.equal(firstFail.shouldDecrementPending, true);

  // Duplicate failed report never double-refunds
  const secondFail = evaluateGatewayReport({
    currentStatus: 'failed',
    alreadyRefunded: true,
    incomingStatus: 'failed',
  });
  assert.equal(secondFail.changed, false);
  assert.equal(secondFail.shouldRefund, false);
});

test('Stuck-job recovery: returns to pending max 2 times, then fails and refunds', () => {
  const now = 10_000_000;
  const freshClaim = evaluateStuckJob({
    status: 'claimed',
    claimedAtMs: now - 10 * 60 * 1000,
    stuckReturnCount: 0,
    nowMs: now,
  });
  assert.equal(freshClaim.action, 'none');

  const return1 = evaluateStuckJob({
    status: 'claimed',
    claimedAtMs: now - STUCK_JOB_TIMEOUT_MS - 1000,
    stuckReturnCount: 0,
    nowMs: now,
  });
  assert.equal(return1.action, 'requeue');
  assert.equal(return1.nextReturnCount, 1);

  const return2 = evaluateStuckJob({
    status: 'claimed',
    claimedAtMs: now - STUCK_JOB_TIMEOUT_MS - 1000,
    stuckReturnCount: 1,
    nowMs: now,
  });
  assert.equal(return2.action, 'requeue');
  assert.equal(return2.nextReturnCount, 2);

  const thirdTimeout = evaluateStuckJob({
    status: 'claimed',
    claimedAtMs: now - STUCK_JOB_TIMEOUT_MS - 1000,
    stuckReturnCount: 2,
    nowMs: now,
  });
  assert.equal(thirdTimeout.action, 'fail_and_refund');
});

test('Pairing code 10-minute expiration and 6-minute device online window', () => {
  const start = 1_000_000;
  const expiresAt = start + PAIRING_CODE_TTL_MS;
  assert.equal(isPairingCodeExpired(expiresAt, start + 9 * 60 * 1000), false);
  assert.equal(isPairingCodeExpired(expiresAt, start + 10 * 60 * 1000), true);

  assert.equal(DEVICE_ONLINE_WINDOW_MS, 6 * 60 * 1000);
  assert.equal(isDeviceOnline('active', start, start + 90_000), true);
  assert.equal(isDeviceOnline('active', start, start + 5 * 60 * 1000 + 59_000), true);
  assert.equal(isDeviceOnline('active', start, start + 6 * 60 * 1000 + 1_000), false);
  assert.equal(isDeviceOnline('disconnected', start, start + 10_000), false);
  assert.equal(isDeviceOnline('blocked', start, start + 10_000), false);
});

test('Honest gateway display statuses (online, paused, offline, disconnected, blocked) and SIM masking', () => {
  const now = 5_000_000;
  assert.equal(
    resolveGatewayDisplayStatus({ status: 'active', paused: false }, now - 2 * 60_000, now),
    'online'
  );
  assert.equal(
    resolveGatewayDisplayStatus({ status: 'active', paused: true }, now - 2 * 60_000, now),
    'paused'
  );
  assert.equal(
    resolveGatewayDisplayStatus({ status: 'active', paused: false }, now - 7 * 60_000, now),
    'offline'
  );
  assert.equal(
    resolveGatewayDisplayStatus({ status: 'disconnected', paused: true }, now - 30_000, now),
    'disconnected'
  );
  assert.equal(
    resolveGatewayDisplayStatus({ status: 'blocked', paused: true, blocked: true }, now - 10_000, now),
    'blocked'
  );
  assert.equal(
    resolveGatewayDisplayStatus({ status: 'active', paused: false, blocked: true }, now - 10_000, now),
    'blocked'
  );

  assert.equal(isGatewayDeviceBlocked({ status: 'blocked' }), true);
  assert.equal(isGatewayDeviceBlocked({ status: 'active', blocked: true }), true);
  assert.equal(isGatewayDeviceBlocked({ status: 'disconnected', blocked: false }), false);

  assert.equal(getGatewayDisplayStatusLabelBn('online'), 'অনলাইন');
  assert.equal(getGatewayDisplayStatusLabelBn('paused'), 'সাময়িক বন্ধ');
  assert.equal(getGatewayDisplayStatusLabelBn('offline'), 'অফলাইন');
  assert.equal(getGatewayDisplayStatusLabelBn('disconnected'), 'বিচ্ছিন্ন');
  assert.equal(getGatewayDisplayStatusLabelBn('blocked'), 'ব্লক করা');

  assert.equal(maskSimPhoneNumber('01712345678'), '017••••5678');
  assert.equal(maskSimPhoneNumber(''), 'নম্বর অজানা');
});

test('Bundle alert threshold crossing and device key masking', () => {
  const thresholds = { thresholdHigh: 200, thresholdMedium: 100, thresholdLow: 50 };
  assert.equal(evaluateBundleAlertLevel(250, thresholds), 'ok');
  assert.equal(evaluateBundleAlertLevel(180, thresholds), 'high');
  assert.equal(evaluateBundleAlertLevel(90, thresholds), 'medium');
  assert.equal(evaluateBundleAlertLevel(40, thresholds), 'low');
  assert.equal(evaluateBundleAlertLevel(0, thresholds), 'empty');

  assert.equal(shouldEmitBundleAlert('ok', 'high'), true);
  assert.equal(shouldEmitBundleAlert('high', 'high'), false);
  assert.equal(shouldEmitBundleAlert('high', 'medium'), true);
  assert.equal(shouldEmitBundleAlert('low', 'empty'), true);

  const masked = maskDeviceKey('gw_abcdef1234567890_secret9z8y');
  assert.equal(masked.startsWith('gw_abc'), true);
  assert.equal(masked.endsWith('9z8y'), true);
  assert.equal(masked.includes('secret'), false);
});

test('Phone-heartbeat bundle single source of truth (online, offline last-sync, blocked excluded, no invented fallback)', () => {
  const now = 20_000_000;
  const thresholds = { thresholdHigh: 200, thresholdMedium: 100, thresholdLow: 50 };

  // sanitizeGatewaySims preserves bundleTotal when valid
  const cleaned = sanitizeGatewaySims([
    { slot: 1, operator: 'Robi', number: '01812345678', bundleRemaining: 99, bundleTotal: 100 },
  ]);
  assert.equal(cleaned.length, 1);
  assert.equal(cleaned[0].bundleRemaining, 99);
  assert.equal(cleaned[0].bundleTotal, 100);

  // Online phone reports 99/100 -> dashboard derives 99 (never a separate web simStock value)
  const onlineSummary = computePhoneSyncedBundleSummary(
    [
      {
        status: 'active',
        lastSeenAt: { toMillis: () => now - 60_000 },
        sims: [{ bundleRemaining: 99, bundleTotal: 100 }],
      },
    ],
    thresholds,
    now
  );
  assert.equal(onlineSummary.hasSyncedData, true);
  assert.equal(onlineSummary.anyPhoneOnline, true);
  assert.equal(onlineSummary.remainingSms, 99);
  assert.equal(onlineSummary.totalSms, 100);
  assert.equal(onlineSummary.alertLevel, 'medium');

  // Offline phone (> 6m stale) -> keeps last synced 99 with anyPhoneOnline: false and lastSyncedMs
  const offlineSummary = computePhoneSyncedBundleSummary(
    [
      {
        status: 'active',
        lastSeenAt: { toMillis: () => now - 12 * 60_000 },
        sims: [{ bundleRemaining: 99, bundleTotal: 100 }],
      },
    ],
    thresholds,
    now
  );
  assert.equal(offlineSummary.hasSyncedData, true);
  assert.equal(offlineSummary.anyPhoneOnline, false);
  assert.equal(offlineSummary.remainingSms, 99);
  assert.equal(offlineSummary.lastSyncedMs, now - 12 * 60_000);

  // Blocked device is ignored; no synced device returns null remainingSms (never invented)
  const blockedOnlySummary = computePhoneSyncedBundleSummary(
    [
      {
        status: 'blocked',
        blocked: true,
        lastSeenAt: { toMillis: () => now - 30_000 },
        sims: [{ bundleRemaining: 500 }],
      },
    ],
    thresholds,
    now
  );
  assert.equal(blockedOnlySummary.hasSyncedData, false);
  assert.equal(blockedOnlySummary.remainingSms, null);
  assert.equal(blockedOnlySummary.anyPhoneOnline, false);
});

