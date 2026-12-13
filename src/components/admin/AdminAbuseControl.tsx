import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Edit3,
  Lock,
  Plus,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  Unlock,
  UserX,
  X,
  XCircle,
} from 'lucide-react';
import {
  addAdminGlobalOptOutApi,
  approveCampaignAdminApi,
  fetchAdminAbuseSettingsApi,
  fetchAdminGlobalOptOutsApi,
  proposeReduceCampaignAdminApi,
  rejectCampaignAdminApi,
  removeAdminGlobalOptOutApi,
  saveAdminAbuseSettingsApi,
  type AdminGlobalOptOutItem,
} from '../../services/firestoreService';
import type {
  AdminActorSession,
  CampaignRecord,
  GlobalAbuseSettings,
} from '../../types/models';
import { DEFAULT_GLOBAL_ABUSE_SETTINGS } from '../../utils/prompt08Rules';
import { getCampaignStatusLabelBn } from '../../utils/prompt05Rules';
import {
  canActorPerformPermission,
  createOwnerActorSession,
} from '../../utils/prompt09Rules';
import { validateBdContactPhone } from '../../utils/adminTabHelpers';
import { formatDateTime, formatNumber } from '../../utils/smsUtils';

interface AdminAbuseControlProps {
  actorSession?: AdminActorSession;
  campaigns: CampaignRecord[];
  onShowToast?: (msg: string, type?: 'success' | 'error') => void;
}

export function AdminAbuseControl({
  actorSession = createOwnerActorSession(),
  campaigns,
  onShowToast,
}: AdminAbuseControlProps) {
  const canApprove = canActorPerformPermission(actorSession, 'campaignApproval');
  const canManageAbuse = canActorPerformPermission(actorSession, 'manageBlockedWordsOptOut');

  const [subTab, setSubTab] = useState<'approvals' | 'settings' | 'blocked_words' | 'opt_outs'>(
    canApprove ? 'approvals' : 'settings'
  );
  const [loading, setLoading] = useState(canManageAbuse);
  const [saving, setSaving] = useState(false);
  const [locked, setLocked] = useState(true);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const [settings, setSettings] = useState<Omit<GlobalAbuseSettings, 'updatedAt'>>({
    ...DEFAULT_GLOBAL_ABUSE_SETTINGS,
  });
  const [newWord, setNewWord] = useState('');
  const [wordError, setWordError] = useState<string | null>(null);

  // Global Opt-outs
  const [optOuts, setOptOuts] = useState<AdminGlobalOptOutItem[]>([]);
  const [optPhone, setOptPhone] = useState('');
  const [optPhoneError, setOptPhoneError] = useState<string | null>(null);
  const [optReason, setOptReason] = useState('');
  const [confirmRemoveOptOut, setConfirmRemoveOptOut] = useState<AdminGlobalOptOutItem | null>(
    null
  );

  // Campaign approval action modals
  const [rejectModalCamp, setRejectModalCamp] = useState<CampaignRecord | null>(null);
  const [rejectReason, setRejectReason] = useState('');
  const [reduceModalCamp, setReduceModalCamp] = useState<CampaignRecord | null>(null);
  const [reducedCountInput, setReducedCountInput] = useState('');

  const loadAll = async () => {
    if (!canManageAbuse) {
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      const [cfg, list] = await Promise.all([
        fetchAdminAbuseSettingsApi(),
        fetchAdminGlobalOptOutsApi(),
      ]);
      setSettings({
        defaultMaxCampaignPartsPerDay: cfg.defaultMaxCampaignPartsPerDay,
        defaultMaxRecipientsPerCampaign: cfg.defaultMaxRecipientsPerCampaign,
        defaultMaxIdenticalCampaignPerHour: cfg.defaultMaxIdenticalCampaignPerHour,
        defaultMaxOtpPartsPerDay: cfg.defaultMaxOtpPartsPerDay,
        newCustomerApprovalEnabled: cfg.newCustomerApprovalEnabled,
        minAccountAgeDays: cfg.minAccountAgeDays,
        minTotalSentCount: cfg.minTotalSentCount,
        approvalRecipientThreshold: cfg.approvalRecipientThreshold,
        blockedWords: cfg.blockedWords ?? [],
        invalidRateWarningThresholdPct: cfg.invalidRateWarningThresholdPct,
        invalidRateMinSends24h: cfg.invalidRateMinSends24h,
        autoSuspendOnInvalidRate: cfg.autoSuspendOnInvalidRate,
        cooldownHours: cfg.cooldownHours,
      });
      setOptOuts(list);
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'তথ্য লোড করা যায়নি।',
      });
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadAll();
  }, [canManageAbuse]);

  const approvalQueue = campaigns.filter(
    (c) => c.status === 'pending_approval' || c.status === 'reduced_pending_confirm'
  );

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving) return;
    setSaving(true);
    setFeedback(null);
    try {
      const res = await saveAdminAbuseSettingsApi(settings);
      setSettings({
        defaultMaxCampaignPartsPerDay: res.settings.defaultMaxCampaignPartsPerDay,
        defaultMaxRecipientsPerCampaign: res.settings.defaultMaxRecipientsPerCampaign,
        defaultMaxIdenticalCampaignPerHour: res.settings.defaultMaxIdenticalCampaignPerHour,
        defaultMaxOtpPartsPerDay: res.settings.defaultMaxOtpPartsPerDay,
        newCustomerApprovalEnabled: res.settings.newCustomerApprovalEnabled,
        minAccountAgeDays: res.settings.minAccountAgeDays,
        minTotalSentCount: res.settings.minTotalSentCount,
        approvalRecipientThreshold: res.settings.approvalRecipientThreshold,
        blockedWords: res.settings.blockedWords,
        invalidRateWarningThresholdPct: res.settings.invalidRateWarningThresholdPct,
        invalidRateMinSends24h: res.settings.invalidRateMinSends24h,
        autoSuspendOnInvalidRate: res.settings.autoSuspendOnInvalidRate,
        cooldownHours: res.settings.cooldownHours,
      });
      setLocked(true);
      setFeedback({ type: 'ok', text: res.message });
      onShowToast?.(res.message, 'success');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'সংরক্ষণ করা যায়নি।';
      setFeedback({ type: 'err', text: msg });
      onShowToast?.(msg, 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleAddBlockedWord = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving) return;
    setWordError(null);
    const trimmed = newWord.trim();
    if (trimmed.length < 2) {
      setWordError('কমপক্ষে ২ অক্ষরের ব্লক শব্দ লিখুন।');
      return;
    }
    if (settings.blockedWords.some((w) => w.toLowerCase() === trimmed.toLowerCase())) {
      setWordError('এই শব্দটি ইতিমধ্যেই তালিকায় আছে।');
      return;
    }
    const nextWords = Array.from(new Set([...settings.blockedWords, trimmed]));
    setSaving(true);
    setFeedback(null);
    try {
      const res = await saveAdminAbuseSettingsApi({ ...settings, blockedWords: nextWords });
      setSettings((prev) => ({ ...prev, blockedWords: res.settings.blockedWords }));
      setNewWord('');
      const okMsg = `"${trimmed}" ব্লক তালিকায় যোগ হয়েছে।`;
      setFeedback({ type: 'ok', text: okMsg });
      onShowToast?.(okMsg, 'success');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'যোগ করা যায়নি।';
      setFeedback({ type: 'err', text: msg });
      onShowToast?.(msg, 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleRemoveBlockedWord = async (word: string) => {
    if (saving) return;
    const nextWords = settings.blockedWords.filter((w) => w !== word);
    setSaving(true);
    setFeedback(null);
    try {
      const res = await saveAdminAbuseSettingsApi({ ...settings, blockedWords: nextWords });
      setSettings((prev) => ({ ...prev, blockedWords: res.settings.blockedWords }));
      const okMsg = `"${word}" ব্লক তালিকা থেকে সরানো হয়েছে।`;
      setFeedback({ type: 'ok', text: okMsg });
      onShowToast?.(okMsg, 'success');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'সরানো যায়নি।';
      setFeedback({ type: 'err', text: msg });
      onShowToast?.(msg, 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleAddOptOut = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving) return;
    setOptPhoneError(null);
    const check = validateBdContactPhone(optPhone, { required: true });
    if (!check.ok) {
      setOptPhoneError(check.errorBn);
      return;
    }
    setSaving(true);
    setFeedback(null);
    try {
      const res = await addAdminGlobalOptOutApi({
        phone: check.normalized,
        reason: optReason.trim() || undefined,
      });
      setOptPhone('');
      setOptReason('');
      const okMsg = `${res.maskedPhone} — ${res.message}`;
      setFeedback({ type: 'ok', text: okMsg });
      onShowToast?.(okMsg, 'success');
      const list = await fetchAdminGlobalOptOutsApi();
      setOptOuts(list);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'যোগ করা যায়নি।';
      setFeedback({ type: 'err', text: msg });
      onShowToast?.(msg, 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleConfirmRemoveOptOut = async () => {
    if (saving || !confirmRemoveOptOut) return;
    setSaving(true);
    setFeedback(null);
    try {
      const res = await removeAdminGlobalOptOutApi(confirmRemoveOptOut.id);
      setConfirmRemoveOptOut(null);
      setFeedback({ type: 'ok', text: res.message });
      onShowToast?.(res.message, 'success');
      const list = await fetchAdminGlobalOptOutsApi();
      setOptOuts(list);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'অপসারণ করা যায়নি।';
      setFeedback({ type: 'err', text: msg });
      onShowToast?.(msg, 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleApproveCampaign = async (c: CampaignRecord) => {
    if (saving) return;
    setSaving(true);
    setFeedback(null);
    try {
      const res = await approveCampaignAdminApi(c.id);
      setFeedback({ type: 'ok', text: res.message });
      onShowToast?.(res.message, 'success');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'অনুমোদন করা যায়নি।';
      setFeedback({ type: 'err', text: msg });
      onShowToast?.(msg, 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleConfirmRejectCampaign = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving || !rejectModalCamp) return;
    setSaving(true);
    setFeedback(null);
    try {
      const res = await rejectCampaignAdminApi(rejectModalCamp.id, rejectReason.trim());
      setRejectModalCamp(null);
      setRejectReason('');
      setFeedback({ type: 'ok', text: res.message });
      onShowToast?.(res.message, 'success');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'প্রত্যাখ্যান করা যায়নি।';
      setFeedback({ type: 'err', text: msg });
      onShowToast?.(msg, 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleConfirmProposeReduce = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving || !reduceModalCamp) return;
    setSaving(true);
    setFeedback(null);
    try {
      const res = await proposeReduceCampaignAdminApi(
        reduceModalCamp.id,
        Math.floor(Number(reducedCountInput || 0))
      );
      setReduceModalCamp(null);
      setReducedCountInput('');
      setFeedback({ type: 'ok', text: res.message });
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'প্রস্তাব পাঠানো যায়নি।',
      });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl sm:text-3xl font-bold text-[#122622]">অপব্যবহার সুরক্ষা ও সীমা</h1>
      </div>

      {/* Sub-tab bar */}
      <div className="flex flex-wrap gap-2">
        {canApprove && (
          <button
            type="button"
            onClick={() => setSubTab('approvals')}
            className={`min-h-[42px] px-4 py-2 rounded-xl text-sm font-semibold cursor-pointer inline-flex items-center gap-2 ${
              subTab === 'approvals'
                ? 'bg-[#0E6B5C] text-white'
                : 'bg-white border border-[#E5DED3] text-[#3B4B46]'
            }`}
          >
            <span>অনুমোদন কিউ</span>
            {approvalQueue.length > 0 && (
              <span
                className={`px-2 py-0.5 rounded-full text-xs font-bold tabular-nums ${
                  subTab === 'approvals'
                    ? 'bg-[#E9A426] text-[#122622]'
                    : 'bg-[#FFF3DC] text-[#8A5A00]'
                }`}
              >
                {formatNumber(approvalQueue.length)}
              </span>
            )}
          </button>
        )}

        {canManageAbuse && (
          <>
            <button
              type="button"
              onClick={() => setSubTab('settings')}
              className={`min-h-[42px] px-4 py-2 rounded-xl text-sm font-semibold cursor-pointer ${
                subTab === 'settings'
                  ? 'bg-[#0E6B5C] text-white'
                  : 'bg-white border border-[#E5DED3] text-[#3B4B46]'
              }`}
            >
              সুরক্ষা নিয়ম ও সীমা
            </button>

            <button
              type="button"
              onClick={() => setSubTab('blocked_words')}
              className={`min-h-[42px] px-4 py-2 rounded-xl text-sm font-semibold cursor-pointer inline-flex items-center gap-2 ${
                subTab === 'blocked_words'
                  ? 'bg-[#0E6B5C] text-white'
                  : 'bg-white border border-[#E5DED3] text-[#3B4B46]'
              }`}
            >
              <span>ব্লক তালিকা</span>
              <span className="text-xs opacity-80 tabular-nums">
                ({formatNumber(settings.blockedWords.length)})
              </span>
            </button>

            <button
              type="button"
              onClick={() => setSubTab('opt_outs')}
              className={`min-h-[42px] px-4 py-2 rounded-xl text-sm font-semibold cursor-pointer inline-flex items-center gap-2 ${
                subTab === 'opt_outs'
                  ? 'bg-[#0E6B5C] text-white'
                  : 'bg-white border border-[#E5DED3] text-[#3B4B46]'
              }`}
            >
              <span>গ্লোবাল Opt-Out</span>
              <span className="text-xs opacity-80 tabular-nums">({formatNumber(optOuts.length)})</span>
            </button>
          </>
        )}
      </div>

      {feedback && (
        <div
          className={`rounded-xl px-4 py-3 text-sm border flex items-center gap-2 ${
            feedback.type === 'ok'
              ? 'bg-[#EEF6F4] border-[#BBDAD3] text-[#0E6B5C]'
              : 'bg-[#FDF2F2] border-[#F5C6C6] text-[#9B1C1C]'
          }`}
        >
          {feedback.type === 'ok' ? (
            <CheckCircle2 className="w-4 h-4 shrink-0" />
          ) : (
            <AlertTriangle className="w-4 h-4 shrink-0" />
          )}
          <span>{feedback.text}</span>
        </div>
      )}

      {/* 1. Pending Approval Queue */}
      {subTab === 'approvals' && (
        <div className="space-y-4">
          {approvalQueue.length === 0 ? (
            <div className="card-surface p-8 text-center border border-[#ECE5DA]">
              <ShieldCheck className="w-10 h-10 text-[#0E6B5C] mx-auto mb-2" />
              <p className="text-sm font-semibold text-[#122622]">
                এই মুহূর্তে অনুমোদনের জন্য কোনো ক্যাম্পেইন অপেক্ষমাণ নেই
              </p>
            </div>
          ) : (
            approvalQueue.map((c) => (
              <div
                key={c.id}
                className="card-surface p-5 border border-[#ECE5DA] space-y-3"
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="font-bold text-base text-[#122622]">{c.name}</h3>
                      <span
                        className={`px-2.5 py-0.5 rounded-full text-xs font-semibold ${
                          c.status === 'pending_approval'
                            ? 'bg-[#FFF3DC] text-[#8A5A00]'
                            : 'bg-[#EEF6F4] text-[#0E6B5C]'
                        }`}
                      >
                        {getCampaignStatusLabelBn(c.status)}
                      </span>
                    </div>
                    <p className="text-xs text-[#5A6A65] mt-1">
                      গ্রাহক: <span className="font-semibold text-[#122622]">{c.userName}</span> ·
                      প্রাপক: <span className="font-bold tabular-nums">{formatNumber(c.totalRecipients)}</span> ·
                      SMS পার্ট: <span className="font-bold tabular-nums">{formatNumber(c.totalParts)}</span> ·{' '}
                      {formatDateTime(c.createdAt)}
                    </p>
                  </div>

                  {c.matchedBlockedWord && (
                    <span className="px-2.5 py-1 rounded-lg bg-[#FDF2F2] border border-[#F5C6C6] text-xs font-semibold text-[#9B1C1C]">
                      মিল পাওয়া ব্লক শব্দ (শুধু অ্যাডমিন): {c.matchedBlockedWord}
                    </span>
                  )}
                </div>

                {c.approvalReasonBn && (
                  <p className="text-xs font-medium text-[#8A5A00] bg-[#FFF8EB] rounded-lg px-3 py-2 border border-[#F3D79B]">
                    {c.approvalReasonBn}
                  </p>
                )}

                <div className="rounded-xl bg-[#FAF6F0] p-3 border border-[#E8E2D9] text-sm text-[#1A2421] whitespace-pre-wrap">
                  {c.messageBody}
                </div>

                {c.status === 'reduced_pending_confirm' && c.proposedReducedCount && (
                  <div className="text-xs font-semibold text-[#0E6B5C] bg-[#EEF6F4] px-3 py-2 rounded-lg">
                    প্রস্তাবিত কম প্রাপক সংখ্যা: {formatNumber(c.proposedReducedCount)} জন — গ্রাহকের নিশ্চিতকরণের অপেক্ষায় আছে।
                  </div>
                )}

                <div className="flex flex-wrap gap-2 pt-1">
                  {c.status === 'pending_approval' && (
                    <>
                      <button
                        type="button"
                        disabled={saving}
                        onClick={() => void handleApproveCampaign(c)}
                        className="min-h-[40px] px-4 py-2 rounded-xl bg-[#0E6B5C] text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
                      >
                        <CheckCircle2 className="w-4 h-4" /> অনুমোদন ও কিউ করুন
                      </button>

                      {c.totalRecipients > 1 && (
                        <button
                          type="button"
                          disabled={saving}
                          onClick={() => {
                            setReduceModalCamp(c);
                            setReducedCountInput(String(Math.max(1, Math.floor(c.totalRecipients / 2))));
                          }}
                          className="min-h-[40px] px-4 py-2 rounded-xl bg-[#FFF8EB] border border-[#F3D79B] text-[#8A5A00] text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                        >
                          কম সংখ্যায় অনুমোদন
                        </button>
                      )}
                    </>
                  )}

                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => {
                      setRejectModalCamp(c);
                      setRejectReason('');
                    }}
                    className="min-h-[40px] px-4 py-2 rounded-xl bg-[#FDF2F2] border border-[#F5C6C6] text-[#9B1C1C] text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <XCircle className="w-4 h-4" /> প্রত্যাখ্যান ও ফেরত দিন
                  </button>
                </div>
              </div>
            ))
          )}
        </div>
      )}

      {/* 2. Global Limits & Risk Settings */}
      {subTab === 'settings' && (
        <form
          onSubmit={handleSaveSettings}
          className="card-surface p-5 sm:p-6 border border-[#ECE5DA] space-y-6"
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2 text-sm text-[#4E5E59]">
              {locked ? <Lock className="w-4 h-4 text-[#0E6B5C]" /> : <Unlock className="w-4 h-4 text-[#E9A426]" />}
              <span>
                {locked
                  ? 'নিরাপত্তার জন্য সীমা ফর্ম লক করা আছে — পরিবর্তন করতে "সম্পাদনা করুন" চাপুন'
                  : 'সম্পাদনা মোড চালু আছে'}
              </span>
            </div>
            {locked ? (
              <button
                type="button"
                onClick={() => setLocked(false)}
                className="min-h-[40px] px-4 py-2 rounded-xl bg-[#0E6B5C] text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Edit3 className="w-3.5 h-3.5" /> সম্পাদনা করুন
              </button>
            ) : (
              <button
                type="button"
                onClick={() => {
                  setLocked(true);
                  void loadAll();
                }}
                className="min-h-[40px] px-4 py-2 rounded-xl border border-[#D8D1C5] text-xs font-semibold text-[#3B4B46] cursor-pointer"
              >
                বাতিল
              </button>
            )}
          </div>

          <div className="rounded-xl bg-[#FAF6F0] border border-[#E8E2D9] p-3.5 text-xs text-[#4E5E59]">
            এই সীমা ও সুরক্ষা নিয়মগুলো অপারেটরের SIM ব্লক হওয়ার ঝুঁকি কমাতে সাহায্য করে; তবে মোবাইল অপারেটর নিজস্ব নীতিমালায় যেকোনো সময় SIM সীমিত করতে পারে।
          </div>

          {loading ? (
            <div className="py-6 text-center text-sm text-[#5A6A65]">লোড হচ্ছে...</div>
          ) : (
            <>
              <div>
                <h2 className="text-base font-bold text-[#122622] mb-3">ডিফল্ট গ্রাহক প্রেরণ সীমা</h2>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div className="space-y-1">
                    <label className="block text-xs font-semibold text-[#3B4B46]">
                      দৈনিক সাধারণ/ক্যাম্পেইন পার্ট সীমা
                    </label>
                    <input
                      type="number"
                      min={1}
                      disabled={locked}
                      value={settings.defaultMaxCampaignPartsPerDay}
                      onChange={(e) =>
                        setSettings((s) => ({
                          ...s,
                          defaultMaxCampaignPartsPerDay: Math.max(1, Number(e.target.value) || 1),
                        }))
                      }
                      className="w-full min-h-[42px] px-3 rounded-xl border border-[#D8D1C5] bg-white disabled:bg-[#FAF6F0] text-sm tabular-nums"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="block text-xs font-semibold text-[#3B4B46]">
                      দৈনিক OTP ও জরুরি অ্যালার্ট পার্ট সীমা
                    </label>
                    <input
                      type="number"
                      min={1}
                      disabled={locked}
                      value={settings.defaultMaxOtpPartsPerDay}
                      onChange={(e) =>
                        setSettings((s) => ({
                          ...s,
                          defaultMaxOtpPartsPerDay: Math.max(1, Number(e.target.value) || 1),
                        }))
                      }
                      className="w-full min-h-[42px] px-3 rounded-xl border border-[#D8D1C5] bg-white disabled:bg-[#FAF6F0] text-sm tabular-nums"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="block text-xs font-semibold text-[#3B4B46]">
                      প্রতি ক্যাম্পেইন/বাল্ক সর্বোচ্চ প্রাপক
                    </label>
                    <input
                      type="number"
                      min={1}
                      disabled={locked}
                      value={settings.defaultMaxRecipientsPerCampaign}
                      onChange={(e) =>
                        setSettings((s) => ({
                          ...s,
                          defaultMaxRecipientsPerCampaign: Math.max(1, Number(e.target.value) || 1),
                        }))
                      }
                      className="w-full min-h-[42px] px-3 rounded-xl border border-[#D8D1C5] bg-white disabled:bg-[#FAF6F0] text-sm tabular-nums"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="block text-xs font-semibold text-[#3B4B46]">
                      ঘণ্টায় সর্বোচ্চ একই ক্যাম্পেইন
                    </label>
                    <input
                      type="number"
                      min={1}
                      disabled={locked}
                      value={settings.defaultMaxIdenticalCampaignPerHour}
                      onChange={(e) =>
                        setSettings((s) => ({
                          ...s,
                          defaultMaxIdenticalCampaignPerHour: Math.max(1, Number(e.target.value) || 1),
                        }))
                      }
                      className="w-full min-h-[42px] px-3 rounded-xl border border-[#D8D1C5] bg-white disabled:bg-[#FAF6F0] text-sm tabular-nums"
                    />
                  </div>
                </div>
              </div>

              <div className="border-t border-[#ECE5DA] pt-5 space-y-4">
                <label className="flex items-center justify-between gap-3 cursor-pointer">
                  <div>
                    <span className="block text-sm font-bold text-[#122622]">
                      নতুন গ্রাহকের বড় ক্যাম্পেইন অনুমোদন সিস্টেম
                    </span>
                    <span className="text-xs text-[#5A6A65]">
                      চালু থাকলে নতুন বা কম-ব্যবহৃত অ্যাকাউন্টের বড় ক্যাম্পেইন আগে অ্যাডমিন অনুমোদনে যাবে (OTP মুক্ত)
                    </span>
                  </div>
                  <input
                    type="checkbox"
                    disabled={locked}
                    checked={settings.newCustomerApprovalEnabled}
                    onChange={(e) =>
                      setSettings((s) => ({ ...s, newCustomerApprovalEnabled: e.target.checked }))
                    }
                    className="w-5 h-5 accent-[#0E6B5C]"
                  />
                </label>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                  <div className="space-y-1">
                    <label className="block text-xs font-semibold text-[#3B4B46]">
                      সর্বনিম্ন অ্যাকাউন্ট বয়স (দিন)
                    </label>
                    <input
                      type="number"
                      min={0}
                      disabled={locked}
                      value={settings.minAccountAgeDays}
                      onChange={(e) =>
                        setSettings((s) => ({
                          ...s,
                          minAccountAgeDays: Math.max(0, Number(e.target.value) || 0),
                        }))
                      }
                      className="w-full min-h-[42px] px-3 rounded-xl border border-[#D8D1C5] bg-white disabled:bg-[#FAF6F0] text-sm tabular-nums"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="block text-xs font-semibold text-[#3B4B46]">
                      সর্বনিম্ন মোট পাঠানো SMS
                    </label>
                    <input
                      type="number"
                      min={0}
                      disabled={locked}
                      value={settings.minTotalSentCount}
                      onChange={(e) =>
                        setSettings((s) => ({
                          ...s,
                          minTotalSentCount: Math.max(0, Number(e.target.value) || 0),
                        }))
                      }
                      className="w-full min-h-[42px] px-3 rounded-xl border border-[#D8D1C5] bg-white disabled:bg-[#FAF6F0] text-sm tabular-nums"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="block text-xs font-semibold text-[#3B4B46]">
                      প্রাপক সংখ্যা সীমা (এর বেশি হলে অনুমোদন)
                    </label>
                    <input
                      type="number"
                      min={1}
                      disabled={locked}
                      value={settings.approvalRecipientThreshold}
                      onChange={(e) =>
                        setSettings((s) => ({
                          ...s,
                          approvalRecipientThreshold: Math.max(1, Number(e.target.value) || 1),
                        }))
                      }
                      className="w-full min-h-[42px] px-3 rounded-xl border border-[#D8D1C5] bg-white disabled:bg-[#FAF6F0] text-sm tabular-nums"
                    />
                  </div>
                </div>
              </div>

              <div className="border-t border-[#ECE5DA] pt-5 space-y-4">
                <h2 className="text-base font-bold text-[#122622]">ভুল নম্বর সতর্কতা ও স্বয়ংক্রিয় ব্যবস্থা</h2>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                  <div className="space-y-1">
                    <label className="block text-xs font-semibold text-[#3B4B46]">
                      ভুল নম্বরের হার সতর্কতা সীমা (%)
                    </label>
                    <input
                      type="number"
                      min={1}
                      max={100}
                      disabled={locked}
                      value={settings.invalidRateWarningThresholdPct}
                      onChange={(e) =>
                        setSettings((s) => ({
                          ...s,
                          invalidRateWarningThresholdPct: Math.min(100, Math.max(1, Number(e.target.value) || 30)),
                        }))
                      }
                      className="w-full min-h-[42px] px-3 rounded-xl border border-[#D8D1C5] bg-white disabled:bg-[#FAF6F0] text-sm tabular-nums"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="block text-xs font-semibold text-[#3B4B46]">
                      সর্বনিম্ন ২৪ ঘণ্টা প্রেরণ সংখ্যা
                    </label>
                    <input
                      type="number"
                      min={1}
                      disabled={locked}
                      value={settings.invalidRateMinSends24h}
                      onChange={(e) =>
                        setSettings((s) => ({
                          ...s,
                          invalidRateMinSends24h: Math.max(1, Number(e.target.value) || 100),
                        }))
                      }
                      className="w-full min-h-[42px] px-3 rounded-xl border border-[#D8D1C5] bg-white disabled:bg-[#FAF6F0] text-sm tabular-nums"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="block text-xs font-semibold text-[#3B4B46]">
                      সতর্কতা বিরতি (ঘণ্টা)
                    </label>
                    <input
                      type="number"
                      min={1}
                      disabled={locked}
                      value={settings.cooldownHours}
                      onChange={(e) =>
                        setSettings((s) => ({
                          ...s,
                          cooldownHours: Math.max(1, Number(e.target.value) || 24),
                        }))
                      }
                      className="w-full min-h-[42px] px-3 rounded-xl border border-[#D8D1C5] bg-white disabled:bg-[#FAF6F0] text-sm tabular-nums"
                    />
                  </div>
                </div>

                <label className="flex items-center justify-between gap-3 cursor-pointer pt-1">
                  <div>
                    <span className="block text-sm font-bold text-[#9B1C1C]">
                      ভুল নম্বরের হার সীমা ছাড়ালে স্বয়ংক্রিয় প্রেরণ স্থগিত করুন
                    </span>
                    <span className="text-xs text-[#5A6A65]">
                      ডিফল্ট বন্ধ থাকে — চালু করলে অতিরিক্ত ভুল নম্বরের গ্রাহকের পাঠানো সাময়িকভাবে বন্ধ হবে
                    </span>
                  </div>
                  <input
                    type="checkbox"
                    disabled={locked}
                    checked={settings.autoSuspendOnInvalidRate}
                    onChange={(e) =>
                      setSettings((s) => ({ ...s, autoSuspendOnInvalidRate: e.target.checked }))
                    }
                    className="w-5 h-5 accent-[#9B1C1C]"
                  />
                </label>
              </div>

              {!locked && (
                <div className="pt-2 flex justify-end">
                  <button
                    type="submit"
                    disabled={saving}
                    className="min-h-[44px] px-6 py-2.5 rounded-xl bg-[#0E6B5C] text-white text-sm font-semibold cursor-pointer disabled:opacity-60"
                  >
                    {saving ? 'সংরক্ষণ হচ্ছে...' : 'সুরক্ষা নিয়ম সংরক্ষণ করুন'}
                  </button>
                </div>
              )}
            </>
          )}
        </form>
      )}

      {/* 3. Blocked Words List (Admin-Only Visibility) */}
      {subTab === 'blocked_words' && (
        <div className="card-surface p-5 sm:p-6 border border-[#ECE5DA] space-y-5">
          <div className="rounded-xl bg-[#FFF8EB] border border-[#F3D79B] p-3.5 text-xs text-[#8A5A00]">
            এই শব্দগুলোর তালিকা শুধুমাত্র সুপার অ্যাডমিনের জন্য। ক্যাম্পেইন বা সাধারণ বার্তায় এসব শব্দ থাকলে তা অনুমোদনের অপেক্ষায় থাকবে, কিন্তু গ্রাহক কখনোই তালিকার কোনো শব্দ দেখতে পাবেন না। OTP ও জরুরি অ্যালার্ট এতে আটকাবে না।
          </div>

          <form onSubmit={handleAddBlockedWord} className="space-y-1.5">
            <div className="flex flex-wrap gap-2">
              <input
                type="text"
                value={newWord}
                onChange={(e) => {
                  setNewWord(e.target.value);
                  setWordError(null);
                }}
                placeholder="নতুন ব্লক শব্দ লিখুন (বাংলা বা ইংরেজি)..."
                className="flex-1 min-w-[200px] min-h-[42px] px-3.5 rounded-xl border border-[#D8D1C5] bg-white text-sm"
              />
              <button
                type="submit"
                disabled={saving || !newWord.trim()}
                className="min-h-[42px] px-4 py-2 rounded-xl bg-[#0E6B5C] text-white text-sm font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
              >
                <Plus className="w-4 h-4" /> {saving ? 'যোগ হচ্ছে...' : 'শব্দ যোগ করুন'}
              </button>
            </div>
            {wordError && (
              <p role="alert" className="text-xs font-medium text-[#B42318]">
                {wordError}
              </p>
            )}
          </form>

          {settings.blockedWords.length === 0 ? (
            <p className="text-sm text-[#5A6A65] py-4 text-center">
              এখনও কোনো ব্লক শব্দ যোগ করা হয়নি।
            </p>
          ) : (
            <div className="flex flex-wrap gap-2">
              {settings.blockedWords.map((w) => (
                <span
                  key={w}
                  className="inline-flex items-center gap-2 px-3 py-1.5 rounded-xl bg-[#FAF6F0] border border-[#D8D1C5] text-sm font-medium text-[#122622]"
                >
                  <span>{w}</span>
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => void handleRemoveBlockedWord(w)}
                    aria-label={`${w} সরান`}
                    className="text-[#9B1C1C] hover:bg-[#FDF2F2] rounded-full p-0.5 cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </span>
              ))}
            </div>
          )}
        </div>
      )}

      {/* 4. Global Opt-Out Registry */}
      {subTab === 'opt_outs' && (
        <div className="space-y-4">
          <div className="card-surface p-5 border border-[#ECE5DA] space-y-4">
            <p className="text-xs text-[#4E5E59]">
              গ্লোবাল Opt-Out নম্বরগুলোতে সব গ্রাহকের প্রচারণামূলক ক্যাম্পেইন/বাল্ক SMS স্বয়ংক্রিয়ভাবে বাদ যাবে (OTP ও জরুরি অ্যালার্ট চালু থাকবে)। নম্বরগুলো হ্যাশ ও আংশিক মাস্ক অবস্থায় সংরক্ষিত থাকে।
            </p>
            <form onSubmit={handleAddOptOut} className="space-y-1.5">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <input
                  type="tel"
                  value={optPhone}
                  onChange={(e) => {
                    setOptPhone(e.target.value);
                    setOptPhoneError(null);
                  }}
                  placeholder="01712345678"
                  required
                  className="min-h-[42px] px-3.5 rounded-xl border border-[#D8D1C5] font-mono text-sm"
                />
                <input
                  type="text"
                  value={optReason}
                  onChange={(e) => setOptReason(e.target.value)}
                  placeholder="কারণ (যেমন: প্রাপকের অভিযোগ)"
                  className="min-h-[42px] px-3.5 rounded-xl border border-[#D8D1C5] text-sm"
                />
                <button
                  type="submit"
                  disabled={saving}
                  className="min-h-[42px] px-4 py-2 rounded-xl bg-[#0E6B5C] text-white text-sm font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-60"
                >
                  <UserX className="w-4 h-4" /> {saving ? 'যোগ হচ্ছে...' : 'Opt-Out যোগ করুন'}
                </button>
              </div>
              {optPhoneError && (
                <p role="alert" className="text-xs font-medium text-[#B42318]">
                  {optPhoneError}
                </p>
              )}
            </form>
          </div>

          <div className="card-surface p-5 border border-[#ECE5DA]">
            {optOuts.length === 0 ? (
              <p className="text-sm text-[#5A6A65] text-center py-6">
                গ্লোবাল Opt-Out তালিকায় কোনো নম্বর নেই।
              </p>
            ) : (
              <div className="divide-y divide-[#ECE5DA]">
                {optOuts.map((o) => (
                  <div
                    key={o.id}
                    className="py-3 flex flex-wrap items-center justify-between gap-2"
                  >
                    <div>
                      <p className="font-mono font-bold text-sm text-[#122622]">{o.maskedPhone}</p>
                      <p className="text-xs text-[#5A6A65]">
                        {o.reason || 'কোনো কারণ উল্লেখ নেই'} · যোগ করেছেন: {o.addedByName}
                      </p>
                    </div>
                    <button
                      type="button"
                      disabled={saving}
                      onClick={() => setConfirmRemoveOptOut(o)}
                      className="min-h-[36px] px-3 py-1.5 rounded-xl bg-[#FDF2F2] border border-[#F5C6C6] text-xs font-semibold text-[#9B1C1C] inline-flex items-center gap-1 cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" /> সরান
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Reject Modal */}
      {rejectModalCamp && (
        <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4">
          <form
            onSubmit={handleConfirmRejectCampaign}
            className="bg-white rounded-[16px] max-w-md w-full p-5 space-y-4 shadow-xl"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-lg font-bold text-[#122622]">ক্যাম্পেইন প্রত্যাখ্যান করুন</h3>
              <button
                type="button"
                onClick={() => setRejectModalCamp(null)}
                className="p-1 text-[#5A6A65] cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <p className="text-xs text-[#4E5E59]">
              "{rejectModalCamp.name}" প্রত্যাখ্যান করলে রিজার্ভ করা {formatNumber(rejectModalCamp.reservedParts)} SMS গ্রাহকের ওয়ালেটে স্বয়ংক্রিয়ভাবে ফেরত যাবে।
            </p>
            <textarea
              rows={3}
              required
              value={rejectReason}
              onChange={(e) => setRejectReason(e.target.value)}
              placeholder="প্রত্যাখ্যানের কারণ বাংলায় লিখুন..."
              className="w-full px-3 py-2 rounded-xl border border-[#D8D1C5] text-sm"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setRejectModalCamp(null)}
                className="min-h-[40px] px-4 rounded-xl border border-[#D8D1C5] text-sm font-semibold text-[#3B4B46] cursor-pointer"
              >
                বাতিল
              </button>
              <button
                type="submit"
                disabled={saving || !rejectReason.trim()}
                className="min-h-[40px] px-4 rounded-xl bg-[#9B1C1C] text-white text-sm font-semibold cursor-pointer disabled:opacity-60"
              >
                প্রত্যাখ্যান ও ফেরত নিশ্চিত করুন
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Reduce Proposal Modal */}
      {reduceModalCamp && (
        <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4">
          <form
            onSubmit={handleConfirmProposeReduce}
            className="bg-white rounded-[16px] max-w-md w-full p-5 space-y-4 shadow-xl"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-lg font-bold text-[#122622]">কম সংখ্যায় অনুমোদনের প্রস্তাব</h3>
              <button
                type="button"
                onClick={() => setReduceModalCamp(null)}
                className="p-1 text-[#5A6A65] cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <p className="text-xs text-[#4E5E59]">
              মোট প্রাপক {formatNumber(reduceModalCamp.totalRecipients)} জন। কতজন প্রাপকের জন্য অনুমোদন করতে চান লিখুন — গ্রাহক নিশ্চিত করলে কেবল সেই সংখ্যক প্রাপকের SMS কিউ হবে এবং বাকি ব্যালেন্স ফেরত যাবে।
            </p>
            <input
              type="number"
              min={1}
              max={Math.max(1, reduceModalCamp.totalRecipients - 1)}
              required
              value={reducedCountInput}
              onChange={(e) => setReducedCountInput(e.target.value)}
              className="w-full min-h-[42px] px-3 rounded-xl border border-[#D8D1C5] text-sm tabular-nums"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setReduceModalCamp(null)}
                className="min-h-[40px] px-4 rounded-xl border border-[#D8D1C5] text-sm font-semibold text-[#3B4B46] cursor-pointer"
              >
                বাতিল
              </button>
              <button
                type="submit"
                disabled={saving}
                className="min-h-[40px] px-4 rounded-xl bg-[#0E6B5C] text-white text-sm font-semibold cursor-pointer"
              >
                প্রস্তাব পাঠান
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Confirm Remove Global Opt-Out Modal */}
      {confirmRemoveOptOut && (
        <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4">
          <div className="bg-white rounded-[16px] max-w-sm w-full p-5 space-y-4 shadow-xl">
            <div className="flex items-center gap-2 text-[#9B1C1C]">
              <ShieldAlert className="w-5 h-5" />
              <h3 className="text-base font-bold">Opt-Out নম্বর অপসারণ নিশ্চিত করুন</h3>
            </div>
            <p className="text-sm text-[#3B4B46]">
              আপনি কি নিশ্চিত যে <span className="font-mono font-bold">{confirmRemoveOptOut.maskedPhone}</span> গ্লোবাল Opt-Out তালিকা থেকে সরাতে চান? এই কাজটি অডিট লগে সংরক্ষিত হবে।
            </p>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setConfirmRemoveOptOut(null)}
                className="min-h-[40px] px-4 rounded-xl border border-[#D8D1C5] text-sm font-semibold cursor-pointer"
              >
                বাতিল
              </button>
              <button
                type="button"
                disabled={saving}
                onClick={() => void handleConfirmRemoveOptOut()}
                className="min-h-[40px] px-4 rounded-xl bg-[#9B1C1C] text-white text-sm font-semibold cursor-pointer"
              >
                হ্যাঁ, অপসারণ করুন
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
