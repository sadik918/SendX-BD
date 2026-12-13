import test from 'node:test';
import assert from 'node:assert/strict';
import type {
  AdminActorSession,
  AdminAuditRecord,
  PlanRecord,
  PurchaseRecord,
  SimStockEntry,
  SmsMessageRecord,
  UserProfile,
} from '../types/models';
import {
  buildMonthlyProfitShareTextBn,
  buildProfitDateRange,
  canActorAccessTab,
  canActorPerformPermission,
  canStaffViewAuditCategory,
  computeBundleCostAndProfitSummary,
  createEmptyStaffPermissions,
  createOwnerActorSession,
  exportAuditsToMaskedCsv,
  exportProfitSummaryToCsv,
  filterAuditsForActor,
  getPresetPermissions,
  maskEmailForAudit,
  maskPhoneNumbersInText,
  OWNER_ONLY_ADMIN_TABS,
  OWNER_ONLY_AUDIT_CATEGORIES,
  validateMandatoryReason,
} from './prompt09Rules';

test('staff role presets grant strictly scoped permissions and NEVER unlock owner-only tabs', () => {
  const supportPerms = getPresetPermissions('support');
  const supportActor: AdminActorSession = {
    isOwner: false,
    isStaff: true,
    staffId: 'st_1',
    staffName: 'Karim',
    staffRole: 'support',
    permissions: supportPerms,
  };

  assert.equal(canActorAccessTab(supportActor, 'support'), true);
  assert.equal(canActorAccessTab(supportActor, 'customers'), true);
  assert.equal(canActorAccessTab(supportActor, 'payments'), false);
  assert.equal(canActorAccessTab(supportActor, 'profit'), false);
  assert.equal(canActorPerformPermission(supportActor, 'adjustCustomerBalance'), false);
  assert.equal(canActorPerformPermission(supportActor, 'manualMarkPaid'), false);

  // Even a hypothetical staff with all 19 switches ON can NEVER access owner-only sections
  const maxStaff: AdminActorSession = {
    isOwner: false,
    isStaff: true,
    staffId: 'st_max',
    staffName: 'Ops',
    staffRole: 'custom',
    permissions: {
      ...createEmptyStaffPermissions(),
      viewDashboard: true,
      viewCustomers: true,
      toggleCustomerStatus: true,
      adjustCustomerBalance: true,
      viewPayments: true,
      manualMarkPaid: true,
      managePlans: true,
      manageCoupons: true,
      manageReferrals: true,
      viewGatewayPhones: true,
      remotePhoneCommands: true,
      pairDisconnectPhone: true,
      viewReports: true,
      campaignApproval: true,
      manageBlockedWordsOptOut: true,
      replySupportTickets: true,
      viewProfitCost: true,
      exportData: true,
      viewAudits: true,
    },
  };

  for (const ownerTab of OWNER_ONLY_ADMIN_TABS) {
    assert.equal(canActorAccessTab(maxStaff, ownerTab), false, `Staff must not access ${ownerTab}`);
  }

  // Owner always accesses everything
  const owner = createOwnerActorSession();
  for (const ownerTab of OWNER_ONLY_ADMIN_TABS) {
    assert.equal(canActorAccessTab(owner, ownerTab), true);
  }
});

test('audit filtering excludes owner-only categories for staff and masks emails/phones/formulas in CSV', () => {
  const audits: AdminAuditRecord[] = [
    {
      id: 'a1',
      category: 'staff',
      action: 'staff_invited',
      detailBn: 'নতুন স্টাফ আমন্ত্রণ',
      reason: null,
      targetId: 'st_1',
      adminUid: 'owner_1',
      adminName: 'Owner',
      adminEmail: 'owner@sendxbd.com',
      actorRole: 'owner',
      createdAt: null,
    },
    {
      id: 'a2',
      category: 'money',
      action: 'balance_adjust',
      detailBn: 'ব্যালেন্স যোগ 01712345678 নম্বরে',
      reason: '=HYPERLINK("evil") ম্যানুয়াল সমন্বয়',
      targetId: 'cust_1',
      targetLabel: 'Rahim',
      beforeValue: '100 SMS',
      afterValue: '600 SMS',
      adminUid: 'st_1',
      adminName: 'Accounts Staff',
      adminEmail: 'accounts@sendxbd.com',
      actorRole: 'staff',
      createdAt: null,
    },
  ];

  for (const cat of OWNER_ONLY_AUDIT_CATEGORIES) {
    assert.equal(canStaffViewAuditCategory(cat), false);
  }

  const staffWithAudit: AdminActorSession = {
    isOwner: false,
    isStaff: true,
    staffId: 'st_1',
    staffName: 'Accounts',
    staffRole: 'custom',
    permissions: { ...createEmptyStaffPermissions(), viewAudits: true },
  };
  const visible = filterAuditsForActor(audits, staffWithAudit);
  assert.equal(visible.length, 1);
  assert.equal(visible[0].id, 'a2');

  assert.equal(maskEmailForAudit('owner@sendxbd.com'), 'ow***@sendxbd.com');
  assert.equal(maskPhoneNumbersInText('Call 01712345678 now'), 'Call 01712****78 now');

  const csv = exportAuditsToMaskedCsv(visible);
  assert.equal(csv.includes('accounts@sendxbd.com'), false, 'Raw email must never appear in CSV');
  assert.equal(csv.includes('01712345678'), false, 'Raw phone number must be masked in CSV');
  assert.equal(csv.includes('"\'=HYPERLINK'), true, 'CSV formula injection must be neutralized');
  assert.equal(csv.includes('100 SMS'), true);
  assert.equal(csv.includes('600 SMS'), true);
});

test('mandatory written reason enforces minimum length for sensitive actions', () => {
  assert.equal(validateMandatoryReason('').ok, false);
  assert.equal(validateMandatoryReason('ok').ok, false);
  const valid = validateMandatoryReason('ব্যাংক ট্রান্সফার যাচাই করা হয়েছে');
  assert.equal(valid.ok, true);
});

test('bundle cost and profit engine reconciles webhook revenue vs manual paid, average cost, margin, and empty priced state', () => {
  const fixedNow = Date.parse('2026-06-15T12:00:00+06:00');
  const range = buildProfitDateRange('this_month', undefined, undefined, fixedNow);
  assert.equal(range.startDateYmd, '2026-06-01');
  assert.equal(range.endDateYmd, '2026-06-15');

  const paidTs = Date.parse('2026-06-10T10:00:00+06:00') as unknown as PurchaseRecord['paidAt'];
  const purchases: PurchaseRecord[] = [
    {
      id: 'p1',
      reference: 'REF-1',
      userId: 'u1',
      userName: 'Shop A',
      userEmail: 'shopa@example.com',
      type: 'plan',
      planId: 'plan_1',
      planName: 'স্টার্টার',
      smsCount: 1000,
      amountBdt: 500,
      status: 'paid',
      source: 'panel',
      websiteId: null,
      websiteName: null,
      checkoutUrl: null,
      transactionId: 'PV_TX_1001',
      paidAmountBdt: 500,
      paidAt: paidTs,
      expiresAt: null,
      manualMarkReason: null,
      manualMarkedBy: null,
      manualMarkedByName: null,
      createdAt: paidTs,
      updatedAt: paidTs,
    },
    {
      id: 'p2',
      reference: 'REF-2',
      userId: 'u2',
      userName: 'Shop B',
      userEmail: 'shopb@example.com',
      type: 'topup',
      planId: null,
      planName: null,
      smsCount: 500,
      amountBdt: 300,
      status: 'paid',
      source: 'panel',
      websiteId: null,
      websiteName: null,
      checkoutUrl: null,
      transactionId: null,
      paidAmountBdt: 300,
      paidAt: paidTs,
      expiresAt: null,
      manualMarkReason: 'Cash verified',
      manualMarkedBy: 'owner_1',
      manualMarkedByName: 'Owner',
      createdAt: paidTs,
      updatedAt: paidTs,
    },
  ];

  const messages: SmsMessageRecord[] = [
    {
      id: 'm1',
      userId: 'u1',
      userName: 'Shop A',
      recipient: '01711111111',
      text: 'Hello',
      encoding: 'gsm',
      charCount: 5,
      parts: 600,
      status: 'delivered',
      sentAt: paidTs,
      createdAt: paidTs,
    },
    {
      id: 'm2',
      userId: 'u2',
      userName: 'Shop B',
      recipient: '01811111111',
      text: 'Hi',
      encoding: 'gsm',
      charCount: 2,
      parts: 400,
      status: 'sent',
      sentAt: paidTs,
      createdAt: paidTs,
    },
    {
      id: 'm3',
      userId: 'u1',
      userName: 'Shop A',
      recipient: '01911111111',
      text: 'Failed msg',
      encoding: 'gsm',
      charCount: 10,
      parts: 50,
      status: 'failed',
      createdAt: paidTs,
    },
  ];

  const plans: PlanRecord[] = [
    {
      id: 'plan_1',
      name: 'স্টার্টার',
      smsCount: 1000,
      priceBdt: 500,
      isPopular: false,
      sortOrder: 1,
      updatedAt: null,
    },
  ];

  const customers: UserProfile[] = [
    {
      uid: 'u1',
      name: 'Shop A',
      email: 'shopa@example.com',
      role: 'customer',
      isActive: true,
      planId: 'plan_1',
      planName: 'স্টার্টার',
      smsBalance: 400,
      totalCreditsGiven: 1000,
      totalSent: 600,
      totalPending: 0,
      createdAt: null,
      updatedAt: null,
    },
    {
      uid: 'u2',
      name: 'Shop B',
      email: 'shopb@example.com',
      role: 'customer',
      isActive: true,
      planId: null,
      planName: null,
      smsBalance: 100,
      totalCreditsGiven: 500,
      totalSent: 400,
      totalPending: 0,
      createdAt: null,
      updatedAt: null,
    },
  ];

  // Case A: NO priced SIM stock entries -> honest empty state, never invented profit
  const unpricedStock: SimStockEntry[] = [
    {
      id: 's_old',
      simNumber: '01700000001',
      operator: 'Grameenphone',
      totalSmsBought: 5000,
      sentSmsCount: 1000,
      expiryDate: '2026-07-01',
      createdBy: 'owner_1',
      createdAt: null,
    },
  ];
  const emptyProfit = computeBundleCostAndProfitSummary({
    range,
    isSingleUserMode: false,
    purchases,
    messages,
    simStock: unpricedStock,
    plans,
    customers,
  });
  assert.equal(emptyProfit.hasPricedBundleData, false);
  assert.equal(emptyProfit.averageCostPerPartBdt, null);
  assert.equal(emptyProfit.grossProfitEstimateBdt, null);
  assert.equal(emptyProfit.confirmedWebhookRevenueBdt, 500);
  assert.equal(emptyProfit.manualMarkedPaidBdt, 300);

  // Case B: Priced SIM stock (2000 SMS bought for ৳400 => ৳0.20/part, 500 already sent => 1500 rem = ৳300)
  const pricedStock: SimStockEntry[] = [
    ...unpricedStock,
    {
      id: 's_priced',
      simNumber: '01800000002',
      operator: 'Robi',
      totalSmsBought: 2000,
      sentSmsCount: 500,
      expiryDate: '2026-07-10',
      pricePaidBdt: 400,
      boughtDate: '2026-06-05',
      boughtFromNote: 'MyRobi App',
      createdBy: 'owner_1',
      createdAt: null,
    },
  ];

  const profit = computeBundleCostAndProfitSummary({
    range,
    isSingleUserMode: false,
    purchases,
    messages,
    simStock: pricedStock,
    plans,
    customers,
  });

  assert.equal(profit.hasPricedBundleData, true);
  assert.equal(profit.averageCostPerPartBdt, 0.2);
  assert.equal(profit.bundleBoughtInPeriodBdt, 400);
  assert.equal(profit.sentPartsInPeriod, 1000); // 600 + 400 (failed excluded)
  assert.equal(profit.estimatedSentCostBdt, 200); // 1000 * 0.20
  assert.equal(profit.confirmedWebhookRevenueBdt, 500); // PayVerify only
  assert.equal(profit.manualMarkedPaidBdt, 300); // Separate
  assert.equal(profit.grossProfitEstimateBdt, 300); // 500 - 200
  assert.equal(profit.grossMarginPct, 60); // 300 / 500 = 60%
  assert.equal(profit.remainingStockParts, 5500); // 4000 + 1500
  assert.equal(profit.remainingStockEstimatedValueBdt, 300); // 1500 priced rem * 0.20
  assert.equal(profit.planMargins.length, 2);
  assert.equal(profit.customerMargins.length, 2);
  assert.ok(profit.customerMargins.find((c) => c.userId === 'u2')?.freeOrBonusCreditsNote?.includes('ম্যানুয়াল পেইড'));

  const csv = exportProfitSummaryToCsv(profit);
  assert.equal(csv.includes('shopa@example.com'), false, 'Customer emails must be masked in profit CSV');
  assert.equal(csv.includes('500'), true);

  // Case C: Single-User Mode omits revenue, plan, and customer tables/wording
  const singleUser = computeBundleCostAndProfitSummary({
    range,
    isSingleUserMode: true,
    purchases,
    messages,
    simStock: pricedStock,
    plans,
    customers,
  });
  assert.equal(singleUser.planMargins.length, 0);
  assert.equal(singleUser.customerMargins.length, 0);
  const singleText = buildMonthlyProfitShareTextBn('SendX BD', singleUser);
  assert.equal(singleText.includes('খরচের হিসাব'), true);
  assert.equal(singleText.includes('আয়'), false);
});
