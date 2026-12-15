import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Check, Plus, Search, User, X } from 'lucide-react';
import { adminCreateManualOrderApi } from '../../services/firestoreService';
import type { PlanRecord, RechargePackageRecord, UserProfile } from '../../types/models';
import { getPlanChangeLabelBn, type PlanChangeKind } from '../../utils/adminAccountingRules';
import {
  computeAutoAmountForManualOrder,
  filterMerchantsForManualOrder,
  generateManualIdempotencyKey,
  MANUAL_PAYMENT_METHODS,
  suggestPlanChangeTypeForMerchant,
  validateManualOrderInput,
  type ManualOrderKind,
  type ManualPaymentMethod,
  type ValidatedManualOrderPayload,
} from '../../utils/adminManualOrderRules';
import { formatBdtAmount } from '../../utils/paymentClientUtils';
import { formatNumber } from '../../utils/smsUtils';
import { Modal } from '../Modal';
import { useOffline } from '../OfflineContext';
import {
  AdminActionButton,
  AdminConfirmDialog,
  AdminSegmentedControl,
} from './AdminActionUI';

interface AdminManualOrderModalProps {
  open: boolean;
  defaultCategory: 'plan' | 'recharge';
  users: UserProfile[];
  plans: PlanRecord[];
  rechargePackages: RechargePackageRecord[];
  topUpRateBdt: number;
  tenantId?: string | null;
  onClose: () => void;
  onShowToast?: (msg: string, type?: 'success' | 'error') => void;
}

const PLAN_CHANGE_OPTIONS: ReadonlyArray<{ value: PlanChangeKind; label: string }> = [
  { value: 'new', label: 'নতুন' },
  { value: 'renew', label: 'রিনিউ' },
  { value: 'upgrade', label: 'আপগ্রেড' },
  { value: 'downgrade', label: 'ডাউনগ্রেড' },
];

export function AdminManualOrderModal({
  open,
  defaultCategory,
  users,
  plans,
  rechargePackages,
  topUpRateBdt,
  tenantId = null,
  onClose,
  onShowToast,
}: AdminManualOrderModalProps) {
  const { isOnline, getBlockedMessage } = useOffline();

  const activePlans = useMemo(
    () => plans.filter((p) => p.isActive !== false),
    [plans]
  );
  const selectablePlans = activePlans.length > 0 ? activePlans : plans;

  const activePackages = useMemo(
    () => rechargePackages.filter((p) => p.isActive !== false),
    [rechargePackages]
  );
  const selectablePackages = activePackages.length > 0 ? activePackages : rechargePackages;

  const [category, setCategory] = useState<'plan' | 'recharge'>(defaultCategory);
  const [rechargeMode, setRechargeMode] = useState<'package' | 'topup'>(
    selectablePackages.length > 0 ? 'package' : 'topup'
  );

  const [merchantSearch, setMerchantSearch] = useState('');
  const [selectedUserId, setSelectedUserId] = useState('');

  const [selectedPlanId, setSelectedPlanId] = useState('');
  const [planChangeType, setPlanChangeType] = useState<PlanChangeKind>('new');
  const [selectedPackageId, setSelectedPackageId] = useState('');
  const [smsCount, setSmsCount] = useState('500');

  const [amountBdt, setAmountBdt] = useState('');
  const [priceOverrideReason, setPriceOverrideReason] = useState('');
  const [paymentMethod, setPaymentMethod] = useState<ManualPaymentMethod>('bKash');
  const [trxId, setTrxId] = useState('');
  const [note, setNote] = useState('');

  const [idempotencyKey, setIdempotencyKey] = useState('');
  const [formErr, setFormErr] = useState<string | null>(null);
  const [confirmPayload, setConfirmPayload] = useState<ValidatedManualOrderPayload | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const inFlightRef = useRef(false);

  // Reset cleanly whenever modal opens
  useEffect(() => {
    if (!open) return;
    const initPlan = selectablePlans[0] ?? null;
    const initPkg = selectablePackages[0] ?? null;
    const initRechargeMode: 'package' | 'topup' = initPkg ? 'package' : 'topup';

    setCategory(defaultCategory);
    setRechargeMode(initRechargeMode);
    setMerchantSearch('');
    setSelectedUserId('');
    setSelectedPlanId(initPlan?.id ?? '');
    setPlanChangeType('new');
    setSelectedPackageId(initPkg?.id ?? '');
    setSmsCount('500');
    setPriceOverrideReason('');
    setPaymentMethod('bKash');
    setTrxId('');
    setNote('');
    setFormErr(null);
    setConfirmPayload(null);
    setSubmitting(false);
    inFlightRef.current = false;
    setIdempotencyKey(generateManualIdempotencyKey());

    const initOrderType: ManualOrderKind =
      defaultCategory === 'plan' ? 'plan' : initRechargeMode;
    const auto = computeAutoAmountForManualOrder({
      orderType: initOrderType,
      plan: initPlan,
      pkg: initPkg,
      smsCount: 500,
      topUpRateBdt,
    });
    setAmountBdt(auto.defaultAmountBdt > 0 ? String(auto.defaultAmountBdt) : '');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, defaultCategory]);

  const orderType: ManualOrderKind = category === 'plan' ? 'plan' : rechargeMode;

  const filteredMerchants = useMemo(
    () => filterMerchantsForManualOrder(users, merchantSearch),
    [users, merchantSearch]
  );

  const selectedMerchant = useMemo(
    () => users.find((u) => u.uid === selectedUserId) ?? null,
    [users, selectedUserId]
  );

  const selectedPlan = useMemo(
    () => selectablePlans.find((p) => p.id === selectedPlanId) ?? null,
    [selectablePlans, selectedPlanId]
  );

  const selectedPackage = useMemo(
    () => selectablePackages.find((p) => p.id === selectedPackageId) ?? null,
    [selectablePackages, selectedPackageId]
  );

  // Auto-suggest plan change type when merchant or plan changes
  useEffect(() => {
    if (!open || category !== 'plan') return;
    setPlanChangeType(
      suggestPlanChangeTypeForMerchant(selectedMerchant, selectedPlan, plans)
    );
  }, [open, category, selectedMerchant, selectedPlan, plans]);

  const autoCalc = useMemo(
    () =>
      computeAutoAmountForManualOrder({
        orderType,
        plan: selectedPlan,
        pkg: selectedPackage,
        smsCount: Number(smsCount),
        topUpRateBdt,
      }),
    [orderType, selectedPlan, selectedPackage, smsCount, topUpRateBdt]
  );

  // Sync auto-filled amount when item or order type changes
  useEffect(() => {
    if (!open) return;
    setAmountBdt(autoCalc.defaultAmountBdt > 0 ? String(autoCalc.defaultAmountBdt) : '');
    setPriceOverrideReason('');
  }, [open, orderType, selectedPlanId, selectedPackageId, smsCount, autoCalc.defaultAmountBdt]);

  const numericAmount = Number(String(amountBdt).trim());
  const priceChanged =
    Number.isFinite(numericAmount) &&
    Math.abs(numericAmount - autoCalc.defaultAmountBdt) >= 0.01;

  const handleReviewSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setFormErr(null);

    if (!isOnline) {
      const msg = getBlockedMessage();
      setFormErr(msg);
      onShowToast?.(msg, 'error');
      return;
    }

    const validated = validateManualOrderInput(
      {
        userId: selectedUserId,
        orderType,
        planId: orderType === 'plan' ? selectedPlanId : null,
        planChangeType: orderType === 'plan' ? planChangeType : undefined,
        packageId: orderType === 'package' ? selectedPackageId : null,
        smsCount: orderType === 'topup' ? smsCount : undefined,
        amountBdt,
        priceOverrideReason: priceChanged ? priceOverrideReason : null,
        paymentMethod,
        trxId,
        note,
        idempotencyKey,
      },
      {
        plans,
        packages: rechargePackages,
        topUpRateBdt,
      }
    );

    if (!validated.ok) {
      setFormErr(validated.errorBn);
      return;
    }

    setConfirmPayload(validated.data);
  };

  const handleConfirmCreate = async () => {
    if (!confirmPayload || inFlightRef.current) return;
    if (!isOnline) {
      const msg = getBlockedMessage();
      setFormErr(msg);
      setConfirmPayload(null);
      onShowToast?.(msg, 'error');
      return;
    }

    inFlightRef.current = true;
    setSubmitting(true);
    setFormErr(null);
    try {
      const res = await adminCreateManualOrderApi(
        {
          userId: confirmPayload.userId,
          orderType: confirmPayload.orderType,
          planId: confirmPayload.planId,
          planChangeType: confirmPayload.planChangeType ?? undefined,
          packageId: confirmPayload.packageId,
          smsCount: confirmPayload.smsCount,
          amountBdt: confirmPayload.amountBdt,
          priceOverrideReason: confirmPayload.priceOverrideReason,
          paymentMethod: confirmPayload.paymentMethod,
          trxId: confirmPayload.trxId,
          note: confirmPayload.note,
          idempotencyKey: confirmPayload.idempotencyKey,
        },
        {
          plans,
          packages: rechargePackages,
          topUpRateBdt,
          tenantId,
        }
      );
      setConfirmPayload(null);
      onShowToast?.(res.message, 'success');
      onClose();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'ম্যানুয়াল অর্ডার তৈরি করা যায়নি।';
      setFormErr(msg);
      setConfirmPayload(null);
      onShowToast?.(msg, 'error');
    } finally {
      inFlightRef.current = false;
      setSubmitting(false);
    }
  };

  const confirmItemLabel = confirmPayload
    ? confirmPayload.orderType === 'plan'
      ? `${confirmPayload.planName} (${getPlanChangeLabelBn(confirmPayload.planChangeType ?? 'new')})`
      : confirmPayload.orderType === 'package'
        ? `${confirmPayload.packageName} (প্যাকেজ)`
        : 'কাস্টম SMS টপ-আপ'
    : '';

  return (
    <>
      <Modal
        open={open}
        title="ম্যানুয়াল অর্ডার তৈরি করুন"
        onClose={() => !submitting && onClose()}
      >
        <form
          onSubmit={handleReviewSubmit}
          data-testid="manual-order-form"
          className="space-y-4"
          noValidate
        >
          {/* 1. Category Switch (Plan vs Recharge) */}
          <div className="space-y-1.5">
            <span className="block text-sm font-semibold text-[#1A2E2A] dark:text-[#E5EFEA]">
              অর্ডারের ধরন
            </span>
            <AdminSegmentedControl<'plan' | 'recharge'>
              ariaLabel="অর্ডারের ধরন"
              value={category}
              onChange={(next) => {
                setCategory(next);
                setFormErr(null);
              }}
              options={[
                { value: 'plan', label: 'প্ল্যান', testId: 'manual-order-cat-plan' },
                { value: 'recharge', label: 'রিচার্জ', testId: 'manual-order-cat-recharge' },
              ]}
            />
          </div>

          {/* 2. Merchant Selector (Search by name / mobile / email) */}
          <div className="space-y-2">
            <label
              htmlFor="manual-merchant-search"
              className="block text-sm font-semibold text-[#1A2E2A] dark:text-[#E5EFEA]"
            >
              মার্চেন্ট নির্বাচন করুন
            </label>
            <div className="relative">
              <Search className="w-4 h-4 text-[#5C6B66] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                id="manual-merchant-search"
                type="search"
                value={merchantSearch}
                onChange={(e) => setMerchantSearch(e.target.value)}
                placeholder="নাম, মোবাইল বা ইমেইল লিখে খুঁজুন"
                data-testid="manual-order-merchant-search"
                className="w-full min-h-[44px] pl-10 pr-10 py-2 rounded-xl border border-[#D8D1C5] dark:border-[#24544B] bg-white dark:bg-[#0F2723] text-sm text-[#1A2E2A] dark:text-[#F4F7F5] focus:outline-none focus:border-[#0E6B5C]"
              />
              {merchantSearch && (
                <button
                  type="button"
                  onClick={() => setMerchantSearch('')}
                  aria-label="খোঁজা মুছুন"
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 w-8 h-8 rounded-lg flex items-center justify-center text-[#5C6B66] hover:text-[#1A2E2A] cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              )}
            </div>

            {selectedMerchant && (
              <div
                data-testid="manual-order-selected-merchant"
                className="flex items-center justify-between gap-2 px-3.5 py-2.5 rounded-xl bg-[#EAF4F2] dark:bg-[#143B34] border border-[#0E6B5C]/40 text-xs"
              >
                <div className="min-w-0">
                  <div data-no-translate="true" className="font-bold text-[#122622] dark:text-[#F4F7F5] truncate">
                    {selectedMerchant.name}
                  </div>
                  <div data-no-translate="true" className="text-[#44544F] dark:text-[#B9CFC8] truncate tabular-nums">
                    {[selectedMerchant.phone, selectedMerchant.email].filter(Boolean).join(' · ')}
                    {' · '}ব্যালেন্স {formatNumber(selectedMerchant.smsBalance)} SMS
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setSelectedUserId('')}
                  aria-label="মার্চেন্ট পরিবর্তন"
                  className="text-xs font-bold text-[#0E6B5C] dark:text-[#5EEAD4] hover:underline shrink-0 cursor-pointer"
                >
                  বদলান
                </button>
              </div>
            )}

            {!selectedMerchant && (
              <div className="max-h-44 overflow-y-auto rounded-xl border border-[#E5DED3] dark:border-[#24544B] divide-y divide-[#EFE9DF] dark:divide-[#1F453E] bg-white dark:bg-[#0F2723]">
                {filteredMerchants.length === 0 ? (
                  <div className="p-3.5 text-center text-xs font-semibold text-[#5C6B66] dark:text-[#9BB5AE]">
                    কোনো মার্চেন্ট পাওয়া যায়নি।
                  </div>
                ) : (
                  filteredMerchants.slice(0, 30).map((m) => (
                    <button
                      key={m.uid}
                      type="button"
                      data-testid={`manual-order-merchant-opt-${m.uid}`}
                      onClick={() => {
                        setSelectedUserId(m.uid);
                        setFormErr(null);
                      }}
                      className="w-full px-3.5 py-2.5 text-left flex items-center justify-between gap-2 hover:bg-[#FAF6F0] dark:hover:bg-[#173630] transition-colors cursor-pointer"
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <User className="w-4 h-4 text-[#0E6B5C] shrink-0" aria-hidden="true" />
                        <div className="min-w-0">
                          <div data-no-translate="true" className="text-sm font-bold text-[#1A2E2A] dark:text-[#F4F7F5] truncate">
                            {m.name}
                          </div>
                          <div data-no-translate="true" className="text-xs text-[#5C6B66] dark:text-[#9BB5AE] truncate">
                            {[m.phone, m.email].filter(Boolean).join(' · ') || '—'}
                          </div>
                        </div>
                      </div>
                      <div className="text-right shrink-0 tabular-nums text-xs">
                        <div className="font-bold text-[#0E6B5C] dark:text-[#5EEAD4]">
                          {formatNumber(m.smsBalance)} SMS
                        </div>
                        {m.planName && (
                          <div data-no-translate="true" className="text-[#5C6B66] dark:text-[#9BB5AE]">
                            {m.planName}
                          </div>
                        )}
                      </div>
                    </button>
                  ))
                )}
              </div>
            )}
          </div>

          {/* 3. Plan OR Recharge Details */}
          {category === 'plan' ? (
            <div className="space-y-3.5">
              <div className="space-y-1.5">
                <label
                  htmlFor="manual-plan-select"
                  className="block text-sm font-semibold text-[#1A2E2A] dark:text-[#E5EFEA]"
                >
                  প্ল্যান
                </label>
                <select
                  id="manual-plan-select"
                  value={selectedPlanId}
                  data-testid="manual-order-plan-select"
                  onChange={(e) => {
                    setSelectedPlanId(e.target.value);
                    setFormErr(null);
                  }}
                  className="w-full min-h-[44px] px-3.5 py-2 rounded-xl border border-[#D8D1C5] dark:border-[#24544B] bg-white dark:bg-[#0F2723] text-sm font-semibold text-[#1A2E2A] dark:text-[#F4F7F5] focus:outline-none focus:border-[#0E6B5C]"
                >
                  <option value="">প্ল্যান নির্বাচন করুন</option>
                  {selectablePlans.map((pl) => (
                    <option key={pl.id} value={pl.id}>
                      {pl.name} — {formatNumber(pl.smsCount)} SMS · ৳{formatBdtAmount(pl.priceBdt)}
                    </option>
                  ))}
                </select>
              </div>

              <div className="space-y-1.5">
                <span className="block text-sm font-semibold text-[#1A2E2A] dark:text-[#E5EFEA]">
                  প্ল্যানের ধরন
                </span>
                <AdminSegmentedControl<PlanChangeKind>
                  ariaLabel="প্ল্যান পরিবর্তনের ধরন"
                  value={planChangeType}
                  onChange={setPlanChangeType}
                  options={PLAN_CHANGE_OPTIONS.map((o) => ({
                    value: o.value,
                    label: o.label,
                    testId: `manual-plan-change-${o.value}`,
                  }))}
                />
              </div>
            </div>
          ) : (
            <div className="space-y-3.5">
              <div className="space-y-1.5">
                <span className="block text-sm font-semibold text-[#1A2E2A] dark:text-[#E5EFEA]">
                  রিচার্জের ধরন
                </span>
                <AdminSegmentedControl<'package' | 'topup'>
                  ariaLabel="রিচার্জের ধরন"
                  value={rechargeMode}
                  onChange={(next) => {
                    setRechargeMode(next);
                    setFormErr(null);
                  }}
                  options={[
                    { value: 'package', label: 'প্যাকেজ', testId: 'manual-recharge-mode-package' },
                    { value: 'topup', label: 'টপ-আপ (SMS)', testId: 'manual-recharge-mode-topup' },
                  ]}
                />
              </div>

              {rechargeMode === 'package' ? (
                <div className="space-y-1.5">
                  <label
                    htmlFor="manual-package-select"
                    className="block text-sm font-semibold text-[#1A2E2A] dark:text-[#E5EFEA]"
                  >
                    রিচার্জ প্যাকেজ
                  </label>
                  <select
                    id="manual-package-select"
                    value={selectedPackageId}
                    data-testid="manual-order-package-select"
                    onChange={(e) => {
                      setSelectedPackageId(e.target.value);
                      setFormErr(null);
                    }}
                    className="w-full min-h-[44px] px-3.5 py-2 rounded-xl border border-[#D8D1C5] dark:border-[#24544B] bg-white dark:bg-[#0F2723] text-sm font-semibold text-[#1A2E2A] dark:text-[#F4F7F5] focus:outline-none focus:border-[#0E6B5C]"
                  >
                    <option value="">প্যাকেজ নির্বাচন করুন</option>
                    {selectablePackages.map((pk) => (
                      <option key={pk.id} value={pk.id}>
                        {pk.name} — {formatNumber(pk.smsCount)} SMS · ৳{formatBdtAmount(pk.priceBdt)}
                      </option>
                    ))}
                  </select>
                </div>
              ) : (
                <div className="space-y-1.5">
                  <label
                    htmlFor="manual-sms-count"
                    className="block text-sm font-semibold text-[#1A2E2A] dark:text-[#E5EFEA]"
                  >
                    SMS সংখ্যা
                  </label>
                  <input
                    id="manual-sms-count"
                    type="number"
                    inputMode="numeric"
                    min={1}
                    step={1}
                    value={smsCount}
                    data-testid="manual-order-sms-input"
                    onChange={(e) => {
                      setSmsCount(e.target.value);
                      setFormErr(null);
                    }}
                    placeholder="500"
                    className="w-full min-h-[44px] px-3.5 py-2 rounded-xl border border-[#D8D1C5] dark:border-[#24544B] bg-white dark:bg-[#0F2723] font-mono text-sm font-bold tabular-nums text-[#1A2E2A] dark:text-[#F4F7F5] focus:outline-none focus:border-[#0E6B5C]"
                  />
                </div>
              )}
            </div>
          )}

          {/* 4. Amount (Auto-filled, editable with reason required if changed) */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <label
                  htmlFor="manual-amount-bdt"
                  className="text-sm font-semibold text-[#1A2E2A] dark:text-[#E5EFEA]"
                >
                  টাকার পরিমাণ (৳)
                </label>
                {autoCalc.defaultAmountBdt > 0 && (
                  <span className="text-xs font-semibold text-[#5C6B66] dark:text-[#9BB5AE] tabular-nums">
                    নির্ধারিত ৳{formatBdtAmount(autoCalc.defaultAmountBdt)}
                  </span>
                )}
              </div>
              <input
                id="manual-amount-bdt"
                type="number"
                inputMode="decimal"
                min={0}
                step="any"
                value={amountBdt}
                data-testid="manual-order-amount-input"
                onChange={(e) => {
                  setAmountBdt(e.target.value);
                  setFormErr(null);
                }}
                placeholder="0"
                className="w-full min-h-[44px] px-3.5 py-2 rounded-xl border border-[#D8D1C5] dark:border-[#24544B] bg-white dark:bg-[#0F2723] font-mono text-sm font-bold tabular-nums text-[#0E6B5C] dark:text-[#5EEAD4] focus:outline-none focus:border-[#0E6B5C]"
              />
            </div>

            <div className="space-y-1.5">
              <label
                htmlFor="manual-payment-method"
                className="block text-sm font-semibold text-[#1A2E2A] dark:text-[#E5EFEA]"
              >
                পেমেন্ট মাধ্যম
              </label>
              <select
                id="manual-payment-method"
                value={paymentMethod}
                data-testid="manual-order-method-select"
                onChange={(e) => setPaymentMethod(e.target.value as ManualPaymentMethod)}
                className="w-full min-h-[44px] px-3.5 py-2 rounded-xl border border-[#D8D1C5] dark:border-[#24544B] bg-white dark:bg-[#0F2723] text-sm font-semibold text-[#1A2E2A] dark:text-[#F4F7F5] focus:outline-none focus:border-[#0E6B5C]"
              >
                {MANUAL_PAYMENT_METHODS.map((m) => (
                  <option key={m} value={m}>
                    {m}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {priceChanged && (
            <div className="space-y-1.5">
              <label
                htmlFor="manual-price-override-reason"
                className="block text-sm font-semibold text-[#9A5E06] dark:text-[#FCD34D]"
              >
                দাম পরিবর্তনের কারণ (আবশ্যক)
              </label>
              <input
                id="manual-price-override-reason"
                type="text"
                maxLength={200}
                required
                value={priceOverrideReason}
                data-testid="manual-order-price-reason-input"
                onChange={(e) => {
                  setPriceOverrideReason(e.target.value);
                  setFormErr(null);
                }}
                placeholder="যেমন: বিশেষ ছাড় বা কর্পোরেট চুক্তি"
                className="w-full min-h-[44px] px-3.5 py-2 rounded-xl border border-[#E9A426] bg-[#FFFDF8] dark:bg-[#2A2210] text-sm text-[#1A2E2A] dark:text-[#F4F7F5] focus:outline-none focus:border-[#9A5E06]"
              />
            </div>
          )}

          {/* 5. TrxID (optional) + Note */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            <div className="space-y-1.5">
              <label
                htmlFor="manual-trx-id"
                className="block text-sm font-semibold text-[#1A2E2A] dark:text-[#E5EFEA]"
              >
                TrxID (ঐচ্ছিক)
              </label>
              <input
                id="manual-trx-id"
                type="text"
                maxLength={64}
                value={trxId}
                data-testid="manual-order-trx-input"
                onChange={(e) => setTrxId(e.target.value)}
                placeholder="যেমন: BKA9X21L"
                className="w-full min-h-[44px] px-3.5 py-2 rounded-xl border border-[#D8D1C5] dark:border-[#24544B] bg-white dark:bg-[#0F2723] font-mono text-sm text-[#1A2E2A] dark:text-[#F4F7F5] focus:outline-none focus:border-[#0E6B5C]"
              />
            </div>

            <div className="space-y-1.5">
              <label
                htmlFor="manual-note"
                className="block text-sm font-semibold text-[#1A2E2A] dark:text-[#E5EFEA]"
              >
                নোট (ঐচ্ছিক)
              </label>
              <input
                id="manual-note"
                type="text"
                maxLength={240}
                value={note}
                data-testid="manual-order-note-input"
                onChange={(e) => setNote(e.target.value)}
                placeholder="পেমেন্টের বিবরণ"
                className="w-full min-h-[44px] px-3.5 py-2 rounded-xl border border-[#D8D1C5] dark:border-[#24544B] bg-white dark:bg-[#0F2723] text-sm text-[#1A2E2A] dark:text-[#F4F7F5] focus:outline-none focus:border-[#0E6B5C]"
              />
            </div>
          </div>

          {formErr && (
            <div
              role="alert"
              data-testid="manual-order-error"
              className="rounded-xl bg-[#FDF2F2] dark:bg-[#331B1B] border border-[#F5C6C6] dark:border-[#863838] px-3.5 py-2.5 text-sm font-medium text-[#9B1C1C] dark:text-[#FECACA]"
            >
              {formErr}
            </div>
          )}

          <div className="flex flex-wrap items-center justify-end gap-2.5 pt-2 border-t border-[#ECE5DA] dark:border-[#24544B]">
            <AdminActionButton variant="quiet" disabled={submitting} onClick={onClose}>
              বাতিল
            </AdminActionButton>
            <AdminActionButton
              type="submit"
              variant="primary"
              icon={<Plus />}
              disabled={submitting}
              data-testid="manual-order-review-btn"
            >
              অর্ডার নিশ্চিত করুন
            </AdminActionButton>
          </div>
        </form>
      </Modal>

      {/* Final Confirmation Dialog Before Crediting */}
      <AdminConfirmDialog
        open={confirmPayload !== null}
        title="ম্যানুয়াল অর্ডার ক্রেডিট করবেন?"
        tone="primary"
        confirmLabel="নিশ্চিত করে ক্রেডিট করুন"
        loadingLabel="ক্রেডিট হচ্ছে..."
        cancelLabel="ফিরে যান"
        confirmTestId="confirm-manual-order-btn"
        loading={submitting}
        onClose={() => !submitting && setConfirmPayload(null)}
        onConfirm={() => void handleConfirmCreate()}
        description={
          confirmPayload && selectedMerchant ? (
            <div className="space-y-2.5">
              <p className="text-sm text-[#1A2E2A] dark:text-[#E5EFEA]">
                নিচের তথ্য যাচাই করুন। নিশ্চিত করলে মার্চেন্টের অ্যাকাউন্টে একবারই SMS যোগ হবে এবং
                ম্যানুয়াল অডিট লগে সংরক্ষিত থাকবে।
              </p>
              <dl className="rounded-xl bg-[#FAF6F0] dark:bg-[#0F2723] border border-[#E5DED3] dark:border-[#24544B] p-3.5 space-y-1.5 text-xs tabular-nums">
                <div className="flex items-center justify-between gap-2">
                  <dt className="text-[#5C6B66] dark:text-[#9BB5AE]">মার্চেন্ট</dt>
                  <dd data-no-translate="true" className="font-bold text-[#1A2E2A] dark:text-[#F4F7F5]">
                    {selectedMerchant.name}
                  </dd>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <dt className="text-[#5C6B66] dark:text-[#9BB5AE]">আইটেম</dt>
                  <dd data-no-translate="true" className="font-bold text-[#1A2E2A] dark:text-[#F4F7F5]">
                    {confirmItemLabel}
                  </dd>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <dt className="text-[#5C6B66] dark:text-[#9BB5AE]">যোগকৃত SMS</dt>
                  <dd className="font-bold text-[#0E6B5C] dark:text-[#5EEAD4]">
                    +{formatNumber(confirmPayload.smsCount)} SMS
                  </dd>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <dt className="text-[#5C6B66] dark:text-[#9BB5AE]">পরিমাণ</dt>
                  <dd className="font-bold text-[#1A2E2A] dark:text-[#F4F7F5]">
                    ৳{formatBdtAmount(confirmPayload.amountBdt)}
                  </dd>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <dt className="text-[#5C6B66] dark:text-[#9BB5AE]">পেমেন্ট মাধ্যম</dt>
                  <dd className="font-bold text-[#1A2E2A] dark:text-[#F4F7F5]">
                    {confirmPayload.paymentMethod}
                    {confirmPayload.trxId ? ` · ${confirmPayload.trxId}` : ''}
                  </dd>
                </div>
                {confirmPayload.priceOverrideReason && (
                  <div className="flex items-start justify-between gap-2 pt-1 border-t border-[#E5DED3] dark:border-[#24544B]">
                    <dt className="text-[#9A5E06] dark:text-[#FCD34D] shrink-0">দাম পরিবর্তনের কারণ</dt>
                    <dd className="font-semibold text-[#1A2E2A] dark:text-[#F4F7F5] text-right">
                      {confirmPayload.priceOverrideReason}
                    </dd>
                  </div>
                )}
                {confirmPayload.note && (
                  <div className="flex items-start justify-between gap-2">
                    <dt className="text-[#5C6B66] dark:text-[#9BB5AE] shrink-0">নোট</dt>
                    <dd className="font-semibold text-[#1A2E2A] dark:text-[#F4F7F5] text-right">
                      {confirmPayload.note}
                    </dd>
                  </div>
                )}
              </dl>
              <div className="flex items-center gap-1.5 text-[11px] font-semibold text-[#0E6B5C] dark:text-[#5EEAD4]">
                <Check className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                <span>ম্যানুয়াল অর্ডার মুছে ফেলা যাবে না; সংশোধনে রিভার্স এন্ট্রি ব্যবহার করতে হবে।</span>
              </div>
            </div>
          ) : null
        }
      />
    </>
  );
}
