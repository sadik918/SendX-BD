import assert from 'node:assert/strict';
import test from 'node:test';
import type { PlanRecord, PurchaseRecord, RechargePackageRecord, UserProfile } from '../types/models';
import {
  buildAdminPlanPaymentRows,
  buildAdminRechargePaymentRows,
  buildPlanPaymentsCsv,
  buildRechargePaymentsCsv,
  computePlanAccountingSummary,
  computeRechargeAccountingSummary,
  filterAdminPlanPaymentRows,
  filterAdminRechargePaymentRows,
  sortRechargePackagesForAdmin,
  validateRechargePackageInput,
} from './adminAccountingRules';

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

function makePurchase(overrides: Partial<PurchaseRecord>): PurchaseRecord {
  return {
    id: 'pur_1',
    reference: 'SXB-001',
    userId: 'u_1',
    userName: 'করিম ট্রেডার্স',
    userEmail: 'karim@example.com',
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
    paidAt: makeTs(Date.UTC(2026, 11, 14, 6, 0, 0)),
    expiresAt: null,
    manualMarkReason: null,
    manualMarkedBy: null,
    manualMarkedByName: null,
    createdAt: makeTs(Date.UTC(2026, 11, 14, 5, 55, 0)),
    updatedAt: null,
    ...overrides,
  };
}

test('validateRechargePackageInput validates Bangla errors and normalizes clean package payload', () => {
  const emptyName = validateRechargePackageInput({
    name: '   ',
    smsCount: 250,
    priceBdt: 30,
    isActive: true,
  });
  assert.equal(emptyName.ok, false);
  if (!emptyName.ok) assert.match(emptyName.errorBn, /নাম/);

  const badSms = validateRechargePackageInput({
    name: 'মিনি প্যাক',
    smsCount: 0,
    priceBdt: 30,
    isActive: true,
  });
  assert.equal(badSms.ok, false);
  if (!badSms.ok) assert.match(badSms.errorBn, /SMS/);

  const badPrice = validateRechargePackageInput({
    name: 'মিনি প্যাক',
    smsCount: 250,
    priceBdt: -10,
    isActive: true,
  });
  assert.equal(badPrice.ok, false);
  if (!badPrice.ok) assert.match(badPrice.errorBn, /দাম/);

  const valid = validateRechargePackageInput({
    name: '  ২৫০ SMS অফার  ',
    smsCount: '250',
    priceBdt: '30',
    offerLabel: ' অফার ',
    sortOrder: '2',
    isActive: true,
  });
  assert.equal(valid.ok, true);
  if (valid.ok) {
    assert.deepEqual(valid.data, {
      name: '২৫০ SMS অফার',
      smsCount: 250,
      priceBdt: 30,
      offerLabel: 'অফার',
      sortOrder: 2,
      isActive: true,
    });
  }
});

test('sortRechargePackagesForAdmin retains both active and inactive packages sorted by sortOrder then price', () => {
  const list: RechargePackageRecord[] = [
    { id: 'p3', name: 'C', smsCount: 1000, priceBdt: 110, isActive: false, sortOrder: 3 },
    { id: 'p1', name: 'A', smsCount: 250, priceBdt: 30, isActive: true, sortOrder: 1 },
    { id: 'p2', name: 'B', smsCount: 500, priceBdt: 55, isActive: true, sortOrder: 2 },
    { id: 't1', name: 'Tenant', smsCount: 100, priceBdt: 15, isActive: true, sortOrder: 1, tenantId: 'ten_1' },
  ];
  const sorted = sortRechargePackagesForAdmin(list, null);
  assert.deepEqual(
    sorted.map((p) => p.id),
    ['p1', 'p2', 'p3']
  );
});

test('Plan accounting strictly excludes topup/package, derives নতুন/রিনিউ/আপগ্রেড/ডাউনগ্রেড per merchant, and counts guest unclaimed once only', () => {
  const plans: PlanRecord[] = [
    makePlan({ id: 'starter', name: 'স্টার্টার', smsCount: 1000, priceBdt: 350, sortOrder: 1 }),
    makePlan({ id: 'business', name: 'বিজনেস', smsCount: 5000, priceBdt: 1500, sortOrder: 2 }),
  ];

  const users: UserProfile[] = [
    {
      uid: 'u_1',
      name: 'করিম ট্রেডার্স',
      email: 'karim@example.com',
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
    },
  ];

  // Now = 2026-12-14 12:00 Dhaka (06:00 UTC)
  const nowMs = Date.UTC(2026, 11, 14, 6, 0, 0);
  const t1 = Date.UTC(2026, 10, 10, 6, 0, 0); // Previous month
  const t2 = Date.UTC(2026, 11, 5, 6, 0, 0); // This month
  const t3 = Date.UTC(2026, 11, 10, 6, 0, 0); // This month
  const t4 = Date.UTC(2026, 11, 14, 4, 0, 0); // Today
  const t5 = Date.UTC(2026, 11, 14, 5, 0, 0); // Today (guest unclaimed)

  const purchases: PurchaseRecord[] = [
    makePurchase({ id: 'p1', reference: 'REF-1', planId: 'starter', planName: 'স্টার্টার', amountBdt: 350, paidAmountBdt: 350, paidAt: makeTs(t1), createdAt: makeTs(t1), status: 'paid' }),
    makePurchase({ id: 'p2', reference: 'REF-2', planId: 'starter', planName: 'স্টার্টার', amountBdt: 350, paidAmountBdt: 350, paidAt: makeTs(t2), createdAt: makeTs(t2), status: 'paid' }),
    makePurchase({ id: 'p3', reference: 'REF-3', planId: 'business', planName: 'বিজনেস', amountBdt: 1500, paidAmountBdt: 1500, paidAt: makeTs(t3), createdAt: makeTs(t3), status: 'paid' }),
    makePurchase({ id: 'p4', reference: 'REF-4', planId: 'starter', planName: 'স্টার্টার', amountBdt: 350, paidAmountBdt: 350, paidAt: makeTs(t4), createdAt: makeTs(t4), status: 'paid' }),
    // Duplicate of REF-4 as paid_unclaimed should be deduplicated and counted once only!
    makePurchase({ id: 'p4_dup', reference: 'REF-4', planId: 'starter', planName: 'স্টার্টার', amountBdt: 350, paidAmountBdt: 350, paidAt: makeTs(t4), createdAt: makeTs(t4), status: 'paid_unclaimed' }),
    // Active guest unclaimed plan payment
    makePurchase({
      id: 'p5_guest',
      reference: 'REF-GUEST',
      userId: '',
      userName: '',
      userEmail: '',
      buyerName: 'নতুন গেস্ট',
      buyerEmail: 'guest@example.com',
      buyerPhone: '01811223344',
      source: 'guest_checkout',
      planId: 'starter',
      planName: 'স্টার্টার',
      amountBdt: 350,
      paidAmountBdt: 350,
      status: 'paid_unclaimed',
      paidAt: makeTs(t5),
      createdAt: makeTs(t5),
      transactionId: 'TRXGUEST',
    }),
    // Recharge records MUST NOT appear in plan accounting
    makePurchase({ id: 'r1', reference: 'REF-TOPUP', type: 'topup', planId: null, planName: null, smsCount: 500, amountBdt: 150, paidAmountBdt: 150, status: 'paid', paidAt: makeTs(t4) }),
    makePurchase({ id: 'r2', reference: 'REF-PKG', type: 'package', planId: null, planName: null, packageId: 'pkg_1', packageName: '২৫০ SMS প্যাক', smsCount: 250, amountBdt: 30, paidAmountBdt: 30, status: 'paid', paidAt: makeTs(t4) }),
  ];

  const rows = buildAdminPlanPaymentRows(purchases, plans, users);
  assert.equal(rows.length, 5); // p1, p2, p3, p4 (deduped), p5_guest; r1 & r2 excluded

  const byId = new Map(rows.map((r) => [r.id, r]));
  assert.equal(byId.get('p1')?.changeLabelBn, 'নতুন');
  assert.equal(byId.get('p2')?.changeLabelBn, 'রিনিউ');
  assert.equal(byId.get('p3')?.changeLabelBn, 'আপগ্রেড');
  assert.equal(byId.get('p4')?.changeLabelBn, 'ডাউনগ্রেড');
  assert.equal(byId.get('p4')?.merchantPhone, '01711000001');
  assert.equal(byId.get('p5_guest')?.statusBucket, 'unclaimed');
  assert.equal(byId.get('p5_guest')?.statusLabelBn, 'অদাবিকৃত');
  assert.equal(byId.get('p5_guest')?.merchantPhone, '01811223344');

  const summary = computePlanAccountingSummary(rows, nowMs);
  assert.equal(summary.todayRevenueBdt, 350); // Only p4 (paid today); guest unclaimed excluded from successful revenue until claimed
  assert.equal(summary.monthRevenueBdt, 350 + 1500 + 350); // p2 + p3 + p4
  assert.equal(summary.totalRevenueBdt, 350 + 350 + 1500 + 350); // p1..p4
  assert.equal(summary.unclaimedCount, 1);
  assert.equal(summary.unclaimedAmountBdt, 350);
  assert.deepEqual(summary.countsByChangeType, { new: 1, renew: 1, upgrade: 1, downgrade: 1 });

  // Search + status + CSV export of filtered rows
  const unclaimedOnly = filterAdminPlanPaymentRows(rows, {
    search: 'TRXGUEST',
    dateFilter: 'today',
    statusFilter: 'unclaimed',
    nowMs,
  });
  assert.equal(unclaimedOnly.length, 1);
  const csv = buildPlanPaymentsCsv(unclaimedOnly);
  assert.match(csv, /নতুন গেস্ট/);
  assert.match(csv, /অদাবিকৃত/);
  assert.doesNotMatch(csv, /REF-TOPUP/);
});

test('Recharge accounting strictly separates topup vs package, excludes plan money, and exports filtered CSV', () => {
  const nowMs = Date.UTC(2026, 11, 14, 6, 0, 0);
  const tToday = Date.UTC(2026, 11, 14, 3, 0, 0);
  const tMonth = Date.UTC(2026, 11, 2, 6, 0, 0);
  const tOld = Date.UTC(2026, 9, 20, 6, 0, 0);

  const purchases: PurchaseRecord[] = [
    makePurchase({ id: 'plan_1', reference: 'REF-PLAN', type: 'plan', amountBdt: 1500, paidAmountBdt: 1500, status: 'paid', paidAt: makeTs(tToday) }),
    makePurchase({ id: 'top_1', reference: 'REF-T1', type: 'topup', planId: null, planName: null, smsCount: 500, amountBdt: 150, paidAmountBdt: 150, transactionId: 'TRXT1', status: 'paid', paidAt: makeTs(tToday), createdAt: makeTs(tToday) }),
    makePurchase({ id: 'pkg_1', reference: 'REF-PK1', type: 'package', planId: null, planName: null, packageId: 'p250', packageName: '২৫০ SMS অফার', smsCount: 250, amountBdt: 30, paidAmountBdt: 30, transactionId: 'TRXPK1', status: 'paid', paidAt: makeTs(tMonth), createdAt: makeTs(tMonth) }),
    makePurchase({ id: 'top_old', reference: 'REF-T2', type: 'topup', planId: null, planName: null, smsCount: 200, amountBdt: 60, paidAmountBdt: 60, transactionId: 'TRXT2', status: 'paid', paidAt: makeTs(tOld), createdAt: makeTs(tOld) }),
    makePurchase({ id: 'pkg_fail', reference: 'REF-PKF', type: 'package', planId: null, planName: null, packageName: '২৫০ SMS অফার', smsCount: 250, amountBdt: 30, paidAmountBdt: null, transactionId: null, status: 'expired', paidAt: null, createdAt: makeTs(tToday) }),
  ];

  const rows = buildAdminRechargePaymentRows(purchases, []);
  assert.equal(rows.length, 4); // plan_1 strictly excluded

  const summary = computeRechargeAccountingSummary(rows, nowMs);
  assert.equal(summary.todayRevenueBdt, 150);
  assert.equal(summary.monthRevenueBdt, 180); // 150 + 30
  assert.equal(summary.totalRevenueBdt, 240); // 150 + 30 + 60 (failed excluded)
  assert.equal(summary.topupCount, 2);
  assert.equal(summary.topupRevenueBdt, 210);
  assert.equal(summary.packageCount, 1);
  assert.equal(summary.packageRevenueBdt, 30);

  const filtered = filterAdminRechargePaymentRows(rows, {
    search: '২৫০ SMS অফার',
    dateFilter: 'month',
    statusFilter: 'paid',
    nowMs,
  });
  assert.equal(filtered.length, 1);
  assert.equal(filtered[0].kindLabelBn, '২৫০ SMS অফার');

  const csv = buildRechargePaymentsCsv(filtered);
  assert.match(csv, /২৫০ SMS অফার/);
  assert.match(csv, /TRXPK1/);
  assert.doesNotMatch(csv, /REF-PLAN/);
});
