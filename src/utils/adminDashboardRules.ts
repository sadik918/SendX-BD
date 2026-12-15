// =============================================================================
// Pure Business Rules for Super Admin Dashboard Overview (Prompt 27)
// Reads the exact same purchases/users/plans/gateway data as AdminPlanPayments
// & AdminRechargePayments so every figure matches accounting tabs 100%.
// =============================================================================

import type { PlanRecord, PurchaseRecord, UserProfile } from '../types/models';
import {
  buildAdminPlanPaymentRows,
  buildAdminRechargePaymentRows,
  computePlanAccountingSummary,
  computeRechargeAccountingSummary,
  deduplicatePurchasesForAccounting,
  matchesAccountingDateFilter,
  type AccountingDateFilter,
  type AdminPlanPaymentRow,
  type AdminRechargePaymentRow,
  type PlanChangeKind,
} from './adminAccountingRules';
import { extractRecordTimestampMs } from './checkoutRecoveryRules';
import { canonicalizeBdPhone } from './paymentApiRules';

export const ABANDONED_PENDING_GRACE_MS = 30 * 60 * 1000; // 30 minutes fallback when expiresAt missing

export interface SplitIncomeBucket {
  planBdt: number;
  rechargeBdt: number;
  totalBdt: number;
  planCount: number;
  rechargeCount: number;
}

export interface DashboardIncomeOverview {
  today: SplitIncomeBucket;
  month: SplitIncomeBucket;
  total: SplitIncomeBucket;
  selectedRange: SplitIncomeBucket;
  unclaimedRangeCount: number;
  unclaimedRangeBdt: number;
  unclaimedTotalCount: number;
  unclaimedTotalBdt: number;
}

export interface DashboardPlanSaleItem {
  planKey: string;
  planId: string | null;
  planName: string;
  buyersCount: number;
  salesCount: number;
  incomeBdt: number;
  newCount: number;
  renewCount: number;
  upgradeCount: number;
  downgradeCount: number;
  barPct: number;
  isTopSeller: boolean;
}

export interface DashboardPlanOverview {
  items: DashboardPlanSaleItem[];
  totalBuyersCount: number;
  totalSalesCount: number;
  totalIncomeBdt: number;
  countsByChangeType: Record<PlanChangeKind, number>;
  topPlanName: string | null;
}

export interface DashboardBestPackage {
  packageName: string;
  salesCount: number;
  incomeBdt: number;
  smsSold: number;
}

export interface DashboardRechargeOverview {
  topupCount: number;
  topupIncomeBdt: number;
  topupSmsSold: number;
  packageCount: number;
  packageIncomeBdt: number;
  packageSmsSold: number;
  totalCount: number;
  totalIncomeBdt: number;
  totalSmsSold: number;
  bestSellingPackage: DashboardBestPackage | null;
}

export interface DashboardTopBuyerItem {
  merchantKey: string;
  userId: string | null;
  name: string;
  phone: string;
  email: string;
  currentPlanName: string | null;
  totalPaidBdt: number;
  purchaseCount: number;
  lastPurchaseMs: number;
}

export interface DashboardRecentPurchaseItem {
  id: string;
  category: 'plan' | 'recharge';
  categoryLabelBn: string;
  buyerName: string;
  buyerContact: string;
  userId: string | null;
  itemTitle: string;
  itemMeta: string;
  amountBdt: number;
  statusBucket: 'paid' | 'unclaimed' | 'pending' | 'failed';
  statusLabelBn: string;
  dateMs: number;
}

export type AbandonedCheckoutStatus = 'expired' | 'pending_expired' | 'failed' | 'amount_mismatch';

export interface DashboardAbandonedCheckoutItem {
  id: string;
  reference: string;
  category: 'plan' | 'recharge';
  buyerName: string;
  buyerPhone: string;
  buyerEmail: string;
  whatsappUrl: string | null;
  telUrl: string | null;
  itemName: string;
  smsCount: number;
  amountBdt: number;
  startedAtMs: number;
  status: AbandonedCheckoutStatus;
  statusLabelBn: string;
}

export interface AdminDashboardOverviewResult {
  dateFilter: AccountingDateFilter;
  income: DashboardIncomeOverview;
  planOverview: DashboardPlanOverview;
  rechargeOverview: DashboardRechargeOverview;
  topBuyers: DashboardTopBuyerItem[];
  recentPurchases: DashboardRecentPurchaseItem[];
  abandonedCheckouts: DashboardAbandonedCheckoutItem[];
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function getEffectiveAmount(p: Pick<PurchaseRecord, 'paidAmountBdt' | 'amountBdt'>): number {
  if (typeof p.paidAmountBdt === 'number' && Number.isFinite(p.paidAmountBdt) && p.paidAmountBdt > 0) {
    return p.paidAmountBdt;
  }
  return typeof p.amountBdt === 'number' && Number.isFinite(p.amountBdt) ? p.amountBdt : 0;
}

function buildUserLookups(users: readonly UserProfile[]): {
  byUid: Map<string, UserProfile>;
  byEmail: Map<string, UserProfile>;
  byPhone: Map<string, UserProfile>;
} {
  const byUid = new Map<string, UserProfile>();
  const byEmail = new Map<string, UserProfile>();
  const byPhone = new Map<string, UserProfile>();
  for (const u of users) {
    if (u.uid) byUid.set(u.uid, u);
    const em = (u.email || '').trim().toLowerCase();
    if (em && !byEmail.has(em)) byEmail.set(em, u);
    const ph = canonicalizeBdPhone(u.phone || '');
    if (ph.valid && ph.normalized && !byPhone.has(ph.normalized)) {
      byPhone.set(ph.normalized, u);
    }
  }
  return { byUid, byEmail, byPhone };
}

function resolveLinkedUser(
  p: Pick<PurchaseRecord, 'userId' | 'claimedByUid' | 'userEmail' | 'buyerEmail' | 'buyerPhone'>,
  lookups: ReturnType<typeof buildUserLookups>
): UserProfile | null {
  if (p.userId && lookups.byUid.has(p.userId)) return lookups.byUid.get(p.userId) ?? null;
  if (p.claimedByUid && lookups.byUid.has(p.claimedByUid)) {
    return lookups.byUid.get(p.claimedByUid) ?? null;
  }
  const email = ((p.userEmail || p.buyerEmail || '').trim().toLowerCase());
  if (email && lookups.byEmail.has(email)) return lookups.byEmail.get(email) ?? null;
  const phone = canonicalizeBdPhone(p.buyerPhone || '');
  if (phone.valid && phone.normalized && lookups.byPhone.has(phone.normalized)) {
    return lookups.byPhone.get(phone.normalized) ?? null;
  }
  return null;
}

export function buildAbandonedWhatsAppUrl(
  rawPhone: string,
  itemName: string,
  amountBdt: number
): { whatsappUrl: string | null; telUrl: string | null } {
  const canon = canonicalizeBdPhone(rawPhone);
  if (!canon.valid || !canon.normalized) {
    return { whatsappUrl: null, telUrl: null };
  }
  // canonicalizeBdPhone returns 11-digit BD local number (01XXXXXXXXX)
  const intl = canon.normalized.startsWith('01')
    ? `88${canon.normalized}`
    : canon.normalized.replace(/^\+/, '');
  const msg = `আসসালামু আলাইকুম, SendX BD থেকে বলছি। আপনার ${itemName} (৳${amountBdt}) অর্ডারটি অসম্পূর্ণ রয়ে গেছে। কোনো সাহায্য লাগলে জানাবেন।`;
  return {
    whatsappUrl: `https://wa.me/${intl}?text=${encodeURIComponent(msg)}`,
    telUrl: `tel:${canon.normalized}`,
  };
}

export function buildAbandonedCheckoutCopyTextBn(item: DashboardAbandonedCheckoutItem): string {
  const lines = [
    'SendX BD — অসম্পূর্ণ অর্ডার',
    `ক্রেতা: ${item.buyerName}`,
  ];
  if (item.buyerPhone) lines.push(`মোবাইল: ${item.buyerPhone}`);
  if (item.buyerEmail) lines.push(`ইমেইল: ${item.buyerEmail}`);
  lines.push(`প্ল্যান/প্যাকেজ: ${item.itemName}${item.smsCount > 0 ? ` (${item.smsCount} SMS)` : ''}`);
  lines.push(`পরিমাণ: ৳${item.amountBdt}`);
  lines.push(`অবস্থা: ${item.statusLabelBn}`);
  if (item.reference) lines.push(`রেফারেন্স: ${item.reference}`);
  return lines.join('\n');
}

/**
 * Classifies whether a purchase record is an abandoned checkout (started, not paid):
 * - expired
 * - amount_mismatch
 * - failed / cancelled (legacy or external status string)
 * - payment_pending past expiresAt (or older than 30 min if expiresAt absent)
 * Never includes paid, paid_unclaimed, refunded, or active fresh pending sessions.
 */
export function classifyAbandonedCheckout(
  p: PurchaseRecord,
  nowMs: number = Date.now()
): { abandoned: boolean; status: AbandonedCheckoutStatus; labelBn: string; startedAtMs: number } {
  const startedAtMs =
    extractRecordTimestampMs(p.createdAt) ??
    extractRecordTimestampMs(p.updatedAt) ??
    0;

  const statusStr = String(p.status || '').trim().toLowerCase();
  if (statusStr === 'paid' || statusStr === 'paid_unclaimed' || statusStr === 'refunded') {
    return { abandoned: false, status: 'expired', labelBn: '', startedAtMs };
  }
  if (statusStr === 'expired') {
    return { abandoned: true, status: 'expired', labelBn: 'মেয়াদ শেষ', startedAtMs };
  }
  if (statusStr === 'amount_mismatch') {
    return { abandoned: true, status: 'amount_mismatch', labelBn: 'টাকা অমিল', startedAtMs };
  }
  if (statusStr === 'failed' || statusStr === 'cancelled') {
    return { abandoned: true, status: 'failed', labelBn: 'পেমেন্ট ব্যর্থ', startedAtMs };
  }
  if (statusStr === 'payment_pending') {
    const expiresAtMs = extractRecordTimestampMs(p.expiresAt);
    if (expiresAtMs !== null) {
      if (nowMs >= expiresAtMs) {
        return {
          abandoned: true,
          status: 'pending_expired',
          labelBn: 'পেমেন্ট অসম্পূর্ণ',
          startedAtMs,
        };
      }
      return { abandoned: false, status: 'pending_expired', labelBn: '', startedAtMs };
    }
    if (startedAtMs > 0 && nowMs - startedAtMs >= ABANDONED_PENDING_GRACE_MS) {
      return {
        abandoned: true,
        status: 'pending_expired',
        labelBn: 'পেমেন্ট অসম্পূর্ণ',
        startedAtMs,
      };
    }
  }
  return { abandoned: false, status: 'expired', labelBn: '', startedAtMs };
}

/**
 * Computes the complete Super Admin Dashboard Overview from real Firestore records.
 * Reuses buildAdminPlanPaymentRows / computePlanAccountingSummary and
 * buildAdminRechargePaymentRows / computeRechargeAccountingSummary directly
 * so numbers match the Plan Payments & Recharge Payments tabs identically.
 */
export function buildAdminDashboardOverview(params: {
  purchases: readonly PurchaseRecord[];
  plans: readonly PlanRecord[];
  users: readonly UserProfile[];
  dateFilter: AccountingDateFilter;
  nowMs?: number;
}): AdminDashboardOverviewResult {
  const { purchases, plans, users, dateFilter } = params;
  const nowMs = params.nowMs ?? Date.now();

  const allPlanRows = buildAdminPlanPaymentRows(purchases, plans, users);
  const allRechargeRows = buildAdminRechargePaymentRows(purchases, users);

  const planSummary = computePlanAccountingSummary(allPlanRows, nowMs);
  const rechargeSummary = computeRechargeAccountingSummary(allRechargeRows, nowMs);

  const rangePlanRows = allPlanRows.filter((r) =>
    matchesAccountingDateFilter(r.dateMs, dateFilter, nowMs)
  );
  const rangeRechargeRows = allRechargeRows.filter((r) =>
    matchesAccountingDateFilter(r.dateMs, dateFilter, nowMs)
  );

  // 1. Income buckets (strictly paid; unclaimed tracked separately & never double-counted)
  let todayPlanCount = 0;
  let monthPlanCount = 0;
  for (const r of allPlanRows) {
    if (r.statusBucket !== 'paid') continue;
    if (matchesAccountingDateFilter(r.dateMs, 'today', nowMs)) todayPlanCount += 1;
    if (matchesAccountingDateFilter(r.dateMs, 'month', nowMs)) monthPlanCount += 1;
  }

  let todayRechargeCount = 0;
  let monthRechargeCount = 0;
  for (const r of allRechargeRows) {
    if (r.statusBucket !== 'paid') continue;
    if (matchesAccountingDateFilter(r.dateMs, 'today', nowMs)) todayRechargeCount += 1;
    if (matchesAccountingDateFilter(r.dateMs, 'month', nowMs)) monthRechargeCount += 1;
  }

  let selectedPlanBdt = 0;
  let selectedPlanCount = 0;
  let unclaimedRangeCount = 0;
  let unclaimedRangeBdt = 0;
  for (const r of rangePlanRows) {
    if (r.statusBucket === 'paid') {
      selectedPlanBdt += r.amountBdt;
      selectedPlanCount += 1;
    } else if (r.statusBucket === 'unclaimed') {
      unclaimedRangeCount += 1;
      unclaimedRangeBdt += r.amountBdt;
    }
  }

  let selectedRechargeBdt = 0;
  let selectedRechargeCount = 0;
  for (const r of rangeRechargeRows) {
    if (r.statusBucket === 'paid') {
      selectedRechargeBdt += r.amountBdt;
      selectedRechargeCount += 1;
    }
  }

  const income: DashboardIncomeOverview = {
    today: {
      planBdt: planSummary.todayRevenueBdt,
      rechargeBdt: rechargeSummary.todayRevenueBdt,
      totalBdt: round2(planSummary.todayRevenueBdt + rechargeSummary.todayRevenueBdt),
      planCount: todayPlanCount,
      rechargeCount: todayRechargeCount,
    },
    month: {
      planBdt: planSummary.monthRevenueBdt,
      rechargeBdt: rechargeSummary.monthRevenueBdt,
      totalBdt: round2(planSummary.monthRevenueBdt + rechargeSummary.monthRevenueBdt),
      planCount: monthPlanCount,
      rechargeCount: monthRechargeCount,
    },
    total: {
      planBdt: planSummary.totalRevenueBdt,
      rechargeBdt: rechargeSummary.totalRevenueBdt,
      totalBdt: round2(planSummary.totalRevenueBdt + rechargeSummary.totalRevenueBdt),
      planCount: planSummary.successfulCount,
      rechargeCount: rechargeSummary.successfulCount,
    },
    selectedRange: {
      planBdt: round2(selectedPlanBdt),
      rechargeBdt: round2(selectedRechargeBdt),
      totalBdt: round2(selectedPlanBdt + selectedRechargeBdt),
      planCount: selectedPlanCount,
      rechargeCount: selectedRechargeCount,
    },
    unclaimedRangeCount,
    unclaimedRangeBdt: round2(unclaimedRangeBdt),
    unclaimedTotalCount: planSummary.unclaimedCount,
    unclaimedTotalBdt: planSummary.unclaimedAmountBdt,
  };

  // 2. Plan overview (follows selected dateFilter; paid only)
  const planBuckets = new Map<
    string,
    {
      planKey: string;
      planId: string | null;
      planName: string;
      sortOrder: number;
      buyers: Set<string>;
      salesCount: number;
      incomeBdt: number;
      newCount: number;
      renewCount: number;
      upgradeCount: number;
      downgradeCount: number;
    }
  >();

  const planNameToKey = new Map<string, string>();
  const sortedPlans = [...plans].sort((a, b) => (a.sortOrder || 0) - (b.sortOrder || 0));
  for (const pl of sortedPlans) {
    const key = `id:${pl.id}`;
    planBuckets.set(key, {
      planKey: key,
      planId: pl.id,
      planName: pl.name,
      sortOrder: pl.sortOrder || 99,
      buyers: new Set<string>(),
      salesCount: 0,
      incomeBdt: 0,
      newCount: 0,
      renewCount: 0,
      upgradeCount: 0,
      downgradeCount: 0,
    });
    const normName = (pl.name || '').trim().toLowerCase();
    if (normName && !planNameToKey.has(normName)) {
      planNameToKey.set(normName, key);
    }
  }

  const allPlanBuyers = new Set<string>();
  const countsByChangeType: Record<PlanChangeKind, number> = {
    new: 0,
    renew: 0,
    upgrade: 0,
    downgrade: 0,
  };

  const lookups = buildUserLookups(users);

  const resolveBuyerKeyForRow = (
    p: PurchaseRecord,
    email: string,
    phone: string
  ): string => {
    const linked = resolveLinkedUser(p, lookups);
    if (linked?.uid) return `uid:${linked.uid}`;
    if (p.userId && p.userId.trim()) return `uid:${p.userId.trim()}`;
    if (p.claimedByUid && p.claimedByUid.trim()) return `uid:${p.claimedByUid.trim()}`;
    if (email) return `email:${email.toLowerCase()}`;
    if (phone) return `phone:${phone.replace(/\D/g, '')}`;
    return `purchase:${p.id}`;
  };

  for (const row of rangePlanRows) {
    if (row.statusBucket !== 'paid') continue;
    countsByChangeType[row.changeType] += 1;
    const buyerKey = resolveBuyerKeyForRow(row.purchase, row.merchantEmail, row.merchantPhone);
    allPlanBuyers.add(buyerKey);

    const byIdKey = row.purchase.planId ? `id:${row.purchase.planId}` : '';
    const normName = row.planName.trim().toLowerCase();
    let bucketKey =
      (byIdKey && planBuckets.has(byIdKey) ? byIdKey : '') ||
      (normName && planNameToKey.get(normName)) ||
      `name:${normName || 'unknown'}`;

    let bucket = planBuckets.get(bucketKey);
    if (!bucket) {
      bucket = {
        planKey: bucketKey,
        planId: row.purchase.planId ?? null,
        planName: row.planName,
        sortOrder: 999,
        buyers: new Set<string>(),
        salesCount: 0,
        incomeBdt: 0,
        newCount: 0,
        renewCount: 0,
        upgradeCount: 0,
        downgradeCount: 0,
      };
      planBuckets.set(bucketKey, bucket);
    }
    bucket.buyers.add(buyerKey);
    bucket.salesCount += 1;
    bucket.incomeBdt += row.amountBdt;
    if (row.changeType === 'renew') bucket.renewCount += 1;
    else if (row.changeType === 'upgrade') bucket.upgradeCount += 1;
    else if (row.changeType === 'downgrade') bucket.downgradeCount += 1;
    else bucket.newCount += 1;
  }

  const bucketList = Array.from(planBuckets.values()).sort(
    (a, b) => a.sortOrder - b.sortOrder || b.salesCount - a.salesCount || b.incomeBdt - a.incomeBdt
  );
  const maxPlanSales = bucketList.reduce((m, b) => Math.max(m, b.salesCount), 0);
  const topSellerBucket =
    maxPlanSales > 0
      ? [...bucketList].sort((a, b) => b.salesCount - a.salesCount || b.incomeBdt - a.incomeBdt)[0]
      : null;

  const planItems: DashboardPlanSaleItem[] = bucketList.map((b) => ({
    planKey: b.planKey,
    planId: b.planId,
    planName: b.planName,
    buyersCount: b.buyers.size,
    salesCount: b.salesCount,
    incomeBdt: round2(b.incomeBdt),
    newCount: b.newCount,
    renewCount: b.renewCount,
    upgradeCount: b.upgradeCount,
    downgradeCount: b.downgradeCount,
    barPct: maxPlanSales > 0 ? Math.round((b.salesCount / maxPlanSales) * 100) : 0,
    isTopSeller: Boolean(topSellerBucket && b.planKey === topSellerBucket.planKey),
  }));

  const planOverview: DashboardPlanOverview = {
    items: planItems,
    totalBuyersCount: allPlanBuyers.size,
    totalSalesCount: selectedPlanCount,
    totalIncomeBdt: round2(selectedPlanBdt),
    countsByChangeType,
    topPlanName: topSellerBucket ? topSellerBucket.planName : null,
  };

  // 3. Recharge overview (follows selected dateFilter; paid only)
  let topupCount = 0;
  let topupIncomeBdt = 0;
  let topupSmsSold = 0;
  let packageCount = 0;
  let packageIncomeBdt = 0;
  let packageSmsSold = 0;

  const packageStats = new Map<
    string,
    { packageName: string; salesCount: number; incomeBdt: number; smsSold: number }
  >();

  for (const row of rangeRechargeRows) {
    if (row.statusBucket !== 'paid') continue;
    if (row.rechargeType === 'package') {
      packageCount += 1;
      packageIncomeBdt += row.amountBdt;
      packageSmsSold += row.smsCount;
      const pkgKey = (row.purchase.packageId || row.kindLabelBn).trim().toLowerCase();
      const existing = packageStats.get(pkgKey);
      if (existing) {
        existing.salesCount += 1;
        existing.incomeBdt += row.amountBdt;
        existing.smsSold += row.smsCount;
      } else {
        packageStats.set(pkgKey, {
          packageName: row.kindLabelBn,
          salesCount: 1,
          incomeBdt: row.amountBdt,
          smsSold: row.smsCount,
        });
      }
    } else {
      topupCount += 1;
      topupIncomeBdt += row.amountBdt;
      topupSmsSold += row.smsCount;
    }
  }

  const bestPkgRaw =
    Array.from(packageStats.values()).sort(
      (a, b) => b.salesCount - a.salesCount || b.incomeBdt - a.incomeBdt
    )[0] ?? null;

  const rechargeOverview: DashboardRechargeOverview = {
    topupCount,
    topupIncomeBdt: round2(topupIncomeBdt),
    topupSmsSold,
    packageCount,
    packageIncomeBdt: round2(packageIncomeBdt),
    packageSmsSold,
    totalCount: topupCount + packageCount,
    totalIncomeBdt: round2(topupIncomeBdt + packageIncomeBdt),
    totalSmsSold: topupSmsSold + packageSmsSold,
    bestSellingPackage: bestPkgRaw
      ? {
          packageName: bestPkgRaw.packageName,
          salesCount: bestPkgRaw.salesCount,
          incomeBdt: round2(bestPkgRaw.incomeBdt),
          smsSold: bestPkgRaw.smsSold,
        }
      : null,
  };

  // 4. Top 5 buyers (paid plan + recharge in selected dateFilter)
  const buyerAgg = new Map<
    string,
    {
      merchantKey: string;
      userId: string | null;
      name: string;
      phone: string;
      email: string;
      currentPlanName: string | null;
      latestPlanMs: number;
      totalPaidBdt: number;
      purchaseCount: number;
      lastPurchaseMs: number;
    }
  >();

  const accumulateBuyer = (
    p: PurchaseRecord,
    merchantName: string,
    merchantEmail: string,
    merchantPhone: string,
    amountBdt: number,
    dateMs: number,
    purchasedPlanName?: string | null
  ) => {
    const linked = resolveLinkedUser(p, lookups);
    const key = resolveBuyerKeyForRow(p, merchantEmail, merchantPhone);
    const existing = buyerAgg.get(key);
    const resolvedUid = linked?.uid ?? (p.userId?.trim() || p.claimedByUid?.trim() || null);
    const resolvedName = (linked?.name || merchantName || 'অতিথি ক্রেতা').trim();
    const resolvedPhone = (linked?.phone || merchantPhone || '').trim();
    const resolvedEmail = (linked?.email || merchantEmail || '').trim();
    const profilePlan = (linked?.planName || '').trim() || null;

    if (!existing) {
      buyerAgg.set(key, {
        merchantKey: key,
        userId: resolvedUid,
        name: resolvedName,
        phone: resolvedPhone,
        email: resolvedEmail,
        currentPlanName: profilePlan || purchasedPlanName || null,
        latestPlanMs: purchasedPlanName ? dateMs : 0,
        totalPaidBdt: amountBdt,
        purchaseCount: 1,
        lastPurchaseMs: dateMs,
      });
      return;
    }

    if (!existing.userId && resolvedUid) existing.userId = resolvedUid;
    if ((!existing.name || existing.name === 'অতিথি ক্রেতা') && resolvedName) {
      existing.name = resolvedName;
    }
    if (!existing.phone && resolvedPhone) existing.phone = resolvedPhone;
    if (!existing.email && resolvedEmail) existing.email = resolvedEmail;
    if (profilePlan) {
      existing.currentPlanName = profilePlan;
    } else if (purchasedPlanName && dateMs >= existing.latestPlanMs) {
      existing.currentPlanName = purchasedPlanName;
      existing.latestPlanMs = dateMs;
    }
    existing.totalPaidBdt += amountBdt;
    existing.purchaseCount += 1;
    if (dateMs > existing.lastPurchaseMs) existing.lastPurchaseMs = dateMs;
  };

  for (const row of rangePlanRows) {
    if (row.statusBucket !== 'paid') continue;
    accumulateBuyer(
      row.purchase,
      row.merchantName,
      row.merchantEmail,
      row.merchantPhone,
      row.amountBdt,
      row.dateMs,
      row.planName
    );
  }
  for (const row of rangeRechargeRows) {
    if (row.statusBucket !== 'paid') continue;
    accumulateBuyer(
      row.purchase,
      row.merchantName,
      row.merchantEmail,
      row.merchantPhone,
      row.amountBdt,
      row.dateMs,
      null
    );
  }

  const topBuyers: DashboardTopBuyerItem[] = Array.from(buyerAgg.values())
    .sort((a, b) => b.totalPaidBdt - a.totalPaidBdt || b.lastPurchaseMs - a.lastPurchaseMs)
    .slice(0, 5)
    .map((b) => ({
      merchantKey: b.merchantKey,
      userId: b.userId,
      name: b.name,
      phone: b.phone,
      email: b.email,
      currentPlanName: b.currentPlanName,
      totalPaidBdt: round2(b.totalPaidBdt),
      purchaseCount: b.purchaseCount,
      lastPurchaseMs: b.lastPurchaseMs,
    }));

  // 5. Recent purchases feed (latest 10 across plan + recharge in selected dateFilter)
  const mapPlanRecent = (row: AdminPlanPaymentRow): DashboardRecentPurchaseItem => {
    const linked = resolveLinkedUser(row.purchase, lookups);
    return {
      id: row.id,
      category: 'plan',
      categoryLabelBn: 'প্ল্যান',
      buyerName: row.merchantName,
      buyerContact: row.merchantPhone || row.merchantEmail || '—',
      userId: linked?.uid ?? (row.purchase.userId?.trim() || row.purchase.claimedByUid?.trim() || null),
      itemTitle: row.planName,
      itemMeta: row.changeLabelBn,
      amountBdt: row.amountBdt,
      statusBucket: row.statusBucket,
      statusLabelBn: row.statusLabelBn,
      dateMs: row.dateMs,
    };
  };

  const mapRechargeRecent = (row: AdminRechargePaymentRow): DashboardRecentPurchaseItem => {
    const linked = resolveLinkedUser(row.purchase, lookups);
    return {
      id: row.id,
      category: 'recharge',
      categoryLabelBn: 'রিচার্জ',
      buyerName: row.merchantName,
      buyerContact: row.merchantPhone || row.merchantEmail || '—',
      userId: linked?.uid ?? (row.purchase.userId?.trim() || null),
      itemTitle: row.kindLabelBn,
      itemMeta: row.smsCount > 0 ? `+${row.smsCount} SMS` : 'রিচার্জ',
      amountBdt: row.amountBdt,
      statusBucket: row.statusBucket,
      statusLabelBn: row.statusLabelBn,
      dateMs: row.dateMs,
    };
  };

  const recentPurchases: DashboardRecentPurchaseItem[] = [
    ...rangePlanRows.map(mapPlanRecent),
    ...rangeRechargeRows.map(mapRechargeRecent),
  ]
    .sort((a, b) => b.dateMs - a.dateMs || b.id.localeCompare(a.id))
    .slice(0, 10);

  // 6. Abandoned checkouts ("অসম্পূর্ণ অর্ডার") in selected dateFilter
  const dedupedAll = deduplicatePurchasesForAccounting(purchases);
  const planNameById = new Map<string, string>();
  for (const pl of plans) {
    planNameById.set(pl.id, pl.name);
  }

  const abandonedCheckouts: DashboardAbandonedCheckoutItem[] = [];
  for (const p of dedupedAll) {
    const check = classifyAbandonedCheckout(p, nowMs);
    if (!check.abandoned) continue;
    if (!matchesAccountingDateFilter(check.startedAtMs, dateFilter, nowMs)) continue;

    const linked = resolveLinkedUser(p, lookups);
    const buyerName =
      (p.buyerName || '').trim() ||
      (p.userName || '').trim() ||
      (linked?.name || '').trim() ||
      'অতিথি ক্রেতা';
    const buyerPhone = (p.buyerPhone || '').trim() || (linked?.phone || '').trim();
    const buyerEmail =
      (p.buyerEmail || '').trim() ||
      (p.userEmail || '').trim() ||
      (linked?.email || '').trim();

    const category: 'plan' | 'recharge' = p.type === 'plan' ? 'plan' : 'recharge';
    const itemName =
      category === 'plan'
        ? (p.planName || '').trim() ||
          (p.planId ? planNameById.get(p.planId) : '') ||
          'প্ল্যান'
        : p.type === 'package'
          ? (p.packageName || '').trim() || (p.planName || '').trim() || 'রিচার্জ প্যাকেজ'
          : 'SMS টপ-আপ';

    const amountBdt = round2(getEffectiveAmount(p));
    const smsCount = Math.max(0, Math.floor(Number(p.smsCount || 0)));
    const { whatsappUrl, telUrl } = buildAbandonedWhatsAppUrl(buyerPhone, itemName, amountBdt);

    abandonedCheckouts.push({
      id: p.id,
      reference: (p.reference || '').trim(),
      category,
      buyerName,
      buyerPhone,
      buyerEmail,
      whatsappUrl,
      telUrl,
      itemName,
      smsCount,
      amountBdt,
      startedAtMs: check.startedAtMs,
      status: check.status,
      statusLabelBn: check.labelBn,
    });
  }

  abandonedCheckouts.sort((a, b) => b.startedAtMs - a.startedAtMs || b.id.localeCompare(a.id));

  return {
    dateFilter,
    income,
    planOverview,
    rechargeOverview,
    topBuyers,
    recentPurchases,
    abandonedCheckouts,
  };
}
