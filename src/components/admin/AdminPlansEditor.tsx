import React, { useEffect, useState } from 'react';
import {
  Check,
  Lock,
  Pencil,
  Plus,
  Power,
  Trash2,
  X,
} from 'lucide-react';
import {
  adminCreatePlanApi,
  adminDeletePlanApi,
  adminSavePlanApi,
  adminTogglePlanActiveApi,
  seedInitialAdminDataIfEmpty,
} from '../../services/firestoreService';
import type { PlanRecord } from '../../types/models';
import { formatDateTime, formatNumber } from '../../utils/smsUtils';
import { Modal } from '../Modal';

interface AdminPlansEditorProps {
  plans: PlanRecord[];
  loading: boolean;
  onShowToast?: (msg: string, type?: 'success' | 'error') => void;
}

interface PlanDraft {
  name: string;
  smsCount: string;
  priceBdt: string;
  isPopular: boolean;
}

export function AdminPlansEditor({ plans, loading, onShowToast }: AdminPlansEditorProps) {
  const [editingPlanId, setEditingPlanId] = useState<string | null>(null);
  const [draft, setDraft] = useState<PlanDraft | null>(null);
  const [saving, setSaving] = useState(false);
  const [seeding, setSeeding] = useState(false);
  const [busyPlanId, setBusyPlanId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [savedNotice, setSavedNotice] = useState<string | null>(null);

  // Create New Plan Modal
  const [createOpen, setCreateOpen] = useState(false);
  const [newName, setNewName] = useState('');
  const [newSms, setNewSms] = useState('');
  const [newPrice, setNewPrice] = useState('');
  const [newPopular, setNewPopular] = useState(false);
  const [creating, setCreating] = useState(false);
  const [createErr, setCreateErr] = useState<string | null>(null);

  // Delete Confirmation Modal
  const [deleteTarget, setDeleteTarget] = useState<PlanRecord | null>(null);
  const [deleting, setDeleting] = useState(false);

  useEffect(() => {
    if (!savedNotice) return;
    const t = setTimeout(() => setSavedNotice(null), 3500);
    return () => clearTimeout(t);
  }, [savedNotice]);

  const startEdit = (plan: PlanRecord) => {
    setError(null);
    setSavedNotice(null);
    setEditingPlanId(plan.id);
    setDraft({
      name: plan.name,
      smsCount: String(plan.smsCount),
      priceBdt: String(plan.priceBdt),
      isPopular: plan.isPopular,
    });
  };

  const cancelEdit = () => {
    setEditingPlanId(null);
    setDraft(null);
    setError(null);
  };

  const handleSave = async (plan: PlanRecord) => {
    if (!draft) return;
    setError(null);

    const smsNum = Number(draft.smsCount);
    const priceNum = Number(draft.priceBdt);

    if (!draft.name.trim()) {
      setError('প্ল্যানের নাম লিখুন।');
      return;
    }
    if (!Number.isInteger(smsNum) || smsNum <= 0) {
      setError('সঠিক SMS সংখ্যা (পূর্ণ সংখ্যা) লিখুন।');
      return;
    }
    if (!Number.isInteger(priceNum) || priceNum <= 0) {
      setError('সঠিক মূল্য (৳) লিখুন।');
      return;
    }

    setSaving(true);
    try {
      const res = await adminSavePlanApi(plan.id, {
        name: draft.name,
        smsCount: smsNum,
        priceBdt: priceNum,
        isPopular: draft.isPopular,
        isActive: plan.isActive !== false,
        sortOrder: plan.sortOrder,
      });
      setEditingPlanId(null);
      setDraft(null);
      setSavedNotice(res.message);
      onShowToast?.(res.message, 'success');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'প্ল্যান সংরক্ষণ করা যায়নি।';
      setError(msg);
      onShowToast?.(msg, 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleCreatePlan = async (e: React.FormEvent) => {
    e.preventDefault();
    setCreateErr(null);

    const smsNum = Math.floor(Number(newSms));
    const priceNum = Math.floor(Number(newPrice));
    if (!newName.trim()) {
      setCreateErr('নতুন প্ল্যানের নাম লিখুন।');
      return;
    }
    if (!Number.isInteger(smsNum) || smsNum <= 0) {
      setCreateErr('সঠিক SMS সংখ্যা (১ বা তার বেশি) লিখুন।');
      return;
    }
    if (!Number.isInteger(priceNum) || priceNum <= 0) {
      setCreateErr('সঠিক মূল্য (৳) লিখুন।');
      return;
    }

    const nextSortOrder =
      plans.reduce((max, p) => Math.max(max, Number(p.sortOrder) || 0), 0) + 1;

    setCreating(true);
    try {
      const res = await adminCreatePlanApi({
        name: newName.trim(),
        smsCount: smsNum,
        priceBdt: priceNum,
        isPopular: newPopular,
        sortOrder: Math.min(100, nextSortOrder),
      });
      setCreateOpen(false);
      setNewName('');
      setNewSms('');
      setNewPrice('');
      setNewPopular(false);
      setSavedNotice(res.message);
      onShowToast?.(res.message, 'success');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'নতুন প্ল্যান তৈরি করা যায়নি।';
      setCreateErr(msg);
      onShowToast?.(msg, 'error');
    } finally {
      setCreating(false);
    }
  };

  const handleToggleActive = async (plan: PlanRecord) => {
    const nextActive = plan.isActive === false;
    setBusyPlanId(plan.id);
    setError(null);
    setSavedNotice(null);
    try {
      const res = await adminTogglePlanActiveApi(plan, nextActive);
      setSavedNotice(res.message);
      onShowToast?.(res.message, 'success');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'প্ল্যানের অবস্থা পরিবর্তন করা যায়নি।';
      setError(msg);
      onShowToast?.(msg, 'error');
    } finally {
      setBusyPlanId(null);
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    setError(null);
    setSavedNotice(null);
    try {
      const res = await adminDeletePlanApi(deleteTarget);
      if (editingPlanId === deleteTarget.id) {
        cancelEdit();
      }
      setDeleteTarget(null);
      setSavedNotice(res.message);
      onShowToast?.(res.message, 'success');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'প্ল্যান মুছে ফেলা যায়নি।';
      setError(msg);
      onShowToast?.(msg, 'error');
      setDeleteTarget(null);
    } finally {
      setDeleting(false);
    }
  };

  const handleSeedDefaults = async () => {
    setSeeding(true);
    setError(null);
    try {
      await seedInitialAdminDataIfEmpty();
      setSavedNotice('প্রাথমিক প্ল্যানগুলো তৈরি করা হয়েছে।');
      onShowToast?.('প্রাথমিক প্ল্যানগুলো তৈরি করা হয়েছে।', 'success');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'প্ল্যান তৈরি করা যায়নি।';
      setError(msg);
      onShowToast?.(msg, 'error');
    } finally {
      setSeeding(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl sm:text-3xl font-bold text-[#122622]">প্ল্যান সম্পাদনা</h1>
        <div className="flex flex-wrap items-center gap-2">
          {plans.length === 0 && !loading && (
            <button
              type="button"
              disabled={seeding}
              onClick={() => void handleSeedDefaults()}
              className="min-h-[42px] px-4 py-2 rounded-xl border border-[#0E6B5C]/30 text-[#0E6B5C] text-sm font-semibold hover:bg-[#EEF6F4] disabled:opacity-60 cursor-pointer"
            >
              {seeding ? 'তৈরি হচ্ছে...' : 'প্রাথমিক প্ল্যান তৈরি করুন'}
            </button>
          )}
          <button
            type="button"
            data-testid="create-new-plan-btn"
            onClick={() => {
              setCreateErr(null);
              setCreateOpen(true);
            }}
            className="min-h-[42px] px-4 py-2 rounded-xl bg-[#0E6B5C] text-white text-sm font-semibold hover:bg-[#0B564A] inline-flex items-center gap-2 cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            নতুন প্ল্যান যোগ করুন
          </button>
        </div>
      </div>

      {savedNotice && (
        <div
          role="status"
          className="rounded-[16px] bg-[#EEF6F4] border border-[#CBE4DF] px-4 py-3 text-sm text-[#0E6B5C] font-medium"
        >
          {savedNotice}
        </div>
      )}

      {error && (
        <div
          role="alert"
          className="rounded-[16px] bg-[#FDF2F2] border border-[#F5C6C6] px-4 py-3 text-sm text-[#9B1C1C]"
        >
          {error}
        </div>
      )}

      {loading ? (
        <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
          {[1, 2, 3].map((n) => (
            <div key={n} className="card-surface p-6 h-60 animate-pulse space-y-4">
              <div className="h-5 w-24 bg-[#ECE5DA] rounded" />
              <div className="h-10 w-32 bg-[#ECE5DA] rounded" />
              <div className="h-10 w-full bg-[#ECE5DA] rounded-xl" />
            </div>
          ))}
        </div>
      ) : plans.length === 0 ? (
        <div className="card-surface p-8 text-center space-y-2 border border-[#ECE5DA]">
          <p className="text-base font-semibold text-[#122622]">কোনো প্ল্যান পাওয়া যায়নি</p>
          <p className="text-sm text-[#5A6A65]">
            উপরের বাটনে ক্লিক করে নতুন প্ল্যান যোগ করুন অথবা প্রাথমিক ৩টি প্ল্যান তৈরি করুন।
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
          {plans.map((plan) => {
            const isEditing = editingPlanId === plan.id && draft !== null;
            const isActive = plan.isActive !== false;
            const isBusy = busyPlanId === plan.id;

            return (
              <div
                key={plan.id}
                data-testid={`admin-plan-card-${plan.id}`}
                className={`card-surface p-6 space-y-4 border transition-opacity ${
                  !isActive
                    ? 'border-[#E5DED3] bg-[#FAF6F0]/60 opacity-80'
                    : plan.isPopular
                      ? 'border-[#E9A426] ring-1 ring-[#E9A426]/40'
                      : 'border-[#ECE5DA]'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 text-xs font-semibold">
                    {isActive ? (
                      <span className="inline-flex items-center gap-1 text-[#0E6B5C]">
                        <Lock className="w-3.5 h-3.5" />
                        <span>{isEditing ? 'সম্পাদনা চালু' : 'সক্রিয় · সংরক্ষিত'}</span>
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-[#F2ECE2] text-[#6B7A75]">
                        নিষ্ক্রিয় (লুকানো)
                      </span>
                    )}
                  </div>

                  {!isEditing && (
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => startEdit(plan)}
                        data-testid={`edit-plan-${plan.id}`}
                        className="min-h-[36px] px-2.5 py-1.5 rounded-xl border border-[#0E6B5C]/25 text-[#0E6B5C] text-xs font-semibold inline-flex items-center gap-1 hover:bg-[#EEF6F4] cursor-pointer disabled:opacity-50"
                      >
                        <Pencil className="w-3.5 h-3.5" />
                        সম্পাদনা
                      </button>
                    </div>
                  )}
                </div>

                {/* Locked View or Editable Inputs */}
                <div className="space-y-3">
                  <div className="space-y-1">
                    <label
                      htmlFor={`plan-name-${plan.id}`}
                      className="block text-xs font-medium text-[#5A6A65]"
                    >
                      প্ল্যানের নাম
                    </label>
                    <input
                      id={`plan-name-${plan.id}`}
                      type="text"
                      value={isEditing ? draft.name : plan.name}
                      disabled={!isEditing}
                      onChange={(e) =>
                        isEditing && setDraft({ ...draft, name: e.target.value })
                      }
                      maxLength={60}
                      className="w-full min-h-[44px] px-3.5 py-2 rounded-xl border text-sm font-bold text-[#122622] disabled:bg-[#FAF6F0] disabled:border-[#E5DED3] disabled:text-[#122622] disabled:cursor-not-allowed bg-white border-[#0E6B5C] focus:outline-none"
                    />
                  </div>

                  <div className="space-y-1">
                    <label
                      htmlFor={`plan-sms-${plan.id}`}
                      className="block text-xs font-medium text-[#5A6A65]"
                    >
                      মোট SMS
                    </label>
                    <input
                      id={`plan-sms-${plan.id}`}
                      type="number"
                      min={1}
                      value={isEditing ? draft.smsCount : String(plan.smsCount)}
                      disabled={!isEditing}
                      onChange={(e) =>
                        isEditing && setDraft({ ...draft, smsCount: e.target.value })
                      }
                      className="w-full min-h-[44px] px-3.5 py-2 rounded-xl border font-mono text-sm font-bold tabular-nums text-[#122622] disabled:bg-[#FAF6F0] disabled:border-[#E5DED3] disabled:cursor-not-allowed bg-white border-[#0E6B5C] focus:outline-none"
                    />
                  </div>

                  <div className="space-y-1">
                    <label
                      htmlFor={`plan-price-${plan.id}`}
                      className="block text-xs font-medium text-[#5A6A65]"
                    >
                      মূল্য (৳ টাকা)
                    </label>
                    <input
                      id={`plan-price-${plan.id}`}
                      type="number"
                      min={1}
                      value={isEditing ? draft.priceBdt : String(plan.priceBdt)}
                      disabled={!isEditing}
                      onChange={(e) =>
                        isEditing && setDraft({ ...draft, priceBdt: e.target.value })
                      }
                      className="w-full min-h-[44px] px-3.5 py-2 rounded-xl border font-mono text-sm font-bold tabular-nums text-[#0E6B5C] disabled:bg-[#FAF6F0] disabled:border-[#E5DED3] disabled:cursor-not-allowed bg-white border-[#0E6B5C] focus:outline-none"
                    />
                  </div>

                  <label className="flex items-center gap-2.5 text-sm text-[#2A3A35] pt-1">
                    <input
                      type="checkbox"
                      checked={isEditing ? draft.isPopular : plan.isPopular}
                      disabled={!isEditing}
                      onChange={(e) =>
                        isEditing && setDraft({ ...draft, isPopular: e.target.checked })
                      }
                      className="w-4 h-4 accent-[#0E6B5C] rounded disabled:cursor-not-allowed"
                    />
                    <span>জনপ্রিয় ব্যাজ দেখান</span>
                  </label>
                </div>

                {!isEditing ? (
                  <div className="pt-3 border-t border-[#F0EAE1] space-y-2.5">
                    <div className="text-xs text-[#6B7A75] flex items-center justify-between tabular-nums">
                      <span>প্রতি SMS ৳{(plan.priceBdt / Math.max(1, plan.smsCount)).toFixed(2)}</span>
                      <span>
                        {plan.updatedAt ? formatDateTime(plan.updatedAt) : formatNumber(plan.smsCount)}
                      </span>
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => void handleToggleActive(plan)}
                        data-testid={`toggle-plan-active-${plan.id}`}
                        className={`flex-1 min-h-[38px] px-3 py-1.5 rounded-xl border text-xs font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50 ${
                          isActive
                            ? 'border-[#E9A426]/60 text-[#8A5A00] hover:bg-[#FFF8EB]'
                            : 'border-[#0E6B5C]/40 text-[#0E6B5C] hover:bg-[#EEF6F4]'
                        }`}
                      >
                        <Power className="w-3.5 h-3.5" />
                        {isBusy ? 'আপডেট হচ্ছে...' : isActive ? 'নিষ্ক্রিয় করুন' : 'সক্রিয় করুন'}
                      </button>
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => setDeleteTarget(plan)}
                        data-testid={`delete-plan-${plan.id}`}
                        aria-label={`${plan.name} মুছে ফেলুন`}
                        className="min-h-[38px] min-w-[38px] px-2.5 rounded-xl border border-[#F0C8C8] text-[#9B1C1C] hover:bg-[#FDF2F2] inline-flex items-center justify-center cursor-pointer disabled:opacity-50"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="flex items-center gap-2 pt-2 border-t border-[#F0EAE1]">
                    <button
                      type="button"
                      disabled={saving}
                      onClick={cancelEdit}
                      className="flex-1 min-h-[42px] px-3 py-2 rounded-xl border border-[#D8D1C5] text-sm font-semibold text-[#4E5E59] inline-flex items-center justify-center gap-1 cursor-pointer"
                    >
                      <X className="w-4 h-4" />
                      বাতিল
                    </button>
                    <button
                      type="button"
                      disabled={saving}
                      data-testid={`save-plan-${plan.id}`}
                      onClick={() => void handleSave(plan)}
                      className="flex-1 min-h-[42px] px-3 py-2 rounded-xl bg-[#0E6B5C] text-white text-sm font-semibold inline-flex items-center justify-center gap-1 hover:bg-[#0B564A] disabled:opacity-60 cursor-pointer"
                    >
                      <Check className="w-4 h-4" />
                      {saving ? 'সংরক্ষণ হচ্ছে...' : 'সংরক্ষণ'}
                    </button>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* Create New Plan Modal */}
      <Modal
        open={createOpen}
        title="নতুন SMS প্ল্যান তৈরি করুন"
        onClose={() => !creating && setCreateOpen(false)}
      >
        <form onSubmit={(e) => void handleCreatePlan(e)} className="space-y-4">
          <div className="space-y-1.5">
            <label htmlFor="new-plan-name" className="block text-sm font-medium text-[#2A3A35]">
              প্ল্যানের নাম
            </label>
            <input
              id="new-plan-name"
              type="text"
              required
              maxLength={60}
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              placeholder="যেমন: এন্টারপ্রাইজ"
              className="w-full min-h-[44px] px-3.5 py-2 rounded-xl border border-[#D8D1C5] text-sm focus:outline-none focus:border-[#0E6B5C]"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            <div className="space-y-1.5">
              <label htmlFor="new-plan-sms" className="block text-sm font-medium text-[#2A3A35]">
                মোট SMS সংখ্যা
              </label>
              <input
                id="new-plan-sms"
                type="number"
                required
                min={1}
                max={10000000}
                value={newSms}
                onChange={(e) => setNewSms(e.target.value)}
                placeholder="10000"
                className="w-full min-h-[44px] px-3.5 py-2 rounded-xl border border-[#D8D1C5] font-mono text-sm tabular-nums focus:outline-none focus:border-[#0E6B5C]"
              />
            </div>

            <div className="space-y-1.5">
              <label htmlFor="new-plan-price" className="block text-sm font-medium text-[#2A3A35]">
                মূল্য (৳ টাকা)
              </label>
              <input
                id="new-plan-price"
                type="number"
                required
                min={1}
                max={10000000}
                value={newPrice}
                onChange={(e) => setNewPrice(e.target.value)}
                placeholder="3500"
                className="w-full min-h-[44px] px-3.5 py-2 rounded-xl border border-[#D8D1C5] font-mono text-sm tabular-nums focus:outline-none focus:border-[#0E6B5C]"
              />
            </div>
          </div>

          <label className="flex items-center gap-2.5 text-sm text-[#2A3A35]">
            <input
              type="checkbox"
              checked={newPopular}
              onChange={(e) => setNewPopular(e.target.checked)}
              className="w-4 h-4 accent-[#0E6B5C] rounded"
            />
            <span>জনপ্রিয় ব্যাজ দেখান</span>
          </label>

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
              {creating ? 'তৈরি হচ্ছে...' : 'প্ল্যান তৈরি করুন'}
            </button>
          </div>
        </form>
      </Modal>

      {/* Delete Plan Confirmation Modal */}
      <Modal
        open={deleteTarget !== null}
        title="প্ল্যান মুছে ফেলবেন?"
        onClose={() => !deleting && setDeleteTarget(null)}
      >
        {deleteTarget && (
          <div className="space-y-4">
            <p className="text-sm text-[#3B4B46] leading-relaxed">
              <strong>{deleteTarget.name}</strong> ({formatNumber(deleteTarget.smsCount)} SMS · ৳
              {formatNumber(deleteTarget.priceBdt)}) প্ল্যানটি স্থায়ীভাবে মুছে ফেলা হবে। পুরোনো গ্রাহকদের ব্যালেন্সে কোনো প্রভাব পড়বে না।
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
                data-testid="confirm-delete-plan-btn"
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
