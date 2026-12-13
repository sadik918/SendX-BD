import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Circle,
  HardDriveDownload,
  RefreshCw,
  Rocket,
} from 'lucide-react';
import {
  fetchLaunchChecklistApi,
  type LaunchChecklistApiResponse,
} from '../../services/prompt11Service';
import type { AdminTabId } from '../../utils/portalRules';
import { formatNumber } from '../../utils/smsUtils';
import { usePreferences } from '../PreferencesContext';

interface AdminLaunchChecklistProps {
  onNavigateTab: (tab: AdminTabId) => void;
}

export function AdminLaunchChecklist({ onNavigateTab }: AdminLaunchChecklistProps) {
  const { language, tr } = usePreferences();
  const [data, setData] = useState<LaunchChecklistApiResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [reopened, setReopened] = useState(false);

  const loadChecklist = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetchLaunchChecklistApi();
      setData(res);
    } catch {
      // Non-fatal on dashboard
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadChecklist();
  }, [loadChecklist]);

  if (loading && !data) {
    return (
      <div className="card-surface p-5 border border-[#ECE5DA] text-xs text-[#5A6A65]">
        {tr('লঞ্চ চেকলিস্ট যাচাই হচ্ছে...', 'Checking launch readiness...')}
      </div>
    );
  }

  if (!data) return null;

  const { checklist, backupOverdue } = data;
  const pct = Math.round((checklist.completedCount / Math.max(1, checklist.totalCount)) * 100);

  return (
    <div className="space-y-4">
      {/* Backup Overdue Warning */}
      {backupOverdue && (
        <div
          role="alert"
          data-testid="dashboard-backup-overdue-banner"
          className="card-surface p-4 border-2 border-[#E9A426] bg-[#FFFDF8] flex flex-wrap items-center justify-between gap-3"
        >
          <div className="flex items-start gap-3 min-w-0">
            <HardDriveDownload className="w-5 h-5 text-[#A66E0A] shrink-0 mt-0.5" />
            <div className="space-y-0.5">
              <div className="text-sm font-bold text-[#7A4F00]">
                {tr('নির্ধারিত ব্যাকআপের সময় পার হয়েছে', 'Scheduled Backup Is Overdue')}
              </div>
              <p className="text-xs text-[#6B4A0D]">
                {data.lastBackupAtIso
                  ? tr(
                      `সর্বশেষ ব্যাকআপ: ${new Date(data.lastBackupAtIso).toLocaleDateString('bn-BD')}`,
                      `Last backup: ${new Date(data.lastBackupAtIso).toLocaleDateString('en-US')}`
                    )
                  : tr(
                      'এখনও কোনো ব্যাকআপ ডাউনলোড করা হয়নি।',
                      'No backup has been downloaded yet.'
                    )}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => onNavigateTab('backup')}
            className="min-h-[38px] px-3.5 py-1.5 rounded-xl bg-[#A66E0A] text-white text-xs font-semibold cursor-pointer shrink-0"
          >
            {tr('এখনই ব্যাকআপ নিন', 'Back Up Now')}
          </button>
        </div>
      )}

      {/* Auto-hidden compact bar when 12/12 complete */}
      {checklist.allComplete && !reopened ? (
        <div
          data-testid="launch-checklist-complete-bar"
          className="card-surface p-4 border border-[#B8E2D7] bg-[#ECF7F4] flex flex-wrap items-center justify-between gap-3"
        >
          <div className="flex items-center gap-2.5 text-sm font-semibold text-[#0A5247]">
            <CheckCircle2 className="w-5 h-5 shrink-0" />
            <span>
              {tr(
                `লঞ্চ চেকলিস্ট সম্পন্ন (${formatNumber(checklist.completedCount)}/${formatNumber(checklist.totalCount)})`,
                `Launch Checklist Complete (${checklist.completedCount}/${checklist.totalCount})`
              )}
            </span>
          </div>
          <button
            type="button"
            onClick={() => setReopened(true)}
            className="text-xs font-bold text-[#0E6B5C] underline underline-offset-2 cursor-pointer"
          >
            {tr('তালিকা দেখুন', 'View Checklist')}
          </button>
        </div>
      ) : (
        <section
          data-testid="admin-launch-checklist-card"
          className="card-surface p-5 sm:p-6 border border-[#ECE5DA] space-y-4"
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <Rocket className="w-5 h-5 brand-text shrink-0" />
              <h2 className="text-base sm:text-lg font-bold text-[#122622]">
                {tr('লঞ্চ চেকলিস্ট', 'Launch Checklist')}
              </h2>
              <span className="px-2.5 py-0.5 rounded-full bg-[#EEF6F4] text-[#0E6B5C] text-xs font-bold tabular-nums">
                {formatNumber(checklist.completedCount)}/{formatNumber(checklist.totalCount)}
              </span>
            </div>
            <div className="flex items-center gap-2">
              {checklist.allComplete && (
                <button
                  type="button"
                  onClick={() => setReopened(false)}
                  className="text-xs font-semibold text-[#5A6A65] hover:text-[#122622] cursor-pointer"
                >
                  {tr('লুকান', 'Hide')}
                </button>
              )}
              <button
                type="button"
                onClick={() => void loadChecklist()}
                className="min-h-[34px] px-2.5 rounded-lg border border-[#D8D1C5] bg-white text-xs font-semibold text-[#3B4B46] inline-flex items-center gap-1.5 cursor-pointer"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
                {tr('পুনরায় যাচাই', 'Re-check')}
              </button>
            </div>
          </div>

          {/* Progress Bar */}
          <div className="w-full h-2 rounded-full bg-[#EFE9DF] overflow-hidden">
            <div
              className="h-full brand-bg transition-all duration-300"
              style={{ width: `${pct}%` }}
            />
          </div>

          <p className="text-xs text-[#5A6A65]">
            {tr(
              'প্রতিটি ধাপ সার্ভারের বাস্তব অবস্থা দেখে স্বয়ংক্রিয়ভাবে টিক হয় — ম্যানুয়ালি টিক দেওয়া যায় না।',
              'Every item is detected automatically from real server state — no manual ticks.'
            )}
          </p>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
            {checklist.items.map((item) => {
              const label = language === 'en' ? item.labelEn : item.labelBn;
              return (
                <div
                  key={item.id}
                  className={`rounded-xl p-3 border flex items-center justify-between gap-2.5 ${
                    item.done
                      ? 'bg-[#F4FAF8] border-[#CFE8E2]'
                      : 'bg-[#FAF6F0] border-[#E8E2D9]'
                  }`}
                >
                  <div className="flex items-start gap-2.5 min-w-0">
                    {item.done ? (
                      <CheckCircle2 className="w-4 h-4 text-[#0E6B5C] shrink-0 mt-0.5" />
                    ) : (
                      <Circle className="w-4 h-4 text-[#A66E0A] shrink-0 mt-0.5" />
                    )}
                    <div className="min-w-0">
                      <div
                        className={`text-xs sm:text-sm font-semibold ${
                          item.done ? 'text-[#0A5247]' : 'text-[#122622]'
                        }`}
                      >
                        {label}
                      </div>
                    </div>
                  </div>
                  {!item.done && (
                    <button
                      type="button"
                      onClick={() => onNavigateTab(item.targetTab as AdminTabId)}
                      className="min-h-[32px] px-2.5 py-1 rounded-lg bg-white border border-[#D8D1C5] text-xs font-semibold brand-text inline-flex items-center gap-1 shrink-0 cursor-pointer hover:bg-[#EEF6F4]"
                    >
                      {tr('সেট করুন', 'Configure')}
                      <ArrowRight className="w-3 h-3" />
                    </button>
                  )}
                </div>
              );
            })}
          </div>

          {!checklist.allComplete && (
            <div className="flex items-center gap-2 text-xs text-[#7A4F00]">
              <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
              <span>
                {tr(
                  'সব ১২টি ধাপ সম্পন্ন হলে এই কার্ডটি স্বয়ংক্রিয়ভাবে ছোট হয়ে যাবে।',
                  'This card will collapse automatically once all 12 items are complete.'
                )}
              </span>
            </div>
          )}
        </section>
      )}
    </div>
  );
}
