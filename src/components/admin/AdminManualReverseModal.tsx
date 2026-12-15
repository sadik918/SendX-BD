import React, { useEffect, useRef, useState } from 'react';
import { RotateCcw } from 'lucide-react';
import { adminReverseManualOrderApi } from '../../services/firestoreService';
import type { PurchaseRecord } from '../../types/models';
import { validateManualReverseInput } from '../../utils/adminManualOrderRules';
import { formatBdtAmount } from '../../utils/paymentClientUtils';
import { formatNumber } from '../../utils/smsUtils';
import { Modal } from '../Modal';
import { useOffline } from '../OfflineContext';
import { AdminActionButton, AdminConfirmDialog } from './AdminActionUI';

interface AdminManualReverseModalProps {
  purchase: PurchaseRecord | null;
  onClose: () => void;
  onShowToast?: (msg: string, type?: 'success' | 'error') => void;
}

export function AdminManualReverseModal({
  purchase,
  onClose,
  onShowToast,
}: AdminManualReverseModalProps) {
  const { isOnline, getBlockedMessage } = useOffline();
  const [reason, setReason] = useState('');
  const [formErr, setFormErr] = useState<string | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const inFlightRef = useRef(false);

  useEffect(() => {
    if (!purchase) return;
    setReason('');
    setFormErr(null);
    setConfirmOpen(false);
    setBusy(false);
    inFlightRef.current = false;
  }, [purchase]);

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

    const parsed = validateManualReverseInput({ reason });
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
    setBusy(true);
    setFormErr(null);
    try {
      const res = await adminReverseManualOrderApi(purchase.id, reason.trim());
      setConfirmOpen(false);
      onShowToast?.(res.message, 'success');
      onClose();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'রিভার্স এন্ট্রি তৈরি করা যায়নি।';
      setFormErr(msg);
      setConfirmOpen(false);
      onShowToast?.(msg, 'error');
    } finally {
      inFlightRef.current = false;
      setBusy(false);
    }
  };

  return (
    <>
      <Modal
        open={purchase !== null}
        title="রিভার্স এন্ট্রি তৈরি করুন"
        onClose={() => !busy && onClose()}
      >
        {purchase && (
          <form
            onSubmit={handleReview}
            data-testid="manual-reverse-form"
            className="space-y-4"
            noValidate
          >
            <dl className="rounded-xl bg-[#FAF6F0] dark:bg-[#0F2723] border border-[#E5DED3] dark:border-[#24544B] p-3.5 space-y-1.5 text-xs tabular-nums">
              <div className="flex items-center justify-between gap-2">
                <dt className="text-[#5C6B66] dark:text-[#9BB5AE]">মূল রেফারেন্স</dt>
                <dd className="font-mono font-bold text-[#1A2E2A] dark:text-[#F4F7F5]">
                  {purchase.reference || purchase.id}
                </dd>
              </div>
              <div className="flex items-center justify-between gap-2">
                <dt className="text-[#5C6B66] dark:text-[#9BB5AE]">মার্চেন্ট</dt>
                <dd data-no-translate="true" className="font-bold text-[#1A2E2A] dark:text-[#F4F7F5]">
                  {purchase.userName || purchase.buyerName || 'মার্চেন্ট'}
                </dd>
              </div>
              <div className="flex items-center justify-between gap-2">
                <dt className="text-[#5C6B66] dark:text-[#9BB5AE]">পরিমাণ ও SMS</dt>
                <dd className="font-bold text-[#9B1C1C] dark:text-[#FCA5A5]">
                  -৳{formatBdtAmount(purchase.paidAmountBdt ?? purchase.amountBdt)} · -
                  {formatNumber(purchase.smsCount)} SMS
                </dd>
              </div>
            </dl>

            <div className="space-y-1.5">
              <label
                htmlFor="manual-reverse-reason"
                className="block text-sm font-semibold text-[#1A2E2A] dark:text-[#E5EFEA]"
              >
                রিভার্স এন্ট্রির কারণ (আবশ্যক)
              </label>
              <input
                id="manual-reverse-reason"
                type="text"
                maxLength={240}
                required
                value={reason}
                data-testid="manual-reverse-reason-input"
                onChange={(e) => {
                  setReason(e.target.value);
                  setFormErr(null);
                }}
                placeholder="যেমন: ভুল অ্যাকাউন্টে এন্ট্রি হয়েছে বা পেমেন্ট বাতিল"
                className="w-full min-h-[44px] px-3.5 py-2 rounded-xl border border-[#D8D1C5] dark:border-[#24544B] bg-white dark:bg-[#0F2723] text-sm text-[#1A2E2A] dark:text-[#F4F7F5] focus:outline-none focus:border-[#9B1C1C]"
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
              <AdminActionButton variant="quiet" disabled={busy} onClick={onClose}>
                বাতিল
              </AdminActionButton>
              <AdminActionButton
                type="submit"
                variant="danger"
                icon={<RotateCcw />}
                disabled={busy}
                data-testid="manual-reverse-review-btn"
              >
                রিভার্স এন্ট্রি নিশ্চিত করুন
              </AdminActionButton>
            </div>
          </form>
        )}
      </Modal>

      <AdminConfirmDialog
        open={confirmOpen && purchase !== null}
        title="রিভার্স এন্ট্রি যোগ করবেন?"
        tone="danger"
        confirmLabel="হ্যাঁ, রিভার্স করুন"
        loadingLabel="রিভার্স হচ্ছে..."
        cancelLabel="ফিরে যান"
        confirmTestId="confirm-manual-reverse-btn"
        loading={busy}
        onClose={() => !busy && setConfirmOpen(false)}
        onConfirm={() => void handleConfirm()}
        description={
          purchase ? (
            <div className="space-y-2 text-sm">
              <p>
                মূল রেকর্ড (<strong>{purchase.reference || purchase.id}</strong>) মুছে ফেলা হবে না।
                একটি নতুন রিভার্সাল এন্ট্রি যুক্ত হবে এবং মার্চেন্টের ব্যালেন্স থেকে সর্বোচ্চ{' '}
                <strong className="tabular-nums">{formatNumber(purchase.smsCount)} SMS</strong>{' '}
                সমন্বয় করা হবে।
              </p>
              <p className="text-xs text-[#5C6B66] dark:text-[#9BB5AE]">
                কারণ: {reason.trim()}
              </p>
            </div>
          ) : null
        }
      />
    </>
  );
}
