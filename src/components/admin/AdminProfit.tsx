import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  Check,
  Copy,
  Download,
  TrendingUp,
  Wallet,
} from 'lucide-react';
import type {
  AdminActorSession,
  GatewayDeviceRecord,
  PlanRecord,
  PurchaseRecord,
  SimStockEntry,
  SmsMessageRecord,
  UserProfile,
} from '../../types/models';
import { logAdminExportAuditApi } from '../../services/firestoreService';
import { copyTextWithFallback, formatRelativeLastSeenBn } from '../../utils/adminTabHelpers';
import { computePhoneSyncedBundleSummary } from '../../utils/gatewayRules';
import {
  buildMonthlyProfitShareTextBn,
  buildProfitDateRange,
  canActorPerformPermission,
  computeBundleCostAndProfitSummary,
  exportProfitSummaryToCsv,
  getDhakaYmd,
  type ProfitPeriodPreset,
} from '../../utils/prompt09Rules';
import { usePreferences } from '../PreferencesContext';

interface AdminProfitProps {
  actorSession: AdminActorSession;
  brandName?: string;
  isSingleUserMode: boolean;
  purchases: PurchaseRecord[];
  simStock: SimStockEntry[];
  gatewayDevices?: GatewayDeviceRecord[];
  nowMs?: number;
  messages: SmsMessageRecord[];
  users: UserProfile[];
  plans: PlanRecord[];
  onGoToSimStock: () => void;
  onShowToast: (msg: string, type?: 'success' | 'error') => void;
}

function fmtMoney(n: number | null | undefined): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return '—';
  return `৳${n.toLocaleString('en-US', { maximumFractionDigits: 2 })}`;
}

function fmtInt(n: number): string {
  return Math.round(n).toLocaleString('en-US');
}

function translateCustomerMarginNote(note: string | null, lang: 'bn' | 'en'): string {
  if (!note) return '—';
  if (lang !== 'en') return note;
  return note
    .replace(/ম্যানুয়াল পেইড/g, 'Manual paid')
    .replace(/বোনাস\/ফ্রি\/পূর্বের ক্রেডিট/g, 'Bonus / free / prior credits')
    .replace(/অতিরিক্ত ক্রেডিট আছে/g, 'Has extra credits');
}

export const AdminProfit: React.FC<AdminProfitProps> = ({
  actorSession,
  brandName = 'SendX BD',
  isSingleUserMode,
  purchases,
  simStock,
  gatewayDevices = [],
  nowMs = Date.now(),
  messages,
  users,
  plans,
  onGoToSimStock,
  onShowToast,
}) => {
  const { prefs, tr } = usePreferences();
  const phoneBundle = useMemo(
    () =>
      computePhoneSyncedBundleSummary(
        gatewayDevices,
        { thresholdHigh: 200, thresholdMedium: 100, thresholdLow: 50 },
        nowMs
      ),
    [gatewayDevices, nowMs]
  );
  const [period, setPeriod] = useState<ProfitPeriodPreset>('this_month');
  const [customStart, setCustomStart] = useState<string>(() => {
    const t = getDhakaYmd();
    return `${t.slice(0, 7)}-01`;
  });
  const [customEnd, setCustomEnd] = useState<string>(() => getDhakaYmd());
  const [copiedSummary, setCopiedSummary] = useState(false);

  const canExport = canActorPerformPermission(actorSession, 'exportData');

  const dateRange = useMemo(
    () => buildProfitDateRange(period, customStart, customEnd),
    [period, customStart, customEnd]
  );

  const summary = useMemo(() => {
    return computeBundleCostAndProfitSummary({
      range: dateRange,
      isSingleUserMode,
      purchases,
      simStock,
      messages,
      customers: users,
      plans,
    });
  }, [dateRange, isSingleUserMode, purchases, simStock, messages, users, plans]);

  const periodRangeLabel =
    dateRange.startDateYmd === dateRange.endDateYmd
      ? dateRange.startDateYmd
      : `${dateRange.startDateYmd} ${tr('থেকে', 'to')} ${dateRange.endDateYmd}`;

  const averageCostBasisText = useMemo(() => {
    if (prefs.language !== 'en') return summary.averageCostBasisBn;
    if (!summary.hasPricedBundleData) return 'No purchase price added to any SIM bundle';
    const pricedTotalBdt = simStock.reduce(
      (sum, entry) =>
        typeof entry.pricePaidBdt === 'number' && entry.pricePaidBdt > 0
          ? sum + entry.pricePaidBdt
          : sum,
      0
    );
    const pricedTotalSms = simStock.reduce(
      (sum, entry) =>
        typeof entry.pricePaidBdt === 'number' && entry.pricePaidBdt > 0
          ? sum + Math.max(0, entry.totalSmsBought || 0)
          : sum,
      0
    );
    return `Weighted avg across ${summary.pricedSimEntriesCount} priced bundles: ৳${pricedTotalBdt.toLocaleString('en-US')} ÷ ${pricedTotalSms.toLocaleString('en-US')} SMS parts`;
  }, [prefs.language, summary.averageCostBasisBn, summary.hasPricedBundleData, summary.pricedSimEntriesCount, simStock]);

  const handleExportCsv = async () => {
    if (!canExport) {
      onShowToast(
        tr('এই কাজটির জন্য আপনার অনুমতি নেই।', 'You do not have permission for this action.'),
        'error'
      );
      return;
    }
    try {
      const csv = exportProfitSummaryToCsv(summary);
      const blob = new Blob([`\uFEFF${csv}`], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${isSingleUserMode ? 'sendx-cost' : 'sendx-profit'}-${dateRange.startDateYmd}-${dateRange.endDateYmd}.csv`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(() => URL.revokeObjectURL(url), 1000);

      // Audit logging is best-effort so Worker 501/offline never blocks CSV download
      void logAdminExportAuditApi({
        exportType: isSingleUserMode ? 'cost_summary_csv' : 'profit_summary_csv',
        recordCount: summary.planMargins.length + summary.customerMargins.length + 1,
        filterSummary: periodRangeLabel,
      }).catch(() => {});

      onShowToast(
        tr(
          `নির্বাচিত সময়কালের (${periodRangeLabel}) CSV ডাউনলোড হয়েছে।`,
          `CSV downloaded for selected period (${periodRangeLabel}).`
        ),
        'success'
      );
    } catch (err) {
      onShowToast(
        err instanceof Error
          ? err.message
          : tr('CSV ডাউনলোড করা যায়নি।', 'Could not download CSV.'),
        'error'
      );
    }
  };

  const handleCopyShareText = async () => {
    if (!canExport) {
      onShowToast(
        tr('এই কাজটির জন্য আপনার অনুমতি নেই।', 'You do not have permission for this action.'),
        'error'
      );
      return;
    }
    try {
      const txt = buildMonthlyProfitShareTextBn(brandName, summary);
      const copied = await copyTextWithFallback(txt);
      if (!copied) {
        onShowToast(
          tr(
            'ক্লিপবোর্ডে কপি করা যায়নি — অনুগ্রহ করে ব্রাউজার অনুমতি দিন।',
            'Could not copy to clipboard — please allow browser clipboard access.'
          ),
          'error'
        );
        return;
      }

      setCopiedSummary(true);
      setTimeout(() => setCopiedSummary(false), 2000);

      // Audit logging is best-effort so Worker 501/offline never blocks Copy Summary
      void logAdminExportAuditApi({
        exportType: isSingleUserMode ? 'cost_summary_text' : 'profit_summary_text',
        recordCount: 1,
        filterSummary: periodRangeLabel,
      }).catch(() => {});

      onShowToast(
        tr('বাংলা সারাংশ ক্লিপবোর্ডে কপি হয়েছে।', 'Summary copied to clipboard.'),
        'success'
      );
    } catch (err) {
      onShowToast(
        err instanceof Error
          ? err.message
          : tr('সারাংশ কপি করা যায়নি।', 'Could not copy summary.'),
        'error'
      );
    }
  };

  const periodButtons: Array<{ id: ProfitPeriodPreset; label: string }> = [
    { id: 'today', label: tr('আজ', 'Today') },
    { id: 'this_month', label: tr('এই মাস', 'This Month') },
    { id: 'last_month', label: tr('গত মাস', 'Last Month') },
    { id: 'custom', label: tr('কাস্টম', 'Custom') },
  ];

  const totalCollectedBdt = summary.confirmedWebhookRevenueBdt + summary.manualMarkedPaidBdt;

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="font-serif-bn text-2xl font-bold text-[#122622]">
          {isSingleUserMode ? tr('খরচের হিসাব', 'Cost Report') : tr('লাভের হিসাব', 'Profit & Cost')}
        </h1>
        {canExport && (
          <div className="flex items-center gap-2 flex-wrap">
            <button
              type="button"
              onClick={() => void handleCopyShareText()}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-[#DDD5C7] bg-white hover:bg-[#FAF6F0] text-xs font-semibold text-[#122622] cursor-pointer"
            >
              {copiedSummary ? (
                <Check className="w-4 h-4 text-[#0E6B5C]" />
              ) : (
                <Copy className="w-4 h-4" />
              )}
              {copiedSummary ? tr('কপি হয়েছে', 'Copied') : tr('সারাংশ কপি', 'Copy Summary')}
            </button>
            <button
              type="button"
              onClick={() => void handleExportCsv()}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-[#0E6B5C] hover:bg-[#0A5448] text-white text-xs font-semibold cursor-pointer"
            >
              <Download className="w-4 h-4" />
              {tr('CSV ডাউনলোড', 'Download CSV')}
            </button>
          </div>
        )}
      </div>

      {/* Period Selector */}
      <div className="bg-white border border-[#E6DFD3] rounded-2xl p-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap gap-2">
          {periodButtons.map((btn) => (
            <button
              key={btn.id}
              type="button"
              onClick={() => setPeriod(btn.id)}
              className={`px-3.5 py-2 rounded-xl text-xs font-semibold transition-colors cursor-pointer ${
                period === btn.id
                  ? 'bg-[#0E6B5C] text-white'
                  : 'bg-[#FAF6F0] text-[#122622] hover:bg-[#EFE9DF]'
              }`}
            >
              {btn.label}
            </button>
          ))}
        </div>

        {period === 'custom' ? (
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <input
              type="date"
              value={customStart}
              onChange={(e) => setCustomStart(e.target.value)}
              className="px-3 py-1.5 rounded-lg border border-[#DDD5C7] bg-[#FAF6F0]/40"
            />
            <span className="text-[#5A6D68]">{tr('থেকে', 'to')}</span>
            <input
              type="date"
              value={customEnd}
              onChange={(e) => setCustomEnd(e.target.value)}
              className="px-3 py-1.5 rounded-lg border border-[#DDD5C7] bg-[#FAF6F0]/40"
            />
          </div>
        ) : (
          <div className="text-xs font-medium text-[#5A6D68]">
            {tr('সময়কাল:', 'Period:')}{' '}
            <span className="font-semibold text-[#122622]">{periodRangeLabel}</span>
          </div>
        )}
      </div>

      {/* Honest Empty State if NO priced SIM bundles exist anywhere */}
      {!summary.hasPricedBundleData && (
        <div className="bg-[#FEF5E2] border border-[#E9A426]/50 rounded-2xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-start gap-3">
            <AlertTriangle className="w-5 h-5 text-[#9A6700] shrink-0 mt-0.5" />
            <div className="text-sm text-[#6B4700]">
              {tr(
                'এখনো কোনো SIM বান্ডেলে কেনার দাম যোগ করা হয়নি। তাই গড় খরচ ও আনুমানিক লাভ হিসাব করা যাচ্ছে না — কোনো অনুমান বা ভুয়া সংখ্যা দেখানো হচ্ছে না।',
                'No purchase price has been added to any SIM bundle yet. Average cost and estimated profit cannot be calculated — no guessed or placeholder numbers are shown.'
              )}
            </div>
          </div>
          <button
            type="button"
            onClick={onGoToSimStock}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#0E6B5C] hover:bg-[#0A5448] text-white text-xs font-semibold shrink-0 cursor-pointer"
          >
            {tr('SIM স্টকে দাম যোগ করুন', 'Add Prices in SIM Stock')}
            <ArrowRight className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Single-User Mode vs Provider Mode Top Metric Cards */}
      {isSingleUserMode ? (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <div className="bg-white border border-[#E6DFD3] rounded-2xl p-5">
            <div className="text-xs font-medium text-[#5A6D68]">
              {tr('বান্ডেল ক্রয় খরচ', 'Bundle Purchase Spend')}
            </div>
            <div className="mt-1.5 text-2xl font-bold text-[#122622]">
              {fmtMoney(summary.bundleBoughtInPeriodBdt)}
            </div>
            <div className="mt-1 text-xs text-[#5A6D68]">
              {tr(
                `দামসহ বান্ডেল (এই সময়ে): ${fmtInt(summary.bundleBoughtInPeriodPricedCount)}টি • মোট দাম বাকি: ${fmtInt(summary.unpricedSimEntriesCount)}টি`,
                `Priced bundles (period): ${fmtInt(summary.bundleBoughtInPeriodPricedCount)} • Unpriced total: ${fmtInt(summary.unpricedSimEntriesCount)}`
              )}
            </div>
          </div>

          <div className="bg-white border border-[#E6DFD3] rounded-2xl p-5">
            <div className="text-xs font-medium text-[#5A6D68]">
              {tr('পাঠানো SMS পার্ট', 'Sent SMS Parts')}
            </div>
            <div className="mt-1.5 text-2xl font-bold text-[#0E6B5C]">
              {fmtInt(summary.sentPartsInPeriod)}
            </div>
            <div className="mt-1 text-xs text-[#5A6D68]">
              {tr(
                `মোট মেসেজ: ${fmtInt(summary.sentMessagesInPeriod)}টি`,
                `Total messages: ${fmtInt(summary.sentMessagesInPeriod)}`
              )}
            </div>
          </div>

          <div className="bg-white border border-[#E6DFD3] rounded-2xl p-5">
            <div className="text-xs font-medium text-[#5A6D68]">
              {tr('পাঠানো SMS খরচ', 'Sent SMS Cost')}{' '}
              <span className="text-[#9A6700] font-semibold">
                {tr('(আনুমানিক)', '(Estimated)')}
              </span>
            </div>
            <div className="mt-1.5 text-2xl font-bold text-[#122622]">
              {summary.estimatedSentCostBdt !== null
                ? fmtMoney(summary.estimatedSentCostBdt)
                : tr('দাম দেওয়া হয়নি', 'Not priced')}
            </div>
            <div className="mt-1 text-xs text-[#5A6D68]">
              {summary.averageCostPerPartBdt !== null
                ? tr(
                    `গড় ৳${summary.averageCostPerPartBdt.toFixed(3)} / পার্ট`,
                    `Avg ৳${summary.averageCostPerPartBdt.toFixed(3)} / part`
                  )
                : tr('দাম দিলে হিসাব দেখাবে', 'Add bundle prices to calculate')}
            </div>
          </div>

          <div className="bg-white border border-[#E6DFD3] rounded-2xl p-5">
            <div className="text-xs font-medium text-[#5A6D68]">
              {tr('বর্তমান অবশিষ্ট SIM বান্ডেল', 'Remaining SIM Bundle')}
            </div>
            <div className="mt-1.5 text-2xl font-bold text-[#122622]">
              {phoneBundle.hasSyncedData ? `${fmtInt(phoneBundle.remainingSms ?? 0)} SMS` : '—'}
            </div>
            <div className="mt-1 text-xs text-[#5A6D68]">
              {phoneBundle.hasSyncedData
                ? phoneBundle.anyPhoneOnline
                  ? tr('ফোন থেকে sync করা', 'Synced from phone')
                  : tr(
                      `শেষ sync: ${formatRelativeLastSeenBn(phoneBundle.lastSyncedMs, nowMs)}, ফোন অফলাইন`,
                      `Last sync: ${formatRelativeLastSeenBn(phoneBundle.lastSyncedMs, nowMs)}, phone offline`
                    )
                : tr('ফোন থেকে sync হয়নি', 'Not synced from phone yet')}
              {phoneBundle.hasSyncedData && summary.averageCostPerPartBdt !== null
                ? ` · ${tr(
                    `আনুমানিক: ${fmtMoney((phoneBundle.remainingSms ?? 0) * summary.averageCostPerPartBdt)}`,
                    `Est.: ${fmtMoney((phoneBundle.remainingSms ?? 0) * summary.averageCostPerPartBdt)}`
                  )}`
                : ''}
            </div>
          </div>
        </div>
      ) : (
        <>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="bg-white border border-[#E6DFD3] rounded-2xl p-5">
              <div className="flex items-center justify-between">
                <span className="text-xs font-medium text-[#5A6D68]">
                  {tr('PayVerify নিশ্চিত আয়', 'PayVerify Confirmed Revenue')}
                </span>
                <Wallet className="w-4 h-4 text-[#0E6B5C]" />
              </div>
              <div className="mt-1.5 text-2xl font-bold text-[#0E6B5C]">
                {fmtMoney(summary.confirmedWebhookRevenueBdt)}
              </div>
              <div className="mt-1 text-xs text-[#5A6D68]">
                {tr(
                  `${fmtInt(summary.confirmedWebhookCount)}টি যাচাইকৃত পেমেন্ট`,
                  `${fmtInt(summary.confirmedWebhookCount)} verified payments`
                )}
              </div>
            </div>

            <div className="bg-white border border-[#E6DFD3] rounded-2xl p-5">
              <div className="text-xs font-medium text-[#5A6D68]">
                {tr('ম্যানুয়াল মার্ক-পেইড (আলাদা)', 'Manual Marked Paid (Separate)')}
              </div>
              <div className="mt-1.5 text-2xl font-bold text-[#122622]">
                {fmtMoney(summary.manualMarkedPaidBdt)}
              </div>
              <div className="mt-1 text-xs text-[#5A6D68]">
                {tr(
                  `${fmtInt(summary.manualMarkedPaidCount)}টি ম্যানুয়াল এন্ট্রি • মোট: ${fmtMoney(totalCollectedBdt)}`,
                  `${fmtInt(summary.manualMarkedPaidCount)} manual entries • Total: ${fmtMoney(totalCollectedBdt)}`
                )}
              </div>
            </div>

            <div className="bg-white border border-[#E6DFD3] rounded-2xl p-5">
              <div className="text-xs font-medium text-[#5A6D68]">
                {tr('পাঠানো SMS খরচ', 'Sent SMS Cost')}{' '}
                <span className="text-[#9A6700] font-semibold">
                  {tr('(আনুমানিক)', '(Estimated)')}
                </span>
              </div>
              <div className="mt-1.5 text-2xl font-bold text-[#122622]">
                {summary.estimatedSentCostBdt !== null
                  ? fmtMoney(summary.estimatedSentCostBdt)
                  : tr('দাম দেওয়া হয়নি', 'Not priced')}
              </div>
              <div className="mt-1 text-xs text-[#5A6D68]">
                {fmtInt(summary.sentPartsInPeriod)} {tr('পার্ট', 'parts')}
                {summary.averageCostPerPartBdt !== null
                  ? ` × ৳${summary.averageCostPerPartBdt.toFixed(3)}`
                  : ''}
              </div>
            </div>

            <div className="bg-white border border-[#E6DFD3] rounded-2xl p-5">
              <div className="flex items-center justify-between">
                <span className="text-xs font-medium text-[#5A6D68]">
                  {tr('মোট লাভ', 'Gross Profit')}{' '}
                  <span className="text-[#9A6700] font-semibold">
                    {tr('(আনুমানিক)', '(Estimated)')}
                  </span>
                </span>
                <TrendingUp className="w-4 h-4 text-[#E9A426]" />
              </div>
              <div
                className={`mt-1.5 text-2xl font-bold ${
                  summary.grossProfitEstimateBdt === null
                    ? 'text-[#5A6D68]'
                    : summary.grossProfitEstimateBdt >= 0
                      ? 'text-[#0E6B5C]'
                      : 'text-[#B42318]'
                }`}
              >
                {summary.grossProfitEstimateBdt !== null
                  ? fmtMoney(summary.grossProfitEstimateBdt)
                  : tr('দাম দেওয়া হয়নি', 'Not priced')}
              </div>
              <div className="mt-1 text-xs text-[#5A6D68]">
                {summary.grossMarginPct !== null
                  ? tr(
                      `আনুমানিক মার্জিন: ${summary.grossMarginPct.toFixed(1)}%`,
                      `Estimated margin: ${summary.grossMarginPct.toFixed(1)}%`
                    )
                  : tr('বান্ডেল দাম যোগ করলে দেখাবে', 'Add bundle prices to calculate')}
              </div>
            </div>
          </div>

          {/* Secondary Honest Breakdown Strip */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div className="bg-white border border-[#E6DFD3] rounded-2xl p-4 space-y-1">
              <div className="text-xs font-semibold text-[#5A6D68]">
                {tr('এই সময়কালে বান্ডেল ক্রয়', 'Bundles Purchased in Period')}
              </div>
              <div className="text-lg font-bold text-[#122622]">
                {fmtMoney(summary.bundleBoughtInPeriodBdt)}{' '}
                <span className="text-xs font-normal text-[#5A6D68]">
                  ({fmtInt(summary.bundleBoughtInPeriodSms)} SMS)
                </span>
              </div>
              <div className="text-xs text-[#5A6D68]">
                {tr(
                  `সব বান্ডেলে দামসহ: ${summary.pricedSimEntriesCount}টি • দাম ছাড়া: ${summary.unpricedSimEntriesCount}টি`,
                  `Priced bundles: ${summary.pricedSimEntriesCount} • Unpriced: ${summary.unpricedSimEntriesCount}`
                )}
              </div>
            </div>

            <div className="bg-white border border-[#E6DFD3] rounded-2xl p-4 space-y-1">
              <div className="text-xs font-semibold text-[#5A6D68]">
                {tr('অবশিষ্ট SIM বান্ডেল ও ছাড়/বোনাস', 'Remaining SIM Bundle & Discounts/Bonuses')}
              </div>
              <div className="text-lg font-bold text-[#122622]">
                {phoneBundle.hasSyncedData
                  ? `${fmtInt(phoneBundle.remainingSms ?? 0)} SMS`
                  : tr('sync হয়নি', 'Not synced')}
                {phoneBundle.hasSyncedData && summary.averageCostPerPartBdt !== null && (
                  <span className="text-xs font-normal text-[#5A6D68] ml-1.5">
                    ({tr('আনুমানিক', 'Est.')}{' '}
                    {fmtMoney((phoneBundle.remainingSms ?? 0) * summary.averageCostPerPartBdt)})
                  </span>
                )}
              </div>
              <div className="text-xs text-[#5A6D68]">
                {phoneBundle.hasSyncedData
                  ? phoneBundle.anyPhoneOnline
                    ? tr('ফোন থেকে sync করা', 'Synced from phone')
                    : tr(
                        `শেষ sync: ${formatRelativeLastSeenBn(phoneBundle.lastSyncedMs, nowMs)}, ফোন অফলাইন`,
                        `Last sync: ${formatRelativeLastSeenBn(phoneBundle.lastSyncedMs, nowMs)}, phone offline`
                      )
                  : tr('ফোন থেকে sync হয়নি', 'Not synced from phone yet')}
                {' · '}
                {tr(
                  `কুপন ছাড়: ${fmtMoney(summary.couponDiscountBdt)} • রেফারেল বোনাস: ${fmtInt(summary.referralBonusSmsCount)} SMS`,
                  `Coupon discounts: ${fmtMoney(summary.couponDiscountBdt)} • Referral bonus: ${fmtInt(summary.referralBonusSmsCount)} SMS`
                )}
              </div>
            </div>

            <div className="bg-white border border-[#E6DFD3] rounded-2xl p-4 space-y-1">
              <div className="text-xs font-semibold text-[#5A6D68]">
                {tr('গড় খরচের ভিত্তি', 'Average Cost Basis')}
              </div>
              <div className="text-sm font-semibold text-[#122622]">
                {summary.averageCostPerPartBdt !== null
                  ? tr(
                      `৳${summary.averageCostPerPartBdt.toFixed(3)} / SMS পার্ট`,
                      `৳${summary.averageCostPerPartBdt.toFixed(3)} / SMS part`
                    )
                  : tr('দাম দেওয়া হয়নি', 'Not priced')}
              </div>
              <div className="text-xs text-[#5A6D68]">{averageCostBasisText}</div>
            </div>
          </div>

          {/* Per-Plan Margin Table */}
          <div className="bg-white border border-[#E6DFD3] rounded-2xl overflow-hidden">
            <div className="px-5 py-4 border-b border-[#E6DFD3] flex flex-wrap items-center justify-between gap-2">
              <h2 className="font-serif-bn text-lg font-bold text-[#122622]">
                {tr('প্ল্যান অনুযায়ী আয় ও আনুমানিক মার্জিন', 'Revenue & Estimated Margin by Plan')}
              </h2>
              <span className="text-xs text-[#5A6D68]">
                {tr(
                  'আনুমানিক খরচ = গড় বান্ডেল রেট × প্ল্যান SMS',
                  'Estimated cost = Avg bundle rate × Plan SMS'
                )}
              </span>
            </div>
            {summary.planMargins.length === 0 ? (
              <div className="p-8 text-center text-sm text-[#5A6D68]">
                {tr(
                  'এই সময়কালে কোনো পেইড ক্রয় রেকর্ড নেই।',
                  'No paid purchase records in this period.'
                )}
              </div>
            ) : (
              <>
                <div className="hidden md:block overflow-x-auto">
                  <table className="w-full text-left border-collapse text-sm">
                    <thead>
                      <tr className="bg-[#FAF6F0] border-b border-[#E6DFD3] text-xs font-semibold text-[#5A6D68]">
                        <th className="py-3 px-4">{tr('প্ল্যান / ধরন', 'Plan / Type')}</th>
                        <th className="py-3 px-4 text-right">{tr('বিক্রয়', 'Sales')}</th>
                        <th className="py-3 px-4 text-right">{tr('মোট SMS', 'Total SMS')}</th>
                        <th className="py-3 px-4 text-right">
                          {tr('নিশ্চিত আয়', 'Confirmed Revenue')}
                        </th>
                        <th className="py-3 px-4 text-right">
                          {tr('ম্যানুয়াল (আলাদা)', 'Manual (Separate)')}
                        </th>
                        <th className="py-3 px-4 text-right">
                          {tr('খরচ (আনুমানিক)', 'Cost (Est.)')}
                        </th>
                        <th className="py-3 px-4 text-right">
                          {tr('লাভ (আনুমানিক)', 'Profit (Est.)')}
                        </th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#EFE9DF]">
                      {summary.planMargins.map((row) => (
                        <tr key={row.planId}>
                          <td className="py-3 px-4 font-semibold text-[#122622]" data-no-translate="true">
                            {row.planName}
                          </td>
                          <td className="py-3 px-4 text-right">{fmtInt(row.purchaseCount)}</td>
                          <td className="py-3 px-4 text-right">{fmtInt(row.soldSms)}</td>
                          <td className="py-3 px-4 text-right font-semibold text-[#0E6B5C]">
                            {fmtMoney(row.confirmedRevenueBdt)}
                          </td>
                          <td className="py-3 px-4 text-right text-[#7A5100]">
                            {row.manualRevenueBdt > 0 ? fmtMoney(row.manualRevenueBdt) : '—'}
                          </td>
                          <td className="py-3 px-4 text-right">
                            {row.estimatedCostBdt !== null ? fmtMoney(row.estimatedCostBdt) : '—'}
                          </td>
                          <td className="py-3 px-4 text-right font-semibold">
                            {row.estimatedProfitBdt !== null
                              ? `${fmtMoney(row.estimatedProfitBdt)}${
                                  row.marginPct !== null ? ` (${row.marginPct.toFixed(1)}%)` : ''
                                }`
                              : '—'}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <div className="md:hidden divide-y divide-[#EFE9DF]">
                  {summary.planMargins.map((row) => (
                    <div key={row.planId} className="p-4 space-y-1.5 text-sm">
                      <div className="flex items-center justify-between font-bold text-[#122622]">
                        <span data-no-translate="true">{row.planName}</span>
                        <span className="text-[#0E6B5C]">{fmtMoney(row.confirmedRevenueBdt)}</span>
                      </div>
                      <div className="text-xs text-[#5A6D68] flex flex-wrap justify-between gap-2">
                        <span>
                          {tr('বিক্রয়:', 'Sales:')} {fmtInt(row.purchaseCount)} • SMS:{' '}
                          {fmtInt(row.soldSms)}
                        </span>
                        <span>
                          {tr('আনুমানিক লাভ:', 'Est. Profit:')}{' '}
                          {row.estimatedProfitBdt !== null ? fmtMoney(row.estimatedProfitBdt) : '—'}
                        </span>
                      </div>
                      {row.manualRevenueBdt > 0 && (
                        <div className="text-xs text-[#7A5100]">
                          {tr('ম্যানুয়াল পেইড (আলাদা):', 'Manual Paid (Separate):')}{' '}
                          {fmtMoney(row.manualRevenueBdt)}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              </>
            )}
          </div>

          {/* Per-Customer Margin Table */}
          <div className="bg-white border border-[#E6DFD3] rounded-2xl overflow-hidden">
            <div className="px-5 py-4 border-b border-[#E6DFD3] flex flex-wrap items-center justify-between gap-2">
              <h2 className="font-serif-bn text-lg font-bold text-[#122622]">
                {tr(
                  'গ্রাহক অনুযায়ী আয়, ব্যবহার ও আনুমানিক লাভ',
                  'Revenue, Usage & Estimated Profit by Customer'
                )}
              </h2>
              <span className="text-xs text-[#5A6D68]">
                {tr(
                  'ম্যানুয়াল / ফ্রি ক্রেডিট আলাদাভাবে চিহ্নিত',
                  'Manual & free credits clearly marked'
                )}
              </span>
            </div>
            {summary.customerMargins.length === 0 ? (
              <div className="p-8 text-center text-sm text-[#5A6D68]">
                {tr(
                  'এই সময়কালে কোনো গ্রাহকের পেমেন্ট বা পাঠানো SMS রেকর্ড নেই।',
                  'No customer payment or sent SMS records in this period.'
                )}
              </div>
            ) : (
              <>
                <div className="hidden md:block overflow-x-auto">
                  <table className="w-full text-left border-collapse text-sm">
                    <thead>
                      <tr className="bg-[#FAF6F0] border-b border-[#E6DFD3] text-xs font-semibold text-[#5A6D68]">
                        <th className="py-3 px-4">{tr('গ্রাহক', 'Customer')}</th>
                        <th className="py-3 px-4 text-right">
                          {tr('নিশ্চিত আয়', 'Confirmed Revenue')}
                        </th>
                        <th className="py-3 px-4 text-right">
                          {tr('পাঠানো পার্ট', 'Sent Parts')}
                        </th>
                        <th className="py-3 px-4 text-right">
                          {tr('খরচ (আনুমানিক)', 'Cost (Est.)')}
                        </th>
                        <th className="py-3 px-4 text-right">
                          {tr('লাভ (আনুমানিক)', 'Profit (Est.)')}
                        </th>
                        <th className="py-3 px-4">{tr('মন্তব্য', 'Notes')}</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#EFE9DF]">
                      {summary.customerMargins.map((row) => (
                        <tr key={row.userId}>
                          <td className="py-3 px-4">
                            <div className="font-semibold text-[#122622]" data-no-translate="true">
                              {row.userName}
                            </div>
                            <div className="text-xs font-mono text-[#5A6D68]">
                              {row.userEmailMasked}
                            </div>
                          </td>
                          <td className="py-3 px-4 text-right font-semibold text-[#0E6B5C]">
                            {fmtMoney(row.confirmedRevenueBdt)}
                          </td>
                          <td className="py-3 px-4 text-right">{fmtInt(row.sentPartsInPeriod)}</td>
                          <td className="py-3 px-4 text-right">
                            {row.estimatedSentCostBdt !== null
                              ? fmtMoney(row.estimatedSentCostBdt)
                              : '—'}
                          </td>
                          <td
                            className={`py-3 px-4 text-right font-semibold ${
                              row.estimatedProfitBdt !== null && row.estimatedProfitBdt < 0
                                ? 'text-[#B42318]'
                                : 'text-[#122622]'
                            }`}
                          >
                            {row.estimatedProfitBdt !== null
                              ? fmtMoney(row.estimatedProfitBdt)
                              : '—'}
                          </td>
                          <td className="py-3 px-4 text-xs text-[#5A6D68]">
                            {translateCustomerMarginNote(row.freeOrBonusCreditsNote, prefs.language)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <div className="md:hidden divide-y divide-[#EFE9DF]">
                  {summary.customerMargins.map((row) => (
                    <div key={row.userId} className="p-4 space-y-1.5 text-sm">
                      <div className="flex items-center justify-between">
                        <div>
                          <div className="font-bold text-[#122622]" data-no-translate="true">
                            {row.userName}
                          </div>
                          <div className="text-xs font-mono text-[#5A6D68]">
                            {row.userEmailMasked}
                          </div>
                        </div>
                        <div className="font-bold text-[#0E6B5C]">
                          {fmtMoney(row.confirmedRevenueBdt)}
                        </div>
                      </div>
                      <div className="text-xs text-[#5A6D68] flex flex-wrap justify-between gap-2">
                        <span>
                          {tr('পাঠানো পার্ট:', 'Sent parts:')} {fmtInt(row.sentPartsInPeriod)}
                        </span>
                        <span>
                          {tr('আনুমানিক লাভ:', 'Est. Profit:')}{' '}
                          {row.estimatedProfitBdt !== null ? fmtMoney(row.estimatedProfitBdt) : '—'}
                        </span>
                      </div>
                      {row.freeOrBonusCreditsNote && (
                        <div className="text-xs text-[#9A6700] bg-[#FEF5E2] rounded-lg px-2.5 py-1">
                          {translateCustomerMarginNote(row.freeOrBonusCreditsNote, prefs.language)}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              </>
            )}
          </div>
        </>
      )}
    </div>
  );
};
