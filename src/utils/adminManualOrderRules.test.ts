import assert from 'node:assert/strict';
import test from 'node:test';
import type { Timestamp } from 'firebase/firestore';
import type {
  AdminAuditRecord,
  PaymentAuditRecord,
  PlanRecord,
  PurchaseRecord,
  RechargePackageRecord,
  UserProfile,
} from '../types/models';
import {
  buildAdminPlanPaymentRows,
  buildAdminRechargePaymentRows,
  computePlanAccountingSummary,
  computeRechargeAccountingSummary,
} from './adminAccountingRules';
import {
  buildManualActivityLogItems,
  buildManualOrderReference,
  computeAutoAmountForManualOrder,
  filterMerchantsForManualOrder,
  generateManualIdempotencyKey,
  isPurchaseManual,
  isPurchaseManuallyMarkable,
  isPurchaseReversible,
  MANUAL_PAYMENT_METHODS,
  suggestPlanChangeTypeForMerchant,
  validateManualMarkPaidInput,
  validateManualOrderInput,
  validateManualReverseInput,
} from './adminManualOrderRules';

const PLANS: PlanRecord[] = [
  {
    id: 'starter',
    name: 'Starter',
    smsCount: 1000,
    priceBdt: 400,
    isPopular: false,
    isActive: true,
    sortOrder: 1,
    updatedAt: null,
  },
  {
    id: 'growth',
    name: 'Growth',
    smsCount: 3000,
    priceBdt: 1000,
    isPopular: true,
    isActive: true,
    sortOrder: 2,
    updatedAt: null,
  },
  {
    id: 'business',
    name: 'Business',
    smsCount: 10000,
    priceBdt: 3000,
    isPopular: false,
    isActive: true,
    sortOrder: 3,
    updatedAt: null,
  },
];

const PACKAGES: RechargePackageRecord[] = [
  {
    id: 'pkg_250',
    name: '২৫০ SMS অফার',
    smsCount: 250,
    priceBdt: 30,
    offerLabel: 'অফার',
    isActive: true,
    sortOrder: 1,
    updatedAt: null,
  },
];

const USERS: UserProfile[] = [
  {
    uid: 'merchant_1',
    name: 'রহিম স্টোর',
    email: 'rahim@example.com',
    phone: '01711000001',
    role: 'customer',
    isActive: true,
    planId: 'growth',
    planName: 'Growth',
    smsBalance: 1200,
    totalCreditsGiven: 3000,
    totalSent: 1800,
    totalPending: 0,
    createdAt: null,
    updatedAt: null,
  },
  {
    uid: 'merchant_2',
    name: 'করিম ফ্যাশন',
    email: 'karim@example.com',
    phone: '01812000002',
    role: 'customer',
    isActive: true,
    planId: null,
    planName: null,
    smsBalance: 0,
    totalCreditsGiven: 0,
    totalSent: 0,
    totalPending: 0,
    createdAt: null,
    updatedAt: null,
  },
  {
    uid: 'admin_1',
    name: 'সুপার অ্যাডমিন',
    email: 'admin@sendxbd.com',
    phone: '01900000000',
    role: 'super_admin',
    isActive: true,
    planId: null,
    planName: null,
    smsBalance: 0,
    totalCreditsGiven: 0,
    totalSent: 0,
    totalPending: 0,
    createdAt: null,
    updatedAt: null,
  },
];

test('validateManualOrderInput accepts valid plan, package, and topup orders across all 6 payment methods', () => {
  for (const method of MANUAL_PAYMENT_METHODS) {
    const planRes = validateManualOrderInput(
      {
        userId: 'merchant_1',
        orderType: 'plan',
        planId: 'growth',
        planChangeType: 'renew',
        amountBdt: 1000,
        paymentMethod: method,
        trxId: 'TRX999',
        note: 'যাচাই করা হয়েছে',
        idempotencyKey: 'idem_plan_123456',
      },
      { plans: PLANS, packages: PACKAGES, topUpRateBdt: 0.3 }
    );
    assert.equal(planRes.ok, true);
    if (planRes.ok) {
      assert.equal(planRes.data.smsCount, 3000);
      assert.equal(planRes.data.amountBdt, 1000);
      assert.equal(planRes.data.priceChanged, false);
      assert.equal(planRes.data.paymentMethod, method);
    }
  }

  const pkgRes = validateManualOrderInput(
    {
      userId: 'merchant_2',
      orderType: 'package',
      packageId: 'pkg_250',
      amountBdt: 30,
      paymentMethod: 'Nagad',
    },
    { plans: PLANS, packages: PACKAGES, topUpRateBdt: 0.3 }
  );
  assert.equal(pkgRes.ok, true);
  if (pkgRes.ok) {
    assert.equal(pkgRes.data.smsCount, 250);
    assert.equal(pkgRes.data.packageName, '২৫০ SMS অফার');
  }

  const topupRes = validateManualOrderInput(
    {
      userId: 'merchant_1',
      orderType: 'topup',
      smsCount: 500,
      amountBdt: 150,
      paymentMethod: 'ব্যাংক',
    },
    { plans: PLANS, packages: PACKAGES, topUpRateBdt: 0.3 }
  );
  assert.equal(topupRes.ok, true);
  if (topupRes.ok) {
    assert.equal(topupRes.data.smsCount, 500);
    assert.equal(topupRes.data.defaultAmountBdt, 150);
    assert.equal(topupRes.data.priceChanged, false);
  }
});

test('validateManualOrderInput requires reason when amount is edited away from auto-filled price', () => {
  const missingReason = validateManualOrderInput(
    {
      userId: 'merchant_1',
      orderType: 'plan',
      planId: 'growth',
      planChangeType: 'renew',
      amountBdt: 850,
      paymentMethod: 'bKash',
    },
    { plans: PLANS, packages: PACKAGES, topUpRateBdt: 0.3 }
  );
  assert.equal(missingReason.ok, false);

  const withReason = validateManualOrderInput(
    {
      userId: 'merchant_1',
      orderType: 'plan',
      planId: 'growth',
      planChangeType: 'renew',
      amountBdt: 850,
      priceOverrideReason: 'বিশেষ ছাড়',
      paymentMethod: 'bKash',
    },
    { plans: PLANS, packages: PACKAGES, topUpRateBdt: 0.3 }
  );
  assert.equal(withReason.ok, true);
  if (withReason.ok) {
    assert.equal(withReason.data.priceChanged, true);
    assert.equal(withReason.data.priceOverrideReason, 'বিশেষ ছাড়');
    assert.equal(withReason.data.defaultAmountBdt, 1000);
    assert.equal(withReason.data.amountBdt, 850);
  }

  const invalidMethod = validateManualOrderInput(
    {
      userId: 'merchant_1',
      orderType: 'plan',
      planId: 'growth',
      amountBdt: 1000,
      paymentMethod: 'Crypto',
    },
    { plans: PLANS, packages: PACKAGES, topUpRateBdt: 0.3 }
  );
  assert.equal(invalidMethod.ok, false);
});

test('suggestPlanChangeTypeForMerchant and filterMerchantsForManualOrder behave accurately', () => {
  assert.equal(suggestPlanChangeTypeForMerchant(USERS[0], PLANS[1], PLANS), 'renew');
  assert.equal(suggestPlanChangeTypeForMerchant(USERS[0], PLANS[2], PLANS), 'upgrade');
  assert.equal(suggestPlanChangeTypeForMerchant(USERS[0], PLANS[0], PLANS), 'downgrade');
  assert.equal(suggestPlanChangeTypeForMerchant(USERS[1], PLANS[0], PLANS), 'new');

  // Excludes admin role, searches name/phone/email
  assert.equal(filterMerchantsForManualOrder(USERS, '').length, 2);
  assert.equal(filterMerchantsForManualOrder(USERS, '01812000002')[0]?.uid, 'merchant_2');
  assert.equal(filterMerchantsForManualOrder(USERS, 'rahim@example.com')[0]?.uid, 'merchant_1');
  assert.equal(filterMerchantsForManualOrder(USERS, 'রহিম')[0]?.uid, 'merchant_1');
});

test('mark-paid and reversal validations and state predicates enforce immutability rules', () => {
  assert.equal(validateManualMarkPaidInput({ paymentMethod: 'bKash', note: 'OK' }).ok, false);
  const okMark = validateManualMarkPaidInput({
    paymentMethod: 'Nagad',
    trxId: 'NGD123',
    note: 'টাকা যাচাই করা হয়েছে',
  });
  assert.equal(okMark.ok, true);

  assert.equal(validateManualReverseInput({ reason: 'ভুল' }).ok, false);
  assert.equal(validateManualReverseInput({ reason: 'ভুল অ্যাকাউন্টে এন্ট্রি' }).ok, true);

  assert.equal(isPurchaseManuallyMarkable({ status: 'payment_pending' }), true);
  assert.equal(isPurchaseManuallyMarkable({ status: 'expired' }), true);
  assert.equal(isPurchaseManuallyMarkable({ status: 'amount_mismatch' }), true);
  assert.equal(isPurchaseManuallyMarkable({ status: 'paid' }), false);
  assert.equal(isPurchaseManuallyMarkable({ status: 'paid_unclaimed' }), false);
  assert.equal(isPurchaseManuallyMarkable({ status: 'payment_pending', isReversal: true }), false);

  assert.equal(isPurchaseReversible({ status: 'paid', isManual: true }), true);
  assert.equal(isPurchaseReversible({ status: 'paid', source: 'manual' }), true);
  assert.equal(isPurchaseReversible({ status: 'paid', isManual: false, source: 'panel' }), false);
  assert.equal(isPurchaseReversible({ status: 'paid', isManual: true, reversedById: 'rev_1' }), false);
  assert.equal(isPurchaseReversible({ status: 'paid', isManual: true, isReversal: true }), false);
  assert.equal(isPurchaseManual({ isManual: true }), true);
});

test('auto amount, reference builder, and idempotency key generator produce deterministic clean outputs', () => {
  const auto = computeAutoAmountForManualOrder({
    orderType: 'topup',
    smsCount: 333,
    topUpRateBdt: 0.3,
  });
  assert.equal(auto.smsCount, 333);
  assert.equal(auto.defaultAmountBdt, 99.9);

  const key = generateManualIdempotencyKey();
  assert.match(key, /^[a-z0-9_]{8,64}$/);
  assert.match(buildManualOrderReference('plan', key), /^MAN-PL-[A-Z0-9]+$/);
  assert.match(buildManualOrderReference('package', key), /^MAN-PK-[A-Z0-9]+$/);
  assert.match(buildManualOrderReference('topup', key), /^MAN-TP-[A-Z0-9]+$/);
});

test('accounting rows and revenue summaries handle manual orders and reversing entries without double-counting', () => {
  const nowMs = Date.UTC(2026, 11, 15, 6, 0, 0);
  const ts = { toMillis: () => nowMs } as unknown as Timestamp;

  const basePurchase = {
    planId: null,
    planName: null,
    websiteId: null,
    websiteName: null,
    checkoutUrl: null,
    transactionId: null,
    providerInvoiceId: null,
    manualMarkedBy: null,
    manualMarkedByName: null,
    manualMarkReason: null,
    expiresAt: null,
    createdAt: ts,
    paidAt: ts,
    updatedAt: ts,
  };

  const purchases: PurchaseRecord[] = [
    // Active manual plan order
    {
      ...basePurchase,
      id: 'man_plan_active',
      userId: 'merchant_1',
      userName: 'রহিম স্টোর',
      userEmail: 'rahim@example.com',
      type: 'plan',
      planId: 'growth',
      planName: 'Growth',
      changeType: 'renew',
      smsCount: 3000,
      amountBdt: 1000,
      paidAmountBdt: 1000,
      status: 'paid',
      reference: 'MAN-PL-1111',
      source: 'manual',
      isManual: true,
      paymentMethod: 'bKash',
    },
    // Reversed manual plan order (original marked refunded + reversedById)
    {
      ...basePurchase,
      id: 'man_plan_orig',
      userId: 'merchant_2',
      userName: 'করিম ফ্যাশন',
      userEmail: 'karim@example.com',
      type: 'plan',
      planId: 'starter',
      planName: 'Starter',
      changeType: 'new',
      smsCount: 1000,
      amountBdt: 400,
      paidAmountBdt: 400,
      status: 'refunded',
      reference: 'MAN-PL-2222',
      source: 'manual',
      isManual: true,
      paymentMethod: 'নগদ',
      reversedById: 'rev_man_plan_orig',
    },
    // Linked reversing entry doc
    {
      ...basePurchase,
      id: 'rev_man_plan_orig',
      userId: 'merchant_2',
      userName: 'করিম ফ্যাশন',
      userEmail: 'karim@example.com',
      type: 'plan',
      planId: 'starter',
      planName: 'Starter',
      smsCount: -1000,
      amountBdt: -400,
      paidAmountBdt: -400,
      status: 'refunded',
      reference: 'REV-MAN-PL-2222',
      source: 'manual',
      isManual: true,
      isReversal: true,
      reversalOfPurchaseId: 'man_plan_orig',
    },
    // Active manual recharge package order
    {
      ...basePurchase,
      id: 'man_pkg_1',
      userId: 'merchant_1',
      userName: 'রহিম স্টোর',
      userEmail: 'rahim@example.com',
      type: 'package',
      packageId: 'pkg_250',
      packageName: '২৫০ SMS অফার',
      smsCount: 250,
      amountBdt: 30,
      paidAmountBdt: 30,
      status: 'paid',
      reference: 'MAN-PK-3333',
      source: 'manual',
      isManual: true,
      paymentMethod: 'Nagad',
    },
  ];

  const planRows = buildAdminPlanPaymentRows(purchases, PLANS, USERS);
  assert.equal(planRows.length, 3);
  const planSummary = computePlanAccountingSummary(planRows, nowMs);
  assert.equal(planSummary.totalRevenueBdt, 1000);
  assert.equal(planSummary.successfulCount, 1);

  const reversalRow = planRows.find((r) => r.id === 'rev_man_plan_orig');
  assert.equal(reversalRow?.isReversal, true);
  assert.equal(reversalRow?.amountBdt, -400);
  assert.equal(reversalRow?.statusLabelBn, 'রিভার্সাল');

  const origReversedRow = planRows.find((r) => r.id === 'man_plan_orig');
  assert.equal(origReversedRow?.isReversed, true);
  assert.equal(origReversedRow?.statusLabelBn, 'রিভার্স করা হয়েছে');

  const rechargeRows = buildAdminRechargePaymentRows(purchases, USERS);
  assert.equal(rechargeRows.length, 1);
  assert.equal(rechargeRows[0].isManual, true);
  assert.equal(rechargeRows[0].paymentMethod, 'Nagad');
  const rechargeSummary = computeRechargeAccountingSummary(rechargeRows, nowMs);
  assert.equal(rechargeSummary.totalRevenueBdt, 30);
  assert.equal(rechargeSummary.packageCount, 1);
});

test('buildManualActivityLogItems merges paymentAudits and manual adminAudits newest-first with category filtering', () => {
  const t1 = { toMillis: () => 1700000001000 } as unknown as Timestamp;
  const t2 = { toMillis: () => 1700000090000 } as unknown as Timestamp;

  const paymentAudits: PaymentAuditRecord[] = [
    {
      id: 'pa_1',
      purchaseId: 'man_1',
      reference: 'MAN-PL-0001',
      userId: 'merchant_1',
      userName: 'রহিম স্টোর',
      smsCount: 3000,
      amountBdt: 1000,
      adminUid: 'admin_1',
      adminEmail: 'admin@sendxbd.com',
      adminName: 'সুপার অ্যাডমিন',
      reason: 'ম্যানুয়াল অর্ডার (bKash)',
      action: 'manual_order_created',
      orderCategory: 'plan',
      paymentMethod: 'bKash',
      trxId: 'BK123',
      note: 'যাচাইকৃত',
      createdAt: t1,
    },
    {
      id: 'pa_2',
      purchaseId: 'man_2',
      reference: 'MAN-PK-0002',
      userId: 'merchant_2',
      userName: 'করিম ফ্যাশন',
      smsCount: 250,
      amountBdt: 30,
      adminUid: 'admin_1',
      adminEmail: 'admin@sendxbd.com',
      adminName: 'সুপার অ্যাডমিন',
      reason: 'ম্যানুয়াল অর্ডার (Nagad)',
      action: 'manual_order_created',
      orderCategory: 'recharge',
      paymentMethod: 'Nagad',
      createdAt: t2,
    },
  ];

  const adminAudits: AdminAuditRecord[] = [
    {
      id: 'aa_dup',
      category: 'money',
      action: 'manual_order_created',
      targetId: 'man_1',
      targetLabel: 'MAN-PL-0001',
      detailBn: 'রহিম স্টোর-এর জন্য ম্যানুয়াল অর্ডার',
      reason: 'যাচাইকৃত',
      adminUid: 'admin_1',
      adminName: 'সুপার অ্যাডমিন',
      adminEmail: 'admin@sendxbd.com',
      createdAt: t1,
    },
  ];

  const allItems = buildManualActivityLogItems({ paymentAudits, adminAudits, categoryFilter: 'all' });
  assert.equal(allItems.length, 2); // Duplicate adminAudit deduped cleanly
  assert.equal(allItems[0].id, 'pa_pa_2'); // Newest first

  const planOnly = buildManualActivityLogItems({ paymentAudits, adminAudits, categoryFilter: 'plan' });
  assert.equal(planOnly.length, 1);
  assert.equal(planOnly[0].reference, 'MAN-PL-0001');

  const rechargeOnly = buildManualActivityLogItems({
    paymentAudits,
    adminAudits,
    categoryFilter: 'recharge',
  });
  assert.equal(rechargeOnly.length, 1);
  assert.equal(rechargeOnly[0].reference, 'MAN-PK-0002');
});
