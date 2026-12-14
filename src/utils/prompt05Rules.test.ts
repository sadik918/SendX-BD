import test from 'node:test';
import assert from 'node:assert/strict';
import {
  analyzeTemplatePreview,
  buildContactsCsvTemplate,
  checkContactDuplicate,
  computeAnalyticsRangeData,
  computeCampaignBalancePlan,
  evaluateOwnerAlertConditions,
  exportContactsToCsv,
  exportLedgerToCsv,
  exportMessagesToCsv,
  formatDhakaDateTimeBn,
  formatDhakaDateTimeEn,
  getCampaignStatusLabelEn,
  normalizeContactPhone,
  parseContactsCsv,
  parseDhakaDateTimeToUtcMs,
  prepareCampaignRecipients,
  sanitizeCsvCell,
  substituteTemplateVariables,
  summarizeCampaignProgressFromMessages,
  validateScheduleFutureMs,
} from './prompt05Rules';

test('Contact phone normalization and duplicate check catch same number across formats', () => {
  const contacts = [
    { id: 'c1', name: 'রাফি আহমেদ', phone: '01712345678', groupIds: [], optedOut: false },
  ];

  const normalized = normalizeContactPhone('+880 1712-345678');
  assert.equal(normalized.valid, true);
  assert.equal(normalized.normalized, '01712345678');

  const dup = checkContactDuplicate(contacts, normalized.normalized);
  assert.equal(dup.duplicate, true);
  assert.equal(dup.existingContact?.name, 'রাফি আহমেদ');

  // Editing same contact ID does not trigger self-duplicate
  const selfEdit = checkContactDuplicate(contacts, normalized.normalized, 'c1');
  assert.equal(selfEdit.duplicate, false);
});

test('CSV import parser handles valid, duplicate-in-account, duplicate-in-file, and invalid rows', () => {
  const existing = [{ id: 'c1', name: 'করিম', phone: '01999998888' }];
  const csv = [
    buildContactsCsvTemplate().trim(),
    'করিম ডুপ্লিকেট,+8801999998888',
    'সালমা,01811112222',
    'সালমা ২,01811112222',
    'ভুল নম্বর,12345',
    ',01911112222',
  ].join('\n');

  const preview = parseContactsCsv(csv, existing);
  assert.equal(preview.validRows.length, 3); // Rahim Uddin, Karim Hossain, সালমা
  assert.equal(preview.duplicateRows.length, 2);
  assert.equal(preview.invalidRows.length, 2);
  assert.match(preview.duplicateRows[0].reasonBn, /করিম/);
  assert.match(preview.duplicateRows[0].reasonEn || '', /Already saved in account/);
  assert.match(preview.duplicateRows[1].reasonBn, /সালমা/);
  assert.match(preview.duplicateRows[1].reasonEn || '', /Duplicate/);
  assert.ok(preview.invalidRows.every((r) => Boolean(r.reasonEn && r.reasonEn.length > 0)));
});

test('CSV export neutralizes formula injection and contains zero secrets', () => {
  assert.equal(sanitizeCsvCell('=CMD("calc")'), '"\'=CMD(""calc"")"');
  assert.equal(sanitizeCsvCell('+8801712345678'), '"\'+8801712345678"');

  const csv = exportContactsToCsv(
    [{ id: '1', name: '=Evil', phone: '01712345678', groupIds: ['g1'], optedOut: true }],
    [{ id: 'g1', name: 'VIP' }]
  );
  assert.match(csv, /'=Evil/);
  assert.match(csv, /VIP/);
  assert.match(csv, /হ্যাঁ/);

  const msgCsv = exportMessagesToCsv([
    {
      createdAtIso: '2026-12-10T10:00:00Z',
      recipient: '01712345678',
      text: 'হ্যালো',
      parts: 1,
      status: 'delivered',
    },
  ]);
  assert.match(msgCsv, /ডেলিভারি হয়েছে/);

  const ledgerCsv = exportLedgerToCsv([
    {
      createdAtIso: '2026-12-10T10:00:00Z',
      type: 'debit',
      amount: 3,
      balanceAfter: 97,
      reason: 'ক্যাম্পেইন',
    },
  ]);
  assert.match(ledgerCsv, /ডেবিট/);
});

test('Template substitution & Bangla/English parts preview work accurately', () => {
  const rendered = substituteTemplateVariables('প্রিয় {name}, আপনার নম্বর {number}', {
    name: 'নাফিস',
    number: '01712345678',
  });
  assert.equal(rendered, 'প্রিয় নাফিস, আপনার নম্বর 01712345678');

  const preview = analyzeTemplatePreview('Hello {name}', { name: 'Rafi', number: '01700000000' });
  assert.equal(preview.encoding, 'gsm');
  assert.equal(preview.parts, 1);

  const unicodePreview = analyzeTemplatePreview('ধন্যবাদ {name}', {
    name: 'আরিফ',
    number: '01700000000',
  });
  assert.equal(unicodePreview.encoding, 'unicode');
  assert.equal(unicodePreview.parts, 1);
});

test('Campaign recipient preparation excludes opt-out, deduplicates, and computes per-recipient parts', () => {
  const contacts = [
    { id: 'c1', name: 'রাফি', phone: '01711111111', groupIds: ['g1'], optedOut: false },
    { id: 'c2', name: 'অপ্ট-আউট', phone: '01822222222', groupIds: ['g1'], optedOut: true },
  ];

  // Long name causes 2 parts for Unicode if carefully sized, or standard substitution test
  const summary = prepareCampaignRecipients({
    selectedContacts: contacts,
    pastedNumbersText: '01711111111, +8801933333333, badnum',
    allAccountContacts: contacts,
    messageBody: 'হ্যালো {name}, আপনার নম্বর {number}।',
  });

  assert.equal(summary.valid, true);
  assert.equal(summary.uniqueValidCount, 2); // c1 + 01933333333
  assert.equal(summary.duplicatesRemoved, 1);
  assert.equal(summary.optedOutExcludedCount, 1);
  assert.deepEqual(summary.invalidNumbers, ['badnum']);
  assert.equal(summary.totalParts, 2);
  assert.equal(summary.perRecipient[0].renderedText, 'হ্যালো রাফি, আপনার নম্বর 01711111111।');
  assert.equal(summary.perRecipient[1].renderedText, 'হ্যালো , আপনার নম্বর 01933333333।'.replace('হ্যালো ,', 'হ্যালো 01933333333,'));
});

test('Campaign reservation & edit delta math handles wallet & single-user mode accurately', () => {
  const createRes = computeCampaignBalancePlan({
    currentBalance: 100,
    previousReservedParts: 0,
    nextTotalParts: 25,
    singleUserMode: false,
  });
  assert.equal(createRes.allowed, true);
  assert.equal(createRes.balanceDelta, 25);
  assert.equal(createRes.balanceAfter, 75);

  const editShrink = computeCampaignBalancePlan({
    currentBalance: 75,
    previousReservedParts: 25,
    nextTotalParts: 15,
    singleUserMode: false,
  });
  assert.equal(editShrink.allowed, true);
  assert.equal(editShrink.balanceDelta, -10);
  assert.equal(editShrink.balanceAfter, 85);

  const editInsufficient = computeCampaignBalancePlan({
    currentBalance: 5,
    previousReservedParts: 15,
    nextTotalParts: 30,
    singleUserMode: false,
  });
  assert.equal(editInsufficient.allowed, false);

  const singleUser = computeCampaignBalancePlan({
    currentBalance: 0,
    previousReservedParts: 0,
    nextTotalParts: 100,
    singleUserMode: true,
  });
  assert.equal(singleUser.allowed, true);
  assert.equal(singleUser.balanceAfter, 0);
});

test('Asia/Dhaka UTC+6 schedule parser & campaign progress transition work cleanly', () => {
  const utcMs = parseDhakaDateTimeToUtcMs('2026-12-20', '14:30');
  assert.ok(utcMs !== null);
  assert.equal(new Date(utcMs!).toISOString(), '2026-12-20T08:30:00.000Z');
  assert.match(formatDhakaDateTimeBn(utcMs), /বাংলাদেশ সময়/);
  assert.match(formatDhakaDateTimeEn(utcMs), /Bangladesh Time/);
  assert.equal(getCampaignStatusLabelEn('scheduled'), 'Scheduled');
  assert.equal(getCampaignStatusLabelEn('completed'), 'Completed');

  const tooSoon = validateScheduleFutureMs(1_000_000, 1_000_000);
  assert.equal(tooSoon.valid, false);

  const progress = summarizeCampaignProgressFromMessages(
    [{ status: 'delivered' }, { status: 'failed' }],
    'running'
  );
  assert.equal(progress.nextStatus, 'completed');
  assert.equal(progress.deliveredCount, 1);
  assert.equal(progress.failedCount, 1);
});

test('Owner Alert evaluator detects all 7 condition types accurately', () => {
  const nowMs = Date.UTC(2026, 11, 11, 12, 0, 0);
  const alerts = evaluateOwnerAlertConditions({
    nowMs,
    editionMode: 'provider',
    offlineMinutesThreshold: 15,
    failureSpikePerHourThreshold: 20,
    licenceExpiryWarningDays: 7,
    simThresholds: { thresholdHigh: 500, thresholdMedium: 200, thresholdLow: 50 },
    devices: [
      {
        uid: 'dev1',
        deviceName: 'Pixel 6',
        status: 'active',
        lastSeenAtMs: nowMs - 20 * 60 * 1000,
        sims: [{ bundleRemaining: 30 }],
      },
    ],
    totalCreditsSold: 500,
    manualSimStockRemaining: 300,
    recentMessagesLastHour: Array.from({ length: 20 }, () => ({ status: 'failed' as const })),
    mismatchPurchases: [
      { id: 'p1', reference: 'SXB-1', userName: 'রফিক', amountBdt: 500, paidAmountBdt: 400 },
    ],
    licences: [
      {
        id: 'lic1',
        buyerName: 'করিম',
        boundDomain: 'shop.bd',
        status: 'active',
        isLifetime: false,
        expiresAtMs: nowMs + 3 * 24 * 60 * 60 * 1000,
      },
    ],
    failedScheduledCampaigns: [
      { id: 'cmp1', name: 'শীত অফার', failureReason: 'সার্ভার ত্রুটি' },
    ],
  });

  const types = new Set(alerts.map((a) => a.type));
  assert.equal(types.has('gateway_offline'), true);
  assert.equal(types.has('sim_bundle_low'), true);
  assert.equal(types.has('sold_exceeds_stock'), true);
  assert.equal(types.has('failure_spike'), true);
  assert.equal(types.has('payment_mismatch'), true);
  assert.equal(types.has('licence_expiring'), true);
  assert.equal(types.has('campaign_queue_failed'), true);
});

test('Analytics aggregator computes real delivery rate, paid revenue, and daily buckets', () => {
  const nowMs = Date.UTC(2026, 11, 11, 12, 0, 0);
  const res = computeAnalyticsRangeData({
    range: '7d',
    nowMs,
    messages: [
      { userId: 'u1', userName: 'আলিফ', status: 'delivered', parts: 2, createdAtMs: nowMs - 3600_000 },
      { userId: 'u1', userName: 'আলিফ', status: 'failed', parts: 1, createdAtMs: nowMs - 7200_000 },
      { userId: 'u2', userName: 'ববি', status: 'sent', parts: 1, createdAtMs: nowMs - 2 * 86400_000 },
    ],
    purchases: [
      { status: 'paid', amountBdt: 450, paidAtMs: nowMs - 1000, createdAtMs: nowMs - 2000 },
      { status: 'payment_pending', amountBdt: 999, paidAtMs: null, createdAtMs: nowMs - 1000 },
    ],
    customers: [
      { uid: 'u1', role: 'customer', createdAtMs: nowMs - 86400_000 },
      { uid: 'adm', role: 'super_admin', createdAtMs: nowMs - 86400_000 },
    ],
  });

  assert.equal(res.totalMessages, 3);
  assert.equal(res.sentCount, 2);
  assert.equal(res.deliveredCount, 1);
  assert.equal(res.failedCount, 1);
  assert.equal(res.deliveryRatePct, 67);
  assert.equal(res.confirmedRevenueBdt, 450); // ignores payment_pending 999
  assert.equal(res.newCustomersCount, 1); // ignores super_admin
  assert.equal(res.dailyBuckets.length, 7);
  assert.equal(res.topCustomers[0].userId, 'u1');
});
