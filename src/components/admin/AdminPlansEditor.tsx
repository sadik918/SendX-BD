import React, { useEffect, useState } from 'react';
import { Check, Lock, Pencil, X } from 'lucide-react';
import { adminSavePlanApi, seedInitialAdminDataIfEmpty } from '../../services/firestoreService';
import type { PlanRecord } from '../../types/models';
import { formatDateTime, formatNumber } from '../../utils/smsUtils';

interface AdminPlansEditorProps {
  plans: PlanRecord[];
  loading: boolean;
}

interface PlanDraft {
  name: string;
  smsCount: string;
  priceBdt: string;
  isPopular: boolean;
}

export function AdminPlansEditor({ plans, loading }: AdminPlansEditorProps) {
  const [editingPlanId, setEditingPlanId] = useState<string | null>(null);
  const [draft, setDraft] = useState<PlanDraft | null>(null);
  const [saving, setSaving] = useState(false);
  const [seeding, setSeeding] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [savedNotice, setSavedNotice] = useState<string | null>(null);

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
    if (!Number.isFinite(smsNum) || smsNum <= 0) {
      setError('সঠিক SMS সংখ্যা লিখুন।');
      return;
    }
    if (!Number.isFinite(priceNum) || priceNum <= 0) {
      setError('সঠিক মূল্য (৳) লিখুন।');
      return;
    }

    setSaving(true);
    try {
      const res = await adminSavePlanApi(plan.id, {
        name: draft.name.trim(),
        smsCount: Math.floor(smsNum),
        priceBdt: Math.floor(priceNum),
        isPopular: draft.isPopular,
        sortOrder: plan.sortOrder,
      });
      setEditingPlanId(null);
      setDraft(null);
      setSavedNotice(res.message || `${draft.name.trim()} প্ল্যানের পরিবর্তন সংরক্ষিত হয়েছে।`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'প্ল্যান সংরক্ষণ করা যায়নি।');
    } finally {
      setSaving(false);
    }
  };

  const handleSeed = async () => {
    setSeeding(true);
    setError(null);
    try {
      await seedInitialAdminDataIfEmpty();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'ডিফল্ট প্ল্যান তৈরি করা যায়নি।');
    } finally {
      setSeeding(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl sm:text-3xl font-bold text-[#122622]">প্ল্যান সম্পাদনা</h1>
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[#5A6A65]">
          <Lock className="w-3.5 h-3.5" />
          সম্পাদনা চাপার আগ পর্যন্ত সংখ্যা ও মূল্য লক থাকে
        </span>
      </div>

      {error && (
        <div role="alert" className="rounded-[16px] bg-[#FDF2F2] border border-[#F5C6C6] p-4 text-sm text-[#9B1C1C]">
          {error}
        </div>
      )}

      {savedNotice && (
        <div role="status" className="rounded-[16px] bg-[#EEF6F4] border border-[#BBDAD3] p-4 text-sm text-[#0E6B5C]">
          {savedNotice}
        </div>
      )}

      {loading ? (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
          {[1, 2, 3].map((i) => (
            <div key={i} className="card-surface p-6 h-72 animate-pulse" />
          ))}
        </div>
      ) : plans.length === 0 ? (
        <div className="card-surface p-8 border border-[#ECE5DA] text-center space-y-4">
          <p className="text-base text-[#4E5E59]">ডাটাবেসে এখনও কোনো প্ল্যান নেই।</p>
          <button
            type="button"
            disabled={seeding}
            onClick={handleSeed}
            className="min-h-[44px] px-5 py-2 rounded-xl bg-[#0E6B5C] text-white text-sm font-semibold hover:bg-[#0B564A] disabled:opacity-60 cursor-pointer"
          >
            {seeding ? 'তৈরি হচ্ছে...' : '৩টি ডিফল্ট প্ল্যান তৈরি করুন'}
          </button>
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
          {plans.map((plan) => {
            const isEditing = editingPlanId === plan.id && draft !== null;

            return (
              <div
                key={plan.id}
                data-testid={`admin-plan-card-${plan.id}`}
                className={`card-surface p-5 sm:p-6 space-y-4 ${
                  plan.isPopular ? 'ring-2 ring-[#E9A426]' : 'border border-[#ECE5DA]'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="text-xs font-mono text-[#6B7A75]">{plan.id}</span>
                    {plan.isPopular && (
                      <span className="text-xs font-bold text-[#A66E0A]">জনপ্রিয়</span>
                    )}
                  </div>
                  {!isEditing && (
                    <button
                      type="button"
                      onClick={() => startEdit(plan)}
                      aria-label={`${plan.name} সম্পাদনা করুন`}
                      className="min-h-[40px] px-3 py-1.5 rounded-xl border border-[#0E6B5C]/25 text-[#0E6B5C] text-xs font-semibold inline-flex items-center gap-1.5 hover:bg-[#EEF6F4] cursor-pointer"
                    >
                      <Pencil className="w-3.5 h-3.5" />
                      সম্পাদনা
                    </button>
                  )}
                </div>

                <div className="space-y-3.5">
                  <div className="space-y-1">
                    <label
                      htmlFor={`plan-name-${plan.id}`}
                      className="block text-xs font-semibold text-[#4E5E59]"
                    >
                      প্ল্যানের নাম
                    </label>
                    <input
                      id={`plan-name-${plan.id}`}
                      type="text"
                      value={isEditing ? draft.name : plan.name}
                      onChange={(e) => isEditing && setDraft({ ...draft, name: e.target.value })}
                      disabled={!isEditing}
                      maxLength={60}
                      className="w-full min-h-[44px] px-3.5 py-2 rounded-xl border text-sm font-semibold transition-colors disabled:bg-[#FAF6F0] disabled:border-[#E5DED3] disabled:text-[#2A3A35] disabled:cursor-not-allowed bg-white border-[#0E6B5C] text-[#122622]"
                    />
                  </div>

                  <div className="space-y-1">
                    <label
                      htmlFor={`plan-sms-${plan.id}`}
                      className="block text-xs font-semibold text-[#4E5E59]"
                    >
                      SMS সংখ্যা
                    </label>
                    <input
                      id={`plan-sms-${plan.id}`}
                      type="number"
                      min={1}
                      step={1}
                      value={isEditing ? draft.smsCount : String(plan.smsCount)}
                      onChange={(e) => isEditing && setDraft({ ...draft, smsCount: e.target.value })}
                      disabled={!isEditing}
                      className="w-full min-h-[44px] px-3.5 py-2 rounded-xl border font-mono text-sm font-semibold tabular-nums transition-colors disabled:bg-[#FAF6F0] disabled:border-[#E5DED3] disabled:text-[#2A3A35] disabled:cursor-not-allowed bg-white border-[#0E6B5C] text-[#122622]"
                    />
                  </div>

                  <div className="space-y-1">
                    <label
                      htmlFor={`plan-price-${plan.id}`}
                      className="block text-xs font-semibold text-[#4E5E59]"
                    >
                      মূল্য (৳)
                    </label>
                    <input
                      id={`plan-price-${plan.id}`}
                      type="number"
                      min={1}
                      step={1}
                      value={isEditing ? draft.priceBdt : String(plan.priceBdt)}
                      onChange={(e) => isEditing && setDraft({ ...draft, priceBdt: e.target.value })}
                      disabled={!isEditing}
                      className="w-full min-h-[44px] px-3.5 py-2 rounded-xl border font-mono text-sm font-semibold tabular-nums transition-colors disabled:bg-[#FAF6F0] disabled:border-[#E5DED3] disabled:text-[#2A3A35] disabled:cursor-not-allowed bg-white border-[#0E6B5C] text-[#122622]"
                    />
                  </div>

                  {isEditing && (
                    <label className="flex items-center gap-2.5 pt-1 text-sm text-[#2A3A35] cursor-pointer">
                      <input
                        type="checkbox"
                        checked={draft.isPopular}
                        onChange={(e) => setDraft({ ...draft, isPopular: e.target.checked })}
                        className="w-4 h-4 accent-[#0E6B5C]"
                      />
                      <span>জনপ্রিয় হিসেবে চিহ্নিত করুন</span>
                    </label>
                  )}
                </div>

                {isEditing ? (
                  <div className="flex items-center gap-2 pt-2 border-t border-[#F0EAE1]">
                    <button
                      type="button"
                      disabled={saving}
                      onClick={cancelEdit}
                      className="flex-1 min-h-[44px] px-3 py-2 rounded-xl border border-[#D8D1C5] text-sm font-semibold text-[#4E5E59] inline-flex items-center justify-center gap-1.5 hover:bg-[#FAF6F0] cursor-pointer"
                    >
                      <X className="w-4 h-4" />
                      বাতিল
                    </button>
                    <button
                      type="button"
                      disabled={saving}
                      onClick={() => handleSave(plan)}
                      className="flex-1 min-h-[44px] px-3 py-2 rounded-xl bg-[#0E6B5C] text-white text-sm font-semibold inline-flex items-center justify-center gap-1.5 hover:bg-[#0B564A] disabled:opacity-60 cursor-pointer"
                    >
                      <Check className="w-4 h-4" />
                      {saving ? 'সংরক্ষণ...' : 'সংরক্ষণ'}
                    </button>
                  </div>
                ) : (
                  <div className="pt-2 border-t border-[#F0EAE1] flex items-center justify-between text-xs text-[#6B7A75] tabular-nums">
                    <span>৳{formatNumber(plan.priceBdt)} / {formatNumber(plan.smsCount)} SMS</span>
                    <span>{formatDateTime(plan.updatedAt)}</span>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
