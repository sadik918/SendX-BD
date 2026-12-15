// =============================================================================
// Pure Business Rules for Super Admin Manual Orders, Manual Mark-Paid & Reversals
// =============================================================================

import type {
  AdminAuditRecord,
  PaymentAuditRecord,
  PlanRecord,
  PurchaseRecord,
  RechargePackageRecord,
  UserProfile,
} from '../types/models';
import type { PlanChangeKind } from './adminAccountingRules';
import { extractRecordTimestampMs } from './checkoutRecoveryRules';

export const MANUAL_PAYMENT_METHODS = [
  'bKash',
  'Nagad',
  'Rocket',
  'Upay',
  'নগদ',
  'ব্যাংক',
] as const;

export type ManualPaymentMethod = (typeof MANUAL_PAYMENT_METHODS)[number];

export type ManualOrderKind = 'plan' | 'topup' | 'package';

export function isValidManualPaymentMethod(value: unknown): value is ManualPaymentMethod {
  return typeof value === 'string' && (MANUAL_PAYMENT_METHODS as readonly string[]).includes(value.trim());
}

export function isPurchaseManual(
  p: Partial<Pick<PurchaseRecord, 'isManual' | 'source' | 'manualMarkedBy' | 'manualMarkReason'>>
): boolean {
  return Boolean(
    p.isManual === true ||
      p.source === 'manual' ||
      (typeof p.manualMarkedBy === 'string' && p.manualMarkedBy.trim().length > 0) ||
      (typeof p.manualMarkReason === 'string' && p.manualMarkReason.trim().length > 0)
  );
}

/**
 * Existing pending or abandoned orders that can be manually marked as paid.
 * Never allows re-marking already paid, paid_unclaimed, refunded, or reversal entries.
 */
export function isPurchaseManuallyMarkable(
  p: Pick<PurchaseRecord, 'status'> & Partial<Pick<PurchaseRecord, 'isReversal'>>
): boolean {
  if (p.isReversal) return false;
  return (
    p.status === 'payment_pending' ||
    p.status === 'expired' ||
    p.status === 'amount_mismatch'
  );
}

/**
 * Only paid manual orders (not already reversed and not themselves reversing entries)
 * can be corrected via a reversing entry. Deletion is strictly prohibited.
 */
export function isPurchaseReversible(
  p: Pick<PurchaseRecord, 'status'> &
    Partial<
      Pick<
        PurchaseRecord,
        'isManual' | 'source' | 'manualMarkedBy' | 'manualMarkReason' | 'isReversal' | 'reversedById'
      >
    >
): boolean {
  if (p.isReversal || p.reversedById) return false;
  return p.status === 'paid' && isPurchaseManual(p);
}

export function suggestPlanChangeTypeForMerchant(
  merchant: Pick<UserProfile, 'planId' | 'planName'> | null,
  selectedPlan: Pick<PlanRecord, 'id' | 'priceBdt' | 'smsCount'> | null,
  plans: readonly PlanRecord[]
): PlanChangeKind {
  if (!merchant || !selectedPlan || !merchant.planId) return 'new';
  if (merchant.planId === selectedPlan.id) return 'renew';
  const currentPlan = plans.find((pl) => pl.id === merchant.planId) ?? null;
  if (!currentPlan) return 'renew';
  if (selectedPlan.priceBdt > currentPlan.priceBdt) return 'upgrade';
  if (selectedPlan.priceBdt < currentPlan.priceBdt) return 'downgrade';
  if (selectedPlan.smsCount > currentPlan.smsCount) return 'upgrade';
  if (selectedPlan.smsCount < currentPlan.smsCount) return 'downgrade';
  return 'renew';
}

export function filterMerchantsForManualOrder(
  users: readonly UserProfile[],
  query: string
): UserProfile[] {
  const customers = users.filter((u) => u.role === 'customer');
  const q = query.trim().toLowerCase();
  if (!q) return customers;
  const qDigits = q.replace(/\D/g, '');
  return customers.filter((u) => {
    const name = (u.name || '').toLowerCase();
    const email = (u.email || '').toLowerCase();
    const phone = (u.phone || '').toLowerCase();
    const phoneDigits = phone.replace(/\D/g, '');
    return (
      name.includes(q) ||
      email.includes(q) ||
      phone.includes(q) ||
      (qDigits.length >= 3 && phoneDigits.includes(qDigits))
    );
  });
}

export interface ManualOrderFormInput {
  userId: string;
  orderType: ManualOrderKind;
  planId?: string | null;
  planChangeType?: PlanChangeKind;
  packageId?: string | null;
  smsCount?: string | number;
  amountBdt: string | number;
  priceOverrideReason?: string | null;
  paymentMethod: string;
  trxId?: string | null;
  note?: string | null;
  idempotencyKey?: string | null;
}

export interface ValidatedManualOrderPayload {
  userId: string;
  orderType: ManualOrderKind;
  planId: string | null;
  planName: string | null;
  planChangeType: PlanChangeKind | null;
  packageId: string | null;
  packageName: string | null;
  smsCount: number;
  defaultAmountBdt: number;
  amountBdt: number;
  priceChanged: boolean;
  priceOverrideReason: string | null;
  paymentMethod: ManualPaymentMethod;
  trxId: string | null;
  note: string | null;
  effectiveReason: string;
  idempotencyKey: string;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

export function computeAutoAmountForManualOrder(params: {
  orderType: ManualOrderKind;
  plan?: Pick<PlanRecord, 'smsCount' | 'priceBdt'> | null;
  pkg?: Pick<RechargePackageRecord, 'smsCount' | 'priceBdt'> | null;
  smsCount?: number;
  topUpRateBdt: number;
}): { smsCount: number; defaultAmountBdt: number } {
  if (params.orderType === 'plan' && params.plan) {
    return {
      smsCount: Math.max(0, Math.floor(Number(params.plan.smsCount || 0))),
      defaultAmountBdt: round2(Number(params.plan.priceBdt || 0)),
    };
  }
  if (params.orderType === 'package' && params.pkg) {
    return {
      smsCount: Math.max(0, Math.floor(Number(params.pkg.smsCount || 0))),
      defaultAmountBdt: round2(Number(params.pkg.priceBdt || 0)),
    };
  }
  const sms = Math.max(0, Math.floor(Number(params.smsCount || 0)));
  const rate = Number.isFinite(params.topUpRateBdt) && params.topUpRateBdt > 0 ? params.topUpRateBdt : 0.3;
  return {
    smsCount: sms,
    defaultAmountBdt: sms > 0 ? round2(sms * rate) : 0,
  };
}

export function validateManualOrderInput(
  input: ManualOrderFormInput,
  context: {
    plans: readonly PlanRecord[];
    packages: readonly RechargePackageRecord[];
    topUpRateBdt: number;
  }
): { ok: true; data: ValidatedManualOrderPayload } | { ok: false; errorBn: string } {
  const userId = (input.userId || '').trim();
  if (!userId || !/^[a-zA-Z0-9_-]{1,128}$/.test(userId)) {
    return { ok: false, errorBn: 'মার্চেন্ট নির্বাচন করুন।' };
  }

  const orderType = input.orderType;
  if (orderType !== 'plan' && orderType !== 'topup' && orderType !== 'package') {
    return { ok: false, errorBn: 'সঠিক অর্ডারের ধরন নির্বাচন করুন।' };
  }

  let planId: string | null = null;
  let planName: string | null = null;
  let planChangeType: PlanChangeKind | null = null;
  let packageId: string | null = null;
  let packageName: string | null = null;
  let smsCount = 0;
  let defaultAmountBdt = 0;

  if (orderType === 'plan') {
    const selectedPlan = context.plans.find((p) => p.id === (input.planId || '').trim()) ?? null;
    if (!selectedPlan) {
      return { ok: false, errorBn: 'একটি প্ল্যান নির্বাচন করুন।' };
    }
    planId = selectedPlan.id;
    planName = selectedPlan.name;
    const ct = input.planChangeType;
    planChangeType =
      ct === 'renew' || ct === 'upgrade' || ct === 'downgrade' || ct === 'new' ? ct : 'new';
    smsCount = Math.floor(Number(selectedPlan.smsCount || 0));
    defaultAmountBdt = round2(Number(selectedPlan.priceBdt || 0));
  } else if (orderType === 'package') {
    const selectedPkg = context.packages.find((p) => p.id === (input.packageId || '').trim()) ?? null;
    if (!selectedPkg) {
      return { ok: false, errorBn: 'একটি রিচার্জ প্যাকেজ নির্বাচন করুন।' };
    }
    packageId = selectedPkg.id;
    packageName = selectedPkg.name;
    smsCount = Math.floor(Number(selectedPkg.smsCount || 0));
    defaultAmountBdt = round2(Number(selectedPkg.priceBdt || 0));
  } else {
    const rawSms =
      typeof input.smsCount === 'number'
        ? input.smsCount
        : Number(String(input.smsCount ?? '').trim());
    if (!Number.isFinite(rawSms) || !Number.isInteger(rawSms) || rawSms <= 0) {
      return { ok: false, errorBn: 'SMS সংখ্যা ০-এর বেশি পূর্ণ সংখ্যা হতে হবে।' };
    }
    if (rawSms > 10_000_000) {
      return { ok: false, errorBn: 'SMS সংখ্যা ১,০০,০০,০০০-এর বেশি হতে পারবে না।' };
    }
    smsCount = rawSms;
    const rate =
      Number.isFinite(context.topUpRateBdt) && context.topUpRateBdt > 0 ? context.topUpRateBdt : 0.3;
    defaultAmountBdt = round2(smsCount * rate);
  }

  if (smsCount <= 0) {
    return { ok: false, errorBn: 'সঠিক SMS সংখ্যা নির্ধারণ করুন।' };
  }

  const rawAmount =
    typeof input.amountBdt === 'number'
      ? input.amountBdt
      : Number(String(input.amountBdt ?? '').trim());
  if (!Number.isFinite(rawAmount) || rawAmount < 0 || rawAmount > 10_000_000) {
    return { ok: false, errorBn: 'সঠিক টাকার পরিমাণ (৳) লিখুন।' };
  }
  const amountBdt = round2(rawAmount);

  const priceChanged = Math.abs(amountBdt - defaultAmountBdt) >= 0.01;
  const priceOverrideReason = (input.priceOverrideReason || '').trim().slice(0, 200) || null;
  if (priceChanged && (!priceOverrideReason || priceOverrideReason.length < 3)) {
    return {
      ok: false,
      errorBn: 'নির্ধারিত দাম পরিবর্তন করলে কারণ লেখা বাধ্যতামূলক (কমপক্ষে ৩ অক্ষর)।',
    };
  }

  const methodTrim = (input.paymentMethod || '').trim();
  if (!isValidManualPaymentMethod(methodTrim)) {
    return { ok: false, errorBn: 'সঠিক পেমেন্ট মাধ্যম নির্বাচন করুন।' };
  }

  const trxId = (input.trxId || '').trim().slice(0, 64) || null;
  const note = (input.note || '').trim().slice(0, 240) || null;

  const rawKey = (input.idempotencyKey || '').trim();
  const idempotencyKey = /^[a-zA-Z0-9_-]{8,64}$/.test(rawKey)
    ? rawKey
    : generateManualIdempotencyKey();

  const reasonParts = [
    `ম্যানুয়াল অর্ডার (${methodTrim})`,
    trxId ? `TrxID: ${trxId}` : '',
    priceChanged && priceOverrideReason ? `দাম পরিবর্তন: ${priceOverrideReason}` : '',
    note ? note : '',
  ].filter(Boolean);

  return {
    ok: true,
    data: {
      userId,
      orderType,
      planId,
      planName,
      planChangeType,
      packageId,
      packageName,
      smsCount,
      defaultAmountBdt,
      amountBdt,
      priceChanged,
      priceOverrideReason,
      paymentMethod: methodTrim,
      trxId,
      note,
      effectiveReason: reasonParts.join(' · ').slice(0, 240),
      idempotencyKey,
    },
  };
}

export interface ValidatedManualMarkPaidPayload {
  paymentMethod: ManualPaymentMethod;
  trxId: string | null;
  note: string;
  reason: string;
  targetUserId: string | null;
}

export function validateManualMarkPaidInput(input: {
  paymentMethod?: string | null;
  trxId?: string | null;
  note?: string | null;
  reason?: string | null;
  targetUserId?: string | null;
}): { ok: true; data: ValidatedManualMarkPaidPayload } | { ok: false; errorBn: string } {
  const methodRaw = (input.paymentMethod || '').trim();
  const method: ManualPaymentMethod = isValidManualPaymentMethod(methodRaw)
    ? methodRaw
    : 'নগদ';
  if (methodRaw && !isValidManualPaymentMethod(methodRaw)) {
    return { ok: false, errorBn: 'সঠিক পেমেন্ট মাধ্যম নির্বাচন করুন।' };
  }

  const noteText = (input.note ?? input.reason ?? '').trim();
  if (noteText.length < 3) {
    return { ok: false, errorBn: 'কমপক্ষে ৩ অক্ষরের নোট বা কারণ লিখুন।' };
  }
  const cleanNote = noteText.slice(0, 240);
  const trxId = (input.trxId || '').trim().slice(0, 64) || null;
  const targetUserId = (input.targetUserId || '').trim() || null;
  if (targetUserId && !/^[a-zA-Z0-9_-]{1,128}$/.test(targetUserId)) {
    return { ok: false, errorBn: 'সঠিক মার্চেন্ট নির্বাচন করুন।' };
  }

  const reasonParts = [
    `${method}`,
    trxId ? `TrxID: ${trxId}` : '',
    cleanNote,
  ].filter(Boolean);

  return {
    ok: true,
    data: {
      paymentMethod: method,
      trxId,
      note: cleanNote,
      reason: reasonParts.join(' · ').slice(0, 240),
      targetUserId,
    },
  };
}

export function validateManualReverseInput(input: {
  reason?: string | null;
}): { ok: true; reason: string } | { ok: false; errorBn: string } {
  const reason = (input.reason || '').trim();
  if (reason.length < 4) {
    return { ok: false, errorBn: 'রিভার্স এন্ট্রির কারণ লিখুন (কমপক্ষে ৪ অক্ষর)।' };
  }
  return { ok: true, reason: reason.slice(0, 240) };
}

export function generateManualIdempotencyKey(): string {
  const timePart = Date.now().toString(36);
  const randBytes = new Uint8Array(6);
  if (typeof globalThis.crypto !== 'undefined' && typeof globalThis.crypto.getRandomValues === 'function') {
    globalThis.crypto.getRandomValues(randBytes);
  } else {
    for (let i = 0; i < randBytes.length; i += 1) {
      randBytes[i] = Math.floor(Math.random() * 256);
    }
  }
  const hex = Array.from(randBytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
  return `${timePart}_${hex}`;
}

export function buildManualOrderReference(orderType: ManualOrderKind, idempotencyKey: string): string {
  const prefix = orderType === 'plan' ? 'MAN-PL' : orderType === 'package' ? 'MAN-PK' : 'MAN-TP';
  const suffix = idempotencyKey.replace(/[^a-zA-Z0-9]/g, '').slice(-8).toUpperCase();
  return `${prefix}-${suffix}`;
}

export interface ManualActivityLogItem {
  id: string;
  action: 'manual_order_created' | 'manual_mark_paid' | 'manual_order_reversed';
  actionLabelBn: string;
  orderCategory: 'plan' | 'recharge' | 'all';
  actorName: string;
  actorEmail: string;
  merchantName: string;
  reference: string;
  amountBdt: number | null;
  smsCount: number | null;
  paymentMethod: string | null;
  trxId: string | null;
  reason: string;
  timestampMs: number;
}

export function getManualActionLabelBn(
  action: ManualActivityLogItem['action']
): string {
  switch (action) {
    case 'manual_order_created':
      return 'ম্যানুয়াল অর্ডার তৈরি';
    case 'manual_mark_paid':
      return 'ম্যানুয়াল পেইড চিহ্নিত';
    case 'manual_order_reversed':
      return 'রিভার্স এন্ট্রি';
  }
}

/**
 * Combines immutable `paymentAudits` and manual-payment `adminAudits` into a unified
 * newest-first activity list for display in accounting tabs (read-only, never deletable).
 */
export function buildManualActivityLogItems(params: {
  paymentAudits: readonly PaymentAuditRecord[];
  adminAudits?: readonly AdminAuditRecord[];
  categoryFilter?: 'plan' | 'recharge' | 'all';
}): ManualActivityLogItem[] {
  const { paymentAudits, adminAudits = [], categoryFilter = 'all' } = params;
  const items: ManualActivityLogItem[] = [];
  const seenKeys = new Set<string>();

  for (const a of paymentAudits) {
    const action: ManualActivityLogItem['action'] =
      a.action === 'manual_order_created' ||
      a.action === 'manual_mark_paid' ||
      a.action === 'manual_order_reversed'
        ? a.action
        : 'manual_mark_paid';
    const orderCat: 'plan' | 'recharge' | 'all' =
      a.orderCategory === 'plan' || a.orderCategory === 'recharge'
        ? a.orderCategory
        : (a.reference || '').startsWith('MAN-PL')
          ? 'plan'
          : (a.reference || '').startsWith('MAN-PK') || (a.reference || '').startsWith('MAN-TP')
            ? 'recharge'
            : 'all';

    if (categoryFilter !== 'all' && orderCat !== 'all' && orderCat !== categoryFilter) {
      continue;
    }

    const tsMs = extractRecordTimestampMs(a.createdAt) ?? 0;
    const dedupeKey = `${action}:${a.purchaseId || a.reference}:${Math.floor(tsMs / 10000)}`;
    seenKeys.add(dedupeKey);

    items.push({
      id: `pa_${a.id}`,
      action,
      actionLabelBn: getManualActionLabelBn(action),
      orderCategory: orderCat,
      actorName: (a.adminName || 'সুপার অ্যাডমিন').trim(),
      actorEmail: (a.adminEmail || '').trim(),
      merchantName: (a.userName || 'মার্চেন্ট').trim(),
      reference: (a.reference || a.purchaseId || '').trim(),
      amountBdt: Number.isFinite(Number(a.amountBdt)) ? Number(a.amountBdt) : null,
      smsCount: Number.isFinite(Number(a.smsCount)) ? Number(a.smsCount) : null,
      paymentMethod: a.paymentMethod ? String(a.paymentMethod).trim() : null,
      trxId: a.trxId ? String(a.trxId).trim() : null,
      reason: (a.note || a.reason || '').trim(),
      timestampMs: tsMs,
    });
  }

  for (const adm of adminAudits) {
    if (
      adm.action !== 'manual_order_created' &&
      adm.action !== 'manual_mark_paid' &&
      adm.action !== 'manual_order_reversed'
    ) {
      continue;
    }
    const tsMs = extractRecordTimestampMs(adm.createdAt) ?? 0;
    const ref = (adm.targetLabel || adm.targetId || '').trim();
    const dedupeKey = `${adm.action}:${adm.targetId || ref}:${Math.floor(tsMs / 10000)}`;
    if (seenKeys.has(dedupeKey)) continue;
    seenKeys.add(dedupeKey);

    const orderCat: 'plan' | 'recharge' | 'all' = ref.startsWith('MAN-PL')
      ? 'plan'
      : ref.startsWith('MAN-PK') || ref.startsWith('MAN-TP')
        ? 'recharge'
        : 'all';
    if (categoryFilter !== 'all' && orderCat !== 'all' && orderCat !== categoryFilter) {
      continue;
    }

    items.push({
      id: `aa_${adm.id}`,
      action: adm.action,
      actionLabelBn: getManualActionLabelBn(adm.action),
      orderCategory: orderCat,
      actorName: (adm.adminName || 'সুপার অ্যাডমিন').trim(),
      actorEmail: (adm.adminEmail || adm.actorEmailMasked || '').trim(),
      merchantName: (adm.detailBn || 'মার্চেন্ট').split('-এর')[0]?.trim() || 'মার্চেন্ট',
      reference: ref,
      amountBdt: null,
      smsCount: null,
      paymentMethod: null,
      trxId: null,
      reason: (adm.reason || adm.detailBn || '').trim(),
      timestampMs: tsMs,
    });
  }

  return items.sort((a, b) => b.timestampMs - a.timestampMs || b.id.localeCompare(a.id));
}
