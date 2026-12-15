// =============================================================================
// Pure Business Rules for Merchant Plans & Recharge Tabs
// =============================================================================

import type { PlanRecord, PurchaseRecord, RechargePackageRecord, UserProfile } from '../types/models';
import { extractRecordTimestampMs } from './checkoutRecoveryRules';

export type PlanActionKind = 'renew' | 'upgrade' | 'downgrade' | 'select';

export interface PlanActionMeta {
  action: PlanActionKind;
  isCurrent: boolean;
  buttonLabelBn: string;
  buttonLabelEn: string;
  changeTypeLabelBn: string;
  changeTypeLabelEn: string;
  smsToAdd: number;
}

export function getPlanActionMeta(
  plan: Pick<PlanRecord, 'id' | 'priceBdt' | 'smsCount' | 'sortOrder'>,
  currentPlan: Pick<PlanRecord, 'id' | 'priceBdt' | 'smsCount' | 'sortOrder'> | null,
  currentPlanId: string | null
): PlanActionMeta {
  const smsToAdd = Math.max(0, Math.floor(plan.smsCount || 0));

  if (currentPlanId && plan.id === currentPlanId) {
    return {
      action: 'renew',
      isCurrent: true,
      buttonLabelBn: 'রিনিউ করুন',
      buttonLabelEn: 'Renew Plan',
      changeTypeLabelBn: 'রিনিউ',
      changeTypeLabelEn: 'Renew',
      smsToAdd,
    };
  }

  if (!currentPlanId || !currentPlan) {
    return {
      action: 'select',
      isCurrent: false,
      buttonLabelBn: 'প্ল্যান নিন',
      buttonLabelEn: 'Select Plan',
      changeTypeLabelBn: 'নতুন প্ল্যান',
      changeTypeLabelEn: 'New Plan',
      smsToAdd,
    };
  }

  const targetPrice = Number(plan.priceBdt || 0);
  const currPrice = Number(currentPlan.priceBdt || 0);
  const targetSms = Number(plan.smsCount || 0);
  const currSms = Number(currentPlan.smsCount || 0);

  const isHigher =
    targetPrice > currPrice ||
    (targetPrice === currPrice && targetSms > currSms) ||
    (targetPrice === currPrice && targetSms === currSms && (plan.sortOrder || 0) > (currentPlan.sortOrder || 0));

  if (isHigher) {
    return {
      action: 'upgrade',
      isCurrent: false,
      buttonLabelBn: 'আপগ্রেড করুন',
      buttonLabelEn: 'Upgrade',
      changeTypeLabelBn: 'আপগ্রেড',
      changeTypeLabelEn: 'Upgrade',
      smsToAdd,
    };
  }

  return {
    action: 'downgrade',
    isCurrent: false,
    buttonLabelBn: 'এই প্ল্যানে যান',
    buttonLabelEn: 'Switch to Plan',
    changeTypeLabelBn: 'ডাউনগ্রেড',
    changeTypeLabelEn: 'Downgrade',
    smsToAdd,
  };
}

export interface PlanPurchaseHistoryRow {
  purchase: PurchaseRecord;
  changeType: 'renew' | 'upgrade' | 'downgrade' | 'new';
  changeLabelBn: string;
  changeLabelEn: string;
  sortMs: number;
}

function getPurchaseSortMs(p: Pick<PurchaseRecord, 'paidAt' | 'createdAt'>): number {
  return (
    extractRecordTimestampMs(p.paidAt) ??
    extractRecordTimestampMs(p.createdAt) ??
    0
  );
}

/**
 * Strictly separates Plan purchases from Recharge purchases and derives
 * each plan order's type (রিনিউ / আপগ্রেড / ডাউনগ্রেড / নতুন প্ল্যান)
 * by comparing against the previous paid plan in chronological order.
 */
export function buildPlanHistoryRows(
  purchases: readonly PurchaseRecord[],
  plans: readonly PlanRecord[]
): PlanPurchaseHistoryRow[] {
  const planPriceById = new Map<string, { priceBdt: number; smsCount: number }>();
  for (const pl of plans) {
    planPriceById.set(pl.id, { priceBdt: Number(pl.priceBdt || 0), smsCount: Number(pl.smsCount || 0) });
  }

  const planOnly = purchases.filter((p) => p.type === 'plan');
  const ascending = planOnly
    .map((p) => ({ purchase: p, sortMs: getPurchaseSortMs(p) }))
    .sort((a, b) => a.sortMs - b.sortMs);

  let prevPaid: PurchaseRecord | null = null;
  const annotated: PlanPurchaseHistoryRow[] = [];

  for (const entry of ascending) {
    const p = entry.purchase;
    const explicit = typeof p.changeType === 'string' ? p.changeType.trim().toLowerCase() : '';
    let changeType: 'renew' | 'upgrade' | 'downgrade' | 'new' = 'new';

    if (explicit === 'renew' || explicit === 'upgrade' || explicit === 'downgrade') {
      changeType = explicit;
    } else if (prevPaid) {
      if (prevPaid.planId && p.planId && prevPaid.planId === p.planId) {
        changeType = 'renew';
      } else {
        const currMeta = p.planId ? planPriceById.get(p.planId) : undefined;
        const prevMeta = prevPaid.planId ? planPriceById.get(prevPaid.planId) : undefined;
        const currPrice = currMeta ? currMeta.priceBdt : Number(p.amountBdt || 0);
        const prevPrice = prevMeta ? prevMeta.priceBdt : Number(prevPaid.amountBdt || 0);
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

    const changeLabelBn =
      changeType === 'renew'
        ? 'রিনিউ'
        : changeType === 'upgrade'
          ? 'আপগ্রেড'
          : changeType === 'downgrade'
            ? 'ডাউনগ্রেড'
            : 'নতুন প্ল্যান';
    const changeLabelEn =
      changeType === 'renew'
        ? 'Renew'
        : changeType === 'upgrade'
          ? 'Upgrade'
          : changeType === 'downgrade'
            ? 'Downgrade'
            : 'New Plan';

    annotated.push({
      purchase: p,
      changeType,
      changeLabelBn,
      changeLabelEn,
      sortMs: entry.sortMs,
    });

    if (p.status === 'paid' || p.status === 'paid_unclaimed') {
      prevPaid = p;
    }
  }

  return annotated.sort((a, b) => b.sortMs - a.sortMs);
}

/**
 * Strictly returns ONLY topup and package purchases (never plan purchases),
 * sorted newest first.
 */
export function filterRechargePurchases(purchases: readonly PurchaseRecord[]): PurchaseRecord[] {
  return purchases
    .filter((p) => p.type === 'topup' || p.type === 'package')
    .slice()
    .sort((a, b) => getPurchaseSortMs(b) - getPurchaseSortMs(a));
}

export function getRechargeKindLabelBn(
  purchase: Pick<PurchaseRecord, 'type' | 'packageName' | 'planName'>,
  language: 'bn' | 'en' = 'bn'
): string {
  if (purchase.type === 'package') {
    return (
      (purchase.packageName || '').trim() ||
      (purchase.planName || '').trim() ||
      (language === 'en' ? 'SMS Package' : 'প্যাকেজ রিচার্জ')
    );
  }
  return language === 'en' ? 'Top-Up' : 'টপ-আপ';
}

export function resolveMerchantPlanDateMs(
  user: Pick<UserProfile, 'planId' | 'planStartedAt' | 'planRenewedAt' | 'planUpdatedAt'>,
  purchases: readonly PurchaseRecord[]
): number | null {
  const direct =
    extractRecordTimestampMs(user.planRenewedAt) ??
    extractRecordTimestampMs(user.planStartedAt) ??
    extractRecordTimestampMs(user.planUpdatedAt);
  if (direct) return direct;

  if (!user.planId) return null;
  const paidPlans = purchases
    .filter((p) => p.type === 'plan' && p.status === 'paid')
    .map((p) => ({ p, ms: getPurchaseSortMs(p) }))
    .filter((entry) => entry.ms > 0)
    .sort((a, b) => b.ms - a.ms);

  const matchingCurrent = paidPlans.find((entry) => entry.p.planId === user.planId);
  if (matchingCurrent) return matchingCurrent.ms;
  return paidPlans[0]?.ms ?? null;
}

export type ReturnStatusBannerKind =
  | 'verifying'
  | 'paid'
  | 'expired'
  | 'amount_mismatch'
  | 'failed';

export function resolvePaymentReturnBannerState(
  status: string | null | undefined,
  language: 'bn' | 'en' = 'bn'
): {
  kind: ReturnStatusBannerKind;
  badgeBn: string;
  badgeEn: string;
  detailBn: string;
  detailEn: string;
  isTerminal: boolean;
} {
  switch (status) {
    case 'paid':
      return {
        kind: 'paid',
        badgeBn: 'সফল',
        badgeEn: 'Successful',
        detailBn: 'পেমেন্ট যাচাই সম্পন্ন হয়েছে এবং আপনার অ্যাকাউন্টে SMS ব্যালেন্স যোগ হয়েছে।',
        detailEn: 'Payment verified and SMS balance has been credited to your account.',
        isTerminal: true,
      };
    case 'expired':
      return {
        kind: 'expired',
        badgeBn: 'মেয়াদ শেষ',
        badgeEn: 'Expired',
        detailBn: 'এই পেমেন্ট সেশনের মেয়াদ শেষ হয়ে গেছে। ব্যালেন্স বা প্ল্যান পরিবর্তন হয়নি।',
        detailEn: 'This payment session has expired. Balance and plan remain unchanged.',
        isTerminal: true,
      };
    case 'amount_mismatch':
      return {
        kind: 'amount_mismatch',
        badgeBn: 'টাকার পরিমাণ মেলেনি',
        badgeEn: 'Amount Mismatch',
        detailBn: 'পরিশোধিত টাকার পরিমাণ অর্ডারের মূল্যের সাথে মেলেনি। ব্যালেন্স যোগ হয়নি — সাপোর্টে যোগাযোগ করুন।',
        detailEn: 'Paid amount did not match order price. Credits were not added — contact support.',
        isTerminal: true,
      };
    case 'refunded':
    case 'failed':
    case 'cancelled':
      return {
        kind: 'failed',
        badgeBn: 'ব্যর্থ',
        badgeEn: 'Failed',
        detailBn: 'পেমেন্ট সম্পন্ন হয়নি বা বাতিল হয়েছে। আপনার প্ল্যান ও ব্যালেন্স অপরিবর্তিত আছে।',
        detailEn: 'Payment failed or was cancelled. Your plan and balance are unchanged.',
        isTerminal: true,
      };
    default:
      return {
        kind: 'verifying',
        badgeBn: 'যাচাই চলছে',
        badgeEn: 'Verifying',
        detailBn:
          language === 'en'
            ? 'Verifying payment with gateway webhook...'
            : 'পেমেন্ট গেটওয়ে থেকে যাচাই চলছে — নিশ্চিত হলেই ব্যালেন্স ও প্ল্যান আপডেট হবে।',
        detailEn: 'Verifying payment with gateway webhook...',
        isTerminal: false,
      };
  }
}

export function filterActiveRechargePackages(
  packages: readonly RechargePackageRecord[],
  tenantId: string | null = null
): RechargePackageRecord[] {
  return packages
    .filter((pkg) => {
      if (pkg.isActive === false) return false;
      const pkgTid = typeof pkg.tenantId === 'string' && pkg.tenantId.trim() ? pkg.tenantId.trim() : null;
      return tenantId ? pkgTid === tenantId : !pkgTid;
    })
    .slice()
    .sort((a, b) => (a.sortOrder || 0) - (b.sortOrder || 0) || (a.priceBdt || 0) - (b.priceBdt || 0));
}
