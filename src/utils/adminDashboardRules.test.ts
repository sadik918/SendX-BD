import assert from 'node:assert/strict';
import test from 'node:test';
import type { PlanRecord, PurchaseRecord, UserProfile } from '../types/models';
import {
  buildAdminPlanPaymentRows,
  buildAdminRechargePaymentRows,
  computePlanAccountingSummary,
  computeRechargeAccountingSummary,
} from './adminAccountingRules';
import {
  ABANDONED_PENDING_GRACE_MS,
  buildAbandonedCheckoutCopyTextBn,
  buildAbandonedWhatsAppUrl,
  buildAdminDashboardOverview,
  classifyAbandonedCheckout,
} from './adminDashboardRules';
import {
  DEVICE_ONLINE_WINDOW_MS,
  STALE_GATEWAY_OFFLINE_THRESHOLD_MS,
  planGatewayDeviceCleanup,
  selectLastConnectedGatewayDevice,
  type DedupeGatewayDeviceCandidate,
} from './gatewayRules';

function makeTs(ms: number) {
  return { toMillis: () => ms } as unknown as PurchaseRecord['createdAt'];
}

function makePlan(overrides: Partial<PlanRecord>): PlanRecord {
  return {
    id: 'starter',
    name: 'স্টার্টার',
    smsCount: 1000,
    priceBdt: 350,
    isPopular: false,
    sortOrder: 1,
    updatedAt: null,
    ...overrides,
  };
}

function makeUser(overrides: Partial<UserProfile>): UserProfile {
  return {
    uid: 'u_1',
    name: 'রহিম স্টোর',
    email: 'rahim@example.com',
    phone: '01711000001',
    role: 'customer',
    isActive: true,
    planId: 'starter',
    planName: 'স্টার্টার',
    smsBalance: 1000,
    totalCreditsGiven: 1000,
    totalSent: 0,
    totalPending: 0,
    createdAt: null,
    updatedAt: null,
    ...overrides,
  };
}

function makePurchase(overrides: Partial<PurchaseRecord>): PurchaseRecord {
  return {
    id: 'pur_1',
    reference: 'SXB-001',
    userId: 'u_1',
    userName: 'রহিম স্টোর',
    userEmail: 'rahim@example.com',
    type: 'plan',
    planId: 'starter',
    planName: 'স্টার্টার',
    smsCount: 1000,
    amountBdt: 350,
    status: 'paid',
    source: 'panel',
    websiteId: null,
    websiteName: null,
    checkoutUrl: null,
    transactionId: 'TRX001',
    paidAmountBdt: 350,
    paidAt: makeTs(Date.UTC(2026, 11, 15, 6, 0, 0)),
    expiresAt: null,
    manualMarkReason: null,
    manualMarkedBy: null,
    manualMarkedByName: null,
    createdAt: makeTs(Date.UTC(2026, 11, 15, 5, 55, 0)),
    updatedAt: null,
    ...overrides,
  };
}

function makeGatewayDoc(
  overrides: Partial<DedupeGatewayDeviceCandidate>
): DedupeGatewayDeviceCandidate {
  return {
    id: overrides.uid || 'dev_1',
    uid: 'dev_1',
    deviceId: 'android_inst_1',
    installationId: 'android_inst_1',
    deviceName: 'Xiaomi Redmi Note 12',
    model: 'Redmi Note 12',
    manufacturer: 'Xiaomi',
    androidVersion: '13',
    appVersion: '2.4.0',
    sims: [
      {
        slot: 1,
        operator: 'Grameenphone',
        number: '01712345678',
        bundleRemaining: 420,
        bundleTotal: 1000,
        bundleExpiry: '2026-12-30',
      },
    ],
    status: 'active',
    paused: false,
    blocked: false,
    todaySentCount: 12,
    todayDate: '2026-12-15',
    maskedKey: 'gw_123••••789',
    keyHash: 'hash_1',
    pairingToken: 'tok_1',
    queuePaused: false,
    lastAlertLevel: 'ok',
    ...overrides,
  };
}

test('Dashboard income buckets match AdminPlanPayments and AdminRechargePayments 100% and never double-count unclaimed', () => {
  const plans: PlanRecord[] = [
    makePlan({ id: 'starter', name: 'স্টার্টার', smsCount: 1000, priceBdt: 350, sortOrder: 1 }),
    makePlan({ id: 'growth', name: 'গ্রোথ', smsCount: 3000, priceBdt: 900, sortOrder: 2 }),
    makePlan({ id: 'business', name: 'বিজনেস', smsCount: 10000, priceBdt: 2500, sortOrder: 3 }),
  ];

  const users: UserProfile[] = [
    makeUser({ uid: 'u_1', name: 'রহিম স্টোর', email: 'rahim@example.com', phone: '01711000001', planName: 'গ্রোথ' }),
    makeUser({ uid: 'u_2', name: 'করিম মার্ট', email: 'karim@example.com', phone: '01811000002', planName: 'বিজনেস' }),
  ];

  // Now = 2026-12-15 12:00 Dhaka (06:00 UTC)
  const nowMs = Date.UTC(2026, 11, 15, 6, 0, 0);
  const tToday = Date.UTC(2026, 11, 15, 4, 0, 0);
  const t5DaysAgo = Date.UTC(2026, 11, 10, 6, 0, 0);
  const t12DaysAgo = Date.UTC(2026, 11, 3, 6, 0, 0);
  const tPrevMonth = Date.UTC(2026, 10, 20, 6, 0, 0);

  const purchases: PurchaseRecord[] = [
    // Plan purchases
    makePurchase({ id: 'p_prev', reference: 'REF-P1', userId: 'u_1', planId: 'starter', planName: 'স্টার্টার', amountBdt: 350, paidAmountBdt: 350, status: 'paid', paidAt: makeTs(tPrevMonth), createdAt: makeTs(tPrevMonth) }),
    makePurchase({ id: 'p_m1', reference: 'REF-P2', userId: 'u_1', planId: 'starter', planName: 'স্টার্টার', amountBdt: 350, paidAmountBdt: 350, status: 'paid', paidAt: makeTs(t12DaysAgo), createdAt: makeTs(t12DaysAgo) }),
    makePurchase({ id: 'p_7d', reference: 'REF-P3', userId: 'u_1', planId: 'growth', planName: 'গ্রোথ', amountBdt: 900, paidAmountBdt: 900, status: 'paid', paidAt: makeTs(t5DaysAgo), createdAt: makeTs(t5DaysAgo) }),
    makePurchase({ id: 'p_today', reference: 'REF-P4', userId: 'u_2', userName: 'করিম মার্ট', userEmail: 'karim@example.com', planId: 'business', planName: 'বিজনেস', amountBdt: 2500, paidAmountBdt: 2500, status: 'paid', paidAt: makeTs(tToday), createdAt: makeTs(tToday) }),
    // Duplicate of REF-P4 as paid_unclaimed -> must be deduped and NOT counted twice
    makePurchase({ id: 'p_today_dup', reference: 'REF-P4', userId: '', buyerName: 'করিম মার্ট', buyerEmail: 'karim@example.com', planId: 'business', planName: 'বিজনেস', amountBdt: 2500, paidAmountBdt: 2500, status: 'paid_unclaimed', paidAt: makeTs(tToday), createdAt: makeTs(tToday) }),
    // Genuine unclaimed guest checkout -> must stay out of paid revenue and be tracked separately
    makePurchase({
      id: 'p_unclaimed',
      reference: 'REF-GUEST-1',
      userId: '',
      userName: '',
      userEmail: '',
      buyerName: 'সালমা ফ্যাশন',
      buyerEmail: 'salma@example.com',
      buyerPhone: '01911000099',
      source: 'guest_checkout',
      planId: 'starter',
      planName: 'স্টার্টার',
      amountBdt: 350,
      paidAmountBdt: 350,
      status: 'paid_unclaimed',
      paidAt: makeTs(tToday),
      createdAt: makeTs(tToday),
    }),
    // Recharge purchases
    makePurchase({ id: 'r_today_pkg', reference: 'REF-R1', userId: 'u_2', userName: 'করিম মার্ট', userEmail: 'karim@example.com', type: 'package', planId: null, planName: null, packageId: 'pkg_250', packageName: '২৫০ SMS অফার', smsCount: 250, amountBdt: 30, paidAmountBdt: 30, status: 'paid', paidAt: makeTs(tToday), createdAt: makeTs(tToday) }),
    makePurchase({ id: 'r_7d_topup', reference: 'REF-R2', userId: 'u_1', type: 'topup', planId: null, planName: null, smsCount: 500, amountBdt: 150, paidAmountBdt: 150, status: 'paid', paidAt: makeTs(t5DaysAgo), createdAt: makeTs(t5DaysAgo) }),
    makePurchase({ id: 'r_prev_pkg', reference: 'REF-R3', userId: 'u_1', type: 'package', planId: null, planName: null, packageId: 'pkg_250', packageName: '২৫০ SMS অফার', smsCount: 250, amountBdt: 30, paidAmountBdt: 30, status: 'paid', paidAt: makeTs(tPrevMonth), createdAt: makeTs(tPrevMonth) }),
  ];

  // Cross-check directly against accounting tab engines
  const expectedPlan = computePlanAccountingSummary(buildAdminPlanPaymentRows(purchases, plans, users), nowMs);
  const expectedRecharge = computeRechargeAccountingSummary(buildAdminRechargePaymentRows(purchases, users), nowMs);

  const overviewAll = buildAdminDashboardOverview({
    purchases,
    plans,
    users,
    dateFilter: 'all',
    nowMs,
  });

  // Exact parity on today / month / total
  assert.equal(overviewAll.income.today.planBdt, expectedPlan.todayRevenueBdt);
  assert.equal(overviewAll.income.today.rechargeBdt, expectedRecharge.todayRevenueBdt);
  assert.equal(overviewAll.income.today.totalBdt, 2500 + 30);

  assert.equal(overviewAll.income.month.planBdt, expectedPlan.monthRevenueBdt);
  assert.equal(overviewAll.income.month.rechargeBdt, expectedRecharge.monthRevenueBdt);
  assert.equal(overviewAll.income.month.totalBdt, 350 + 900 + 2500 + 30 + 150);

  assert.equal(overviewAll.income.total.planBdt, expectedPlan.totalRevenueBdt);
  assert.equal(overviewAll.income.total.rechargeBdt, expectedRecharge.totalRevenueBdt);
  assert.equal(overviewAll.income.total.totalBdt, 350 + 350 + 900 + 2500 + 30 + 150 + 30);

  // Unclaimed counted separately, never double-counted
  assert.equal(overviewAll.income.unclaimedTotalCount, 1);
  assert.equal(overviewAll.income.unclaimedTotalBdt, 350);

  // Date filter '7d' narrows selectedRange, planOverview, rechargeOverview, and topBuyers consistently
  const overview7d = buildAdminDashboardOverview({
    purchases,
    plans,
    users,
    dateFilter: '7d',
    nowMs,
  });
  assert.equal(overview7d.income.selectedRange.planBdt, 900 + 2500);
  assert.equal(overview7d.income.selectedRange.rechargeBdt, 30 + 150);
  assert.equal(overview7d.planOverview.totalIncomeBdt, 3400);
  assert.equal(overview7d.planOverview.totalSalesCount, 2);
  assert.equal(overview7d.rechargeOverview.totalIncomeBdt, 180);
  assert.equal(overview7d.rechargeOverview.totalSmsSold, 750);
  assert.equal(overview7d.rechargeOverview.bestSellingPackage?.packageName, '২৫০ SMS অফার');

  // Plan breakdown on 'all'
  const starterBucket = overviewAll.planOverview.items.find((i) => i.planId === 'starter');
  assert.equal(starterBucket?.salesCount, 2);
  assert.equal(starterBucket?.buyersCount, 1);
  assert.equal(starterBucket?.newCount, 1);
  assert.equal(starterBucket?.renewCount, 1);
  assert.equal(starterBucket?.isTopSeller, true);
  assert.equal(starterBucket?.barPct, 100);
  assert.equal(overviewAll.planOverview.countsByChangeType.upgrade, 1);

  // Top buyers ordering: u_2 paid 2530 > u_1 paid 1780
  assert.equal(overviewAll.topBuyers.length, 2);
  assert.equal(overviewAll.topBuyers[0].userId, 'u_2');
  assert.equal(overviewAll.topBuyers[0].totalPaidBdt, 2530);
  assert.equal(overviewAll.topBuyers[1].userId, 'u_1');
  assert.equal(overviewAll.topBuyers[1].totalPaidBdt, 1780);
});

test('Top buyers caps at 5 and recent purchases caps at 10 sorted newest-first', () => {
  const nowMs = Date.UTC(2026, 11, 15, 6, 0, 0);
  const plans = [makePlan({ id: 'starter', name: 'স্টার্টার', priceBdt: 350 })];
  const users: UserProfile[] = [];
  const purchases: PurchaseRecord[] = [];

  for (let i = 1; i <= 12; i += 1) {
    const uid = `u_${(i % 7) + 1}`;
    if (!users.some((u) => u.uid === uid)) {
      users.push(makeUser({ uid, name: `মার্চেন্ট ${uid}`, email: `${uid}@example.com`, phone: `0171100000${i % 7}` }));
    }
    const ts = nowMs - i * 60_000;
    purchases.push(
      makePurchase({
        id: `p_${i}`,
        reference: `REF-${i}`,
        userId: uid,
        userName: `মার্চেন্ট ${uid}`,
        userEmail: `${uid}@example.com`,
        type: i % 2 === 0 ? 'topup' : 'plan',
        planId: i % 2 === 0 ? null : 'starter',
        planName: i % 2 === 0 ? null : 'স্টার্টার',
        amountBdt: i * 100,
        paidAmountBdt: i * 100,
        status: 'paid',
        paidAt: makeTs(ts),
        createdAt: makeTs(ts),
      })
    );
  }

  const overview = buildAdminDashboardOverview({
    purchases,
    plans,
    users,
    dateFilter: 'today',
    nowMs,
  });

  assert.equal(overview.topBuyers.length, 5);
  for (let i = 1; i < overview.topBuyers.length; i += 1) {
    assert.ok(overview.topBuyers[i - 1].totalPaidBdt >= overview.topBuyers[i].totalPaidBdt);
  }

  assert.equal(overview.recentPurchases.length, 10);
  assert.equal(overview.recentPurchases[0].id, 'p_1');
  assert.equal(overview.recentPurchases[9].id, 'p_10');
});

test('Abandoned checkouts classifies expired, failed, amount_mismatch, and timed-out pending while excluding fresh pending and paid', () => {
  const nowMs = Date.UTC(2026, 11, 15, 6, 0, 0);

  const expired = makePurchase({ id: 'ab_1', reference: 'REF-AB-1', status: 'expired', paidAt: null, paidAmountBdt: null, createdAt: makeTs(nowMs - 10 * 60_000) });
  const mismatch = makePurchase({ id: 'ab_2', reference: 'REF-AB-2', status: 'amount_mismatch', paidAt: null, createdAt: makeTs(nowMs - 20 * 60_000) });
  const pendingPastExpires = makePurchase({
    id: 'ab_3',
    reference: 'REF-AB-3',
    status: 'payment_pending',
    paidAt: null,
    paidAmountBdt: null,
    createdAt: makeTs(nowMs - 25 * 60_000),
    expiresAt: makeTs(nowMs - 5 * 60_000),
  });
  const pendingOldNoExpires = makePurchase({
    id: 'ab_4',
    reference: 'REF-AB-4',
    status: 'payment_pending',
    paidAt: null,
    paidAmountBdt: null,
    createdAt: makeTs(nowMs - ABANDONED_PENDING_GRACE_MS - 60_000),
    expiresAt: null,
  });
  const pendingFresh = makePurchase({
    id: 'active_pending',
    reference: 'REF-PENDING-FRESH',
    status: 'payment_pending',
    paidAt: null,
    paidAmountBdt: null,
    createdAt: makeTs(nowMs - 5 * 60_000),
    expiresAt: makeTs(nowMs + 15 * 60_000),
  });
  const paidGuestUnclaimed = makePurchase({
    id: 'guest_paid',
    reference: 'REF-GUEST-PAID',
    status: 'paid_unclaimed',
    paidAt: makeTs(nowMs - 5 * 60_000),
    createdAt: makeTs(nowMs - 6 * 60_000),
  });

  assert.equal(classifyAbandonedCheckout(expired, nowMs).abandoned, true);
  assert.equal(classifyAbandonedCheckout(mismatch, nowMs).abandoned, true);
  assert.equal(classifyAbandonedCheckout(pendingPastExpires, nowMs).abandoned, true);
  assert.equal(classifyAbandonedCheckout(pendingOldNoExpires, nowMs).abandoned, true);
  assert.equal(classifyAbandonedCheckout(pendingFresh, nowMs).abandoned, false);
  assert.equal(classifyAbandonedCheckout(paidGuestUnclaimed, nowMs).abandoned, false);

  const overview = buildAdminDashboardOverview({
    purchases: [
      {
        ...expired,
        userId: '',
        userName: '',
        userEmail: '',
        buyerName: 'তানভীর আহমেদ',
        buyerPhone: '+880 1712-345678',
        buyerEmail: 'tanvir@example.com',
        source: 'guest_checkout',
      },
      pendingFresh,
      paidGuestUnclaimed,
    ],
    plans: [makePlan({ id: 'starter', name: 'স্টার্টার' })],
    users: [],
    dateFilter: 'today',
    nowMs,
  });

  assert.equal(overview.abandonedCheckouts.length, 1);
  const item = overview.abandonedCheckouts[0];
  assert.equal(item.buyerName, 'তানভীর আহমেদ');
  assert.equal(item.buyerEmail, 'tanvir@example.com');
  assert.ok(item.whatsappUrl?.startsWith('https://wa.me/8801712345678?text='));
  assert.equal(item.telUrl, 'tel:01712345678');

  const copyText = buildAbandonedCheckoutCopyTextBn(item);
  assert.match(copyText, /তানভীর আহমেদ/);
  assert.match(copyText, /স্টার্টার/);
  assert.match(copyText, /৳350/);

  const badPhone = buildAbandonedWhatsAppUrl('invalid', 'স্টার্টার', 350);
  assert.equal(badPhone.whatsappUrl, null);
  assert.equal(badPhone.telUrl, null);
});

test('selectLastConnectedGatewayDevice prefers online phone and keeps info visible when offline', () => {
  const nowMs = Date.UTC(2026, 11, 15, 6, 0, 0);
  const offlineOld = makeGatewayDoc({
    uid: 'dev_offline',
    deviceId: 'phone_a',
    installationId: 'phone_a',
    model: 'Samsung A14',
    lastSeenAtMs: nowMs - 2 * 60 * 60 * 1000,
  });
  const onlineNow = makeGatewayDoc({
    uid: 'dev_online',
    deviceId: 'phone_b',
    installationId: 'phone_b',
    model: 'Redmi Note 12',
    lastSeenAtMs: nowMs - 60_000,
  });

  const pickedOnline = selectLastConnectedGatewayDevice([offlineOld, onlineNow], nowMs);
  assert.equal(pickedOnline?.uid, 'dev_online');

  // When only offline phone exists, its info stays visible
  const pickedOffline = selectLastConnectedGatewayDevice([offlineOld], nowMs);
  assert.equal(pickedOffline?.uid, 'dev_offline');
  assert.equal(pickedOffline?.model, 'Xiaomi Samsung A14');
  assert.equal(pickedOffline?.sims?.[0]?.bundleRemaining, 420);
});

test('planGatewayDeviceCleanup removes duplicates and stale ghosts, never deletes online phone, and preserves last real phone when all offline', () => {
  const nowMs = Date.UTC(2026, 11, 15, 6, 0, 0);

  // Case 1: One online real phone + 2 duplicate records of same phone + 1 disconnected legacy phone + 1 stale >24h ghost + 1 blocked phone
  const onlineCanonical = makeGatewayDoc({
    uid: 'real_new',
    deviceId: 'inst_real',
    installationId: 'inst_real',
    status: 'active',
    lastSeenAtMs: nowMs - 30_000,
  });
  const dupOlder = makeGatewayDoc({
    uid: 'real_dup_1',
    deviceId: 'inst_real',
    installationId: 'inst_real',
    status: 'active',
    lastSeenAtMs: nowMs - DEVICE_ONLINE_WINDOW_MS - 60_000,
  });
  const dupArchived = makeGatewayDoc({
    uid: 'real_dup_2',
    deviceId: 'inst_real',
    installationId: 'inst_real',
    archived: true,
    mergedIntoUid: 'real_new',
    status: 'disconnected',
    lastSeenAtMs: nowMs - 5 * 60 * 60 * 1000,
  });
  const disconnectedLegacy = makeGatewayDoc({
    uid: 'legacy_disc',
    deviceId: 'inst_old_disc',
    installationId: 'inst_old_disc',
    status: 'disconnected',
    lastSeenAtMs: nowMs - 3 * 60 * 60 * 1000,
  });
  const staleGhost = makeGatewayDoc({
    uid: 'stale_ghost',
    deviceId: 'inst_ghost',
    installationId: 'inst_ghost',
    status: 'active',
    lastSeenAtMs: nowMs - STALE_GATEWAY_OFFLINE_THRESHOLD_MS - 3600_000,
  });
  const blockedPhone = makeGatewayDoc({
    uid: 'blocked_sec',
    deviceId: 'inst_blocked',
    installationId: 'inst_blocked',
    status: 'blocked',
    blocked: true,
    lastSeenAtMs: nowMs - 10 * 24 * 3600_000,
  });

  const plan = planGatewayDeviceCleanup(
    [onlineCanonical, dupOlder, dupArchived, disconnectedLegacy, staleGhost, blockedPhone],
    nowMs
  );

  assert.deepEqual(new Set(plan.keepUids), new Set(['real_new', 'blocked_sec']));
  assert.deepEqual(
    new Set(plan.removeUids),
    new Set(['real_dup_1', 'real_dup_2', 'legacy_disc', 'stale_ghost'])
  );
  assert.equal(plan.duplicateCount, 2);
  assert.equal(plan.staleCount, 2);
  assert.equal(plan.removableCount, 4);

  // Case 2: All phones offline >24h -> must preserve the single most recently seen real phone
  const staleNewest = makeGatewayDoc({
    uid: 'stale_1',
    deviceId: 'inst_s1',
    installationId: 'inst_s1',
    status: 'active',
    lastSeenAtMs: nowMs - STALE_GATEWAY_OFFLINE_THRESHOLD_MS - 2 * 3600_000,
  });
  const staleOldest = makeGatewayDoc({
    uid: 'stale_2',
    deviceId: 'inst_s2',
    installationId: 'inst_s2',
    status: 'active',
    lastSeenAtMs: nowMs - STALE_GATEWAY_OFFLINE_THRESHOLD_MS - 48 * 3600_000,
  });

  const allOfflinePlan = planGatewayDeviceCleanup([staleNewest, staleOldest], nowMs);
  assert.deepEqual(allOfflinePlan.keepUids, ['stale_1']);
  assert.deepEqual(allOfflinePlan.removeUids, ['stale_2']);
});
