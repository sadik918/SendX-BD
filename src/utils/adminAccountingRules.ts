// =============================================================================
// Pure Business Rules for Super Admin Recharge Packages & Separate Payment Accounting
// =============================================================================

import type { PlanRecord, PurchaseRecord, RechargePackageRecord, UserProfile } from '../types/models';
import { extractRecordTimestampMs } from './checkoutRecoveryRules';

export type AccountingDateFilter = 'today' | '7d' | 'month' | 'all';
export type PlanAccountingStatus = 'paid' | 'pending' | 'failed' | 'unclaimed';
export type PlanAccountingStatusFilter = 'all' | PlanAccountingStatus;
export type RechargeAccountingStatus = 'paid' | 'pending' | 'failed';
export type RechargeAccountingStatusFilter = 'all' | RechargeAccountingStatus;
export type PlanChangeKind = 'new' | 'renew' | 'upgrade' | 'downgrade';

const DHAKA_OFFSET_MS = 6 * 60 * 60 * 1000;

export function getDhakaDateParts(ms: number): { year: number; month: number; day: number; key: string } {
  const shifted = new Date(ms + DHAKA_OFFSET_MS);
  const year = shifted.getUTCFullYear();
  const month = shifted.getUTCMonth() + 1;
  const day = shifted.getUTCDate();
  const key = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  return { year, month, day, key };
}

export function matchesAccountingDateFilter(
  timestampMs: number,
  filter: AccountingDateFilter,
  nowMs: number = Date.now()
): boolean {
  if (filter === 'all') return true;
  if (!Number.isFinite(timestampMs) || timestampMs <= 0) return false;

  const nowParts = getDhakaDateParts(nowMs);
  const targetParts = getDhakaDateParts(timestampMs);

  if (filter === 'today') {
    return targetParts.key === nowParts.key;
  }
  if (filter === 'month') {
    return targetParts.year === nowParts.year && targetParts.month === nowParts.month;
  }
  // 7d: last 7 calendar days including today in Dhaka time
  const todayStartDhakaUtc = Date.UTC(nowParts.year, nowParts.month - 1, nowParts.day) - DHAKA_OFFSET_MS;
  const sevenDaysStartMs = todayStartDhakaUtc - 6 * 24 * 60 * 60 * 1000;
  return timestampMs >= sevenDaysStartMs && timestampMs <= nowMs + 60_000;
}

// =============================================================================
// 1. Recharge Packages Validation & Sorting
// =============================================================================

export interface RechargePackageFormInput {
  name: string;
  smsCount: string | number;
  priceBdt: string | number;
  offerLabel?: string | null;
  sortOrder?: string | number;
  isActive: boolean;
}

export interface ValidatedRechargePackagePayload {
  name: string;
  smsCount: number;
  priceBdt: number;
  offerLabel: string | null;
  sortOrder: number;
  isActive: boolean;
}

export function validateRechargePackageInput(
  input: RechargePackageFormInput,
  fallbackSortOrder: number = 1
): { ok: true; data: ValidatedRechargePackagePayload } | { ok: false; errorBn: string } {
  const name = (input.name ?? '').trim();
  if (!name) {
    return { ok: false, errorBn: 'প্যাকেজের নাম লিখুন।' };
  }
  if (name.length > 80) {
    return { ok: false, errorBn: 'প্যাকেজের নাম সর্বোচ্চ ৮০ অক্ষরের হতে পারবে।' };
  }

  const rawSms = typeof input.smsCount === 'number' ? input.smsCount : Number(String(input.smsCount).trim());
  if (!Number.isFinite(rawSms) || !Number.isInteger(rawSms) || rawSms <= 0) {
    return { ok: false, errorBn: 'SMS সংখ্যা ০-এর বেশি পূর্ণ সংখ্যা হতে হবে।' };
  }
  if (rawSms > 10_000_000) {
    return { ok: false, errorBn: 'SMS সংখ্যা ১,০০,০০,০০০-এর বেশি হতে পারবে না।' };
  }

  const rawPrice =
    typeof input.priceBdt === 'number' ? input.priceBdt : Number(String(input.priceBdt).trim());
  if (!Number.isFinite(rawPrice) || rawPrice <= 0) {
    return { ok: false, errorBn: 'দাম (৳) ০-এর বেশি হতে হবে।' };
  }
  const priceBdt = Math.round(rawPrice * 100) / 100;
  if (priceBdt > 10_000_000) {
    return { ok: false, errorBn: 'দাম (৳) ১,০০,০০,০০০-এর বেশি হতে পারবে না।' };
  }

  const cleanLabel = (input.offerLabel ?? '').trim().slice(0, 40);
  const rawSort =
    input.sortOrder === undefined || String(input.sortOrder).trim() === ''
      ? fallbackSortOrder
      : Number(String(input.sortOrder).trim());
  const sortOrder =
    Number.isFinite(rawSort) && Number.isInteger(rawSort) && rawSort >= 1
      ? Math.min(1000, rawSort)
      : Math.max(1, Math.min(1000, Math.floor(fallbackSortOrder || 1)));

  return {
    ok: true,
    data: {
      name,
      smsCount: rawSms,
      priceBdt,
      offerLabel: cleanLabel || null,
      sortOrder,
      isActive: Boolean(input.isActive),
    },
  };
}

export function sortRechargePackagesForAdmin(
  packages: readonly RechargePackageRecord[],
  tenantId: string | null = null
): RechargePackageRecord[] {
  return packages
    .filter((pkg) => {
      const pkgTid = typeof pkg.tenantId === 'string' && pkg.tenantId.trim() ? pkg.tenantId.trim() : null;
      return tenantId ? pkgTid === tenantId : !pkgTid;
    })
    .slice()
    .sort((a, b) => {
      const orderDiff = (a.sortOrder || 0) - (b.sortOrder || 0);
      if (orderDiff !== 0) return orderDiff;
      const priceDiff = (a.priceBdt || 0) - (b.priceBdt || 0);
      if (priceDiff !== 0) return priceDiff;
      return (a.name || '').localeCompare(b.name || '');
    });
}

// =============================================================================
// 2. Shared Purchase Helpers (Deduplication & Merchant Resolution)
// =============================================================================

function getPurchaseTimestampMs(p: Pick<PurchaseRecord, 'paidAt' | 'createdAt'>): number {
  return (
    extractRecordTimestampMs(p.paidAt) ??
    extractRecordTimestampMs(p.createdAt) ??
    0
  );
}

function getPurchaseEffectiveAmount(
  p: Pick<PurchaseRecord, 'paidAmountBdt' | 'amountBdt' | 'isReversal'>
): number {
  if (p.isReversal) {
    const raw =
      typeof p.paidAmountBdt === 'number' && Number.isFinite(p.paidAmountBdt)
        ? p.paidAmountBdt
        : typeof p.amountBdt === 'number' && Number.isFinite(p.amountBdt)
          ? p.amountBdt
          : 0;
    return -Math.abs(raw);
  }
  if (typeof p.paidAmountBdt === 'number' && Number.isFinite(p.paidAmountBdt) && p.paidAmountBdt > 0) {
    return p.paidAmountBdt;
  }
  return typeof p.amountBdt === 'number' && Number.isFinite(p.amountBdt) ? p.amountBdt : 0;
}

function getPurchaseStatusPriority(status: PurchaseRecord['status']): number {
  switch (status) {
    case 'paid':
      return 5;
    case 'paid_unclaimed':
      return 4;
    case 'payment_pending':
      return 3;
    case 'refunded':
      return 2;
    default:
      return 1;
  }
}

/**
 * Ensures each payment record (by id or non-empty reference) is counted once only.
 * If a guest unclaimed record was later superseded/claimed as `paid`, the `paid` state wins.
 */
export function deduplicatePurchasesForAccounting(
  purchases: readonly PurchaseRecord[]
): PurchaseRecord[] {
  const byKey = new Map<string, PurchaseRecord>();
  for (const p of purchases) {
    const refKey = (p.reference || '').trim().toUpperCase();
    const key = refKey ? `ref:${refKey}` : `id:${p.id}`;
    const existing = byKey.get(key);
    if (!existing) {
      byKey.set(key, p);
      continue;
    }
    const currPrio = getPurchaseStatusPriority(p.status);
    const prevPrio = getPurchaseStatusPriority(existing.status);
    if (
      currPrio > prevPrio ||
      (currPrio === prevPrio && getPurchaseTimestampMs(p) > getPurchaseTimestampMs(existing))
    ) {
      byKey.set(key, p);
    }
  }
  return Array.from(byKey.values());
}

function buildUserLookupMap(users: readonly UserProfile[]): Map<string, UserProfile> {
  const map = new Map<string, UserProfile>();
  for (const u of users) {
    if (u.uid) map.set(u.uid, u);
  }
  return map;
}

function resolveMerchantIdentity(
  p: PurchaseRecord,
  userByUid: Map<string, UserProfile>
): {
  merchantName: string;
  merchantEmail: string;
  merchantPhone: string;
  merchantKey: string;
} {
  const linkedUser =
    (p.userId && userByUid.get(p.userId)) ||
    (p.claimedByUid && userByUid.get(p.claimedByUid)) ||
    null;

  const merchantName =
    (p.userName || '').trim() ||
    (p.buyerName || '').trim() ||
    (linkedUser?.name || '').trim() ||
    'অতিথি ক্রেতা';

  const merchantEmail =
    (p.userEmail || '').trim() ||
    (p.buyerEmail || '').trim() ||
    (linkedUser?.email || '').trim() ||
    '';

  const merchantPhone =
    (p.buyerPhone || '').trim() ||
    (linkedUser?.phone || '').trim() ||
    '';

  const merchantKey =
    (p.userId || '').trim() ||
    (p.claimedByUid || '').trim() ||
    (merchantEmail ? `email:${merchantEmail.toLowerCase()}` : '') ||
    (merchantPhone ? `phone:${merchantPhone.replace(/\D/g, '')}` : '') ||
    `purchase:${p.id}`;

  return { merchantName, merchantEmail, merchantPhone, merchantKey };
}

// =============================================================================
// 3. Plan Payments Accounting (Strictly type === 'plan')
// =============================================================================

export interface AdminPlanPaymentRow {
  id: string;
  purchase: PurchaseRecord;
  dateMs: number;
  merchantName: string;
  merchantEmail: string;
  merchantPhone: string;
  planName: string;
  changeType: PlanChangeKind;
  changeLabelBn: string;
  amountBdt: number;
  trxId: string;
  reference: string;
  paymentMethod: string;
  isManual: boolean;
  isReversal: boolean;
  isReversed: boolean;
  statusBucket: PlanAccountingStatus;
  statusLabelBn: string;
}

export interface PlanAccountingSummary {
  todayRevenueBdt: number;
  monthRevenueBdt: number;
  totalRevenueBdt: number;
  successfulCount: number;
  unclaimedCount: number;
  unclaimedAmountBdt: number;
  countsByChangeType: Record<PlanChangeKind, number>;
}

export function mapPlanStatusBucket(
  status: PurchaseRecord['status'],
  meta?: Pick<PurchaseRecord, 'isReversal' | 'reversedById'>
): {
  bucket: PlanAccountingStatus;
  labelBn: string;
} {
  if (meta?.isReversal) {
    return { bucket: 'failed', labelBn: 'রিভার্সাল' };
  }
  if (status === 'refunded' && meta?.reversedById) {
    return { bucket: 'failed', labelBn: 'রিভার্স করা হয়েছে' };
  }
  switch (status) {
    case 'paid':
      return { bucket: 'paid', labelBn: 'সফল' };
    case 'paid_unclaimed':
      return { bucket: 'unclaimed', labelBn: 'অদাবিকৃত' };
    case 'payment_pending':
      return { bucket: 'pending', labelBn: 'অপেক্ষমাণ' };
    case 'refunded':
      return { bucket: 'failed', labelBn: 'রিফান্ড' };
    default:
      return { bucket: 'failed', labelBn: 'ব্যর্থ' };
  }
}

export function getPlanChangeLabelBn(kind: PlanChangeKind): string {
  switch (kind) {
    case 'renew':
      return 'রিনিউ';
    case 'upgrade':
      return 'আপগ্রেড';
    case 'downgrade':
      return 'ডাউনগ্রেড';
    default:
      return 'নতুন';
  }
}

/**
 * Builds Plan Payment accounting rows strictly for `type === 'plan'`.
 * Derives `নতুন / রিনিউ / আপগ্রেড / ডাউনগ্রেড` per merchant chronologically
 * from that merchant's previous paid/claimed plan.
 */
export function buildAdminPlanPaymentRows(
  purchases: readonly PurchaseRecord[],
  plans: readonly PlanRecord[],
  users: readonly UserProfile[] = []
): AdminPlanPaymentRow[] {
  const deduped = deduplicatePurchasesForAccounting(purchases);
  const planOnly = deduped.filter((p) => p.type === 'plan');
  const userByUid = buildUserLookupMap(users);

  const planMetaById = new Map<string, { name: string; priceBdt: number; smsCount: number }>();
  for (const pl of plans) {
    planMetaById.set(pl.id, {
      name: pl.name,
      priceBdt: Number(pl.priceBdt || 0),
      smsCount: Number(pl.smsCount || 0),
    });
  }

  const ascending = planOnly
    .map((p) => ({
      purchase: p,
      dateMs: getPurchaseTimestampMs(p),
      identity: resolveMerchantIdentity(p, userByUid),
    }))
    .sort((a, b) => a.dateMs - b.dateMs || a.purchase.id.localeCompare(b.purchase.id));

  const lastPaidPlanByMerchant = new Map<string, PurchaseRecord>();
  const rows: AdminPlanPaymentRow[] = [];

  for (const entry of ascending) {
    const p = entry.purchase;
    const prevPaid = lastPaidPlanByMerchant.get(entry.identity.merchantKey) ?? null;
    const explicit = typeof p.changeType === 'string' ? p.changeType.trim().toLowerCase() : '';

    let changeType: PlanChangeKind = 'new';
    if (explicit === 'renew' || explicit === 'upgrade' || explicit === 'downgrade' || explicit === 'new') {
      changeType = explicit;
    } else if (prevPaid) {
      if (prevPaid.planId && p.planId && prevPaid.planId === p.planId) {
        changeType = 'renew';
      } else {
        const currMeta = p.planId ? planMetaById.get(p.planId) : undefined;
        const prevMeta = prevPaid.planId ? planMetaById.get(prevPaid.planId) : undefined;
        const currPrice = currMeta ? currMeta.priceBdt : getPurchaseEffectiveAmount(p);
        const prevPrice = prevMeta ? prevMeta.priceBdt : getPurchaseEffectiveAmount(prevPaid);
        if (currPrice > prevPrice) {
          changeType = 'upgrade';
        } else if (currPrice < prevPrice) {
          changeType = 'downgrade';
        } else {
          const currSms = currMeta ? currMeta.smsCount : Number(p.smsCount || 0);
          const prevSms = prevMeta ? prevMeta.smsCount : Number(prevPaid.smsCount || 0);
          changeType = currSms > prevSms ? 'upgrade' : currSms < prevSms ? 'downgrade' : 'renew';
        }
      }
    }

    const mappedStatus = mapPlanStatusBucket(p.status, p);
    const resolvedPlanName =
      (p.planName || '').trim() ||
      (p.planId ? planMetaById.get(p.planId)?.name : '') ||
      'প্ল্যান';
    const isManual = Boolean(p.isManual || p.source === 'manual' || p.manualMarkedBy || p.manualMarkReason);

    rows.push({
      id: p.id,
      purchase: p,
      dateMs: entry.dateMs,
      merchantName: entry.identity.merchantName,
      merchantEmail: entry.identity.merchantEmail,
      merchantPhone: entry.identity.merchantPhone,
      planName: resolvedPlanName,
      changeType,
      changeLabelBn: p.isReversal ? 'রিভার্সাল' : getPlanChangeLabelBn(changeType),
      amountBdt: getPurchaseEffectiveAmount(p),
      trxId: (p.transactionId || p.submittedTrxId || '').trim(),
      reference: (p.reference || '').trim(),
      paymentMethod: (p.paymentMethod || '').trim(),
      isManual,
      isReversal: Boolean(p.isReversal),
      isReversed: Boolean(p.reversedById),
      statusBucket: mappedStatus.bucket,
      statusLabelBn: mappedStatus.labelBn,
    });

    if (p.status === 'paid' || p.status === 'paid_unclaimed') {
      lastPaidPlanByMerchant.set(entry.identity.merchantKey, p);
    }
  }

  return rows.sort((a, b) => b.dateMs - a.dateMs || b.id.localeCompare(a.id));
}

export function computePlanAccountingSummary(
  rows: readonly AdminPlanPaymentRow[],
  nowMs: number = Date.now()
): PlanAccountingSummary {
  let todayRevenueBdt = 0;
  let monthRevenueBdt = 0;
  let totalRevenueBdt = 0;
  let successfulCount = 0;
  let unclaimedCount = 0;
  let unclaimedAmountBdt = 0;

  const countsByChangeType: Record<PlanChangeKind, number> = {
    new: 0,
    renew: 0,
    upgrade: 0,
    downgrade: 0,
  };

  for (const row of rows) {
    if (row.statusBucket === 'paid') {
      successfulCount += 1;
      totalRevenueBdt += row.amountBdt;
      countsByChangeType[row.changeType] += 1;
      if (matchesAccountingDateFilter(row.dateMs, 'today', nowMs)) {
        todayRevenueBdt += row.amountBdt;
      }
      if (matchesAccountingDateFilter(row.dateMs, 'month', nowMs)) {
        monthRevenueBdt += row.amountBdt;
      }
    } else if (row.statusBucket === 'unclaimed') {
      unclaimedCount += 1;
      unclaimedAmountBdt += row.amountBdt;
    }
  }

  return {
    todayRevenueBdt: Math.round(todayRevenueBdt * 100) / 100,
    monthRevenueBdt: Math.round(monthRevenueBdt * 100) / 100,
    totalRevenueBdt: Math.round(totalRevenueBdt * 100) / 100,
    successfulCount,
    unclaimedCount,
    unclaimedAmountBdt: Math.round(unclaimedAmountBdt * 100) / 100,
    countsByChangeType,
  };
}

export function filterAdminPlanPaymentRows(
  rows: readonly AdminPlanPaymentRow[],
  filters: {
    search: string;
    dateFilter: AccountingDateFilter;
    statusFilter: PlanAccountingStatusFilter;
    nowMs?: number;
  }
): AdminPlanPaymentRow[] {
  const q = filters.search.trim().toLowerCase();
  const nowMs = filters.nowMs ?? Date.now();

  return rows.filter((row) => {
    if (filters.statusFilter !== 'all' && row.statusBucket !== filters.statusFilter) {
      return false;
    }
    if (!matchesAccountingDateFilter(row.dateMs, filters.dateFilter, nowMs)) {
      return false;
    }
    if (!q) return true;
    return (
      row.merchantName.toLowerCase().includes(q) ||
      row.merchantEmail.toLowerCase().includes(q) ||
      row.merchantPhone.toLowerCase().includes(q) ||
      row.trxId.toLowerCase().includes(q) ||
      row.reference.toLowerCase().includes(q) ||
      row.planName.toLowerCase().includes(q)
    );
  });
}

// =============================================================================
// 4. Recharge Payments Accounting (Strictly type === 'topup' | 'package')
// =============================================================================

export interface AdminRechargePaymentRow {
  id: string;
  purchase: PurchaseRecord;
  dateMs: number;
  merchantName: string;
  merchantEmail: string;
  merchantPhone: string;
  rechargeType: 'topup' | 'package';
  kindLabelBn: string;
  smsCount: number;
  amountBdt: number;
  trxId: string;
  reference: string;
  paymentMethod: string;
  isManual: boolean;
  isReversal: boolean;
  isReversed: boolean;
  statusBucket: RechargeAccountingStatus;
  statusLabelBn: string;
}

export interface RechargeAccountingSummary {
  todayRevenueBdt: number;
  monthRevenueBdt: number;
  totalRevenueBdt: number;
  successfulCount: number;
  topupCount: number;
  topupRevenueBdt: number;
  packageCount: number;
  packageRevenueBdt: number;
}

export function mapRechargeStatusBucket(
  status: PurchaseRecord['status'],
  meta?: Pick<PurchaseRecord, 'isReversal' | 'reversedById'>
): {
  bucket: RechargeAccountingStatus;
  labelBn: string;
} {
  if (meta?.isReversal) {
    return { bucket: 'failed', labelBn: 'রিভার্সাল' };
  }
  if (status === 'refunded' && meta?.reversedById) {
    return { bucket: 'failed', labelBn: 'রিভার্স করা হয়েছে' };
  }
  switch (status) {
    case 'paid':
      return { bucket: 'paid', labelBn: 'সফল' };
    case 'payment_pending':
      return { bucket: 'pending', labelBn: 'অপেক্ষমাণ' };
    case 'refunded':
      return { bucket: 'failed', labelBn: 'রিফান্ড' };
    default:
      return { bucket: 'failed', labelBn: 'ব্যর্থ' };
  }
}

/**
 * Builds Recharge Payment accounting rows strictly for `type === 'topup' || type === 'package'`.
 * Plan purchases are strictly excluded.
 */
export function buildAdminRechargePaymentRows(
  purchases: readonly PurchaseRecord[],
  users: readonly UserProfile[] = []
): AdminRechargePaymentRow[] {
  const deduped = deduplicatePurchasesForAccounting(purchases);
  const rechargeOnly = deduped.filter((p) => p.type === 'topup' || p.type === 'package');
  const userByUid = buildUserLookupMap(users);

  return rechargeOnly
    .map((p) => {
      const identity = resolveMerchantIdentity(p, userByUid);
      const mappedStatus = mapRechargeStatusBucket(p.status, p);
      const rechargeType: 'topup' | 'package' = p.type === 'package' ? 'package' : 'topup';
      const kindLabelBn = p.isReversal
        ? 'রিভার্সাল'
        : rechargeType === 'package'
          ? (p.packageName || '').trim() || (p.planName || '').trim() || 'প্যাকেজ'
          : 'টপ-আপ';
      const isManual = Boolean(p.isManual || p.source === 'manual' || p.manualMarkedBy || p.manualMarkReason);
      const rawSms = Math.floor(Number(p.smsCount || 0));
      const smsCount = p.isReversal ? -Math.abs(rawSms) : Math.max(0, rawSms);

      return {
        id: p.id,
        purchase: p,
        dateMs: getPurchaseTimestampMs(p),
        merchantName: identity.merchantName,
        merchantEmail: identity.merchantEmail,
        merchantPhone: identity.merchantPhone,
        rechargeType,
        kindLabelBn,
        smsCount,
        amountBdt: getPurchaseEffectiveAmount(p),
        trxId: (p.transactionId || p.submittedTrxId || '').trim(),
        reference: (p.reference || '').trim(),
        paymentMethod: (p.paymentMethod || '').trim(),
        isManual,
        isReversal: Boolean(p.isReversal),
        isReversed: Boolean(p.reversedById),
        statusBucket: mappedStatus.bucket,
        statusLabelBn: mappedStatus.labelBn,
      };
    })
    .sort((a, b) => b.dateMs - a.dateMs || b.id.localeCompare(a.id));
}

export function computeRechargeAccountingSummary(
  rows: readonly AdminRechargePaymentRow[],
  nowMs: number = Date.now()
): RechargeAccountingSummary {
  let todayRevenueBdt = 0;
  let monthRevenueBdt = 0;
  let totalRevenueBdt = 0;
  let successfulCount = 0;
  let topupCount = 0;
  let topupRevenueBdt = 0;
  let packageCount = 0;
  let packageRevenueBdt = 0;

  for (const row of rows) {
    if (row.statusBucket !== 'paid') continue;
    successfulCount += 1;
    totalRevenueBdt += row.amountBdt;

    if (matchesAccountingDateFilter(row.dateMs, 'today', nowMs)) {
      todayRevenueBdt += row.amountBdt;
    }
    if (matchesAccountingDateFilter(row.dateMs, 'month', nowMs)) {
      monthRevenueBdt += row.amountBdt;
    }

    if (row.rechargeType === 'package') {
      packageCount += 1;
      packageRevenueBdt += row.amountBdt;
    } else {
      topupCount += 1;
      topupRevenueBdt += row.amountBdt;
    }
  }

  return {
    todayRevenueBdt: Math.round(todayRevenueBdt * 100) / 100,
    monthRevenueBdt: Math.round(monthRevenueBdt * 100) / 100,
    totalRevenueBdt: Math.round(totalRevenueBdt * 100) / 100,
    successfulCount,
    topupCount,
    topupRevenueBdt: Math.round(topupRevenueBdt * 100) / 100,
    packageCount,
    packageRevenueBdt: Math.round(packageRevenueBdt * 100) / 100,
  };
}

export function filterAdminRechargePaymentRows(
  rows: readonly AdminRechargePaymentRow[],
  filters: {
    search: string;
    dateFilter: AccountingDateFilter;
    statusFilter: RechargeAccountingStatusFilter;
    nowMs?: number;
  }
): AdminRechargePaymentRow[] {
  const q = filters.search.trim().toLowerCase();
  const nowMs = filters.nowMs ?? Date.now();

  return rows.filter((row) => {
    if (filters.statusFilter !== 'all' && row.statusBucket !== filters.statusFilter) {
      return false;
    }
    if (!matchesAccountingDateFilter(row.dateMs, filters.dateFilter, nowMs)) {
      return false;
    }
    if (!q) return true;
    return (
      row.merchantName.toLowerCase().includes(q) ||
      row.merchantEmail.toLowerCase().includes(q) ||
      row.merchantPhone.toLowerCase().includes(q) ||
      row.trxId.toLowerCase().includes(q) ||
      row.reference.toLowerCase().includes(q) ||
      row.kindLabelBn.toLowerCase().includes(q)
    );
  });
}

// =============================================================================
// 5. Safe CSV Builders (UTF-8 + Excel Formula Injection Neutralized)
// =============================================================================

function escapeCsvCell(value: unknown): string {
  const raw = value === null || value === undefined ? '' : String(value);
  const safe = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  if (/[",\r\n]/.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

function formatCsvIsoDate(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '';
  const shifted = new Date(ms + DHAKA_OFFSET_MS);
  const y = shifted.getUTCFullYear();
  const m = String(shifted.getUTCMonth() + 1).padStart(2, '0');
  const d = String(shifted.getUTCDate()).padStart(2, '0');
  const hh = String(shifted.getUTCHours()).padStart(2, '0');
  const mm = String(shifted.getUTCMinutes()).padStart(2, '0');
  return `${y}-${m}-${d} ${hh}:${mm}`;
}

export function buildPlanPaymentsCsv(rows: readonly AdminPlanPaymentRow[]): string {
  const header = [
    'তারিখ',
    'মার্চেন্ট',
    'ইমেইল',
    'মোবাইল',
    'প্ল্যান',
    'ধরন',
    'পরিমাণ (৳)',
    'মাধ্যম',
    'উৎস',
    'TrxID',
    'রেফারেন্স',
    'অবস্থা',
  ];
  const lines = [header.map(escapeCsvCell).join(',')];
  for (const row of rows) {
    lines.push(
      [
        formatCsvIsoDate(row.dateMs),
        row.merchantName,
        row.merchantEmail,
        row.merchantPhone,
        row.planName,
        row.changeLabelBn,
        row.amountBdt,
        row.paymentMethod || (row.isManual ? 'ম্যানুয়াল' : 'PayVerify'),
        row.isManual ? 'ম্যানুয়াল' : 'অনলাইন',
        row.trxId,
        row.reference,
        row.statusLabelBn,
      ]
        .map(escapeCsvCell)
        .join(',')
    );
  }
  return lines.join('\r\n');
}

export function buildRechargePaymentsCsv(rows: readonly AdminRechargePaymentRow[]): string {
  const header = [
    'তারিখ',
    'মার্চেন্ট',
    'ইমেইল',
    'মোবাইল',
    'ধরন',
    'যোগকৃত SMS',
    'পরিমাণ (৳)',
    'মাধ্যম',
    'উৎস',
    'TrxID',
    'রেফারেন্স',
    'অবস্থা',
  ];
  const lines = [header.map(escapeCsvCell).join(',')];
  for (const row of rows) {
    lines.push(
      [
        formatCsvIsoDate(row.dateMs),
        row.merchantName,
        row.merchantEmail,
        row.merchantPhone,
        row.kindLabelBn,
        row.smsCount,
        row.amountBdt,
        row.paymentMethod || (row.isManual ? 'ম্যানুয়াল' : 'PayVerify'),
        row.isManual ? 'ম্যানুয়াল' : 'অনলাইন',
        row.trxId,
        row.reference,
        row.statusLabelBn,
      ]
        .map(escapeCsvCell)
        .join(',')
    );
  }
  return lines.join('\r\n');
}
