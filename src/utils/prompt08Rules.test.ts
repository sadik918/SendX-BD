import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DEFAULT_GLOBAL_ABUSE_SETTINGS,
  canReopenClosedTicket,
  classifyFailureReason,
  computeDeliveryIntelligence,
  detectBdOperatorFromPrefix,
  evaluateInvalidRateWarning,
  evaluateNewCustomerCampaignHold,
  evaluateSendingLimits,
  filterGlobalOptOutRecipients,
  findMatchingBlockedWord,
  maskBdPhoneForDisplay,
  maskSecretsInText,
  resolveEffectiveCustomerLimits,
  type IntelligenceMessageInput,
} from './prompt08Rules';

test('classifyFailureReason maps known strings strictly and falls back to unknown', () => {
  assert.equal(classifyFailureReason('RADIO_OFF / no signal'), 'network_radio');
  assert.equal(classifyFailureReason('Invalid recipient number format'), 'invalid_number');
  assert.equal(classifyFailureReason('SIM bundle finished'), 'bundle_finished');
  assert.equal(classifyFailureReason('Daily SIM cap reached'), 'cap_reached');
  assert.equal(classifyFailureReason('Roaming barred by operator'), 'roaming');
  assert.equal(classifyFailureReason('Duplicate OTP guard triggered'), 'duplicate_otp_guard');
  assert.equal(classifyFailureReason('Opt-out blocked number'), 'opt_out_blocked');
  assert.equal(classifyFailureReason('Stuck message recovered on server timeout'), 'server_other');
  assert.equal(classifyFailureReason('Weird mystery error 999'), 'unknown');
  assert.equal(classifyFailureReason('Weird mystery error', 'roaming'), 'roaming');
  assert.equal(classifyFailureReason(null), 'unknown');
});

test('detectBdOperatorFromPrefix & maskBdPhoneForDisplay handle BD prefixes cleanly', () => {
  assert.equal(detectBdOperatorFromPrefix('01712345678'), 'Grameenphone');
  assert.equal(detectBdOperatorFromPrefix('+8801312345678'), 'Grameenphone');
  assert.equal(detectBdOperatorFromPrefix('01812345678'), 'Robi');
  assert.equal(detectBdOperatorFromPrefix('01612345678'), 'Airtel');
  assert.equal(detectBdOperatorFromPrefix('01912345678'), 'Banglalink');
  assert.equal(detectBdOperatorFromPrefix('01412345678'), 'Banglalink');
  assert.equal(detectBdOperatorFromPrefix('01512345678'), 'Teletalk');
  assert.equal(detectBdOperatorFromPrefix('12345'), 'অন্যান্য');

  assert.equal(maskBdPhoneForDisplay('01712345678'), '017****5678');
  assert.equal(maskBdPhoneForDisplay('+8801898765432'), '018****5432');
});

test('computeDeliveryIntelligence respects < 20 sample threshold, preserves group totals, and builds problem lists', () => {
  const nowMs = Date.UTC(2026, 11, 10, 8, 0, 0); // 14:00 Asia/Dhaka
  const smallBatch: IntelligenceMessageInput[] = Array.from({ length: 12 }, (_, idx) => ({
    id: `m_${idx}`,
    userId: 'u1',
    userName: 'আরিফ',
    recipient: '01711111111',
    smsType: 'otp',
    priority: 'high',
    status: idx < 10 ? 'delivered' : 'failed',
    parts: 1,
    claimedByDeviceId: 'dev_1',
    claimedByDeviceName: 'Pixel 7',
    simSlot: 1,
    simNumber: '01700000001',
    failureReason: idx >= 10 ? 'Invalid number' : null,
    createdAtMs: nowMs - 60_000,
    claimedAtMs: nowMs - 50_000,
    sentAtMs: nowMs - 45_000,
  }));

  const lowIntel = computeDeliveryIntelligence({
    messages: smallBatch,
    devices: [
      {
        id: 'doc_1',
        deviceId: 'dev_1',
        deviceName: 'Pixel 7',
        sims: [{ slot: 1, operator: 'Grameenphone', number: '01700000001', bundleRemaining: 400, bundleExpiry: '' }],
      },
    ],
    range: 'today',
    nowMs,
  });

  assert.equal(lowIntel.lowData, true);
  assert.equal(lowIntel.deliveryRatePct, null);
  assert.equal(lowIntel.avgClaimToSentSec, 5);
  assert.equal(lowIntel.repeatedInvalidNumbers.length, 1);
  assert.equal(lowIntel.repeatedInvalidNumbers[0].maskedPhone, '017****1111');
  assert.equal(lowIntel.topFailingCustomers.length, 0); // < 50 threshold

  // Larger batch: 55 messages for u1 (30 delivered, 25 failed)
  const bigBatch: IntelligenceMessageInput[] = Array.from({ length: 55 }, (_, idx) => ({
    id: `b_${idx}`,
    userId: 'u1',
    userName: 'রহিম ট্রেডার্স',
    campaignId: 'camp_1',
    campaignName: 'ডিসেম্বর অফার',
    recipient: idx % 2 === 0 ? '01811112222' : '01722223333',
    smsType: idx < 10 ? 'otp' : 'campaign',
    priority: idx < 10 ? 'high' : 'normal',
    status: idx < 30 ? 'sent' : 'failed',
    parts: 1,
    claimedByDeviceId: 'dev_1',
    claimedByDeviceName: 'Pixel 7',
    simSlot: 2,
    simNumber: '01800000002',
    failureReason: idx >= 30 ? 'RADIO_OFF' : null,
    createdAtMs: nowMs - 120_000,
    claimedAtMs: nowMs - 100_000,
    sentAtMs: nowMs - 92_000,
  }));

  const fullIntel = computeDeliveryIntelligence({
    messages: bigBatch,
    devices: [
      {
        id: 'doc_1',
        deviceId: 'dev_1',
        deviceName: 'Pixel 7',
        sims: [{ slot: 2, operator: 'Robi', number: '01800000002', bundleRemaining: 200, bundleExpiry: '' }],
      },
    ],
    range: '7d',
    nowMs,
    singleUserMode: false,
  });

  assert.equal(fullIntel.lowData, false);
  assert.equal(fullIntel.deliveryRatePct, 55); // round(30/55*100)
  assert.equal(fullIntel.avgClaimToSentSec, 8);
  const sumResolved = (rows: Array<{ resolved: number }>) => rows.reduce((s, r) => s + r.resolved, 0);
  assert.equal(sumResolved(fullIntel.byDevice), fullIntel.resolvedCount);
  assert.equal(sumResolved(fullIntel.bySim), fullIntel.resolvedCount);
  assert.equal(sumResolved(fullIntel.byOperatorPrefix), fullIntel.resolvedCount);
  assert.equal(sumResolved(fullIntel.byMessageType), fullIntel.resolvedCount);
  assert.equal(sumResolved(fullIntel.hourlyDhaka), fullIntel.resolvedCount);
  assert.equal(fullIntel.topFailingCustomers.length, 1);
  assert.equal(fullIntel.topFailingCustomers[0].failureRatePct, 45);
  assert.equal(fullIntel.lowestDeliveryCampaigns.length, 1);

  // Single-User mode suppresses topFailingCustomers list
  const singleIntel = computeDeliveryIntelligence({
    messages: bigBatch,
    devices: [],
    range: '7d',
    nowMs,
    singleUserMode: true,
  });
  assert.equal(singleIntel.topFailingCustomers.length, 0);
});

test('Abuse protection limits inherit defaults at 0, allow unlimited only explicitly, and separate OTP from campaign daily cap', () => {
  const effectiveDefault = resolveEffectiveCustomerLimits(DEFAULT_GLOBAL_ABUSE_SETTINGS, {
    maxCampaignPartsPerDay: 0,
    maxRecipientsPerCampaign: 500,
    maxIdenticalCampaignPerHour: 0,
    maxOtpPartsPerDay: 0,
    unlimited: false,
  });
  assert.equal(effectiveDefault.maxCampaignPartsPerDay, 5000);
  assert.equal(effectiveDefault.maxRecipientsPerCampaign, 500);
  assert.equal(effectiveDefault.maxOtpPartsPerDay, 10000);

  // Campaign limit hit when used 4990 + 20 > 5000
  const campBlocked = evaluateSendingLimits({
    limits: effectiveDefault,
    isOtpOrAlert: false,
    isCampaignOrBulk: true,
    recipientCount: 20,
    partsToSend: 20,
    usedCampaignPartsToday: 4990,
    usedOtpPartsToday: 100,
    identicalCampaignsLastHour: 0,
  });
  assert.equal(campBlocked.allowed, false);
  assert.equal(campBlocked.code, 'DAILY_CAMPAIGN_LIMIT_EXCEEDED');

  // Same user can still send OTP because OTP limit is separate!
  const otpAllowed = evaluateSendingLimits({
    limits: effectiveDefault,
    isOtpOrAlert: true,
    isCampaignOrBulk: false,
    recipientCount: 1,
    partsToSend: 1,
    usedCampaignPartsToday: 5000,
    usedOtpPartsToday: 100,
    identicalCampaignsLastHour: 0,
  });
  assert.equal(otpAllowed.allowed, true);

  // Unlimited bypasses numeric caps unless suspended
  const unlimitedLimits = resolveEffectiveCustomerLimits(DEFAULT_GLOBAL_ABUSE_SETTINGS, {
    unlimited: true,
    sendingSuspended: false,
  });
  assert.equal(unlimitedLimits.maxCampaignPartsPerDay, null);
  const unlimitedOk = evaluateSendingLimits({
    limits: unlimitedLimits,
    isOtpOrAlert: false,
    isCampaignOrBulk: true,
    recipientCount: 50000,
    partsToSend: 100000,
    usedCampaignPartsToday: 999999,
    usedOtpPartsToday: 0,
    identicalCampaignsLastHour: 99,
  });
  assert.equal(unlimitedOk.allowed, true);

  const suspendedLimits = resolveEffectiveCustomerLimits(DEFAULT_GLOBAL_ABUSE_SETTINGS, {
    unlimited: true,
    sendingSuspended: true,
  });
  assert.equal(
    evaluateSendingLimits({
      limits: suspendedLimits,
      isOtpOrAlert: true,
      isCampaignOrBulk: false,
      recipientCount: 1,
      partsToSend: 1,
      usedCampaignPartsToday: 0,
      usedOtpPartsToday: 0,
      identicalCampaignsLastHour: 0,
    }).code,
    'SENDING_SUSPENDED'
  );
});

test('Blocked word matching, new-customer hold, opt-out exclusion, and invalid-rate warning work accurately', () => {
  assert.equal(findMatchingBlockedWord('আজই লটারিতে জিতুন ১০ লক্ষ টাকা', ['ক্যাসিনো', 'লটারি']), 'লটারি');
  assert.equal(findMatchingBlockedWord('Play CASINO online now', ['casino']), 'casino');
  assert.equal(findMatchingBlockedWord('Welcome to our classic store', ['ass']), null);

  const nowMs = Date.UTC(2026, 11, 10, 12, 0, 0);
  const cfg = { ...DEFAULT_GLOBAL_ABUSE_SETTINGS, newCustomerApprovalEnabled: true };

  // Young account + >200 recipients + campaign => held
  assert.equal(
    evaluateNewCustomerCampaignHold({
      globalCfg: cfg,
      accountCreatedAtMs: nowMs - 2 * 86400_000,
      totalSentCount: 100,
      recipientCount: 250,
      isTrustedCustomer: false,
      isOtpOrAlert: false,
      nowMs,
    }).held,
    true
  );

  // Trusted customer exempt
  assert.equal(
    evaluateNewCustomerCampaignHold({
      globalCfg: cfg,
      accountCreatedAtMs: nowMs - 2 * 86400_000,
      totalSentCount: 100,
      recipientCount: 250,
      isTrustedCustomer: true,
      isOtpOrAlert: false,
      nowMs,
    }).held,
    false
  );

  // Global opt-out filters campaign but spares OTP
  const optedOut = new Set(['h_01711111111']);
  const recipients = [{ phone: '01711111111' }, { phone: '01822222222' }];
  const campFilter = filterGlobalOptOutRecipients(
    recipients,
    (r) => r.phone,
    optedOut,
    (p) => `h_${p}`,
    false
  );
  assert.equal(campFilter.excludedCount, 1);
  assert.equal(campFilter.kept.length, 1);

  const otpFilter = filterGlobalOptOutRecipients(
    recipients,
    (r) => r.phone,
    optedOut,
    (p) => `h_${p}`,
    true
  );
  assert.equal(otpFilter.excludedCount, 0);
  assert.equal(otpFilter.kept.length, 2);

  // Invalid rate warning
  const warnOk = evaluateInvalidRateWarning({
    resolved24h: 100,
    invalidCount24h: 35,
    thresholdPct: 30,
    minSends24h: 100,
  });
  assert.equal(warnOk.triggered, true);
  assert.equal(warnOk.ratePct, 35);
});

test('Ticket 14-day reopen rule and secret masking preserve safety', () => {
  const closedAt = Date.UTC(2026, 11, 1, 10, 0, 0);
  assert.equal(canReopenClosedTicket('closed', closedAt, closedAt + 10 * 86400_000).canReplyDirectly, true);
  assert.equal(canReopenClosedTicket('closed', closedAt, closedAt + 15 * 86400_000).canReplyDirectly, false);
  assert.equal(canReopenClosedTicket('open', closedAt, closedAt + 40 * 86400_000).canReplyDirectly, true);

  const masked = maskSecretsInText('My key is sxb_live_abc12345 and secret whsec_xyz98765 please check');
  assert.equal(masked.includes('abc12345'), false);
  assert.equal(masked.includes('xyz98765'), false);
  assert.equal(masked.includes('sxb_****'), true);
  assert.equal(masked.includes('whsec_****'), true);
});
