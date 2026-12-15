import assert from 'node:assert/strict';
import test from 'node:test';
import type { PlanRecord, PurchaseRecord, RechargePackageRecord } from '../types/models';
import {
  buildPlanHistoryRows,
  filterActiveRechargePackages,
  filterRechargePurchases,
  getPlanActionMeta,
  getRechargeKindLabelBn,
  resolveMerchantPlanDateMs,
  resolvePaymentReturnBannerState,
} from './planRechargeRules';

const PLANS: PlanRecord[] = [
  {
    id: 'starter',
    name: 'স্টার্টার',
    smsCount: 1000,
    priceBdt: 350,
    isPopular: false,
    isActive: true,
    sortOrder: 1,
    updatedAt: null,
  },
  {
    id: 'growth',
    name: 'গ্রোথ',
    smsCount: 5000,
    priceBdt: 1500,
    isPopular: true,
    isActive: true,
    sortOrder: 2,
    updatedAt: null,
  },
  {
    id: 'business',
    name: 'বিজনেস',
    smsCount: 15000,
    priceBdt: 4000,
    isPopular: false,
    isActive: true,
    sortOrder: 3,
    updatedAt: null,
  },
];

function makePurchase(overrides: Partial<PurchaseRecord> & { id: string; createdMs?: number }): PurchaseRecord {
  const { id, createdMs, ...rest } = overrides;
  return {
    id,
    reference: `REF-${id}`,
    userId: 'u_1',
    userName: 'Test Merchant',
    userEmail: 'merchant@example.com',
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
    transactionId: `TRX-${id}`,
    paidAmountBdt: 350,
    paidAt: createdMs ? ({ toMillis: () => createdMs } as unknown as PurchaseRecord['paidAt']) : null,
    expiresAt: null,
    manualMarkReason: null,
    manualMarkedBy: null,
    manualMarkedByName: null,
    createdAt: createdMs ? ({ toMillis: () => createdMs } as unknown as PurchaseRecord['createdAt']) : null,
    updatedAt: null,
    ...rest,
  };
}

test('getPlanActionMeta classifies renew, upgrade, downgrade, and select accurately', () => {
  const currentPlan = PLANS[1]; // growth (৳1500)

  const renew = getPlanActionMeta(PLANS[1], currentPlan, 'growth');
  assert.equal(renew.action, 'renew');
  assert.equal(renew.isCurrent, true);
  assert.equal(renew.buttonLabelBn, 'রিনিউ করুন');

  const upgrade = getPlanActionMeta(PLANS[2], currentPlan, 'growth');
  assert.equal(upgrade.action, 'upgrade');
  assert.equal(upgrade.isCurrent, false);
  assert.equal(upgrade.buttonLabelBn, 'আপগ্রেড করুন');

  const downgrade = getPlanActionMeta(PLANS[0], currentPlan, 'growth');
  assert.equal(downgrade.action, 'downgrade');
  assert.equal(downgrade.isCurrent, false);
  assert.equal(downgrade.buttonLabelBn, 'এই প্ল্যানে যান');

  const noPlan = getPlanActionMeta(PLANS[0], null, null);
  assert.equal(noPlan.action, 'select');
  assert.equal(noPlan.buttonLabelBn, 'প্ল্যান নিন');
});

test('buildPlanHistoryRows and filterRechargePurchases keep plan history and recharge history strictly separate', () => {
  const purchases: PurchaseRecord[] = [
    makePurchase({ id: '1', type: 'plan', planId: 'starter', planName: 'স্টার্টার', smsCount: 1000, amountBdt: 350, createdMs: 1000 }),
    makePurchase({ id: '2', type: 'topup', planId: null, planName: null, smsCount: 500, amountBdt: 150, createdMs: 2000 }),
    makePurchase({ id: '3', type: 'plan', planId: 'starter', planName: 'স্টার্টার', smsCount: 1000, amountBdt: 350, createdMs: 3000 }),
    makePurchase({ id: '4', type: 'package', planId: null, planName: null, packageId: 'pkg_250', packageName: '২৫০ SMS অফার', smsCount: 250, amountBdt: 30, createdMs: 4000 }),
    makePurchase({ id: '5', type: 'plan', planId: 'growth', planName: 'গ্রোথ', smsCount: 5000, amountBdt: 1500, createdMs: 5000 }),
    makePurchase({ id: '6', type: 'plan', planId: 'starter', planName: 'স্টার্টার', smsCount: 1000, amountBdt: 350, createdMs: 6000 }),
  ];

  const planHistory = buildPlanHistoryRows(purchases, PLANS);
  assert.deepEqual(
    planHistory.map((r) => [r.purchase.id, r.changeLabelBn]),
    [
      ['6', 'ডাউনগ্রেড'],
      ['5', 'আপগ্রেড'],
      ['3', 'রিনিউ'],
      ['1', 'নতুন প্ল্যান'],
    ]
  );

  const rechargeHistory = filterRechargePurchases(purchases);
  assert.deepEqual(
    rechargeHistory.map((r) => r.id),
    ['4', '2']
  );
  assert.equal(getRechargeKindLabelBn(rechargeHistory[0], 'bn'), '২৫০ SMS অফার');
  assert.equal(getRechargeKindLabelBn(rechargeHistory[1], 'bn'), 'টপ-আপ');
});

test('resolveMerchantPlanDateMs, resolvePaymentReturnBannerState, and filterActiveRechargePackages work accurately', () => {
  const purchases: PurchaseRecord[] = [
    makePurchase({ id: '1', type: 'plan', planId: 'growth', status: 'paid', createdMs: 5_000_000 }),
    makePurchase({ id: '2', type: 'plan', planId: 'growth', status: 'payment_pending', createdMs: 9_000_000 }),
  ];
  const resolvedMs = resolveMerchantPlanDateMs({ planId: 'growth' }, purchases);
  assert.equal(resolvedMs, 5_000_000);

  assert.equal(resolvePaymentReturnBannerState('payment_pending').badgeBn, 'যাচাই চলছে');
  assert.equal(resolvePaymentReturnBannerState('paid').badgeBn, 'সফল');
  assert.equal(resolvePaymentReturnBannerState('expired').badgeBn, 'মেয়াদ শেষ');
  assert.equal(resolvePaymentReturnBannerState('amount_mismatch').badgeBn, 'টাকার পরিমাণ মেলেনি');
  assert.equal(resolvePaymentReturnBannerState('refunded').badgeBn, 'ব্যর্থ');

  const pkgs: RechargePackageRecord[] = [
    { id: 'b', name: '৫০০ SMS', smsCount: 500, priceBdt: 55, isActive: true, sortOrder: 2 },
    { id: 'a', name: '২৫০ SMS', smsCount: 250, priceBdt: 30, isActive: true, sortOrder: 1, offerLabel: 'সেরা সাশ্রয়' },
    { id: 'off', name: 'বন্ধ', smsCount: 100, priceBdt: 20, isActive: false, sortOrder: 0 },
  ];
  assert.deepEqual(
    filterActiveRechargePackages(pkgs).map((p) => p.id),
    ['a', 'b']
  );
});
