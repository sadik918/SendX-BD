import test from 'node:test';
import assert from 'node:assert/strict';
import {
  appendGatewayConnectionLog,
  buildEffectiveConnectionLogWithOfflineDetection,
  computePhoneSyncedBundleSummary,
  dedupeGatewayDevices,
  DEVICE_ONLINE_WINDOW_MS,
  evaluateBundleAlertLevel,
  evaluateGatewayReport,
  evaluateStuckJob,
  extractGatewayPhoneInfo,
  getGatewayDisplayStatusLabelBn,
  isDeviceOnline,
  isGatewayDeviceBlocked,
  isPairingCodeExpired,
  maskDeviceKey,
  maskSimPhoneNumber,
  MAX_GATEWAY_CONNECTION_LOG_EVENTS,
  PAIRING_CODE_TTL_MS,
  resolveGatewayDisplayStatus,
  sanitizeGatewayPhonePayload,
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

test('Phone telemetry extraction normalizes flat and nested fields without inventing missing values', () => {
  const nested = extractGatewayPhoneInfo({
    deviceName: 'Office Gateway',
    deviceInfo: {
      manufacturer: 'Samsung',
      deviceModel: 'Galaxy A54',
      osVersion: '14',
      appVersionName: '1.2.3',
      versionCode: 12,
      battery: '84%',
      isCharging: true,
      connectionType: 'Wi-Fi',
      installationId: 'inst-abc-123',
      androidId: 'fp-xyz',
      totalSent: 420,
    },
  });

  assert.equal(nested.model, 'Samsung Galaxy A54');
  assert.equal(nested.androidVersion, 'Android 14');
  assert.equal(nested.appVersion, '1.2.3 (12)');
  assert.equal(nested.batteryLevel, 84);
  assert.equal(nested.batteryCharging, true);
  assert.equal(nested.networkType, 'Wi-Fi');
  assert.equal(nested.installationId, 'inst-abc-123');
  assert.equal(nested.deviceFingerprint, 'fp-xyz');
  assert.equal(nested.totalSentCount, 420);

  // Missing telemetry stays strictly null (never fake numbers)
  const minimal = extractGatewayPhoneInfo({ deviceName: 'Basic Phone' });
  assert.equal(minimal.model, null);
  assert.equal(minimal.androidVersion, null);
  assert.equal(minimal.appVersion, null);
  assert.equal(minimal.batteryLevel, null);
  assert.equal(minimal.networkType, null);
  assert.equal(minimal.totalSentCount, null);

  const sanitized = sanitizeGatewayPhonePayload({
    model: 'Pixel 7',
    androidVersion: 'Android 14',
    appVersion: '2.0.0',
    batteryLevel: 65,
    networkType: '4G',
  });
  assert.equal(sanitized.model, 'Pixel 7');
  assert.equal(sanitized.androidVersion, 'Android 14');
  assert.equal(sanitized.batteryLevel, 65);
  assert.equal(sanitized.networkType, '4G');
});

test('Single-phone deduplication merges duplicates by deviceId / installationId / model+SIM without merging distinct phones', () => {
  const today = '2026-12-14';
  const baseFields = {
    maskedKey: 'gw_abc••••1234',
    keyHash: 'a'.repeat(64),
    pairingToken: 'tok_1234567890123456',
    queuePaused: false,
    lastAlertLevel: 'ok' as const,
  };

  // Same physical phone re-paired 3 times (same installationId, different generated deviceId/uid)
  const deduped = dedupeGatewayDevices(
    [
      {
        ...baseFields,
        id: 'uid_old_1',
        uid: 'uid_old_1',
        deviceId: 'dev_pair_1',
        installationId: 'inst_redmi_1',
        deviceName: 'Redmi Note 11',
        model: 'Xiaomi Redmi Note 11',
        androidVersion: '13',
        status: 'disconnected',
        paused: true,
        pairedAtMs: 1_000_000,
        lastSeenAtMs: 1_100_000,
        todayDate: today,
        todaySentCount: 5,
        totalSentCount: 50,
        connectionLog: [
          { id: 'paired_1', event: 'paired', labelBn: 'সংযুক্ত হয়েছে', timestampMs: 1_000_000 },
          { id: 'disc_1', event: 'disconnected', labelBn: 'বিচ্ছিন্ন', timestampMs: 1_200_000 },
        ],
      },
      {
        ...baseFields,
        id: 'uid_new_2',
        uid: 'uid_new_2',
        deviceId: 'dev_pair_2',
        installationId: 'inst_redmi_1',
        deviceName: 'Redmi Note 11',
        appVersion: '1.4.0',
        batteryLevel: 92,
        networkType: 'Wi-Fi',
        status: 'active',
        paused: false,
        pairedAtMs: 2_000_000,
        lastSeenAtMs: 2_500_000,
        todayDate: today,
        todaySentCount: 3,
        totalSentCount: 12,
        sims: [{ slot: 1, operator: 'Robi', number: '01811112222', bundleRemaining: 99, bundleTotal: 100, bundleExpiry: '2026-12-30' }],
        connectionLog: [
          { id: 'recon_2', event: 'reconnected', labelBn: 'আবার সংযুক্ত', timestampMs: 2_000_000 },
        ],
      },
      // Older record without deviceId, matching exact model + SIM of phone B
      {
        ...baseFields,
        id: 'uid_b_old',
        uid: 'uid_b_old',
        deviceId: '',
        deviceName: 'Samsung A54',
        model: 'Samsung A54',
        status: 'disconnected',
        paused: false,
        pairedAtMs: 500_000,
        lastSeenAtMs: 600_000,
        sims: [{ slot: 1, operator: 'Grameenphone', number: '+8801722223333', bundleRemaining: 20, bundleExpiry: '' }],
      },
      {
        ...baseFields,
        id: 'uid_b_new',
        uid: 'uid_b_new',
        deviceId: 'dev_samsung_b',
        deviceName: 'Samsung A54',
        model: 'Samsung A54',
        status: 'active',
        paused: false,
        pairedAtMs: 3_000_000,
        lastSeenAtMs: 3_200_000,
        sims: [{ slot: 1, operator: 'Grameenphone', number: '01722223333', bundleRemaining: 150, bundleExpiry: '' }],
      },
      // Different phone with same model as B but DIFFERENT SIM number -> MUST NOT MERGE
      {
        ...baseFields,
        id: 'uid_c_other',
        uid: 'uid_c_other',
        deviceId: 'dev_samsung_c',
        deviceName: 'Samsung A54',
        model: 'Samsung A54',
        status: 'active',
        paused: false,
        pairedAtMs: 3_100_000,
        lastSeenAtMs: 3_150_000,
        sims: [{ slot: 1, operator: 'Banglalink', number: '01944445555', bundleRemaining: 80, bundleExpiry: '' }],
      },
    ],
    today
  );

  // Result must be strictly 3 physical phones (Redmi, Samsung B, Samsung C)
  assert.equal(deduped.length, 3);

  const redmi = deduped.find((d) => d.installationId === 'inst_redmi_1');
  assert.ok(redmi);
  assert.equal(redmi.uid, 'uid_new_2');
  assert.equal(redmi.status, 'active');
  assert.equal(redmi.firstPairedAtMs, 1_000_000); // Earliest first-paired preserved
  assert.equal(redmi.androidVersion, 'Android 13'); // Inherited from older doc
  assert.equal(redmi.appVersion, '1.4.0');
  assert.equal(redmi.todaySentCount, 8); // Combined today count (5 + 3)
  assert.equal(redmi.totalSentCount, 62); // Combined total (50 + 12)
  assert.equal(redmi.connectionLog.length, 3);
  assert.deepEqual(redmi.mergedUids.sort(), ['uid_new_2', 'uid_old_1']);

  const samsungB = deduped.find((d) => d.uid === 'uid_b_new');
  assert.ok(samsungB);
  assert.equal(samsungB.firstPairedAtMs, 500_000);

  const samsungC = deduped.find((d) => d.uid === 'uid_c_other');
  assert.ok(samsungC);
});

test('Connection log caps at 20 events, avoids duplicate offline entries, and detects missed heartbeat offline once', () => {
  let log = appendGatewayConnectionLog([], { event: 'paired', timestampMs: 1_000_000 });
  assert.equal(log.length, 1);
  assert.equal(log[0].labelBn, 'সংযুক্ত হয়েছে');

  // Calling offline detection while still online (< 6 min) emits nothing
  const onlineRes = buildEffectiveConnectionLogWithOfflineDetection({
    existingLog: log,
    pairedAtMs: 1_000_000,
    lastSeenMs: 1_000_000,
    status: 'active',
    paused: false,
    nowMs: 1_000_000 + DEVICE_ONLINE_WINDOW_MS - 1_000,
  });
  assert.equal(onlineRes.newlyDetectedOfflineEvent, null);
  assert.equal(onlineRes.log.length, 1);

  // Crossing 6 minutes records 'offline' ONCE at lastSeen + 6m
  const offlineCheck = buildEffectiveConnectionLogWithOfflineDetection({
    existingLog: log,
    pairedAtMs: 1_000_000,
    lastSeenMs: 1_000_000,
    status: 'active',
    paused: false,
    nowMs: 1_000_000 + DEVICE_ONLINE_WINDOW_MS + 60_000,
  });
  assert.ok(offlineCheck.newlyDetectedOfflineEvent);
  assert.equal(offlineCheck.newlyDetectedOfflineEvent.event, 'offline');
  assert.equal(offlineCheck.newlyDetectedOfflineEvent.timestampMs, 1_000_000 + DEVICE_ONLINE_WINDOW_MS);
  assert.equal(offlineCheck.log.length, 2);

  // Calling again later while still offline MUST NOT duplicate 'offline'
  const secondCheck = buildEffectiveConnectionLogWithOfflineDetection({
    existingLog: offlineCheck.log,
    pairedAtMs: 1_000_000,
    lastSeenMs: 1_000_000,
    status: 'active',
    paused: false,
    nowMs: 1_000_000 + DEVICE_ONLINE_WINDOW_MS + 600_000,
  });
  assert.equal(secondCheck.newlyDetectedOfflineEvent, null);
  assert.equal(secondCheck.log.length, 2);

  // Cap at 20 events max (newest first)
  let bigLog = secondCheck.log;
  for (let i = 1; i <= 30; i += 1) {
    bigLog = appendGatewayConnectionLog(bigLog, {
      event: i % 2 === 0 ? 'paused' : 'resumed',
      timestampMs: 5_000_000 + i * 60_000,
    });
  }
  assert.equal(bigLog.length, MAX_GATEWAY_CONNECTION_LOG_EVENTS);
  assert.ok(bigLog[0].timestampMs > bigLog[19].timestampMs);
});


