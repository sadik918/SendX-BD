import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildClientLaunchChecklist,
  buildCustomer7DayUsageSeries,
  buildLiveGatewayOfflineAlert,
  buildPairingApiErrorPresentation,
  buildWhatsappUrl,
  computeGatewayHealthMetrics,
  computeLiveCostMarginMetrics,
  ensureCurrentSessionIncluded,
  filterAndPaginateCustomers,
  formatCouponDiscountBn,
  formatRelativeLastSeenBn,
  getAnnouncementLifecycleStatus,
  hasPlaceholderOrMissingFooterContact,
  isAnnouncementCurrentlyVisible,
  isCouponExpired,
  LIVE_GATEWAY_OFFLINE_ALERT_ID,
  normalizeCouponCode,
  validateAnnouncementInput,
  validateBdContactPhone,
  validateCouponInput,
} from './adminTabHelpers';
import { EXACT_BN_TO_EN } from './bnToEnDict';
import type {
  GatewayDeviceRecord,
  OwnerAlertRecord,
  PlanRecord,
  PublicSettings,
  PurchaseRecord,
  SimStockEntry,
  SmsMessageRecord,
  UserProfile,
} from '../types/models';

const mockTimestamp = (ms: number) =>
  ({
    toMillis: () => ms,
    toDate: () => new Date(ms),
    seconds: Math.floor(ms / 1000),
    nanoseconds: 0,
  }) as unknown as GatewayDeviceRecord['lastSeenAt'];

test('buildPairingApiErrorPresentation preserves exact API error message and gives Bangla guidance', () => {
  const err401 = buildPairingApiErrorPresentation({
    apiMessage: 'সেশন মেয়াদ শেষ হয়েছে',
    httpStatus: 401,
    errorCode: 'UNAUTHORIZED',
  });
  assert.ok(err401.messageBn.includes('সেশন মেয়াদ শেষ হয়েছে'));
  assert.ok(err401.messageBn.includes('401'));
  assert.ok(err401.guidanceBn.includes('লগইন'));
  assert.equal(err401.codeHint, 'UNAUTHORIZED');

  const err501 = buildPairingApiErrorPresentation({
    apiMessage: 'Worker pairing route not enabled',
    httpStatus: 501,
    errorCode: 'NOT_IMPLEMENTED',
  });
  assert.ok(err501.messageBn.includes('Worker pairing route not enabled'));
  assert.ok(err501.messageBn.includes('501'));
  assert.ok(err501.guidanceBn.length > 10);
});

test('formatRelativeLastSeenBn handles null, seconds, minutes, hours, and days', () => {
  const now = 1_700_000_000_000;
  assert.equal(formatRelativeLastSeenBn(null, now), 'এখনও সংকেত আসেনি');
  assert.equal(formatRelativeLastSeenBn(now - 20_000, now), 'এইমাত্র');
  assert.ok(formatRelativeLastSeenBn(now - 5 * 60_000, now).includes('মিনিট আগে'));
  assert.ok(formatRelativeLastSeenBn(now - 3 * 3600_000, now).includes('ঘণ্টা আগে'));
  assert.ok(formatRelativeLastSeenBn(now - 2 * 86400_000, now).includes('দিন আগে'));
});

test('buildClientLaunchChecklist never returns empty and reflects live data', () => {
  const now = 1_700_000_000_000;
  const plans: PlanRecord[] = [
    {
      id: 'starter',
      name: 'স্টার্টার',
      smsCount: 1000,
      priceBdt: 350,
      isPopular: false,
      sortOrder: 1,
      isActive: true,
      updatedAt: null,
    },
  ];
  const publicSettings: PublicSettings = {
    contactPhone: '01700000000',
    contactEmail: 'support@sendxbd.com',
    contactAddress: 'Dhaka',
  };
  const onlineDevice = {
    id: 'dev_1',
    status: 'active',
    lastSeenAt: mockTimestamp(now - 30_000),
    sims: [{ slot: 1, bundleRemaining: 200 }],
  } as unknown as GatewayDeviceRecord;

  const result = buildClientLaunchChecklist({
    plans,
    gatewayDevices: [onlineDevice],
    simStockEntries: [],
    messages: [],
    publicSettings,
    paymentConfigured: true,
    isSingleUser: false,
    nowMs: now,
  });

  assert.ok(result.items.length >= 5);
  assert.equal(result.totalCount, result.items.length);
  assert.equal(result.items.find((i) => i.id === 'gateway_online')?.done, true);
  assert.equal(result.items.find((i) => i.id === 'payment_configured')?.done, true);
  assert.equal(result.items.find((i) => i.id === 'sim_stock_added')?.done, true);
  assert.equal(result.items.find((i) => i.id === 'plans_ready')?.done, true);
  assert.equal(result.items.find((i) => i.id === 'first_sms_sent')?.done, false);
});

test('buildLiveGatewayOfflineAlert triggers when 0 phones are online and suppresses when online or already active', () => {
  const now = 1_700_000_000_000;

  // 0 devices -> warning alert
  const noDeviceAlert = buildLiveGatewayOfflineAlert([], [], now);
  assert.ok(noDeviceAlert);
  assert.equal(noDeviceAlert?.id, LIVE_GATEWAY_OFFLINE_ALERT_ID);
  assert.equal(noDeviceAlert?.severity, 'warning');
  assert.equal(noDeviceAlert?.targetTab, 'gateway');

  // Offline device -> critical alert
  const offlineDevice = {
    id: 'dev_offline',
    status: 'active',
    lastSeenAt: mockTimestamp(now - 10 * 60_000),
    sims: [],
  } as unknown as GatewayDeviceRecord;
  const offlineAlert = buildLiveGatewayOfflineAlert([offlineDevice], [], now);
  assert.ok(offlineAlert);
  assert.equal(offlineAlert?.severity, 'critical');

  // Online device -> null
  const onlineDevice = {
    id: 'dev_online',
    status: 'active',
    lastSeenAt: mockTimestamp(now - 20_000),
    sims: [],
  } as unknown as GatewayDeviceRecord;
  assert.equal(buildLiveGatewayOfflineAlert([onlineDevice], [], now), null);

  // Existing active gateway_offline alert -> null (no duplicate)
  const existingAlert = {
    id: 'alert_1',
    type: 'gateway_offline',
    status: 'active',
  } as unknown as OwnerAlertRecord;
  assert.equal(buildLiveGatewayOfflineAlert([offlineDevice], [existingAlert], now), null);
});

test('filterAndPaginateCustomers filters by search, plan, status and paginates correctly', () => {
  const customers: UserProfile[] = Array.from({ length: 15 }, (_, idx) => ({
    uid: `u_${idx + 1}`,
    name: idx === 0 ? 'রহিম ট্রেডার্স' : `গ্রাহক ${idx + 1}`,
    email: `user${idx + 1}@example.com`,
    phone: `017000000${String(idx + 1).padStart(2, '0')}`,
    role: 'customer',
    isActive: idx % 2 === 0,
    planId: idx < 5 ? 'starter' : 'business',
    planName: idx < 5 ? 'স্টার্টার' : 'বিজনেস',
    smsBalance: 100,
    totalCreditsGiven: 100,
    totalSent: 0,
    totalPending: 0,
    createdAt: null,
    updatedAt: null,
  }));

  const page1 = filterAndPaginateCustomers(customers, {
    search: '',
    planFilter: 'all',
    statusFilter: 'all',
    page: 1,
    pageSize: 10,
  });
  assert.equal(page1.totalFiltered, 15);
  assert.equal(page1.totalPages, 2);
  assert.equal(page1.pageItems.length, 10);

  const page2 = filterAndPaginateCustomers(customers, {
    search: '',
    planFilter: 'all',
    statusFilter: 'all',
    page: 2,
    pageSize: 10,
  });
  assert.equal(page2.pageItems.length, 5);

  const byPhone = filterAndPaginateCustomers(customers, {
    search: '01700000001',
    planFilter: 'all',
    statusFilter: 'all',
    page: 1,
    pageSize: 10,
  });
  assert.equal(byPhone.totalFiltered, 1);
  assert.equal(byPhone.pageItems[0].uid, 'u_1');

  const activeStarter = filterAndPaginateCustomers(customers, {
    search: '',
    planFilter: 'starter',
    statusFilter: 'active',
    page: 1,
    pageSize: 10,
  });
  assert.equal(activeStarter.totalFiltered, 3); // idx 0, 2, 4
});

test('coupon validation, normalization, expiry, and Bangla formatting', () => {
  assert.equal(normalizeCouponCode('  eid 2026! '), 'EID2026');

  const valid = validateCouponInput({
    code: 'eid20',
    discountType: 'percent',
    discountValue: 20,
    maxUses: 100,
    expiresAt: '2026-12-31',
  });
  assert.equal(valid.ok, true);
  if (valid.ok) assert.equal(valid.normalizedCode, 'EID20');

  const badPercent = validateCouponInput({
    code: 'BIG150',
    discountType: 'percent',
    discountValue: 150,
    maxUses: null,
    expiresAt: null,
  });
  assert.equal(badPercent.ok, false);

  assert.equal(isCouponExpired('2020-01-01', '2026-01-01'), true);
  assert.equal(isCouponExpired('2030-01-01', '2026-01-01'), false);
  assert.equal(isCouponExpired(null, '2026-01-01'), false);

  assert.ok(formatCouponDiscountBn({ discountType: 'percent', discountValue: 15 }).includes('%'));
  assert.ok(formatCouponDiscountBn({ discountType: 'flat', discountValue: 100 }).includes('৳'));
});

test('validateBdContactPhone and buildWhatsappUrl reject placeholders and accept real BD numbers', () => {
  assert.equal(validateBdContactPhone('+880 1XXX-XXXXXX').ok, false);
  assert.equal(validateBdContactPhone('01234567890').ok, false);
  assert.equal(validateBdContactPhone('01712345').ok, false);

  const validLocal = validateBdContactPhone('01712345678');
  assert.equal(validLocal.ok, true);
  if (validLocal.ok) assert.equal(validLocal.normalized, '01712345678');

  const validIntl = validateBdContactPhone('+880 1812-345678');
  assert.equal(validIntl.ok, true);
  if (validIntl.ok) assert.equal(validIntl.normalized, '01812345678');

  assert.equal(buildWhatsappUrl('+8801712345678'), 'https://wa.me/8801712345678');
  assert.equal(buildWhatsappUrl('01XXXXXXXXX'), null);

  const missingAudit = hasPlaceholderOrMissingFooterContact({
    contactPhone: '',
    contactWhatsapp: '',
    contactEmail: '',
    contactAddress: '',
  });
  assert.equal(missingAudit.needsAttention, true);
  assert.equal(missingAudit.issuesBn.length, 3);

  const validAudit = hasPlaceholderOrMissingFooterContact({
    contactPhone: '01712345678',
    contactWhatsapp: '01712345678',
    contactEmail: 'support@sendxbd.com',
    contactAddress: 'Dhaka',
  });
  assert.equal(validAudit.needsAttention, false);
});

test('ensureCurrentSessionIncluded guarantees at least 1 active session when logged in', () => {
  const result = ensureCurrentSessionIncluded({
    sessions: [],
    portal: 'admin',
    uid: 'admin_uid_12345',
    userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/130.0.0.0',
    lastSignInMs: 1_700_000_000_000,
    nowMs: 1_700_000_050_000,
  });
  assert.equal(result.length, 1);
  assert.equal(result[0].isCurrent, true);
  assert.equal(result[0].deviceLabel, 'Chrome · Windows');
});

test('computeGatewayHealthMetrics calculates per-phone delivery rate and estimated days left honestly', () => {
  const now = 1_700_000_000_000;
  const device = {
    deviceId: 'dev_1',
    deviceName: 'Xiaomi Note 12',
    status: 'active',
    paused: false,
    lastSeenAt: mockTimestamp(now - 30_000),
    sims: [
      {
        slot: 1,
        number: '01712345678',
        operator: 'GP',
        bundleRemaining: 140,
        bundleExpiry: '2026-12-31',
      },
      {
        slot: 2,
        number: '01812345678',
        operator: 'Robi',
        bundleRemaining: 100,
        bundleExpiry: '2026-12-31',
      },
    ],
  } as unknown as GatewayDeviceRecord;

  const messages: SmsMessageRecord[] = [
    ...Array.from({ length: 14 }, (_, i) => ({
      id: `m_ok_${i}`,
      status: 'sent',
      claimedByDeviceId: 'dev_1',
      simSlot: 1,
      sentAt: mockTimestamp(now - 2 * 3600_000),
      createdAt: mockTimestamp(now - 2 * 3600_000),
    })),
    {
      id: 'm_fail_1',
      status: 'failed',
      claimedByDeviceId: 'dev_1',
      simSlot: 1,
      sentAt: mockTimestamp(now - 2 * 3600_000),
      createdAt: mockTimestamp(now - 2 * 3600_000),
    },
  ] as unknown as SmsMessageRecord[];

  const health = computeGatewayHealthMetrics({
    devices: [device],
    messages,
    simStockEntries: [],
    gatewayAlerts: [],
    ownerAlerts: [],
    nowMs: now,
  });

  assert.equal(health.onlinePhonesCount, 1);
  assert.equal(health.overallDeliveryRatePct, 93);
  assert.equal(health.phones[0].sims[0].dailyAvg7d, 2);
  assert.equal(health.phones[0].sims[0].estimatedDaysLeft, 70);
  // SIM 2 has 0 sends -> honest null estimatedDaysLeft
  assert.equal(health.phones[0].sims[1].estimatedDaysLeft, null);
});

test('computeLiveCostMarginMetrics computes real cost, revenue, margin and handles empty data honestly', () => {
  const empty = computeLiveCostMarginMetrics({
    simStockEntries: [],
    purchases: [],
    plans: [],
  });
  assert.equal(empty.avgCostPerSmsBdt, null);
  assert.equal(empty.avgRevenuePerSmsBdt, null);
  assert.equal(empty.marginPerSmsBdt, null);
  assert.equal(empty.revenueSource, 'none');

  const simStock = [
    { totalSmsBought: 1000, pricePaidBdt: 200, sentSmsCount: 100 },
  ] as unknown as SimStockEntry[];
  const purchases = [
    { status: 'paid', amountBdt: 500, smsCount: 1000 },
  ] as unknown as PurchaseRecord[];

  const live = computeLiveCostMarginMetrics({
    simStockEntries: simStock,
    purchases,
    plans: [],
  });
  assert.equal(live.avgCostPerSmsBdt, 0.2);
  assert.equal(live.avgRevenuePerSmsBdt, 0.5);
  assert.equal(live.marginPerSmsBdt, 0.3);
  assert.equal(live.marginPct, 60);
  assert.equal(live.revenueSource, 'paid_purchases');
});

test('buildCustomer7DayUsageSeries buckets 7 days accurately', () => {
  const now = new Date('2026-12-13T12:00:00Z').getTime();
  const msgs = [
    { id: '1', status: 'sent', sentAt: mockTimestamp(now - 1000), createdAt: mockTimestamp(now - 1000) },
    { id: '2', status: 'failed', sentAt: mockTimestamp(now - 1000), createdAt: mockTimestamp(now - 1000) },
    { id: '3', status: 'delivered', sentAt: mockTimestamp(now - 2 * 86400_000), createdAt: mockTimestamp(now - 2 * 86400_000) },
  ] as unknown as SmsMessageRecord[];

  const series = buildCustomer7DayUsageSeries(msgs, now);
  assert.equal(series.length, 7);
  assert.equal(series[6].sent, 1);
  assert.equal(series[6].failed, 1);
  assert.equal(series[6].total, 2);
  assert.equal(series[4].sent, 1);
});

test('announcement validation and schedule visibility rules work cleanly', () => {
  const now = 1_700_000_000_000;
  assert.equal(
    isAnnouncementCurrentlyVisible({ isActive: true, startsAtMs: null, endsAtMs: null }, now),
    true
  );
  assert.equal(
    isAnnouncementCurrentlyVisible({ isActive: false, startsAtMs: null, endsAtMs: null }, now),
    false
  );
  assert.equal(
    getAnnouncementLifecycleStatus({ isActive: true, startsAtMs: now + 60_000, endsAtMs: null }, now),
    'scheduled'
  );
  assert.equal(
    getAnnouncementLifecycleStatus({ isActive: true, startsAtMs: null, endsAtMs: now - 60_000 }, now),
    'expired'
  );

  const invalid = validateAnnouncementInput({
    title: 'Hi',
    message: 'No',
    tone: 'info',
    startsAtMs: now + 10_000,
    endsAtMs: now,
    ctaUrl: 'javascript:alert(1)',
  });
  assert.equal(invalid.ok, false);
  assert.ok(invalid.fieldErrors.title);
  assert.ok(invalid.fieldErrors.message);
  assert.ok(invalid.fieldErrors.schedule);
  assert.ok(invalid.fieldErrors.ctaUrl);
});

test('bnToEnDict covers Provider, Setup Guide, Coupons, Gateway Health, and Announcements', () => {
  assert.equal(EXACT_BN_TO_EN['প্রোভাইডার'], 'Providers');
  assert.equal(EXACT_BN_TO_EN['সেটআপ গাইড'], 'Setup Guide');
  assert.equal(EXACT_BN_TO_EN['কুপন'], 'Coupons');
  assert.equal(EXACT_BN_TO_EN['গেটওয়ে হেলথ'], 'Gateway Health');
  assert.equal(EXACT_BN_TO_EN['ঘোষণা ব্যানার'], 'Announcements');
});

