import React, { useMemo, useState } from 'react';
import {
  AlertCircle,
  ArrowDown,
  ArrowUp,
  Package,
  Pencil,
  Plus,
  Trash2,
} from 'lucide-react';
import {
  adminCreateRechargePackageApi,
  adminDeleteRechargePackageApi,
  adminSwapRechargePackageOrderApi,
  adminToggleRechargePackageActiveApi,
  adminUpdateRechargePackageApi,
} from '../../services/firestoreService';
import type { RechargePackageRecord } from '../../types/models';
import { validateRechargePackageInput } from '../../utils/adminAccountingRules';
import { formatBdtAmount } from '../../utils/paymentClientUtils';
import { formatNumber } from '../../utils/smsUtils';
import { Modal } from '../Modal';
import { useOffline } from '../OfflineContext';

interface AdminRechargePackagesProps {
  packages: RechargePackageRecord[];
  loading: boolean;
  errorMsg?: string | null;
  tenantId?: string | null;
  onShowToast?: (msg: string, type?: 'success' | 'error') => void;
}

interface PackageFormState {
  name: string;
  smsCount: string;
  priceBdt: string;
  offerLabel: string;
  sortOrder: string;
  isActive: boolean;
}

export function AdminRechargePackages({
  packages,
  loading,
  errorMsg = null,
  tenantId = null,
  onShowToast,
}: AdminRechargePackagesProps) {
  const { isOnline, getBlockedMessage } = useOffline();

  const [formOpen, setFormOpen] = useState(false);
  const [editingPkg, setEditingPkg] = useState<RechargePackageRecord | null>(null);
  const [form, setForm] = useState<PackageFormState>({
    name: '',
    smsCount: '',
    priceBdt: '',
    offerLabel: '',
    sortOrder: '1',
    isActive: true,
  });
  const [formErr, setFormErr] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const [busyId, setBusyId] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<RechargePackageRecord | null>(null);
  const [deleting, setDeleting] = useState(false);

  const counts = useMemo(() => {
    let active = 0;
    let inactive = 0;
    for (const p of packages) {
      if (p.isActive === false) inactive += 1;
      else active += 1;
    }
    return { total: packages.length, active, inactive };
  }, [packages]);

  const nextSortOrder = useMemo(() => {
    const maxOrder = packages.reduce((max, p) => Math.max(max, Number(p.sortOrder) || 0), 0);
    return Math.min(1000, maxOrder + 1);
  }, [packages]);

  const openCreateModal = () => {
    setEditingPkg(null);
    setFormErr(null);
    setForm({
      name: '',
      smsCount: '',
      priceBdt: '',
      offerLabel: '',
      sortOrder: String(nextSortOrder),
      isActive: true,
    });
    setFormOpen(true);
  };

  const openEditModal = (pkg: RechargePackageRecord) => {
    setEditingPkg(pkg);
    setFormErr(null);
    setForm({
      name: pkg.name ?? '',
      smsCount: String(pkg.smsCount ?? ''),
      priceBdt: String(pkg.priceBdt ?? ''),
      offerLabel: (pkg.offerLabel ?? '').trim(),
      sortOrder: String(pkg.sortOrder ?? 1),
      isActive: pkg.isActive !== false,
    });
    setFormOpen(true);
  };

  const handleSubmitForm = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormErr(null);
    if (!isOnline) {
      const msg = getBlockedMessage();
      setFormErr(msg);
      onShowToast?.(msg, 'error');
      return;
    }

    const fallbackOrder = editingPkg ? editingPkg.sortOrder || 1 : nextSortOrder;
    const validation = validateRechargePackageInput(form, fallbackOrder);
    if (!validation.ok) {
      setFormErr(validation.errorBn);
      return;
    }

    setSaving(true);
    try {
      const res = editingPkg
        ? await adminUpdateRechargePackageApi(editingPkg.id, form, fallbackOrder)
        : await adminCreateRechargePackageApi(form, fallbackOrder, tenantId);
      setFormOpen(false);
      setEditingPkg(null);
      onShowToast?.(res.message, 'success');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'প্যাকেজ সংরক্ষণ করা যায়নি।';
      setFormErr(msg);
      onShowToast?.(msg, 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleToggleActive = async (pkg: RechargePackageRecord) => {
    if (!isOnline) {
      onShowToast?.(getBlockedMessage(), 'error');
      return;
    }
    const nextActive = pkg.isActive === false;
    setBusyId(pkg.id);
    try {
      const res = await adminToggleRechargePackageActiveApi(pkg, nextActive);
      onShowToast?.(res.message, 'success');
    } catch (err) {
      onShowToast?.(
        err instanceof Error ? err.message : 'প্যাকেজের অবস্থা পরিবর্তন করা যায়নি।',
        'error'
      );
    } finally {
      setBusyId(null);
    }
  };

  const handleMove = async (index: number, delta: -1 | 1) => {
    const targetIdx = index + delta;
    if (targetIdx < 0 || targetIdx >= packages.length) return;
    if (!isOnline) {
      onShowToast?.(getBlockedMessage(), 'error');
      return;
    }
    const current = packages[index];
    const neighbor = packages[targetIdx];
    setBusyId(current.id);
    try {
      await adminSwapRechargePackageOrderApi(current, neighbor);
    } catch (err) {
      onShowToast?.(
        err instanceof Error ? err.message : 'ক্রম পরিবর্তন করা যায়নি।',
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
      const res = await adminDeleteRechargePackageApi(deleteTarget);
      setDeleteTarget(null);
      onShowToast?.(res.message, 'success');
    } catch (err) {
      onShowToast?.(
        err instanceof Error ? err.message : 'প্যাকেজ মুছে ফেলা যায়নি।',
        'error'
      );
    } finally {
      setDeleting(false);
    }
  };

  const previewRate = useMemo(() => {
    const sms = Number(form.smsCount);
    const price = Number(form.priceBdt);
    if (!Number.isFinite(sms) || sms <= 0 || !Number.isFinite(price) || price <= 0) return null;
    return (price / sms).toFixed(2);
  }, [form.smsCount, form.priceBdt]);

  return (
    <div className="space-y-6" data-testid="admin-recharge-packages-page">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl sm:text-3xl font-bold text-[#1A2E2A]">রিচার্জ প্যাকেজ</h1>
        <button
          type="button"
          data-testid="add-recharge-package-btn"
          onClick={openCreateModal}
          className="min-h-[44px] px-4 py-2 rounded-xl bg-[#0E6B5C] hover:bg-[#0B564A] text-white text-sm font-semibold inline-flex items-center gap-2 transition-colors cursor-pointer whitespace-nowrap shrink-0"
        >
          <Plus className="w-4 h-4" />
          নতুন প্যাকেজ
        </button>
      </div>

      {/* Compact Single-Row Summary Strip (Label + Value only) */}
      <section className="card-surface overflow-hidden">
        <div className="grid grid-cols-3 divide-x divide-[#ECE5DA]">
          <div className="px-4 sm:px-6 py-4 space-y-1">
            <div className="text-xs font-semibold text-[#5C6B66]">মোট প্যাকেজ</div>
            <div className="text-2xl font-bold text-[#1A2E2A] tabular-nums">
              {formatNumber(counts.total)}
            </div>
          </div>
          <div className="px-4 sm:px-6 py-4 space-y-1">
            <div className="text-xs font-semibold text-[#5C6B66]">চালু</div>
            <div className="text-2xl font-bold text-[#0E6B5C] tabular-nums">
              {formatNumber(counts.active)}
            </div>
          </div>
          <div className="px-4 sm:px-6 py-4 space-y-1">
            <div className="text-xs font-semibold text-[#5C6B66]">বন্ধ</div>
            <div className="text-2xl font-bold text-[#5C6B66] tabular-nums">
              {formatNumber(counts.inactive)}
            </div>
          </div>
        </div>
      </section>

      {errorMsg && (
        <div
          role="alert"
          className="rounded-[16px] bg-[#FDF2F2] border border-[#F5C6C6] px-4 py-3.5 text-sm text-[#9B1C1C] flex items-start gap-2.5"
        >
          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
          <span>{errorMsg}</span>
        </div>
      )}

      {/* Package List */}
      {loading ? (
        <div className="space-y-3">
          {[1, 2, 3].map((n) => (
            <div key={n} className="card-surface p-5 h-24 animate-pulse flex items-center justify-between gap-4">
              <div className="h-5 w-40 bg-[#ECE5DA] rounded" />
              <div className="h-8 w-24 bg-[#ECE5DA] rounded-xl" />
            </div>
          ))}
        </div>
      ) : packages.length === 0 ? (
        <div
          data-testid="admin-recharge-packages-empty"
          className="card-surface p-10 text-center space-y-4"
        >
          <span className="w-12 h-12 rounded-2xl icon-tile-teal inline-flex items-center justify-center mx-auto">
            <Package className="w-6 h-6" />
          </span>
          <p className="text-base font-bold text-[#1A2E2A]">কোনো প্যাকেজ নেই।</p>
          <div>
            <button
              type="button"
              onClick={openCreateModal}
              className="min-h-[44px] px-5 py-2.5 rounded-xl bg-[#0E6B5C] hover:bg-[#0B564A] text-white text-sm font-semibold inline-flex items-center gap-2 transition-colors cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              নতুন প্যাকেজ যোগ করুন
            </button>
          </div>
        </div>
      ) : (
        <div className="card-surface overflow-hidden">
          <div className="divide-y divide-[#EFE9DF]">
            {packages.map((pkg, idx) => {
              const isActive = pkg.isActive !== false;
              const isBusy = busyId === pkg.id;
              const unitRate = (pkg.priceBdt / Math.max(1, pkg.smsCount)).toFixed(2);

              return (
                <div
                  key={pkg.id}
                  data-testid={`admin-recharge-pkg-${pkg.id}`}
                  className={`p-4 sm:p-5 flex flex-col md:flex-row md:items-center justify-between gap-4 transition-colors ${
                    isActive ? '' : 'opacity-70'
                  }`}
                >
                  {/* Left: Order + Package Info */}
                  <div className="flex items-start sm:items-center gap-3.5 min-w-0">
                    <div className="flex flex-col items-center gap-1 shrink-0">
                      <span className="text-xs font-mono font-bold text-[#5C6B66] tabular-nums">
                        #{formatNumber(pkg.sortOrder || idx + 1)}
                      </span>
                      <div className="flex items-center gap-0.5">
                        <button
                          type="button"
                          disabled={isBusy || idx === 0}
                          onClick={() => void handleMove(idx, -1)}
                          aria-label="উপরে নিন"
                          className="w-7 h-7 rounded-lg border border-[#E5DED3] flex items-center justify-center text-[#5C6B66] hover:text-[#1A2E2A] hover:bg-[#FAF6F0] disabled:opacity-35 disabled:cursor-not-allowed cursor-pointer"
                        >
                          <ArrowUp className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          disabled={isBusy || idx === packages.length - 1}
                          onClick={() => void handleMove(idx, 1)}
                          aria-label="নিচে নিন"
                          className="w-7 h-7 rounded-lg border border-[#E5DED3] flex items-center justify-center text-[#5C6B66] hover:text-[#1A2E2A] hover:bg-[#FAF6F0] disabled:opacity-35 disabled:cursor-not-allowed cursor-pointer"
                        >
                          <ArrowDown className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>

                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span
                          data-no-translate="true"
                          className="text-base font-bold text-[#1A2E2A] truncate"
                        >
                          {pkg.name}
                        </span>
                        {pkg.offerLabel && (
                          <span
                            data-no-translate="true"
                            className="marigold-badge px-2 py-0.5 rounded-md text-xs font-bold"
                          >
                            {pkg.offerLabel}
                          </span>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm tabular-nums">
                        <span className="font-bold text-[#0E6B5C]">
                          {formatNumber(pkg.smsCount)} SMS
                        </span>
                        <span className="text-[#B8B0A2]" aria-hidden="true">·</span>
                        <span className="font-bold text-[#1A2E2A]">
                          ৳{formatBdtAmount(pkg.priceBdt)}
                        </span>
                        <span className="text-[#B8B0A2]" aria-hidden="true">·</span>
                        <span className="text-xs text-[#5C6B66]">
                          ৳{unitRate}/SMS
                        </span>
                      </div>
                    </div>
                  </div>

                  {/* Right: Active Switch + Edit + Delete */}
                  <div className="flex flex-wrap items-center justify-between md:justify-end gap-3 pt-2 md:pt-0 border-t md:border-t-0 border-[#F0EAE1] shrink-0">
                    <div className="inline-flex items-center gap-2.5">
                      <span
                        className={`text-xs font-bold ${
                          isActive ? 'text-[#0E6B5C]' : 'text-[#5C6B66]'
                        }`}
                      >
                        {isActive ? 'চালু' : 'বন্ধ'}
                      </span>
                      <button
                        type="button"
                        role="switch"
                        aria-checked={isActive}
                        aria-label={`${pkg.name} ${isActive ? 'বন্ধ করুন' : 'চালু করুন'}`}
                        data-testid={`toggle-recharge-pkg-${pkg.id}`}
                        disabled={isBusy}
                        onClick={() => void handleToggleActive(pkg)}
                        className={`relative inline-flex h-7 w-12 shrink-0 items-center rounded-full transition-colors cursor-pointer disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0E6B5C] ${
                          isActive ? 'bg-[#0E6B5C]' : 'bg-[#C9C2B6]'
                        }`}
                      >
                        <span
                          className={`inline-block h-5 w-5 transform rounded-full bg-white shadow-sm transition-transform ${
                            isActive ? 'translate-x-6' : 'translate-x-1'
                          }`}
                        />
                      </button>
                    </div>

                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        disabled={isBusy}
                        data-testid={`edit-recharge-pkg-${pkg.id}`}
                        onClick={() => openEditModal(pkg)}
                        className="min-h-[40px] px-3.5 py-2 rounded-xl border border-[#0E6B5C]/30 text-[#0E6B5C] hover:bg-[#EEF6F4] text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50 whitespace-nowrap"
                      >
                        <Pencil className="w-3.5 h-3.5" />
                        সম্পাদনা
                      </button>
                      <button
                        type="button"
                        disabled={isBusy}
                        data-testid={`delete-recharge-pkg-${pkg.id}`}
                        onClick={() => setDeleteTarget(pkg)}
                        aria-label={`${pkg.name} মুছুন`}
                        className="min-h-[40px] min-w-[40px] px-2.5 rounded-xl border border-[#F0C8C8] text-[#9B1C1C] hover:bg-[#FDF2F2] inline-flex items-center justify-center cursor-pointer disabled:opacity-50"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Add / Edit Package Modal (Closed by default; pre-filled on Edit) */}
      <Modal
        open={formOpen}
        title={editingPkg ? 'রিচার্জ প্যাকেজ সম্পাদনা' : 'নতুন রিচার্জ প্যাকেজ'}
        onClose={() => !saving && setFormOpen(false)}
      >
        <form onSubmit={(e) => void handleSubmitForm(e)} className="space-y-4" noValidate>
          <div className="space-y-1.5">
            <label htmlFor="rpkg-name" className="block text-sm font-semibold text-[#1A2E2A]">
              নাম
            </label>
            <input
              id="rpkg-name"
              type="text"
              maxLength={80}
              required
              value={form.name}
              onChange={(e) => {
                setForm((prev) => ({ ...prev, name: e.target.value }));
                setFormErr(null);
              }}
              placeholder="যেমন: ২৫০ SMS স্পেশাল"
              className="w-full min-h-[44px] px-3.5 py-2 rounded-xl border border-[#D8D1C5] bg-white text-sm text-[#1A2E2A] focus:outline-none focus:border-[#0E6B5C]"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            <div className="space-y-1.5">
              <label htmlFor="rpkg-sms" className="block text-sm font-semibold text-[#1A2E2A]">
                SMS সংখ্যা
              </label>
              <input
                id="rpkg-sms"
                type="number"
                inputMode="numeric"
                min={1}
                step={1}
                required
                value={form.smsCount}
                onChange={(e) => {
                  setForm((prev) => ({ ...prev, smsCount: e.target.value }));
                  setFormErr(null);
                }}
                placeholder="250"
                className="w-full min-h-[44px] px-3.5 py-2 rounded-xl border border-[#D8D1C5] bg-white font-mono text-sm font-bold tabular-nums text-[#1A2E2A] focus:outline-none focus:border-[#0E6B5C]"
              />
            </div>

            <div className="space-y-1.5">
              <label htmlFor="rpkg-price" className="block text-sm font-semibold text-[#1A2E2A]">
                দাম (৳)
              </label>
              <input
                id="rpkg-price"
                type="number"
                inputMode="decimal"
                min={1}
                step="any"
                required
                value={form.priceBdt}
                onChange={(e) => {
                  setForm((prev) => ({ ...prev, priceBdt: e.target.value }));
                  setFormErr(null);
                }}
                placeholder="30"
                className="w-full min-h-[44px] px-3.5 py-2 rounded-xl border border-[#D8D1C5] bg-white font-mono text-sm font-bold tabular-nums text-[#0E6B5C] focus:outline-none focus:border-[#0E6B5C]"
              />
            </div>
          </div>

          {previewRate && (
            <div className="flex items-center justify-between px-3.5 py-2.5 rounded-xl bg-[#FAF6F0] border border-[#E6DDD0] text-xs font-semibold tabular-nums">
              <span className="text-[#5C6B66]">প্রতি SMS হার</span>
              <span className="text-[#0E6B5C] font-bold">৳{previewRate}</span>
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            <div className="space-y-1.5">
              <label htmlFor="rpkg-label" className="block text-sm font-semibold text-[#1A2E2A]">
                লেবেল (ঐচ্ছিক)
              </label>
              <input
                id="rpkg-label"
                type="text"
                maxLength={40}
                value={form.offerLabel}
                onChange={(e) => setForm((prev) => ({ ...prev, offerLabel: e.target.value }))}
                placeholder="যেমন: অফার"
                className="w-full min-h-[44px] px-3.5 py-2 rounded-xl border border-[#D8D1C5] bg-white text-sm text-[#1A2E2A] focus:outline-none focus:border-[#0E6B5C]"
              />
            </div>

            <div className="space-y-1.5">
              <label htmlFor="rpkg-order" className="block text-sm font-semibold text-[#1A2E2A]">
                ক্রম
              </label>
              <input
                id="rpkg-order"
                type="number"
                inputMode="numeric"
                min={1}
                max={1000}
                step={1}
                value={form.sortOrder}
                onChange={(e) => setForm((prev) => ({ ...prev, sortOrder: e.target.value }))}
                className="w-full min-h-[44px] px-3.5 py-2 rounded-xl border border-[#D8D1C5] bg-white font-mono text-sm tabular-nums text-[#1A2E2A] focus:outline-none focus:border-[#0E6B5C]"
              />
            </div>
          </div>

          <div className="flex items-center justify-between px-3.5 py-3 rounded-xl bg-[#FAF6F0] border border-[#E6DDD0]">
            <span className="text-sm font-semibold text-[#1A2E2A]">চালু / বন্ধ</span>
            <button
              type="button"
              role="switch"
              aria-checked={form.isActive}
              aria-label="প্যাকেজ চালু বা বন্ধ"
              onClick={() => setForm((prev) => ({ ...prev, isActive: !prev.isActive }))}
              className={`relative inline-flex h-7 w-12 shrink-0 items-center rounded-full transition-colors cursor-pointer ${
                form.isActive ? 'bg-[#0E6B5C]' : 'bg-[#C9C2B6]'
              }`}
            >
              <span
                className={`inline-block h-5 w-5 transform rounded-full bg-white shadow-sm transition-transform ${
                  form.isActive ? 'translate-x-6' : 'translate-x-1'
                }`}
              />
            </button>
          </div>

          {formErr && (
            <div
              role="alert"
              className="rounded-xl bg-[#FDF2F2] border border-[#F5C6C6] px-3.5 py-2.5 text-sm text-[#9B1C1C]"
            >
              {formErr}
            </div>
          )}

          <div className="flex justify-end gap-2.5 pt-2">
            <button
              type="button"
              disabled={saving}
              onClick={() => setFormOpen(false)}
              className="min-h-[44px] px-4 py-2 rounded-xl border border-[#D8D1C5] text-sm font-semibold text-[#4E5E59] cursor-pointer"
            >
              বাতিল
            </button>
            <button
              type="submit"
              disabled={saving}
              data-testid="save-recharge-package-btn"
              className="min-h-[44px] px-5 py-2 rounded-xl bg-[#0E6B5C] hover:bg-[#0B564A] text-white text-sm font-semibold disabled:opacity-60 cursor-pointer"
            >
              {saving ? 'সংরক্ষণ হচ্ছে...' : editingPkg ? 'আপডেট করুন' : 'সংরক্ষণ করুন'}
            </button>
          </div>
        </form>
      </Modal>

      {/* Delete Confirmation Modal */}
      <Modal
        open={deleteTarget !== null}
        title="প্যাকেজ মুছে ফেলবেন?"
        onClose={() => !deleting && setDeleteTarget(null)}
      >
        {deleteTarget && (
          <div className="space-y-4">
            <p className="text-sm text-[#2A3A35] leading-relaxed">
              <strong data-no-translate="true">{deleteTarget.name}</strong> (
              {formatNumber(deleteTarget.smsCount)} SMS · ৳{formatBdtAmount(deleteTarget.priceBdt)})
              স্থায়ীভাবে মুছে ফেলা হবে।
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
                data-testid="confirm-delete-recharge-pkg-btn"
                onClick={() => void handleConfirmDelete()}
                className="min-h-[44px] px-5 py-2 rounded-xl bg-[#9B1C1C] hover:bg-[#7F1616] text-white text-sm font-semibold disabled:opacity-60 cursor-pointer"
              >
                {deleting ? 'মুছে ফেলা হচ্ছে...' : 'হ্যাঁ, মুছুন'}
              </button>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}
