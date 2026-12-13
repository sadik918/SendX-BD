import React, { useEffect, useState } from 'react';
import {
  Check,
  Copy,
  Plus,
  Tag,
  Trash2,
} from 'lucide-react';
import {
  adminCreateCouponApi,
  adminDeleteCouponApi,
  adminToggleCouponApi,
  subscribeCoupons,
} from '../../services/firestoreService';
import type { AdminActorSession, CouponDiscountType, CouponRecord } from '../../types/models';
import {
  copyTextWithFallback,
  formatCouponDiscountBn,
  isCouponExpired,
  normalizeCouponCode,
} from '../../utils/adminTabHelpers';
import { getDhakaYmd } from '../../utils/prompt09Rules';
import { formatNumber } from '../../utils/smsUtils';
import { Modal } from '../Modal';
import { useOffline } from '../OfflineContext';

interface AdminCouponsProps {
  actorSession?: AdminActorSession;
  onShowToast?: (msg: string, type?: 'success' | 'error') => void;
}

export function AdminCoupons({ actorSession, onShowToast }: AdminCouponsProps) {
  const { isOnline, getBlockedMessage } = useOffline();
  const tenantId = actorSession?.tenantId ?? null;

  const [coupons, setCoupons] = useState<CouponRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  // Create Coupon Modal
  const [createOpen, setCreateOpen] = useState(false);
  const [code, setCode] = useState('');
  const [discountType, setDiscountType] = useState<CouponDiscountType>('percent');
  const [discountValue, setDiscountValue] = useState('');
  const [expiresAt, setExpiresAt] = useState('');
  const [maxUses, setMaxUses] = useState('');
  const [isActive, setIsActive] = useState(true);
  const [note, setNote] = useState('');
  const [creating, setCreating] = useState(false);
  const [createErr, setCreateErr] = useState<string | null>(null);

  // Delete Confirm Modal
  const [deleteTarget, setDeleteTarget] = useState<CouponRecord | null>(null);
  const [deleting, setDeleting] = useState(false);

  useEffect(() => {
    setLoading(true);
    setLoadError(null);
    const unsub = subscribeCoupons(
      (items) => {
        setCoupons(items);
        setLoading(false);
        setLoadError(null);
      },
      (err) => {
        setLoading(false);
        const msg =
          err instanceof Error && err.message.includes('Missing or insufficient permissions')
            ? 'কুপন তালিকা পড়ার Firestore অনুমতি নেই — অনুগ্রহ করে সর্বশেষ firestore.rules ডেপ্লয় করুন।'
            : 'কুপন তালিকা লোড করা যায়নি।';
        setLoadError(msg);
      },
      tenantId
    );
    return unsub;
  }, [tenantId]);

  const todayYmd = getDhakaYmd();

  const handleCopyCode = async (coupon: CouponRecord) => {
    const ok = await copyTextWithFallback(coupon.code);
    if (ok) {
      setCopiedId(coupon.id);
      setTimeout(() => setCopiedId((prev) => (prev === coupon.id ? null : prev)), 2000);
      onShowToast?.(`"${coupon.code}" কপি হয়েছে।`, 'success');
    }
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setCreateErr(null);
    if (!isOnline) {
      setCreateErr(getBlockedMessage());
      return;
    }

    const parsedDiscount = Number(discountValue);
    const parsedMaxUses = maxUses.trim() ? Math.floor(Number(maxUses)) : null;

    setCreating(true);
    try {
      const res = await adminCreateCouponApi({
        code,
        discountType,
        discountValue: parsedDiscount,
        maxUses: parsedMaxUses,
        expiresAt: expiresAt.trim() || null,
        isActive,
        note: note.trim() || null,
      });
      setCreateOpen(false);
      setCode('');
      setDiscountType('percent');
      setDiscountValue('');
      setExpiresAt('');
      setMaxUses('');
      setIsActive(true);
      setNote('');
      onShowToast?.(res.message, 'success');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'কুপন তৈরি করা যায়নি।';
      setCreateErr(msg);
      onShowToast?.(msg, 'error');
    } finally {
      setCreating(false);
    }
  };

  const handleToggleActive = async (coupon: CouponRecord) => {
    if (!isOnline) {
      onShowToast?.(getBlockedMessage(), 'error');
      return;
    }
    setBusyId(coupon.id);
    try {
      const res = await adminToggleCouponApi(coupon, !coupon.isActive);
      onShowToast?.(res.message, 'success');
    } catch (err) {
      onShowToast?.(
        err instanceof Error ? err.message : 'কুপনের অবস্থা পরিবর্তন করা যায়নি।',
        'error'
      );
    } finally {
      setBusyId(null);
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return;
    if (!isOnline) {
      onShowToast?.(getBlockedMessage(), 'error');
      return;
    }
    setDeleting(true);
    try {
      const res = await adminDeleteCouponApi(deleteTarget);
      setDeleteTarget(null);
      onShowToast?.(res.message, 'success');
    } catch (err) {
      onShowToast?.(err instanceof Error ? err.message : 'কুপন মুছে ফেলা যায়নি।', 'error');
      setDeleteTarget(null);
    } finally {
      setDeleting(false);
    }
  };

  const activeCount = coupons.filter(
    (c) => c.isActive && !isCouponExpired(c.expiresAt, todayYmd)
  ).length;
  const totalUsedCount = coupons.reduce((sum, c) => sum + (c.usedCount || 0), 0);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl sm:text-3xl font-bold text-[#122622]">কুপন ও ছাড়</h1>
        <button
          type="button"
          data-testid="create-coupon-btn"
          onClick={() => {
            setCreateErr(null);
            setCreateOpen(true);
          }}
          className="min-h-[44px] px-4 py-2 rounded-xl bg-[#0E6B5C] text-white text-sm font-semibold inline-flex items-center gap-2 hover:bg-[#0B564A] transition-colors cursor-pointer"
        >
          <Plus className="w-4 h-4" />
          নতুন কুপন তৈরি করুন
        </button>
      </div>

      {/* Summary Cards (Real Data Only) */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <div className="card-surface p-5 border border-[#ECE5DA] space-y-1">
          <div className="text-xs font-medium text-[#5A6A65]">মোট কুপন</div>
          <div className="text-2xl font-bold text-[#122622] tabular-nums">
            {formatNumber(coupons.length)}
          </div>
        </div>
        <div className="card-surface p-5 border border-[#ECE5DA] space-y-1">
          <div className="text-xs font-medium text-[#5A6A65]">সক্রিয় কুপন</div>
          <div className="text-2xl font-bold text-[#0E6B5C] tabular-nums">
            {formatNumber(activeCount)}
          </div>
        </div>
        <div className="card-surface p-5 border border-[#ECE5DA] space-y-1">
          <div className="text-xs font-medium text-[#5A6A65]">মোট ব্যবহার হয়েছে</div>
          <div className="text-2xl font-bold text-[#A66E0A] tabular-nums">
            {formatNumber(totalUsedCount)} বার
          </div>
        </div>
      </div>

      {loadError && (
        <div
          role="alert"
          className="rounded-[16px] bg-[#FDF2F2] border border-[#F5C6C6] px-4 py-3 text-sm text-[#9B1C1C]"
        >
          {loadError}
        </div>
      )}

      {loading ? (
        <div className="card-surface p-6 border border-[#ECE5DA] space-y-3 animate-pulse">
          <div className="h-10 bg-[#ECE5DA] rounded-xl" />
          <div className="h-10 bg-[#ECE5DA] rounded-xl" />
        </div>
      ) : coupons.length === 0 ? (
        <div className="card-surface p-8 sm:p-10 border border-[#ECE5DA] text-center space-y-2.5">
          <div className="w-12 h-12 rounded-2xl bg-[#EEF6F4] text-[#0E6B5C] mx-auto flex items-center justify-center">
            <Tag className="w-6 h-6" />
          </div>
          <p className="text-base font-bold text-[#122622]">কোনো কুপন তৈরি করা হয়নি</p>
          <p className="text-sm text-[#5A6A65] max-w-md mx-auto">
            গ্রাহকদের প্ল্যান বা টপ-আপে শতাংশ (%) বা নির্দিষ্ট টাকা (৳) ছাড় দিতে নতুন কুপন কোড তৈরি করুন।
          </p>
        </div>
      ) : (
        <div className="card-surface border border-[#ECE5DA] overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="bg-[#FAF6F0] text-[#4E5E59] border-b border-[#ECE5DA]">
                <tr>
                  <th className="px-4 py-3 font-semibold">কুপন কোড</th>
                  <th className="px-4 py-3 font-semibold">ছাড়ের পরিমাণ</th>
                  <th className="px-4 py-3 font-semibold">ব্যবহার</th>
                  <th className="px-4 py-3 font-semibold">মেয়াদ</th>
                  <th className="px-4 py-3 font-semibold">অবস্থা</th>
                  <th className="px-4 py-3 font-semibold text-right">অ্যাকশন</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#F0EAE1]">
                {coupons.map((coupon) => {
                  const expired = isCouponExpired(coupon.expiresAt, todayYmd);
                  const limitReached =
                    coupon.maxUses !== null && (coupon.usedCount || 0) >= coupon.maxUses;
                  const isBusy = busyId === coupon.id;

                  return (
                    <tr key={coupon.id} className="hover:bg-[#FAF6F0]/50">
                      <td className="px-4 py-3 whitespace-nowrap">
                        <div className="flex items-center gap-2">
                          <span className="font-mono text-sm font-bold text-[#122622] tracking-wider">
                            {coupon.code}
                          </span>
                          <button
                            type="button"
                            onClick={() => void handleCopyCode(coupon)}
                            aria-label={`${coupon.code} কপি করুন`}
                            className="p-1 rounded-lg text-[#5A6A65] hover:text-[#0E6B5C] hover:bg-[#EEF6F4] cursor-pointer"
                          >
                            {copiedId === coupon.id ? (
                              <Check className="w-3.5 h-3.5 text-[#0E6B5C]" />
                            ) : (
                              <Copy className="w-3.5 h-3.5" />
                            )}
                          </button>
                        </div>
                        {coupon.note && (
                          <div className="text-xs text-[#6B7A75] mt-0.5">{coupon.note}</div>
                        )}
                      </td>
                      <td className="px-4 py-3 font-bold text-[#0E6B5C] whitespace-nowrap tabular-nums">
                        {formatCouponDiscountBn(coupon)}
                      </td>
                      <td className="px-4 py-3 tabular-nums whitespace-nowrap text-[#2A3A35]">
                        <strong>{formatNumber(coupon.usedCount || 0)}</strong>
                        {' / '}
                        {coupon.maxUses !== null ? formatNumber(coupon.maxUses) : 'সীমাহীন'}
                        {limitReached && (
                          <span className="ml-1.5 text-[11px] font-semibold text-[#9B1C1C]">
                            (শেষ)
                          </span>
                        )}
                      </td>
                      <td className="px-4 py-3 font-mono text-xs tabular-nums whitespace-nowrap">
                        {coupon.expiresAt ? (
                          <span className={expired ? 'text-[#9B1C1C] font-bold' : 'text-[#4E5E59]'}>
                            {coupon.expiresAt}
                            {expired ? ' (মেয়াদ শেষ)' : ''}
                          </span>
                        ) : (
                          <span className="font-sans text-[#6B7A75]">মেয়াদ নেই</span>
                        )}
                      </td>
                      <td className="px-4 py-3 whitespace-nowrap">
                        <button
                          type="button"
                          role="switch"
                          aria-checked={coupon.isActive}
                          aria-label={`${coupon.code} সক্রিয়/নিষ্ক্রিয়`}
                          disabled={isBusy}
                          onClick={() => void handleToggleActive(coupon)}
                          className={`relative inline-flex h-6 w-11 items-center rounded-full transition-colors cursor-pointer disabled:opacity-50 ${
                            coupon.isActive ? 'bg-[#0E6B5C]' : 'bg-[#D2CBC0]'
                          }`}
                        >
                          <span
                            className={`inline-block h-4 w-4 transform rounded-full bg-white shadow transition-transform ${
                              coupon.isActive ? 'translate-x-6' : 'translate-x-1'
                            }`}
                          />
                        </button>
                      </td>
                      <td className="px-4 py-3 text-right whitespace-nowrap">
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => setDeleteTarget(coupon)}
                          aria-label={`${coupon.code} মুছে ফেলুন`}
                          className="min-h-[36px] min-w-[36px] inline-flex items-center justify-center rounded-lg text-[#9B1C1C] hover:bg-[#FDF2F2] cursor-pointer disabled:opacity-50"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Create Coupon Modal */}
      <Modal
        open={createOpen}
        title="নতুন কুপন তৈরি করুন"
        onClose={() => !creating && setCreateOpen(false)}
      >
        <form onSubmit={(e) => void handleCreate(e)} className="space-y-4">
          <div className="space-y-1.5">
            <label htmlFor="coupon-code" className="block text-sm font-medium text-[#2A3A35]">
              কুপন কোড
            </label>
            <input
              id="coupon-code"
              type="text"
              required
              maxLength={32}
              value={code}
              onChange={(e) => setCode(normalizeCouponCode(e.target.value))}
              placeholder="যেমন: EID20 বা SAVE100"
              className="w-full min-h-[44px] px-3.5 py-2 rounded-xl border border-[#D8D1C5] font-mono text-sm uppercase tracking-wider focus:outline-none focus:border-[#0E6B5C]"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            <div className="space-y-1.5">
              <label htmlFor="coupon-type" className="block text-sm font-medium text-[#2A3A35]">
                ছাড়ের ধরন
              </label>
              <select
                id="coupon-type"
                value={discountType}
                onChange={(e) => setDiscountType(e.target.value as CouponDiscountType)}
                className="w-full min-h-[44px] px-3.5 py-2 rounded-xl border border-[#D8D1C5] bg-white text-sm focus:outline-none focus:border-[#0E6B5C]"
              >
                <option value="percent">শতাংশ (%)</option>
                <option value="flat">নির্দিষ্ট টাকা (৳)</option>
              </select>
            </div>

            <div className="space-y-1.5">
              <label htmlFor="coupon-value" className="block text-sm font-medium text-[#2A3A35]">
                {discountType === 'percent' ? 'ছাড়ের হার (%)' : 'ছাড়ের পরিমাণ (৳)'}
              </label>
              <input
                id="coupon-value"
                type="number"
                required
                min={1}
                max={discountType === 'percent' ? 100 : 1000000}
                step="0.01"
                value={discountValue}
                onChange={(e) => setDiscountValue(e.target.value)}
                placeholder={discountType === 'percent' ? 'যেমন: 15' : 'যেমন: 100'}
                className="w-full min-h-[44px] px-3.5 py-2 rounded-xl border border-[#D8D1C5] font-mono text-sm tabular-nums focus:outline-none focus:border-[#0E6B5C]"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            <div className="space-y-1.5">
              <label htmlFor="coupon-expiry" className="block text-sm font-medium text-[#2A3A35]">
                মেয়াদ শেষের তারিখ (ঐচ্ছিক)
              </label>
              <input
                id="coupon-expiry"
                type="date"
                value={expiresAt}
                onChange={(e) => setExpiresAt(e.target.value)}
                className="w-full min-h-[44px] px-3.5 py-2 rounded-xl border border-[#D8D1C5] text-sm focus:outline-none focus:border-[#0E6B5C]"
              />
            </div>

            <div className="space-y-1.5">
              <label htmlFor="coupon-max-uses" className="block text-sm font-medium text-[#2A3A35]">
                সর্বোচ্চ ব্যবহার (ঐচ্ছিক)
              </label>
              <input
                id="coupon-max-uses"
                type="number"
                min={1}
                max={1000000}
                value={maxUses}
                onChange={(e) => setMaxUses(e.target.value)}
                placeholder="খালি রাখলে সীমাহীন"
                className="w-full min-h-[44px] px-3.5 py-2 rounded-xl border border-[#D8D1C5] font-mono text-sm tabular-nums focus:outline-none focus:border-[#0E6B5C]"
              />
            </div>
          </div>

          <div className="space-y-1.5">
            <label htmlFor="coupon-note" className="block text-sm font-medium text-[#2A3A35]">
              নোট (ঐচ্ছিক)
            </label>
            <input
              id="coupon-note"
              type="text"
              maxLength={120}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="যেমন: নতুন গ্রাহকদের জন্য বিশেষ ছাড়"
              className="w-full min-h-[44px] px-3.5 py-2 rounded-xl border border-[#D8D1C5] text-sm focus:outline-none focus:border-[#0E6B5C]"
            />
          </div>

          <div className="flex items-center justify-between rounded-xl bg-[#FAF6F0] border border-[#E6DFD3] px-3.5 py-2.5">
            <span className="text-sm font-semibold text-[#122622]">তৈরির পরপরই সক্রিয় রাখুন</span>
            <button
              type="button"
              role="switch"
              aria-checked={isActive}
              onClick={() => setIsActive((prev) => !prev)}
              className={`relative inline-flex h-6 w-11 items-center rounded-full transition-colors cursor-pointer ${
                isActive ? 'bg-[#0E6B5C]' : 'bg-[#D2CBC0]'
              }`}
            >
              <span
                className={`inline-block h-4 w-4 transform rounded-full bg-white shadow transition-transform ${
                  isActive ? 'translate-x-6' : 'translate-x-1'
                }`}
              />
            </button>
          </div>

          {createErr && (
            <div
              role="alert"
              className="rounded-xl bg-[#FDF2F2] border border-[#F5C6C6] px-3.5 py-2.5 text-sm text-[#9B1C1C]"
            >
              {createErr}
            </div>
          )}

          <div className="flex justify-end gap-2.5 pt-2">
            <button
              type="button"
              disabled={creating}
              onClick={() => setCreateOpen(false)}
              className="min-h-[44px] px-4 py-2 rounded-xl border border-[#D8D1C5] text-sm font-semibold text-[#4E5E59] cursor-pointer"
            >
              বাতিল
            </button>
            <button
              type="submit"
              disabled={creating}
              className="min-h-[44px] px-5 py-2 rounded-xl bg-[#0E6B5C] text-white text-sm font-semibold hover:bg-[#0B564A] disabled:opacity-60 cursor-pointer"
            >
              {creating ? 'তৈরি হচ্ছে...' : 'কুপন সংরক্ষণ করুন'}
            </button>
          </div>
        </form>
      </Modal>

      {/* Delete Confirmation Modal */}
      <Modal
        open={deleteTarget !== null}
        title="কুপন মুছে ফেলবেন?"
        onClose={() => !deleting && setDeleteTarget(null)}
      >
        {deleteTarget && (
          <div className="space-y-4">
            <p className="text-sm text-[#3B4B46] leading-relaxed">
              <strong className="font-mono">{deleteTarget.code}</strong> ({formatCouponDiscountBn(deleteTarget)}) কুপনটি স্থায়ীভাবে মুছে ফেলা হবে।
            </p>
            <div className="flex justify-end gap-2.5 pt-1">
              <button
                type="button"
                disabled={deleting}
                onClick={() => setDeleteTarget(null)}
                className="min-h-[44px] px-4 py-2 rounded-xl border border-[#D8D1C5] text-sm font-semibold text-[#4E5E59] cursor-pointer"
              >
                বাতিল
              </button>
              <button
                type="button"
                disabled={deleting}
                data-testid="confirm-delete-coupon-btn"
                onClick={() => void handleConfirmDelete()}
                className="min-h-[44px] px-5 py-2 rounded-xl bg-[#9B1C1C] text-white text-sm font-semibold hover:bg-[#7F1616] disabled:opacity-60 cursor-pointer"
              >
                {deleting ? 'মুছে ফেলা হচ্ছে...' : 'হ্যাঁ, মুছে ফেলুন'}
              </button>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}
