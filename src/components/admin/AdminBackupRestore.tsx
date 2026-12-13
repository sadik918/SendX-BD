import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  HardDriveDownload,
  Info,
  RefreshCw,
  ShieldAlert,
  Upload,
} from 'lucide-react';
import {
  downloadOwnerBackupApi,
  executeBackupRestoreApi,
  fetchBackupMetaApi,
  previewBackupRestoreApi,
  saveAdminSecuritySettingsApi,
  type BackupMetaPayload,
} from '../../services/prompt11Service';
import type { BackupCollectionName, RestoreCollectionPreview } from '../../utils/prompt11Rules';
import { formatNumber } from '../../utils/smsUtils';
import { useOffline } from '../OfflineContext';
import { usePreferences } from '../PreferencesContext';

interface AdminBackupRestoreProps {
  onShowToast?: (msg: string, type?: 'success' | 'error') => void;
}

const COLLECTION_LABELS_BN: Record<BackupCollectionName, string> = {
  plans: 'প্ল্যান তালিকা',
  settings: 'প্ল্যাটফর্ম সেটিংস (সিক্রেট ছাড়া)',
  users: 'গ্রাহক ও প্রোফাইল',
  ledger: 'ওয়ালেট লেজার (ডুপ্লিকেট-নিরাপদ)',
  websites: 'গ্রাহকের ওয়েবসাইট',
  contacts: 'কনট্যাক্ট',
  contactGroups: 'কনট্যাক্ট গ্রুপ',
  templates: 'SMS টেমপ্লেট',
  campaigns: 'ক্যাম্পেইন',
  simStock: 'SIM স্টক ও খরচ',
  gatewayDevices: 'গেটওয়ে ফোন (ডিভাইস কী ছাড়া)',
  licences: 'লাইসেন্স (শুধু হ্যাশ)',
  coupons: 'কুপন',
  referrals: 'রেফারেল',
  adminStaff: 'অ্যাডমিন স্টাফ',
  adminAudits: 'অডিট লগ',
};

export function AdminBackupRestore({ onShowToast }: AdminBackupRestoreProps) {
  const { language, tr } = usePreferences();
  const { isOnline, getBlockedMessage } = useOffline();

  const [meta, setMeta] = useState<BackupMetaPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [exporting, setExporting] = useState(false);
  const [savingReminder, setSavingReminder] = useState(false);

  // Restore state
  const [parsedBackup, setParsedBackup] = useState<unknown | null>(null);
  const [backupFileName, setBackupFileName] = useState<string>('');
  const [previewData, setPreviewData] = useState<{
    exportedAtIso: string;
    brandName: string;
    secretsReentryNoticeBn: string[];
    secretsReentryNoticeEn: string[];
    preview: RestoreCollectionPreview[];
  } | null>(null);
  const [collectionModes, setCollectionModes] = useState<
    Partial<Record<BackupCollectionName, 'merge' | 'replace' | 'skip'>>
  >({});
  const [confirmText, setConfirmText] = useState('');
  const [previewBusy, setPreviewBusy] = useState(false);
  const [restoreBusy, setRestoreBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ ok: boolean; text: string } | null>(null);

  const loadMeta = useCallback(async () => {
    setLoading(true);
    try {
      const m = await fetchBackupMetaApi();
      setMeta(m);
    } catch {
      // ignore
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadMeta();
  }, [loadMeta]);

  const handleDownloadBackup = async () => {
    setFeedback(null);
    if (!isOnline) {
      setFeedback({ ok: false, text: getBlockedMessage() });
      return;
    }
    setExporting(true);
    try {
      const res = await downloadOwnerBackupApi();
      const msg = `ব্যাকআপ ডাউনলোড হয়েছে (${res.filename})।`;
      setFeedback({ ok: true, text: msg });
      onShowToast?.(msg, 'success');
      await loadMeta();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'ব্যাকআপ ডাউনলোড করা যায়নি।';
      setFeedback({ ok: false, text: msg });
      onShowToast?.(msg, 'error');
    } finally {
      setExporting(false);
    }
  };

  const handleChangeReminder = async (interval: 'weekly' | 'monthly' | 'off') => {
    if (!isOnline) return;
    setSavingReminder(true);
    try {
      await saveAdminSecuritySettingsApi({ backupReminderInterval: interval });
      await loadMeta();
      onShowToast?.('ব্যাকআপ রিমাইন্ডার আপডেট হয়েছে।', 'success');
    } catch (err) {
      setFeedback({
        ok: false,
        text: err instanceof Error ? err.message : 'রিমাইন্ডার আপডেট করা যায়নি।',
      });
    } finally {
      setSavingReminder(false);
    }
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    setFeedback(null);
    setPreviewData(null);
    setParsedBackup(null);
    setConfirmText('');
    if (!file) return;

    setBackupFileName(file.name);
    setPreviewBusy(true);
    try {
      const text = await file.text();
      let parsed: unknown;
      try {
        parsed = JSON.parse(text);
      } catch {
        throw new Error('ফাইলটি বৈধ JSON নয় — কোনো ডেটা পরিবর্তন করা হয়নি।');
      }
      const prev = await previewBackupRestoreApi(parsed);
      setParsedBackup(parsed);
      setPreviewData(prev);
      const initialModes: Partial<Record<BackupCollectionName, 'merge' | 'replace' | 'skip'>> = {};
      for (const item of prev.preview) {
        initialModes[item.collection] = item.incomingCount > 0 ? 'merge' : 'skip';
      }
      setCollectionModes(initialModes);
    } catch (err) {
      setFeedback({
        ok: false,
        text: err instanceof Error ? err.message : 'ব্যাকআপ ফাইলটি যাচাই করা যায়নি।',
      });
    } finally {
      setPreviewBusy(false);
    }
  };

  const hasReplaceSelected = Object.values(collectionModes).includes('replace');

  const handleExecuteRestore = async () => {
    if (!parsedBackup || !previewData) return;
    setFeedback(null);
    if (!isOnline) {
      setFeedback({ ok: false, text: getBlockedMessage() });
      return;
    }
    if (hasReplaceSelected && confirmText.trim() !== 'RESTORE') {
      setFeedback({
        ok: false,
        text: 'রিপ্লেস মোডে রিস্টোর নিশ্চিত করতে RESTORE লিখুন।',
      });
      return;
    }
    setRestoreBusy(true);
    try {
      const res = await executeBackupRestoreApi({
        backup: parsedBackup,
        collectionModes,
        confirmText: confirmText.trim() || undefined,
      });
      setFeedback({ ok: true, text: res.message });
      onShowToast?.(res.message, 'success');
      setPreviewData(null);
      setParsedBackup(null);
      setConfirmText('');
      await loadMeta();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'রিস্টোর সম্পন্ন করা যায়নি।';
      setFeedback({ ok: false, text: msg });
      onShowToast?.(msg, 'error');
    } finally {
      setRestoreBusy(false);
    }
  };

  return (
    <div className="space-y-6" data-testid="admin-backup-restore-page">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl sm:text-3xl font-bold text-[#122622]">
          {tr('ব্যাকআপ ও রিস্টোর', 'Backup & Restore')}
        </h1>
        <button
          type="button"
          onClick={() => void loadMeta()}
          disabled={loading}
          className="min-h-[40px] px-3.5 py-2 rounded-xl border border-[#D8D1C5] bg-white text-xs font-semibold text-[#122622] inline-flex items-center gap-1.5 cursor-pointer"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          {tr('রিফ্রেশ', 'Refresh')}
        </button>
      </div>

      {feedback && (
        <div
          role={feedback.ok ? 'status' : 'alert'}
          className={`rounded-[16px] px-4 py-3 border text-sm flex items-start gap-2.5 ${
            feedback.ok
              ? 'bg-[#ECF7F4] border-[#B8E2D7] text-[#0A5247]'
              : 'bg-[#FDF2F2] border-[#F5C6C6] text-[#9B1C1C]'
          }`}
        >
          {feedback.ok ? (
            <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
          ) : (
            <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5" />
          )}
          <span>{feedback.text}</span>
        </div>
      )}

      {/* 1. One-Tap Owner Backup Export */}
      <section className="card-surface p-5 sm:p-6 border border-[#ECE5DA] space-y-5">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <HardDriveDownload className="w-5 h-5 brand-text" />
              <h2 className="text-base sm:text-lg font-bold text-[#122622]">
                {tr('সম্পূর্ণ প্ল্যাটফর্ম ব্যাকআপ (JSON)', 'Full Platform Backup (JSON)')}
              </h2>
              {meta?.overdue && (
                <span className="px-2.5 py-0.5 rounded-full bg-[#FFF3DC] text-[#8A5A00] text-xs font-bold">
                  {tr('সময় অতিক্রান্ত', 'Overdue')}
                </span>
              )}
            </div>
            <p className="text-xs text-[#5A6A65] leading-relaxed">
              {tr(
                'সব প্ল্যান, গ্রাহক, লেজার, পেমেন্ট, ওয়েবসাইট, কনট্যাক্ট, টেমপ্লেট, ক্যাম্পেইন, SIM স্টক, স্টাফ ও অডিট লগ একটি JSON ফাইলে ডাউনলোড হয়।',
                'Exports plans, users, ledger, payments, websites, contacts, templates, campaigns, SIM stock, staff, and audit logs as a single JSON file.'
              )}
            </p>
          </div>
          <button
            type="button"
            disabled={exporting || !isOnline}
            onClick={() => void handleDownloadBackup()}
            data-testid="owner-backup-download-btn"
            className="min-h-[44px] px-5 py-2.5 rounded-xl brand-bg text-white text-sm font-semibold inline-flex items-center gap-2 disabled:opacity-60 cursor-pointer shrink-0"
          >
            <Download className="w-4 h-4" />
            {exporting ? 'ব্যাকআপ তৈরি হচ্ছে...' : 'এখনই ব্যাকআপ ডাউনলোড করুন'}
          </button>
        </div>

        {/* Metadata Strip */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
          <div className="rounded-xl bg-[#FAF6F0] border border-[#E8E2D9] p-3.5 space-y-1">
            <div className="text-[#5A6A65]">{tr('সর্বশেষ ব্যাকআপ', 'Last Backup')}</div>
            <div className="font-bold text-[#122622] tabular-nums">
              {meta?.lastBackupAtIso
                ? new Date(meta.lastBackupAtIso).toLocaleString(
                    language === 'en' ? 'en-US' : 'bn-BD'
                  )
                : tr('এখনও নেওয়া হয়নি', 'Never')}
            </div>
          </div>
          <div className="rounded-xl bg-[#FAF6F0] border border-[#E8E2D9] p-3.5 space-y-1">
            <div className="text-[#5A6A65]">{tr('মোট ব্যাকআপ', 'Total Backups')}</div>
            <div className="font-bold text-[#122622] tabular-nums">
              {formatNumber(meta?.totalBackups ?? 0)} বার
            </div>
          </div>
          <div className="rounded-xl bg-[#FAF6F0] border border-[#E8E2D9] p-3.5 space-y-1">
            <label htmlFor="backup-reminder-select" className="block text-[#5A6A65]">
              {tr('ব্যাকআপ রিমাইন্ডার', 'Backup Reminder')}
            </label>
            <select
              id="backup-reminder-select"
              disabled={savingReminder || !isOnline}
              value={meta?.reminderInterval ?? 'weekly'}
              onChange={(e) =>
                void handleChangeReminder(e.target.value as 'weekly' | 'monthly' | 'off')
              }
              className="w-full min-h-[34px] px-2.5 rounded-lg border border-[#D8D1C5] bg-white text-xs font-semibold text-[#122622]"
            >
              <option value="weekly">{tr('সাপ্তাহিক (প্রস্তাবিত)', 'Weekly (Recommended)')}</option>
              <option value="monthly">{tr('মাসিক', 'Monthly')}</option>
              <option value="off">{tr('বন্ধ', 'Off')}</option>
            </select>
          </div>
        </div>

        {/* Zero-Secrets Notice */}
        <div className="rounded-xl bg-[#FFFDF8] border border-[#F3D79B] p-4 flex items-start gap-2.5 text-xs text-[#7A4F00]">
          <Info className="w-4 h-4 shrink-0 mt-0.5" />
          <p className="leading-relaxed">
            {tr(
              'নিরাপত্তার জন্য ব্যাকআপ ফাইলে কোনো কাঁচা পাসওয়ার্ড, PayVerify সিক্রেট, API Key, ডিভাইস কী, ওয়েবসুক সিক্রেট বা 2FA সিক্রেট থাকে না। নতুন সার্ভারে রিস্টোর করলে এগুলো পুনরায় যুক্ত করতে হবে।',
              'For security, backup files never include raw PayVerify secrets, API keys, gateway device keys, webhook secrets, or 2FA secrets. Re-enter those after restoring to a fresh server.'
            )}
          </p>
        </div>
      </section>

      {/* 2. Restore With Server Preview */}
      <section className="card-surface p-5 sm:p-6 border border-[#ECE5DA] space-y-5">
        <div className="flex items-center gap-2">
          <Upload className="w-5 h-5 brand-text" />
          <h2 className="text-base sm:text-lg font-bold text-[#122622]">
            {tr('ব্যাকআপ থেকে রিস্টোর', 'Restore From Backup')}
          </h2>
        </div>

        <p className="text-xs text-[#5A6A65] leading-relaxed">
          {tr(
            'রিস্টোর করার আগে সার্ভার ফাইলটি যাচাই করে প্রতি কালেকশনের সংখ্যা ও কনফ্লিক্ট দেখাবে। লাইভ চলমান SMS কিউ কখনোই স্পর্শ করা হবে না এবং লেজার এন্ট্রি ID অনুযায়ী ডুপ্লিকেট মুক্ত থাকবে।',
            'The server validates your file and previews item counts and conflicts before writing anything. Active claimed SMS queue jobs are never touched and ledger entries are deduplicated by ID.'
          )}
        </p>

        <div className="flex flex-wrap items-center gap-3">
          <label className="min-h-[44px] px-4 py-2 rounded-xl border border-[#D8D1C5] bg-[#FAF6F0] hover:bg-[#F2ECE2] text-sm font-semibold text-[#122622] inline-flex items-center gap-2 cursor-pointer">
            <Upload className="w-4 h-4 brand-text" />
            <span>{previewBusy ? 'যাচাই হচ্ছে...' : 'ব্যাকআপ JSON ফাইল বাছাই করুন'}</span>
            <input
              type="file"
              accept=".json,application/json"
              onChange={(e) => void handleFileChange(e)}
              className="hidden"
            />
          </label>
          {backupFileName && (
            <span className="text-xs font-mono text-[#5A6A65]">{backupFileName}</span>
          )}
        </div>

        {previewData && (
          <div className="space-y-4 pt-2 border-t border-[#ECE5DA]">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[#4E5E59]">
              <span>
                ব্যাকআপ তারিখ:{' '}
                <strong>
                  {new Date(previewData.exportedAtIso).toLocaleString(
                    language === 'en' ? 'en-US' : 'bn-BD'
                  )}
                </strong>
              </span>
              <span>
                ব্র্যান্ড: <strong>{previewData.brandName}</strong>
              </span>
            </div>

            <div className="overflow-x-auto rounded-xl border border-[#ECE5DA]">
              <table className="w-full text-left text-xs">
                <thead className="bg-[#FAF6F0] text-[#4E5E59] border-b border-[#ECE5DA]">
                  <tr>
                    <th className="px-3 py-2.5 font-semibold">কালেকশন</th>
                    <th className="px-3 py-2.5 font-semibold text-right">ব্যাকআপে</th>
                    <th className="px-3 py-2.5 font-semibold text-right">বর্তমানে</th>
                    <th className="px-3 py-2.5 font-semibold text-right">মিল/কনফ্লিক্ট</th>
                    <th className="px-3 py-2.5 font-semibold">মোড</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#F0EAE1]">
                  {previewData.preview.map((row) => (
                    <tr key={row.collection}>
                      <td className="px-3 py-2.5 font-semibold text-[#122622]">
                        {COLLECTION_LABELS_BN[row.collection] || row.collection}
                      </td>
                      <td className="px-3 py-2.5 text-right tabular-nums">
                        {formatNumber(row.incomingCount)}
                      </td>
                      <td className="px-3 py-2.5 text-right tabular-nums">
                        {formatNumber(row.existingCount)}
                      </td>
                      <td className="px-3 py-2.5 text-right tabular-nums text-[#A66E0A]">
                        {formatNumber(row.conflictCount)}
                      </td>
                      <td className="px-3 py-2.5">
                        <select
                          value={collectionModes[row.collection] ?? 'skip'}
                          onChange={(e) =>
                            setCollectionModes((prev) => ({
                              ...prev,
                              [row.collection]: e.target.value as 'merge' | 'replace' | 'skip',
                            }))
                          }
                          className="min-h-[32px] px-2 rounded-lg border border-[#D8D1C5] bg-white text-xs font-semibold"
                        >
                          <option value="merge">মার্জ (Merge)</option>
                          {row.collection !== 'ledger' && (
                            <option value="replace">রিপ্লেস (Replace)</option>
                          )}
                          <option value="skip">বাদ দিন (Skip)</option>
                        </select>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {hasReplaceSelected && (
              <div className="rounded-xl bg-[#FDF2F2] border border-[#F5C6C6] p-4 space-y-2">
                <div className="flex items-center gap-2 text-xs font-bold text-[#9B1C1C]">
                  <AlertTriangle className="w-4 h-4 shrink-0" />
                  <span>
                    আপনি এক বা একাধিক কালেকশনে Replace বেছে নিয়েছেন — নিশ্চিত করতে নিচে RESTORE লিখুন
                  </span>
                </div>
                <input
                  type="text"
                  value={confirmText}
                  onChange={(e) => setConfirmText(e.target.value)}
                  placeholder="RESTORE"
                  className="w-full sm:w-64 min-h-[40px] px-3 rounded-xl border border-[#F5C6C6] bg-white text-sm font-mono uppercase"
                />
              </div>
            )}

            <div className="rounded-xl bg-[#EEF6F4] border border-[#CBE5DF] p-3.5 space-y-1 text-xs text-[#0A5247]">
              <div className="font-bold">রিস্টোরের পর পুনরায় যুক্ত করতে হবে:</div>
              <ul className="list-disc pl-5 space-y-0.5">
                {(language === 'en'
                  ? previewData.secretsReentryNoticeEn
                  : previewData.secretsReentryNoticeBn
                ).map((item, idx) => (
                  <li key={idx}>{item}</li>
                ))}
              </ul>
            </div>

            <div className="flex justify-end gap-2.5">
              <button
                type="button"
                onClick={() => {
                  setPreviewData(null);
                  setParsedBackup(null);
                  setConfirmText('');
                }}
                className="min-h-[42px] px-4 rounded-xl border border-[#D8D1C5] text-sm font-semibold text-[#4E5E59] cursor-pointer"
              >
                বাতিল
              </button>
              <button
                type="button"
                disabled={
                  restoreBusy ||
                  !isOnline ||
                  (hasReplaceSelected && confirmText.trim() !== 'RESTORE')
                }
                onClick={() => void handleExecuteRestore()}
                className="min-h-[42px] px-5 rounded-xl brand-bg text-white text-sm font-semibold disabled:opacity-60 cursor-pointer"
              >
                {restoreBusy ? 'রিস্টোর চলছে...' : 'রিস্টোর সম্পন্ন করুন'}
              </button>
            </div>
          </div>
        )}
      </section>
    </div>
  );
}
