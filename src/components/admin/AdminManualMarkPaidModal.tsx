import React, { useEffect, useMemo, useRef, useState } from 'react';
import { CheckCircle2, Search, User } from 'lucide-react';
import { markPurchasePaidManually } from '../../services/firestoreService';
import type { PurchaseRecord, UserProfile } from '../../types/models';
import {
  filterMerchantsForManualOrder,
  MANUAL_PAYMENT_METHODS,
  validateManualMarkPaidInput,
  type ManualPaymentMethod,
} from '../../utils/adminManualOrderRules';
import { formatBdtAmount } from '../../utils/paymentClientUtils';
import { formatNumber } from '../../utils/smsUtils';
import { Modal } from '../Modal';
import { useOffline } from '../OfflineContext';
import { AdminActionButton, AdminConfirmDialog } from './AdminActionUI';

interface AdminManualMarkPaidModalProps {
  purchase: PurchaseRecord | null;
  users: UserProfile[];
  onClose: () => void;
  onShowToast?: (msg: string, type?: 'success' | 'error') => void;
}

export function AdminManualMarkPaidModal({
  purchase,
  users,
  onClose,
  onShowToast,
}: AdminManualMarkPaidModalProps) {
  const { isOnline, getBlockedMessage } = useOffline();

  const [paymentMethod, setPaymentMethod] = useState<ManualPaymentMethod>('bKash');
  const [trxId, setTrxId] = useState('');
  const [note, setNote] = useState('');
  const [merchantSearch, setMerchantSearch] = useState('');
  const [targetUserId, setTargetUserId] = useState('');
  const [formErr, setFormErr] = useState<string | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const inFlightRef = useRef(false);

  const needsMerchantPicker = Boolean(purchase && !purchase.userId);

  // Reset on purchase open and auto-match merchant by buyerEmail / buyerPhone if guest order
  useEffect(() => {
    if (!purchase) return;
    setPaymentMethod('bKash');
    setTrxId(purchase.submittedTrxId || purchase.transactionId || '');
    setNote('');
    setFormErr(null);
    setConfirmOpen(false);
    setSaving(false);
    inFlightRef.current = false;

    if (purchase.userId) {
      setTargetUserId(purchase.userId);
      setMerchantSearch('');
      return;
    }

    const buyerEmailLower = (purchase.buyerEmail || purchase.userEmail || '').trim().toLowerCase();
    const buyerPhoneDigits = (purchase.buyerPhone || '').replace(/\D/g, '').slice(-10);
    const matched =
      users.find(
        (u) =>
          u.role === 'customer' &&
          ((buyerEmailLower && (u.email || '').toLowerCase() === buyerEmailLower) ||
            (buyerPhoneDigits.length >= 10 &&
              (u.phone || '').replace(/\D/g, '').slice(-10) === buyerPhoneDigits))
      ) ?? null;

    setTargetUserId(matched?.uid ?? '');
    setMerchantSearch(matched ? '' : purchase.buyerEmail || purchase.buyerPhone || '');
  }, [purchase, users]);

  const filteredMerchants = useMemo(
    () => filterMerchantsForManualOrder(users, merchantSearch),
    [users, merchantSearch]
  );

  const linkedMerchant = useMemo(
    () => users.find((u) => u.uid === (purchase?.userId || targetUserId)) ?? null,
    [users, purchase, targetUserId]
  );

  const handleReview = (e: React.FormEvent) => {
    e.preventDefault();
    if (!purchase) return;
    setFormErr(null);

    if (!isOnline) {
      const msg = getBlockedMessage();
      setFormErr(msg);
      onShowToast?.(msg, 'error');
      return;
    }

    if (needsMerchantPicker && !targetUserId) {
      setFormErr('অতিথি অর্ডার পেইড চিহ্নিত করতে নিবন্ধিত মার্চেন্ট নির্বাচন করুন।');
      return;
    }

    const parsed = validateManualMarkPaidInput({
      paymentMethod,
      trxId,
      note,
      targetUserId: needsMerchantPicker ? targetUserId : null,
    });
    if (!parsed.ok) {
      setFormErr(parsed.errorBn);
      return;
    }

    setConfirmOpen(true);
  };

  const handleConfirm = async () => {
    if (!purchase || inFlightRef.current) return;
    if (!isOnline) {
      const msg = getBlockedMessage();
      setFormErr(msg);
      setConfirmOpen(false);
      onShowToast?.(msg, 'error');
      return;
    }

    inFlightRef.current = true;
    setSaving(true);
    setFormErr(null);
    try {
      const res = await markPurchasePaidManually(purchase.id, {
        paymentMethod,
        trxId: trxId.trim() || undefined,
        note: note.trim(),
        targetUserId: needsMerchantPicker ? targetUserId || undefined : undefined,
      });
      setConfirmOpen(false);
      onShowToast?.(res.message, 'success');
      onClose();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'ম্যানুয়াল পেইড চিহ্নিত করা যায়নি।';
      setFormErr(msg);
      setConfirmOpen(false);
      onShowToast?.(msg, 'error');
    } finally {
      inFlightRef.current = false;
      setSaving(false);
    }
  };

  const itemTitle = purchase
    ? purchase.type === 'plan'
      ? purchase.planName || 'প্ল্যান'
      : purchase.type === 'package'
        ? purchase.packageName || purchase.planName || 'প্যাকেজ'
        : 'SMS টপ-আপ'
    : '';

  return (
    <>
      <Modal
        open={purchase !== null}
        title="ম্যানুয়াল পেইড চিহ্নিত করুন"
        onClose={() => !saving && onClose()}
      >
        {purchase && (
          <form
            onSubmit={handleReview}
            data-testid="manual-mark-paid-form"
            className="space-y-4"
            noValidate
          >
            {/* Order Summary */}
            <dl className="rounded-xl bg-[#FAF6F0] dark:bg-[#0F2723] border border-[#E5DED3] dark:border-[#24544B] p-3.5 space-y-1.5 text-xs tabular-nums">
              <div className="flex items-center justify-between gap-2">
                <dt className="text-[#5C6B66] dark:text-[#9BB5AE]">রেফারেন্স</dt>
                <dd className="font-mono font-bold text-[#1A2E2A] dark:text-[#F4F7F5]">
                  {purchase.reference || purchase.id}
                </dd>
              </div>
              <div className="flex items-center justify-between gap-2">
                <dt className="text-[#5C6B66] dark:text-[#9BB5AE]">আইটেম</dt>
                <dd data-no-translate="true" className="font-bold text-[#1A2E2A] dark:text-[#F4F7F5]">
                  {itemTitle} · +{formatNumber(purchase.smsCount)} SMS
                </dd>
              </div>
              <div className="flex items-center justify-between gap-2">
                <dt className="text-[#5C6B66] dark:text-[#9BB5AE]">পরিমাণ</dt>
                <dd className="font-bold text-[#0E6B5C] dark:text-[#5EEAD4]">
                  ৳{formatBdtAmount(purchase.amountBdt)}
                </dd>
              </div>
              <div className="flex items-center justify-between gap-2">
                <dt className="text-[#5C6B66] dark:text-[#9BB5AE]">ক্রেতা</dt>
                <dd data-no-translate="true" className="font-semibold text-[#1A2E2A] dark:text-[#F4F7F5] truncate max-w-[220px]">
                  {purchase.userName || purchase.buyerName || purchase.buyerEmail || 'অতিথি ক্রেতা'}
                </dd>
              </div>
            </dl>

            {/* Guest Order Merchant Picker */}
            {needsMerchantPicker && (
              <div className="space-y-2">
                <label
                  htmlFor="mark-paid-merchant-search"
                  className="block text-sm font-semibold text-[#1A2E2A] dark:text-[#E5EFEA]"
                >
                  ক্রেডিট করার মার্চেন্ট অ্যাকাউন্ট
                </label>
                {linkedMerchant ? (
                  <div className="flex items-center justify-between gap-2 px-3.5 py-2.5 rounded-xl bg-[#EAF4F2] dark:bg-[#143B34] border border-[#0E6B5C]/40 text-xs">
                    <div className="min-w-0">
                      <div data-no-translate="true" className="font-bold text-[#122622] dark:text-[#F4F7F5] truncate">
                        {linkedMerchant.name}
                      </div>
                      <div data-no-translate="true" className="text-[#44544F] dark:text-[#B9CFC8] truncate">
                        {[linkedMerchant.phone, linkedMerchant.email].filter(Boolean).join(' · ')}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => setTargetUserId('')}
                      className="text-xs font-bold text-[#0E6B5C] dark:text-[#5EEAD4] hover:underline shrink-0 cursor-pointer"
                    >
                      বদলান
                    </button>
                  </div>
                ) : (
                  <>
                    <div className="relative">
                      <Search className="w-4 h-4 text-[#5C6B66] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                      <input
                        id="mark-paid-merchant-search"
                        type="search"
                        value={merchantSearch}
                        onChange={(e) => setMerchantSearch(e.target.value)}
                        placeholder="মার্চেন্টের নাম, মোবাইল বা ইমেইল খুঁজুন"
                        className="w-full min-h-[44px] pl-10 pr-3.5 py-2 rounded-xl border border-[#D8D1C5] dark:border-[#24544B] bg-white dark:bg-[#0F2723] text-sm text-[#1A2E2A] dark:text-[#F4F7F5] focus:outline-none focus:border-[#0E6B5C]"
                      />
                    </div>
                    <div className="max-h-36 overflow-y-auto rounded-xl border border-[#E5DED3] dark:border-[#24544B] divide-y divide-[#EFE9DF] dark:divide-[#1F453E] bg-white dark:bg-[#0F2723]">
                      {filteredMerchants.length === 0 ? (
                        <div className="p-3 text-center text-xs font-semibold text-[#5C6B66] dark:text-[#9BB5AE]">
                          কোনো নিবন্ধিত মার্চেন্ট পাওয়া যায়নি।
                        </div>
                      ) : (
                        filteredMerchants.slice(0, 20).map((m) => (
                          <button
                            key={m.uid}
                            type="button"
                            onClick={() => {
                              setTargetUserId(m.uid);
                              setFormErr(null);
                            }}
                            className="w-full px-3 py-2 text-left flex items-center gap-2 hover:bg-[#FAF6F0] dark:hover:bg-[#173630] cursor-pointer"
                          >
                            <User className="w-4 h-4 text-[#0E6B5C] shrink-0" />
                            <div className="min-w-0">
                              <div data-no-translate="true" className="text-xs font-bold text-[#1A2E2A] dark:text-[#F4F7F5] truncate">
                                {m.name}
                              </div>
                              <div data-no-translate="true" className="text-[11px] text-[#5C6B66] dark:text-[#9BB5AE] truncate">
                                {[m.phone, m.email].filter(Boolean).join(' · ')}
                              </div>
                            </div>
                          </button>
                        ))
                      )}
                    </div>
                  </>
                )}
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
              <div className="space-y-1.5">
                <label
                  htmlFor="mark-paid-method"
                  className="block text-sm font-semibold text-[#1A2E2A] dark:text-[#E5EFEA]"
                >
                  পেমেন্ট মাধ্যম
                </label>
                <select
                  id="mark-paid-method"
                  value={paymentMethod}
                  data-testid="mark-paid-method-select"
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

              <div className="space-y-1.5">
                <label
                  htmlFor="mark-paid-trx"
                  className="block text-sm font-semibold text-[#1A2E2A] dark:text-[#E5EFEA]"
                >
                  TrxID (ঐচ্ছিক)
                </label>
                <input
                  id="mark-paid-trx"
                  type="text"
                  maxLength={64}
                  value={trxId}
                  data-testid="mark-paid-trx-input"
                  onChange={(e) => setTrxId(e.target.value)}
                  placeholder="যেমন: BKA9X21L"
                  className="w-full min-h-[44px] px-3.5 py-2 rounded-xl border border-[#D8D1C5] dark:border-[#24544B] bg-white dark:bg-[#0F2723] font-mono text-sm text-[#1A2E2A] dark:text-[#F4F7F5] focus:outline-none focus:border-[#0E6B5C]"
                />
              </div>
            </div>

            <div className="space-y-1.5">
              <label
                htmlFor="mark-paid-note"
                className="block text-sm font-semibold text-[#1A2E2A] dark:text-[#E5EFEA]"
              >
                নোট / কারণ (আবশ্যক)
              </label>
              <input
                id="mark-paid-note"
                type="text"
                maxLength={240}
                required
                value={note}
                data-testid="mark-paid-note-input"
                onChange={(e) => {
                  setNote(e.target.value);
                  setFormErr(null);
                }}
                placeholder="যেমন: bKash অ্যাপে টাকা যাচাই করা হয়েছে"
                className="w-full min-h-[44px] px-3.5 py-2 rounded-xl border border-[#D8D1C5] dark:border-[#24544B] bg-white dark:bg-[#0F2723] text-sm text-[#1A2E2A] dark:text-[#F4F7F5] focus:outline-none focus:border-[#0E6B5C]"
              />
            </div>

            {formErr && (
              <div
                role="alert"
                className="rounded-xl bg-[#FDF2F2] dark:bg-[#331B1B] border border-[#F5C6C6] dark:border-[#863838] px-3.5 py-2.5 text-sm font-medium text-[#9B1C1C] dark:text-[#FECACA]"
              >
                {formErr}
              </div>
            )}

            <div className="flex flex-wrap items-center justify-end gap-2.5 pt-2 border-t border-[#ECE5DA] dark:border-[#24544B]">
              <AdminActionButton variant="quiet" disabled={saving} onClick={onClose}>
                বাতিল
              </AdminActionButton>
              <AdminActionButton
                type="submit"
                variant="primary"
                icon={<CheckCircle2 />}
                disabled={saving}
                data-testid="mark-paid-review-btn"
              >
                পেইড নিশ্চিত করুন
              </AdminActionButton>
            </div>
          </form>
        )}
      </Modal>

      <AdminConfirmDialog
        open={confirmOpen && purchase !== null}
        title="পেমেন্টটি পেইড হিসেবে ক্রেডিট করবেন?"
        tone="warning"
        confirmLabel="হ্যাঁ, পেইড চিহ্নিত করুন"
        loadingLabel="ক্রেডিট হচ্ছে..."
        cancelLabel="ফিরে যান"
        confirmTestId="confirm-mark-paid-btn"
        loading={saving}
        onClose={() => !saving && setConfirmOpen(false)}
        onConfirm={() => void handleConfirm()}
        description={
          purchase ? (
            <div className="space-y-2 text-sm">
              <p>
                <strong>{purchase.reference || purchase.id}</strong> অর্ডারটি{' '}
                <strong>{paymentMethod}</strong> মাধ্যমে পেইড চিহ্নিত হবে এবং{' '}
                <strong data-no-translate="true">
                  {linkedMerchant?.name || purchase.userName || 'মার্চেন্ট'}
                </strong>
                -এর অ্যাকাউন্টে{' '}
                <strong className="tabular-nums">+{formatNumber(purchase.smsCount)} SMS</strong>{' '}
                একবারই যোগ হবে।
              </p>
              <p className="text-xs text-[#5C6B66] dark:text-[#9BB5AE]">
                নোট: {note.trim()}
              </p>
            </div>
          ) : null
        }
      />
    </>
  );
}
