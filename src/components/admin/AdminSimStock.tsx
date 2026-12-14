import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Lock,
  Pencil,
  Plus,
  Smartphone,
  Trash2,
  X,
} from 'lucide-react';
import { BD_OPERATORS, type BdOperator } from '../../config/appConfig';
import {
  adminAddSimStockApi,
  adminConfirmPendingPhoneBundleApi,
  adminDeleteSimStockApi,
  adminDismissPendingPhoneBundleApi,
  adminSaveSimAlertsApi,
  adminUpdateSimStockApi,
  subscribePendingPhoneBundles,
} from '../../services/firestoreService';
import type {
  AdminActorSession,
  GatewayDeviceRecord,
  PendingPhoneBundleRecord,
  SimAlertSettings,
  SimStockEntry,
} from '../../types/models';
import { formatRelativeLastSeenBn } from '../../utils/adminTabHelpers';
import { computePhoneSyncedBundleSummary } from '../../utils/gatewayRules';
import { getDhakaYmd } from '../../utils/prompt09Rules';
import { computeSimStockSummary, formatDateTime, formatNumber } from '../../utils/smsUtils';
import { Modal } from '../Modal';
import { useOffline } from '../OfflineContext';

interface AdminSimStockProps {
  adminUid: string;
  actorSession?: AdminActorSession;
  entries: SimStockEntry[];
  gatewayDevices?: GatewayDeviceRecord[];
  nowMs?: number;
  alertSettings: SimAlertSettings;
  totalCreditsSold: number;
  onShowToast?: (msg: string, type?: 'success' | 'error') => void;
}

function formatUnitCostBn(entry: SimStockEntry): string {
  if (
    typeof entry.pricePaidBdt !== 'number' ||
    !Number.isFinite(entry.pricePaidBdt) ||
    entry.totalSmsBought <= 0
  ) {
    return 'দাম দেওয়া হয়নি';
  }
  const unit = entry.pricePaidBdt / entry.totalSmsBought;
  return `৳${entry.pricePaidBdt.toLocaleString('en-US')} (৳${unit.toFixed(3)}/SMS)`;
}

export function AdminSimStock({
  actorSession,
  entries,
  gatewayDevices = [],
  nowMs = Date.now(),
  alertSettings,
  totalCreditsSold,
  onShowToast,
}: AdminSimStockProps) {
  const { isOnline, getBlockedMessage } = useOffline();
  const isOwner = actorSession ? actorSession.isOwner : true;

  // Pending phone-reported bundles awaiting manual confirmation
  const [pendingBundles, setPendingBundles] = useState<PendingPhoneBundleRecord[]>([]);
  const [confirmTarget, setConfirmTarget] = useState<PendingPhoneBundleRecord | null>(null);
  const [confirmSms, setConfirmSms] = useState('');
  const [confirmExpiry, setConfirmExpiry] = useState('');
  const [confirmPrice, setConfirmPrice] = useState('');
  const [confirmBoughtDate, setConfirmBoughtDate] = useState(() => getDhakaYmd());
  const [confirmNote, setConfirmNote] = useState('');
  const [confirmBusy, setConfirmBusy] = useState(false);
  const [confirmErr, setConfirmErr] = useState<string | null>(null);

  // Add bundle modal
  const [addModalOpen, setAddModalOpen] = useState(false);
  const [simNumber, setSimNumber] = useState('');
  const [operator, setOperator] = useState<BdOperator>('Robi');
  const [totalSmsBought, setTotalSmsBought] = useState('');
  const [expiryDate, setExpiryDate] = useState('');
  const [pricePaidBdt, setPricePaidBdt] = useState('');
  const [boughtDate, setBoughtDate] = useState(() => getDhakaYmd());
  const [boughtFromNote, setBoughtFromNote] = useState('');
  const [adding, setAdding] = useState(false);
  const [addError, setAddError] = useState<string | null>(null);

  // Edit bundle & cost modal
  const [editTarget, setEditTarget] = useState<SimStockEntry | null>(null);
  const [editTotalSms, setEditTotalSms] = useState('');
  const [editExpiry, setEditExpiry] = useState('');
  const [editPrice, setEditPrice] = useState('');
  const [editBoughtDate, setEditBoughtDate] = useState('');
  const [editNote, setEditNote] = useState('');
  const [editSaving, setEditSaving] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);

  const [actionNotice, setActionNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  // Alert settings state (Owner-only edit)
  const [editingSettings, setEditingSettings] = useState(false);
  const [thHigh, setThHigh] = useState(String(alertSettings.thresholdHigh));
  const [thMed, setThMed] = useState(String(alertSettings.thresholdMedium));
  const [thLow, setThLow] = useState(String(alertSettings.thresholdLow));
  const [hardStop, setHardStop] = useState(alertSettings.hardStopOnEmptyStock);
  const [savingSettings, setSavingSettings] = useState(false);
  const [settingsMsg, setSettingsMsg] = useState<string | null>(null);
  const [settingsErr, setSettingsErr] = useState<string | null>(null);

  const simTenantId = actorSession?.tenantId ?? null;
  useEffect(() => {
    const unsub = subscribePendingPhoneBundles(setPendingBundles, simTenantId);
    return unsub;
  }, [simTenantId]);

  useEffect(() => {
    if (!editingSettings) {
      setThHigh(String(alertSettings.thresholdHigh));
      setThMed(String(alertSettings.thresholdMedium));
      setThLow(String(alertSettings.thresholdLow));
      setHardStop(alertSettings.hardStopOnEmptyStock);
    }
  }, [alertSettings, editingSettings]);

  const summary = computeSimStockSummary(entries, totalCreditsSold, alertSettings);
  const phoneBundle = computePhoneSyncedBundleSummary(gatewayDevices, alertSettings, nowMs);
  const phoneRemaining = phoneBundle.remainingSms ?? 0;
  const totalPurchaseSpendBdt = entries.reduce(
    (sum, e) =>
      sum + (typeof e.pricePaidBdt === 'number' && Number.isFinite(e.pricePaidBdt) ? e.pricePaidBdt : 0),
    0
  );
  const totalPricedSmsBought = entries.reduce(
    (sum, e) =>
      sum +
      (typeof e.pricePaidBdt === 'number' && Number.isFinite(e.pricePaidBdt) && e.pricePaidBdt > 0
        ? e.totalSmsBought
        : 0),
    0
  );
  const avgPurchaseCostPerSms =
    totalPricedSmsBought > 0 ? totalPurchaseSpendBdt / totalPricedSmsBought : null;
  const soldExceedsPhoneRemaining =
    phoneBundle.hasSyncedData && totalCreditsSold > phoneRemaining;
  const phoneDeficit = soldExceedsPhoneRemaining ? totalCreditsSold - phoneRemaining : 0;

  const parseOptionalPrice = (raw: string): number | null => {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    const n = Number(trimmed);
    if (!Number.isFinite(n) || n < 0) return null;
    return Number(n.toFixed(2));
  };

  const handleAddBundle = async (e: React.FormEvent) => {
    e.preventDefault();
    setAddError(null);
    if (!isOnline) {
      setAddError(getBlockedMessage());
      return;
    }
    setAdding(true);
    try {
      const res = await adminAddSimStockApi({
        simNumber,
        operator,
        totalSmsBought: Number(totalSmsBought),
        expiryDate,
        pricePaidBdt: parseOptionalPrice(pricePaidBdt),
        boughtDate: boughtDate.trim() || null,
        boughtFromNote: boughtFromNote.trim() || null,
      });
      setSimNumber('');
      setTotalSmsBought('');
      setExpiryDate('');
      setPricePaidBdt('');
      setBoughtDate(getDhakaYmd());
      setBoughtFromNote('');
      setAddModalOpen(false);
      setActionNotice({ ok: true, text: res.message });
    } catch (err) {
      setAddError(err instanceof Error ? err.message : 'SIM স্টক যোগ করা যায়নি।');
    } finally {
      setAdding(false);
    }
  };

  const openEditModal = (entry: SimStockEntry) => {
    setEditTarget(entry);
    setEditTotalSms(String(entry.totalSmsBought));
    setEditExpiry(entry.expiryDate);
    setEditPrice(
      typeof entry.pricePaidBdt === 'number' && Number.isFinite(entry.pricePaidBdt)
        ? String(entry.pricePaidBdt)
        : ''
    );
    setEditBoughtDate(entry.boughtDate || getDhakaYmd());
    setEditNote(entry.boughtFromNote || '');
    setEditError(null);
  };

  const handleSaveEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editTarget) return;
    setEditError(null);
    if (!isOnline) {
      setEditError(getBlockedMessage());
      return;
    }
    setEditSaving(true);
    try {
      const res = await adminUpdateSimStockApi(editTarget.id, {
        totalSmsBought: Number(editTotalSms),
        sentSmsCount: editTarget.sentSmsCount,
        expiryDate: editExpiry,
        pricePaidBdt: parseOptionalPrice(editPrice),
        boughtDate: editBoughtDate.trim() || null,
        boughtFromNote: editNote.trim() || null,
      });
      setEditTarget(null);
      setActionNotice({ ok: true, text: res.message });
    } catch (err) {
      setEditError(err instanceof Error ? err.message : 'SIM বান্ডেল আপডেট করা যায়নি।');
    } finally {
      setEditSaving(false);
    }
  };

  const handleDeleteEntry = async (entry: SimStockEntry) => {
    if (!isOnline) {
      setActionNotice({ ok: false, text: getBlockedMessage() });
      return;
    }
    setBusyId(entry.id);
    setActionNotice(null);
    try {
      const res = await adminDeleteSimStockApi(entry.id);
      setActionNotice({ ok: true, text: res.message });
    } catch (err) {
      setActionNotice({
        ok: false,
        text: err instanceof Error ? err.message : 'বান্ডেল মুছে ফেলা যায়নি।',
      });
    } finally {
      setBusyId(null);
    }
  };

  const openConfirmPendingModal = (b: PendingPhoneBundleRecord) => {
    setConfirmTarget(b);
    setConfirmSms(String(b.totalSmsBought));
    setConfirmExpiry(b.expiryDate || '');
    setConfirmPrice(
      typeof b.pricePaidBdt === 'number' && Number.isFinite(b.pricePaidBdt)
        ? String(b.pricePaidBdt)
        : ''
    );
    setConfirmBoughtDate(b.boughtDate || getDhakaYmd());
    setConfirmNote(b.note || `ফোন রিপোর্ট (${b.deviceName})`);
    setConfirmErr(null);
  };

  const handleConfirmPendingBundle = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!confirmTarget) return;
    setConfirmErr(null);
    if (!isOnline) {
      setConfirmErr(getBlockedMessage());
      return;
    }
    setConfirmBusy(true);
    try {
      const res = await adminConfirmPendingPhoneBundleApi(confirmTarget.id, {
        totalSmsBought: Number(confirmSms),
        expiryDate: confirmExpiry,
        pricePaidBdt: parseOptionalPrice(confirmPrice),
        boughtDate: confirmBoughtDate.trim() || null,
        boughtFromNote: confirmNote.trim() || null,
      });
      setConfirmTarget(null);
      setActionNotice({ ok: true, text: res.message });
    } catch (err) {
      setConfirmErr(err instanceof Error ? err.message : 'বান্ডেল নিশ্চিত করা যায়নি।');
    } finally {
      setConfirmBusy(false);
    }
  };

  const handleDismissPendingBundle = async (bundleId: string) => {
    setBusyId(bundleId);
    setActionNotice(null);
    try {
      const res = await adminDismissPendingPhoneBundleApi(bundleId);
      setActionNotice({ ok: true, text: res.message });
    } catch (err) {
      setActionNotice({
        ok: false,
        text: err instanceof Error ? err.message : 'রিপোর্ট বাতিল করা যায়নি।',
      });
    } finally {
      setBusyId(null);
    }
  };

  const handleSaveThresholds = async (e: React.FormEvent) => {
    e.preventDefault();
    setSettingsErr(null);
    setSettingsMsg(null);
    if (!isOnline) {
      const msg = getBlockedMessage();
      setSettingsErr(msg);
      onShowToast?.(msg, 'error');
      return;
    }
    setSavingSettings(true);
    try {
      const res = await adminSaveSimAlertsApi({
        thresholdHigh: Number(thHigh),
        thresholdMedium: Number(thMed),
        thresholdLow: Number(thLow),
        hardStopOnEmptyStock: hardStop,
      });
      setEditingSettings(false);
      setSettingsMsg(res.message);
      onShowToast?.(res.message, 'success');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'সেটিংস সংরক্ষণ করা যায়নি।';
      setSettingsErr(msg);
      onShowToast?.(msg, 'error');
    } finally {
      setSavingSettings(false);
    }
  };

  const handleCancelThresholds = () => {
    setThHigh(String(alertSettings.thresholdHigh));
    setThMed(String(alertSettings.thresholdMedium));
    setThLow(String(alertSettings.thresholdLow));
    setHardStop(alertSettings.hardStopOnEmptyStock);
    setSettingsErr(null);
    setEditingSettings(false);
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl sm:text-3xl font-bold text-[#122622]">SIM স্টক ও বান্ডেল খরচ</h1>
        <button
          type="button"
          onClick={() => {
            setAddError(null);
            setBoughtDate(getDhakaYmd());
            setAddModalOpen(true);
          }}
          className="min-h-[44px] px-4 py-2 rounded-xl bg-[#0E6B5C] text-white text-sm font-semibold inline-flex items-center gap-2 hover:bg-[#0B564A] transition-colors cursor-pointer"
        >
          <Plus className="w-4 h-4" />
          বান্ডেল যোগ করুন
        </button>
      </div>

      {actionNotice && (
        <div
          role={actionNotice.ok ? 'status' : 'alert'}
          className={`rounded-[16px] px-4 py-3 text-sm border flex items-center justify-between gap-2 ${
            actionNotice.ok
              ? 'bg-[#EEF6F4] border-[#BBDAD3] text-[#0E6B5C]'
              : 'bg-[#FDF2F2] border-[#F5C6C6] text-[#9B1C1C]'
          }`}
        >
          <span>{actionNotice.text}</span>
          <button
            type="button"
            onClick={() => setActionNotice(null)}
            className="p-1 rounded-lg hover:bg-white/60 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Pending Phone-Reported Bundles Awaiting Confirmation */}
      {pendingBundles.length > 0 && (
        <div className="card-surface p-5 border-2 border-[#E9A426] bg-[#FFFDF7] space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <AlertTriangle className="w-5 h-5 text-[#E9A426]" />
              <h2 className="text-base font-bold text-[#7A4F00]">
                গেটওয়ে ফোন থেকে প্রাপ্ত নতুন বান্ডেল ({formatNumber(pendingBundles.length)}টি নিশ্চিতকরণ বাকি)
              </h2>
            </div>
            <span className="text-xs text-[#6B4A0D]">
              নিশ্চিত না করা পর্যন্ত এগুলো স্টক বা লাভের হিসাবে যোগ হবে না
            </span>
          </div>

          <div className="divide-y divide-[#F0E3C6]">
            {pendingBundles.map((b) => (
              <div
                key={b.id}
                className="py-3 first:pt-0 last:pb-0 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
              >
                <div className="space-y-0.5 text-sm">
                  <div className="font-bold text-[#122622]">
                    {b.operator} · <span className="font-mono">{b.simNumber}</span> ·{' '}
                    <span className="text-[#0E6B5C] tabular-nums">
                      {formatNumber(b.totalSmsBought)} SMS
                    </span>
                    {typeof b.pricePaidBdt === 'number' && (
                      <span className="ml-1.5 text-xs text-[#7A4F00]">
                        (দাম: ৳{b.pricePaidBdt.toLocaleString('en-US')})
                      </span>
                    )}
                  </div>
                  <div className="text-xs text-[#5A6A65] tabular-nums">
                    ফোন: {b.deviceName}
                    {b.expiryDate ? ` · মেয়াদ: ${b.expiryDate}` : ''}
                    {' · '}
                    {formatDateTime(b.reportedAt)}
                  </div>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    disabled={busyId === b.id}
                    onClick={() => openConfirmPendingModal(b)}
                    className="min-h-[38px] px-3.5 py-1.5 rounded-xl bg-[#0E6B5C] text-white text-xs font-semibold inline-flex items-center gap-1.5 hover:bg-[#0B564A] cursor-pointer"
                  >
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    যাচাই ও যোগ করুন
                  </button>
                  <button
                    type="button"
                    disabled={busyId === b.id}
                    onClick={() => void handleDismissPendingBundle(b.id)}
                    className="min-h-[38px] px-3 py-1.5 rounded-xl border border-[#DFD8CC] bg-white text-xs font-semibold text-[#5A6A65] hover:bg-[#FAF6F0] cursor-pointer"
                  >
                    বাতিল
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Single Source of Truth Note */}
      <div className="card-surface p-4 border border-[#CBE4DF] bg-[#EEF6F4]/60 text-xs sm:text-sm text-[#1F4A42] leading-relaxed">
        অবশিষ্ট SMS শুধুমাত্র অ্যান্ড্রয়েড গেটওয়ে ফোনের হার্টবিট থেকে স্বয়ংক্রিয়ভাবে sync হয়। বান্ডেল যোগ বা সংশোধন করতে ফোনের <strong>SendX Gateway</strong> অ্যাপ ব্যবহার করুন — এই ট্যাবটি বান্ডেল ক্রয় ও খরচের রেকর্ড হিসেবে কাজ করে।
      </div>

      {/* Summary Cards: Phone-Synced Remaining (Single Truth) + Purchase & Cost Records */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <div className="card-surface p-5 border border-[#ECE5DA] space-y-1">
          <div className="text-xs font-medium text-[#5A6A65]">অবশিষ্ট SIM বান্ডেল</div>
          <div
            data-testid="sim-stock-remaining"
            className={`text-2xl font-bold tabular-nums ${
              !phoneBundle.hasSyncedData
                ? 'text-[#4E5E59]'
                : phoneBundle.alertLevel === 'ok'
                  ? 'text-[#0E6B5C]'
                  : 'text-[#A66E0A]'
            }`}
          >
            {phoneBundle.hasSyncedData ? formatNumber(phoneRemaining) : '—'}
            {phoneBundle.totalSms ? (
              <span className="text-sm font-semibold text-[#5A6A65]">
                {' '}
                / {formatNumber(phoneBundle.totalSms)}
              </span>
            ) : null}
          </div>
          <div className="text-[11px] font-medium text-[#5A6A65]">
            {phoneBundle.hasSyncedData
              ? phoneBundle.anyPhoneOnline
                ? 'ফোন থেকে sync করা'
                : `শেষ sync: ${formatRelativeLastSeenBn(phoneBundle.lastSyncedMs, nowMs)}, ফোন অফলাইন`
              : 'ফোন থেকে sync হয়নি'}
          </div>
        </div>
        <div className="card-surface p-5 border border-[#ECE5DA] space-y-1">
          <div className="text-xs font-medium text-[#5A6A65]">মোট কেনা SMS (ক্রয় রেকর্ড)</div>
          <div className="text-2xl font-bold text-[#122622] tabular-nums">
            {formatNumber(summary.totalBought)}
          </div>
          <div className="text-[11px] text-[#5A6A65]">
            {phoneBundle.hasSyncedData && summary.totalBought !== phoneRemaining
              ? 'অবশিষ্ট SMS ফোন থেকে sync করা, এটি শুধু ক্রয় রেকর্ড'
              : `${formatNumber(entries.length)}টি ক্রয় এন্ট্রি`}
          </div>
        </div>
        <div className="card-surface p-5 border border-[#ECE5DA] space-y-1">
          <div className="text-xs font-medium text-[#5A6A65]">মোট বান্ডেল ক্রয় খরচ</div>
          <div className="text-2xl font-bold text-[#4E5E59] tabular-nums">
            ৳{totalPurchaseSpendBdt.toLocaleString('en-US', { maximumFractionDigits: 2 })}
          </div>
          <div className="text-[11px] text-[#5A6A65] tabular-nums">
            {avgPurchaseCostPerSms !== null
              ? `গড় খরচ: ৳${avgPurchaseCostPerSms.toFixed(3)} / SMS`
              : 'খরচ হিসাবের জন্য দাম যুক্ত করুন'}
          </div>
        </div>
      </div>

      {soldExceedsPhoneRemaining && (
        <div
          role="alert"
          className="rounded-[16px] bg-[#FFF8EB] border border-[#E9A426] p-4 flex items-start gap-3 text-sm text-[#7A4F00]"
        >
          <AlertTriangle className="w-5 h-5 text-[#E9A426] shrink-0 mt-0.5" />
          <p className="leading-relaxed">
            সতর্কতা: গ্রাহকদের বিক্রি করা ক্রেডিট ({formatNumber(totalCreditsSold)} SMS) ফোনে থাকা অবশিষ্ট SIM বান্ডেলের (
            {formatNumber(phoneRemaining)} SMS, ফোন থেকে sync করা) চেয়ে{' '}
            <strong>{formatNumber(phoneDeficit)} SMS বেশি</strong>। দ্রুত ফোনের SIM-এ নতুন বান্ডেল যুক্ত করুন।
          </p>
        </div>
      )}

      {/* Alert Thresholds & Hard-Stop Switch (Single Consistent Lock/Unlock Flow) */}
      <div className="card-surface p-5 sm:p-6 border border-[#ECE5DA] space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <h2 className="text-lg font-bold text-[#122622]">লো-স্টক অ্যালার্ট ও হার্ড-স্টপ</h2>
            {!editingSettings && (
              <span className="inline-flex items-center gap-1 text-xs font-semibold text-[#0E6B5C]">
                <Lock className="w-3.5 h-3.5" />
                লক করা
              </span>
            )}
          </div>
          {isOwner && !editingSettings && (
            <button
              type="button"
              data-testid="sim-alerts-edit-btn"
              onClick={() => {
                setSettingsMsg(null);
                setSettingsErr(null);
                setEditingSettings(true);
              }}
              className="min-h-[40px] px-3.5 py-1.5 rounded-xl bg-[#0E6B5C] text-white text-xs font-semibold inline-flex items-center gap-1.5 hover:bg-[#0B564A] cursor-pointer"
            >
              <Pencil className="w-3.5 h-3.5" />
              সম্পাদনা
            </button>
          )}
        </div>

        {/* Hard-stop toggle switch (locked together with thresholds until Edit) */}
        <div className="flex items-center justify-between gap-4 py-3 border-y border-[#F0EAE1]">
          <div className="space-y-0.5">
            <div className="text-sm font-semibold text-[#122622]">স্টক শেষ হলে পাঠানো বন্ধ</div>
            <div className="text-xs text-[#5A6A65]">
              অবশিষ্ট SIM স্টক ০ হলে গেটওয়ে থেকে পাঠানো স্বয়ংক্রিয়ভাবে বন্ধ থাকবে
            </div>
          </div>

          <button
            type="button"
            role="switch"
            aria-checked={hardStop}
            aria-label="স্টক শেষ হলে পাঠানো বন্ধ"
            data-testid="sim-hard-stop-switch"
            disabled={!editingSettings || savingSettings || !isOwner}
            onClick={() => setHardStop((prev) => !prev)}
            className={`relative inline-flex h-7 w-12 shrink-0 items-center rounded-full transition-colors ${
              editingSettings && isOwner && !savingSettings
                ? 'cursor-pointer'
                : 'cursor-not-allowed opacity-60'
            } ${hardStop ? 'bg-[#0E6B5C]' : 'bg-[#D2CBC0]'}`}
          >
            <span
              className={`inline-block h-5 w-5 transform rounded-full bg-white shadow transition-transform ${
                hardStop ? 'translate-x-6' : 'translate-x-1'
              }`}
            />
          </button>
        </div>

        {/* Thresholds Form */}
        <form onSubmit={handleSaveThresholds} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div className="space-y-1">
              <label htmlFor="th-high" className="block text-xs font-semibold text-[#4E5E59]">
                প্রথম সতর্কতা (SMS)
              </label>
              <input
                id="th-high"
                type="number"
                min={0}
                value={thHigh}
                disabled={!editingSettings || !isOwner}
                onChange={(e) => setThHigh(e.target.value)}
                className="w-full min-h-[44px] px-3.5 py-2 rounded-xl border font-mono text-sm font-semibold tabular-nums disabled:bg-[#FAF6F0] disabled:border-[#E5DED3] disabled:cursor-not-allowed bg-white border-[#0E6B5C]"
              />
            </div>

            <div className="space-y-1">
              <label htmlFor="th-med" className="block text-xs font-semibold text-[#4E5E59]">
                মাঝারি সতর্কতা (SMS)
              </label>
              <input
                id="th-med"
                type="number"
                min={0}
                value={thMed}
                disabled={!editingSettings || !isOwner}
                onChange={(e) => setThMed(e.target.value)}
                className="w-full min-h-[44px] px-3.5 py-2 rounded-xl border font-mono text-sm font-semibold tabular-nums disabled:bg-[#FAF6F0] disabled:border-[#E5DED3] disabled:cursor-not-allowed bg-white border-[#0E6B5C]"
              />
            </div>

            <div className="space-y-1">
              <label htmlFor="th-low" className="block text-xs font-semibold text-[#4E5E59]">
                জরুরি সতর্কতা (SMS)
              </label>
              <input
                id="th-low"
                type="number"
                min={0}
                value={thLow}
                disabled={!editingSettings || !isOwner}
                onChange={(e) => setThLow(e.target.value)}
                className="w-full min-h-[44px] px-3.5 py-2 rounded-xl border font-mono text-sm font-semibold tabular-nums disabled:bg-[#FAF6F0] disabled:border-[#E5DED3] disabled:cursor-not-allowed bg-white border-[#0E6B5C]"
              />
            </div>
          </div>

          {!editingSettings && (
            <div className="flex items-center gap-1.5 text-xs text-[#6B7A75]">
              <Lock className="w-3.5 h-3.5" />
              <span>
                বর্তমান সীমা: {alertSettings.thresholdHigh} / {alertSettings.thresholdMedium} /{' '}
                {alertSettings.thresholdLow} SMS
                {!isOwner ? ' (শুধুমাত্র মালিক পরিবর্তন করতে পারবেন)' : ''}
              </span>
            </div>
          )}

          {settingsErr && (
            <div
              role="alert"
              className="rounded-xl bg-[#FDF2F2] border border-[#F5C6C6] px-3.5 py-2.5 text-sm text-[#9B1C1C]"
            >
              {settingsErr}
            </div>
          )}

          {settingsMsg && (
            <div
              role="status"
              className="rounded-xl bg-[#EEF6F4] border border-[#BBDAD3] px-3.5 py-2.5 text-sm text-[#0E6B5C]"
            >
              {settingsMsg}
            </div>
          )}

          {isOwner && editingSettings && (
            <div className="flex justify-end gap-2.5">
              <button
                type="button"
                disabled={savingSettings}
                onClick={handleCancelThresholds}
                className="min-h-[42px] px-4 py-2 rounded-xl border border-[#D8D1C5] text-sm font-semibold text-[#4E5E59] cursor-pointer"
              >
                বাতিল
              </button>
              <button
                type="submit"
                disabled={savingSettings}
                className="min-h-[42px] px-5 py-2 rounded-xl bg-[#0E6B5C] text-white text-sm font-semibold inline-flex items-center gap-1.5 hover:bg-[#0B564A] disabled:opacity-60 cursor-pointer"
              >
                <Check className="w-4 h-4" />
                {savingSettings ? 'সংরক্ষণ হচ্ছে...' : 'সংরক্ষণ করুন'}
              </button>
            </div>
          )}
        </form>
      </div>

      {/* SIM Purchase & Cost Records List */}
      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-lg font-bold text-[#122622]">বান্ডেল ক্রয় ও খরচের রেকর্ড</h2>
          <span className="text-xs text-[#5A6A65]">
            শুধুমাত্র ক্রয় ইতিহাস — অবশিষ্ট ব্যালেন্স ফোন থেকে sync হয়
          </span>
        </div>

        {entries.length === 0 ? (
          <div className="card-surface p-8 border border-[#ECE5DA] text-center space-y-2">
            <div className="w-11 h-11 rounded-2xl bg-[#EEF6F4] text-[#0E6B5C] mx-auto flex items-center justify-center">
              <Smartphone className="w-5 h-5" />
            </div>
            <p className="text-base font-semibold text-[#122622]">কোনো বান্ডেল ক্রয় রেকর্ড যোগ করা হয়নি</p>
            <p className="text-sm text-[#5A6A65]">
              লাভ ও খরচ ট্র্যাক করতে আপনার গেটওয়ে SIM-এ কেনা SMS বান্ডেল ও দাম এখানে নথিভুক্ত করুন।
            </p>
          </div>
        ) : (
          <div className="card-surface border border-[#ECE5DA] overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="bg-[#FAF6F0] text-[#4E5E59] border-b border-[#ECE5DA]">
                  <tr>
                    <th className="px-4 py-3 font-semibold">SIM নম্বর</th>
                    <th className="px-4 py-3 font-semibold">অপারেটর</th>
                    <th className="px-4 py-3 font-semibold text-right">কেনা SMS</th>
                    <th className="px-4 py-3 font-semibold">ক্রয়মূল্য ও তারিখ</th>
                    <th className="px-4 py-3 font-semibold">মেয়াদ</th>
                    <th className="px-4 py-3 font-semibold text-right">অ্যাকশন</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#F0EAE1]">
                  {entries.map((entry) => {
                    const hasPrice =
                      typeof entry.pricePaidBdt === 'number' && Number.isFinite(entry.pricePaidBdt);
                    return (
                      <tr key={entry.id} className="hover:bg-[#FAF6F0]/50">
                        <td className="px-4 py-3 font-mono text-xs sm:text-sm font-semibold text-[#122622] tabular-nums whitespace-nowrap">
                          {entry.simNumber}
                        </td>
                        <td className="px-4 py-3 text-[#2A3A35]">
                          <div>{entry.operator}</div>
                          {entry.boughtFromNote && (
                            <div className="text-[11px] text-[#6B7A75]">{entry.boughtFromNote}</div>
                          )}
                        </td>
                        <td className="px-4 py-3 text-right tabular-nums whitespace-nowrap">
                          <span className="text-[#122622] font-semibold">
                            {formatNumber(entry.totalSmsBought)} SMS
                          </span>
                        </td>
                        <td className="px-4 py-3 text-xs whitespace-nowrap">
                          <div className={hasPrice ? 'font-semibold text-[#122622]' : 'text-[#8A5A00]'}>
                            {formatUnitCostBn(entry)}
                          </div>
                          {entry.boughtDate && (
                            <div className="text-[11px] text-[#6B7A75] font-mono">
                              ক্রয়: {entry.boughtDate}
                            </div>
                          )}
                        </td>
                        <td className="px-4 py-3 font-mono text-xs text-[#4E5E59] tabular-nums whitespace-nowrap">
                          {entry.expiryDate}
                        </td>
                        <td className="px-4 py-3 text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-1">
                            <button
                              type="button"
                              onClick={() => openEditModal(entry)}
                              aria-label={`${entry.simNumber} সম্পাদনা ও দাম`}
                              className="min-h-[36px] px-2.5 inline-flex items-center justify-center gap-1 rounded-lg border border-[#DDD5C7] text-xs font-semibold text-[#0E6B5C] hover:bg-[#EEF6F4] cursor-pointer"
                            >
                              <Pencil className="w-3.5 h-3.5" />
                              সম্পাদনা
                            </button>
                            <button
                              type="button"
                              disabled={busyId === entry.id}
                              onClick={() => void handleDeleteEntry(entry)}
                              aria-label={`${entry.simNumber} মুছে ফেলুন`}
                              className="min-h-[36px] min-w-[36px] inline-flex items-center justify-center rounded-lg text-[#8A3A3A] hover:bg-[#FDF2F2] cursor-pointer disabled:opacity-50"
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>

      {/* Add SIM Stock Popup */}
      <Modal
        open={addModalOpen}
        title="নতুন SIM বান্ডেল যোগ করুন"
        onClose={() => !adding && setAddModalOpen(false)}
      >
        <form onSubmit={handleAddBundle} className="space-y-4" noValidate>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            <div className="space-y-1.5">
              <label htmlFor="sim-number" className="block text-sm font-medium text-[#2A3A35]">
                SIM নম্বর
              </label>
              <input
                id="sim-number"
                type="tel"
                value={simNumber}
                onChange={(e) => setSimNumber(e.target.value)}
                placeholder="01812345678"
                required
                className="w-full min-h-[44px] px-3.5 py-2 rounded-xl border border-[#D8D1C5] font-mono text-sm focus:outline-none focus:border-[#0E6B5C]"
              />
            </div>

            <div className="space-y-1.5">
              <label htmlFor="sim-operator" className="block text-sm font-medium text-[#2A3A35]">
                অপারেটর
              </label>
              <select
                id="sim-operator"
                value={operator}
                onChange={(e) => setOperator(e.target.value as BdOperator)}
                className="w-full min-h-[44px] px-3.5 py-2 rounded-xl border border-[#D8D1C5] bg-white text-sm focus:outline-none focus:border-[#0E6B5C]"
              >
                {BD_OPERATORS.map((op) => (
                  <option key={op} value={op}>
                    {op}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            <div className="space-y-1.5">
              <label htmlFor="sim-sms-bought" className="block text-sm font-medium text-[#2A3A35]">
                মোট কেনা SMS
              </label>
              <input
                id="sim-sms-bought"
                type="number"
                min={1}
                value={totalSmsBought}
                onChange={(e) => setTotalSmsBought(e.target.value)}
                placeholder="1000"
                required
                className="w-full min-h-[44px] px-3.5 py-2 rounded-xl border border-[#D8D1C5] font-mono text-sm tabular-nums focus:outline-none focus:border-[#0E6B5C]"
              />
            </div>

            <div className="space-y-1.5">
              <label htmlFor="sim-expiry" className="block text-sm font-medium text-[#2A3A35]">
                মেয়াদোত্তীর্ণের তারিখ
              </label>
              <input
                id="sim-expiry"
                type="date"
                value={expiryDate}
                onChange={(e) => setExpiryDate(e.target.value)}
                required
                className="w-full min-h-[44px] px-3.5 py-2 rounded-xl border border-[#D8D1C5] text-sm focus:outline-none focus:border-[#0E6B5C]"
              />
            </div>
          </div>

          <div className="pt-2 border-t border-[#F0EAE1] space-y-3">
            <div className="text-xs font-bold text-[#0E6B5C]">
              বান্ডেল খরচের তথ্য (ঐচ্ছিক — লাভের হিসাবের জন্য)
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
              <div className="space-y-1.5">
                <label htmlFor="sim-price" className="block text-sm font-medium text-[#2A3A35]">
                  কত টাকায় কিনেছেন (৳)
                </label>
                <input
                  id="sim-price"
                  type="number"
                  min={0}
                  step="0.01"
                  value={pricePaidBdt}
                  onChange={(e) => setPricePaidBdt(e.target.value)}
                  placeholder="যেমন: 200"
                  className="w-full min-h-[44px] px-3.5 py-2 rounded-xl border border-[#D8D1C5] font-mono text-sm tabular-nums focus:outline-none focus:border-[#0E6B5C]"
                />
              </div>

              <div className="space-y-1.5">
                <label htmlFor="sim-bought-date" className="block text-sm font-medium text-[#2A3A35]">
                  কেনার তারিখ
                </label>
                <input
                  id="sim-bought-date"
                  type="date"
                  value={boughtDate}
                  onChange={(e) => setBoughtDate(e.target.value)}
                  className="w-full min-h-[44px] px-3.5 py-2 rounded-xl border border-[#D8D1C5] text-sm focus:outline-none focus:border-[#0E6B5C]"
                />
              </div>
            </div>

            <div className="space-y-1.5">
              <label htmlFor="sim-bought-note" className="block text-sm font-medium text-[#2A3A35]">
                কোথা থেকে কিনেছেন / নোট (ঐচ্ছিক)
              </label>
              <input
                id="sim-bought-note"
                type="text"
                maxLength={120}
                value={boughtFromNote}
                onChange={(e) => setBoughtFromNote(e.target.value)}
                placeholder="যেমন: MyRobi App / MyGP প্যাকেজ"
                className="w-full min-h-[44px] px-3.5 py-2 rounded-xl border border-[#D8D1C5] text-sm focus:outline-none focus:border-[#0E6B5C]"
              />
            </div>
          </div>

          {addError && (
            <div
              role="alert"
              className="rounded-xl bg-[#FDF2F2] border border-[#F5C6C6] px-3.5 py-2.5 text-sm text-[#9B1C1C]"
            >
              {addError}
            </div>
          )}

          <div className="flex justify-end gap-2.5 pt-2">
            <button
              type="button"
              disabled={adding}
              onClick={() => setAddModalOpen(false)}
              className="min-h-[44px] px-4 py-2 rounded-xl border border-[#D8D1C5] text-sm font-semibold text-[#4E5E59] cursor-pointer"
            >
              বাতিল
            </button>
            <button
              type="submit"
              disabled={adding}
              className="min-h-[44px] px-5 py-2 rounded-xl bg-[#0E6B5C] text-white text-sm font-semibold hover:bg-[#0B564A] disabled:opacity-60 cursor-pointer"
            >
              {adding ? 'যোগ হচ্ছে...' : 'সংরক্ষণ করুন'}
            </button>
          </div>
        </form>
      </Modal>

      {/* Edit SIM Stock / Cost Modal */}
      <Modal
        open={Boolean(editTarget)}
        title={editTarget ? `বান্ডেল ও খরচ সম্পাদনা — ${editTarget.simNumber}` : ''}
        onClose={() => !editSaving && setEditTarget(null)}
      >
        {editTarget && (
          <form onSubmit={handleSaveEdit} className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
              <div className="space-y-1.5">
                <label className="block text-sm font-medium text-[#2A3A35]">মোট কেনা SMS</label>
                <input
                  type="number"
                  min={1}
                  required
                  value={editTotalSms}
                  onChange={(e) => setEditTotalSms(e.target.value)}
                  className="w-full min-h-[44px] px-3.5 py-2 rounded-xl border border-[#D8D1C5] font-mono text-sm tabular-nums"
                />
              </div>
              <div className="space-y-1.5">
                <label className="block text-sm font-medium text-[#2A3A35]">কেনার দাম (৳)</label>
                <input
                  type="number"
                  min={0}
                  step="0.01"
                  value={editPrice}
                  onChange={(e) => setEditPrice(e.target.value)}
                  placeholder="খালি রাখলে দামহীন থাকবে"
                  className="w-full min-h-[44px] px-3.5 py-2 rounded-xl border border-[#D8D1C5] font-mono text-sm tabular-nums"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
              <div className="space-y-1.5">
                <label className="block text-sm font-medium text-[#2A3A35]">কেনার তারিখ</label>
                <input
                  type="date"
                  value={editBoughtDate}
                  onChange={(e) => setEditBoughtDate(e.target.value)}
                  className="w-full min-h-[44px] px-3.5 py-2 rounded-xl border border-[#D8D1C5] text-sm"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
              <div className="space-y-1.5">
                <label className="block text-sm font-medium text-[#2A3A35]">মেয়াদোত্তীর্ণের তারিখ</label>
                <input
                  type="date"
                  required
                  value={editExpiry}
                  onChange={(e) => setEditExpiry(e.target.value)}
                  className="w-full min-h-[44px] px-3.5 py-2 rounded-xl border border-[#D8D1C5] text-sm"
                />
              </div>
              <div className="space-y-1.5">
                <label className="block text-sm font-medium text-[#2A3A35]">নোট</label>
                <input
                  type="text"
                  maxLength={120}
                  value={editNote}
                  onChange={(e) => setEditNote(e.target.value)}
                  placeholder="যেমন: MyRobi App"
                  className="w-full min-h-[44px] px-3.5 py-2 rounded-xl border border-[#D8D1C5] text-sm"
                />
              </div>
            </div>

            {editError && (
              <div
                role="alert"
                className="rounded-xl bg-[#FDF2F2] border border-[#F5C6C6] px-3.5 py-2.5 text-sm text-[#9B1C1C]"
              >
                {editError}
              </div>
            )}

            <div className="flex justify-end gap-2.5 pt-2">
              <button
                type="button"
                disabled={editSaving}
                onClick={() => setEditTarget(null)}
                className="min-h-[44px] px-4 py-2 rounded-xl border border-[#D8D1C5] text-sm font-semibold text-[#4E5E59] cursor-pointer"
              >
                বাতিল
              </button>
              <button
                type="submit"
                disabled={editSaving}
                className="min-h-[44px] px-5 py-2 rounded-xl bg-[#0E6B5C] text-white text-sm font-semibold hover:bg-[#0B564A] disabled:opacity-60 cursor-pointer"
              >
                {editSaving ? 'সংরক্ষণ হচ্ছে...' : 'আপডেট করুন'}
              </button>
            </div>
          </form>
        )}
      </Modal>

      {/* Confirm Pending Phone Bundle Modal */}
      <Modal
        open={Boolean(confirmTarget)}
        title="ফোন থেকে প্রাপ্ত বান্ডেল নিশ্চিত করুন"
        onClose={() => !confirmBusy && setConfirmTarget(null)}
      >
        {confirmTarget && (
          <form onSubmit={handleConfirmPendingBundle} className="space-y-4">
            <div className="rounded-xl bg-[#FAF6F0] border border-[#E6DFD3] p-3.5 text-xs space-y-1 text-[#4E5E59]">
              <div className="font-bold text-[#122622]">
                {confirmTarget.operator} · <span className="font-mono">{confirmTarget.simNumber}</span>
              </div>
              <div>ফোন: {confirmTarget.deviceName}</div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
              <div className="space-y-1.5">
                <label className="block text-sm font-medium text-[#2A3A35]">মোট SMS</label>
                <input
                  type="number"
                  min={1}
                  required
                  value={confirmSms}
                  onChange={(e) => setConfirmSms(e.target.value)}
                  className="w-full min-h-[44px] px-3.5 py-2 rounded-xl border border-[#D8D1C5] font-mono text-sm"
                />
              </div>
              <div className="space-y-1.5">
                <label className="block text-sm font-medium text-[#2A3A35]">মেয়াদ</label>
                <input
                  type="date"
                  required
                  value={confirmExpiry}
                  onChange={(e) => setConfirmExpiry(e.target.value)}
                  className="w-full min-h-[44px] px-3.5 py-2 rounded-xl border border-[#D8D1C5] text-sm"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
              <div className="space-y-1.5">
                <label className="block text-sm font-medium text-[#2A3A35]">কেনার দাম (৳, ঐচ্ছিক)</label>
                <input
                  type="number"
                  min={0}
                  step="0.01"
                  value={confirmPrice}
                  onChange={(e) => setConfirmPrice(e.target.value)}
                  placeholder="যেমন: 200"
                  className="w-full min-h-[44px] px-3.5 py-2 rounded-xl border border-[#D8D1C5] font-mono text-sm"
                />
              </div>
              <div className="space-y-1.5">
                <label className="block text-sm font-medium text-[#2A3A35]">কেনার তারিখ</label>
                <input
                  type="date"
                  value={confirmBoughtDate}
                  onChange={(e) => setConfirmBoughtDate(e.target.value)}
                  className="w-full min-h-[44px] px-3.5 py-2 rounded-xl border border-[#D8D1C5] text-sm"
                />
              </div>
            </div>

            <div className="space-y-1.5">
              <label className="block text-sm font-medium text-[#2A3A35]">নোট</label>
              <input
                type="text"
                maxLength={120}
                value={confirmNote}
                onChange={(e) => setConfirmNote(e.target.value)}
                className="w-full min-h-[44px] px-3.5 py-2 rounded-xl border border-[#D8D1C5] text-sm"
              />
            </div>

            {confirmErr && (
              <div
                role="alert"
                className="rounded-xl bg-[#FDF2F2] border border-[#F5C6C6] px-3.5 py-2.5 text-sm text-[#9B1C1C]"
              >
                {confirmErr}
              </div>
            )}

            <div className="flex justify-end gap-2.5 pt-2">
              <button
                type="button"
                disabled={confirmBusy}
                onClick={() => setConfirmTarget(null)}
                className="min-h-[44px] px-4 py-2 rounded-xl border border-[#D8D1C5] text-sm font-semibold text-[#4E5E59] cursor-pointer"
              >
                বাতিল
              </button>
              <button
                type="submit"
                disabled={confirmBusy}
                className="min-h-[44px] px-5 py-2 rounded-xl bg-[#0E6B5C] text-white text-sm font-semibold hover:bg-[#0B564A] disabled:opacity-60 cursor-pointer"
              >
                {confirmBusy ? 'নিশ্চিত হচ্ছে...' : 'স্টকে যোগ করুন'}
              </button>
            </div>
          </form>
        )}
      </Modal>
    </div>
  );
}
