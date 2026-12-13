import React, { useMemo, useState } from 'react';
import {
  Activity,
  AlertOctagon,
  BarChart3,
  Clock,
  Download,
  Filter,
  RotateCcw,
  Search,
  Smartphone,
  TrendingUp,
  Users,
  X,
} from 'lucide-react';
import { logAdminExportAuditApi } from '../../services/firestoreService';
import type {
  AdminActorSession,
  GatewayDeviceRecord,
  PurchaseRecord,
  SmsMessageRecord,
  UserProfile,
} from '../../types/models';
import {
  getStatusLabelBn,
  getTodayDateKey,
  type ExtendedSmsStatus,
} from '../../utils/gatewayRules';
import {
  computeAnalyticsRangeData,
  exportMessagesToCsv,
  type AnalyticsRange,
} from '../../utils/prompt05Rules';
import {
  classifyFailureReason,
  computeDeliveryIntelligence,
  FAILURE_CATEGORY_LABELS_BN,
  type BreakdownBucket,
  type FailureCategory,
} from '../../utils/prompt08Rules';
import {
  canActorPerformPermission,
  createOwnerActorSession,
} from '../../utils/prompt09Rules';
import { formatDateTime, formatNumber } from '../../utils/smsUtils';
import { Modal } from '../Modal';

interface AdminReportsProps {
  actorSession?: AdminActorSession;
  messages: SmsMessageRecord[];
  customers: UserProfile[];
  purchases?: PurchaseRecord[];
  devices?: GatewayDeviceRecord[];
  singleUserMode?: boolean;
  onOpenCustomer?: (userId: string) => void;
}

function toMs(ts: { toMillis?: () => number } | null | undefined): number | null {
  if (!ts || typeof ts.toMillis !== 'function') return null;
  return ts.toMillis();
}

function getMessageDateKey(msg: SmsMessageRecord): string | null {
  if (!msg.createdAt || typeof msg.createdAt.toDate !== 'function') return null;
  return getTodayDateKey(msg.createdAt.toDate());
}

function downloadCsv(filename: string, content: string) {
  const blob = new Blob([content], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

export function AdminReports({
  actorSession = createOwnerActorSession(),
  messages,
  customers,
  purchases = [],
  devices = [],
  singleUserMode = false,
  onOpenCustomer,
}: AdminReportsProps) {
  const canExport = canActorPerformPermission(actorSession, 'exportData');
  const [selectedCustomerId, setSelectedCustomerId] = useState<string>('all');
  const [selectedStatus, setSelectedStatus] = useState<string>('all');
  const [selectedFailureCategory, setSelectedFailureCategory] = useState<FailureCategory | 'all'>('all');
  const [selectedCampaignId, setSelectedCampaignId] = useState<string | null>(null);
  const [intelBreakdownTab, setIntelBreakdownTab] = useState<'device' | 'sim' | 'prefix' | 'type'>('device');
  const [fromDate, setFromDate] = useState<string>('');
  const [toDate, setToDate] = useState<string>('');
  const [phoneSearch, setPhoneSearch] = useState<string>('');
  const [mobileFilterOpen, setMobileFilterOpen] = useState(false);
  const [analyticsRange, setAnalyticsRange] = useState<AnalyticsRange>('7d');

  const todayKey = getTodayDateKey();

  const summary = useMemo(() => {
    let todayTotal = 0;
    let delivered = 0;
    let failed = 0;
    let pending = 0;

    for (const msg of messages) {
      if (getMessageDateKey(msg) === todayKey) todayTotal += 1;
      if (msg.status === 'delivered') delivered += 1;
      else if (msg.status === 'failed') failed += 1;
      else if (msg.status === 'pending' || msg.status === 'claimed') pending += 1;
    }

    return { todayTotal, delivered, failed, pending };
  }, [messages, todayKey]);

  const analytics = useMemo(
    () =>
      computeAnalyticsRangeData({
        range: analyticsRange,
        messages: messages.map((m) => ({
          userId: m.userId,
          userName: m.userName,
          status: m.status,
          parts: m.parts,
          createdAtMs: toMs(m.createdAt),
        })),
        purchases: purchases.map((p) => ({
          status: p.status,
          amountBdt: p.amountBdt,
          paidAtMs: toMs(p.paidAt),
          createdAtMs: toMs(p.createdAt),
        })),
        customers: customers.map((c) => ({
          uid: c.uid,
          role: c.role,
          createdAtMs: toMs(c.createdAt),
        })),
      }),
    [analyticsRange, messages, purchases, customers]
  );

  const maxDailyVolume = useMemo(
    () =>
      Math.max(
        1,
        ...analytics.dailyBuckets.map((b) => b.sentOrDelivered + b.failed)
      ),
    [analytics.dailyBuckets]
  );

  const deliveryIntel = useMemo(
    () =>
      computeDeliveryIntelligence({
        messages: messages.map((m) => ({
          id: m.id,
          userId: m.userId,
          userName: m.userName,
          campaignId: m.campaignId ?? null,
          campaignName: m.campaignName ?? null,
          recipient: m.recipient,
          smsType: m.smsType ?? null,
          priority: m.priority ?? null,
          status: m.status,
          parts: m.parts,
          claimedByDeviceId: m.claimedByDeviceId ?? null,
          claimedByDeviceName: m.claimedByDeviceName ?? null,
          simSlot: m.simSlot ?? null,
          simNumber: m.simNumber ?? null,
          failureReason: m.failureReason ?? null,
          failureCategory: m.failureCategory ?? null,
          createdAtMs: toMs(m.createdAt),
          claimedAtMs: toMs(m.claimedAt),
          sentAtMs: toMs(m.sentAt),
          deliveredAtMs: toMs(m.deliveredAt),
        })),
        devices: devices.map((d) => ({
          id: d.id,
          deviceId: d.deviceId,
          deviceName: d.deviceName,
          sims: d.sims ?? [],
        })),
        range: analyticsRange,
        singleUserMode,
      }),
    [messages, devices, analyticsRange, singleUserMode]
  );

  const maxHourlyTotal = useMemo(
    () => Math.max(1, ...deliveryIntel.hourlyDhaka.map((h) => h.total)),
    [deliveryIntel.hourlyDhaka]
  );

  const activeBreakdownRows: BreakdownBucket[] = useMemo(() => {
    if (intelBreakdownTab === 'device') return deliveryIntel.byDevice;
    if (intelBreakdownTab === 'sim') return deliveryIntel.bySim;
    if (intelBreakdownTab === 'prefix') return deliveryIntel.byOperatorPrefix;
    return deliveryIntel.byMessageType;
  }, [intelBreakdownTab, deliveryIntel]);

  const filteredMessages = useMemo(() => {
    const cleanSearch = phoneSearch.trim().toLowerCase();
    return messages.filter((msg) => {
      if (selectedCustomerId !== 'all' && msg.userId !== selectedCustomerId) return false;
      if (selectedStatus !== 'all' && msg.status !== selectedStatus) return false;
      if (selectedFailureCategory !== 'all') {
        if (msg.status !== 'failed') return false;
        const cat = classifyFailureReason(msg.failureReason, msg.failureCategory);
        if (cat !== selectedFailureCategory) return false;
      }
      if (selectedCampaignId && msg.campaignId !== selectedCampaignId) return false;

      if (fromDate || toDate) {
        const msgDateKey = getMessageDateKey(msg);
        if (!msgDateKey) return false;
        if (fromDate && msgDateKey < fromDate) return false;
        if (toDate && msgDateKey > toDate) return false;
      }

      if (cleanSearch) {
        const recipientMatch = msg.recipient.toLowerCase().includes(cleanSearch);
        const simMatch = (msg.simNumber || '').toLowerCase().includes(cleanSearch);
        if (!recipientMatch && !simMatch) return false;
      }

      return true;
    });
  }, [
    messages,
    selectedCustomerId,
    selectedStatus,
    selectedFailureCategory,
    selectedCampaignId,
    fromDate,
    toDate,
    phoneSearch,
  ]);

  const activeFilterCount =
    (selectedCustomerId !== 'all' ? 1 : 0) +
    (selectedStatus !== 'all' ? 1 : 0) +
    (selectedFailureCategory !== 'all' ? 1 : 0) +
    (selectedCampaignId ? 1 : 0) +
    (fromDate ? 1 : 0) +
    (toDate ? 1 : 0);

  const resetFilters = () => {
    setSelectedCustomerId('all');
    setSelectedStatus('all');
    setSelectedFailureCategory('all');
    setSelectedCampaignId(null);
    setFromDate('');
    setToDate('');
    setPhoneSearch('');
  };

  const handleExportCsv = async () => {
    if (!canExport) return;
    try {
      await logAdminExportAuditApi({
        exportType: 'sms_reports_csv',
        recordCount: filteredMessages.length,
        filterSummary: `${selectedStatus}${fromDate ? ` · ${fromDate}` : ''}${toDate ? `-${toDate}` : ''}`,
      });
    } catch {
      return;
    }
    const csv = exportMessagesToCsv(
      filteredMessages.map((m) => ({
        createdAtIso: m.createdAt && typeof m.createdAt.toDate === 'function'
          ? m.createdAt.toDate().toISOString()
          : '',
        recipient: m.recipient,
        text: m.text,
        parts: m.parts,
        status: m.status,
        websiteName: m.websiteName || null,
        failureReason: m.failureReason || null,
      }))
    );
    downloadCsv(`sendx-reports-${getTodayDateKey()}.csv`, csv);
  };

  const statusColorClass = (status: ExtendedSmsStatus) => {
    if (status === 'delivered' || status === 'sent') return 'text-[#0E6B5C]';
    if (status === 'failed') return 'text-[#9B1C1C]';
    return 'text-[#A66E0A]';
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-2xl sm:text-3xl font-bold text-[#122622]">রিপোর্ট ও বিশ্লেষণ</h1>
        <div className="flex items-center gap-2.5">
          <span className="text-xs font-medium text-[#5A6A65] tabular-nums">
            ফলাফল: {formatNumber(filteredMessages.length)} / {formatNumber(messages.length)}টি
          </span>
          {canExport && filteredMessages.length > 0 && (
            <button
              type="button"
              onClick={() => void handleExportCsv()}
              data-testid="admin-reports-csv-export"
              className="min-h-[38px] px-3 py-1.5 rounded-xl bg-white border border-[#D8D1C5] text-xs font-semibold text-[#122622] hover:bg-[#FAF6F0] inline-flex items-center gap-1.5 cursor-pointer"
            >
              <Download className="w-3.5 h-3.5 brand-text" />
              CSV ডাউনলোড
            </button>
          )}
        </div>
      </div>

      {/* Top 4 Real Summary Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="card-surface p-5 border border-[#ECE5DA] space-y-1">
          <div className="text-xs font-medium text-[#5A6A65]">আজ মোট</div>
          <div
            data-testid="report-today-total"
            className="text-3xl font-bold text-[#122622] tabular-nums"
          >
            {formatNumber(summary.todayTotal)}
          </div>
        </div>
        <div className="card-surface p-5 border border-[#ECE5DA] space-y-1">
          <div className="text-xs font-medium text-[#5A6A65]">ডেলিভারি হয়েছে</div>
          <div
            data-testid="report-delivered-total"
            className="text-3xl font-bold text-[#0E6B5C] tabular-nums"
          >
            {formatNumber(summary.delivered)}
          </div>
        </div>
        <div className="card-surface p-5 border border-[#ECE5DA] space-y-1">
          <div className="text-xs font-medium text-[#5A6A65]">ব্যর্থ</div>
          <div
            data-testid="report-failed-total"
            className="text-3xl font-bold text-[#9B1C1C] tabular-nums"
          >
            {formatNumber(summary.failed)}
          </div>
        </div>
        <div className="card-surface p-5 border border-[#ECE5DA] space-y-1">
          <div className="text-xs font-medium text-[#5A6A65]">অপেক্ষমাণ</div>
          <div
            data-testid="report-pending-total"
            className="text-3xl font-bold text-[#A66E0A] tabular-nums"
          >
            {formatNumber(summary.pending)}
          </div>
        </div>
      </div>

      {/* True Analytics Section (Range Selector + Daily Activity + Top Customers) */}
      <section className="card-surface p-5 border border-[#ECE5DA] space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <BarChart3 className="w-5 h-5 brand-text" />
            <h2 className="text-lg font-bold text-[#122622]">প্রকৃত পরিসংখ্যান</h2>
          </div>

          <div
            role="group"
            aria-label="পরিসংখ্যানের সময়সীমা"
            className="inline-flex rounded-xl bg-[#FAF6F0] p-1 border border-[#E8E2D9]"
          >
            {(
              [
                { id: 'today', label: 'আজ' },
                { id: '7d', label: '৭ দিন' },
                { id: '30d', label: '৩০ দিন' },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setAnalyticsRange(opt.id)}
                data-testid={`analytics-range-${opt.id}`}
                className={`min-h-[34px] px-3 py-1 rounded-lg text-xs font-semibold cursor-pointer ${
                  analyticsRange === opt.id
                    ? 'bg-white brand-text shadow-xs'
                    : 'text-[#5A6A65] hover:text-[#122622]'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        <div className={`grid grid-cols-2 ${singleUserMode ? 'lg:grid-cols-2' : 'lg:grid-cols-4'} gap-3`}>
          <div className="rounded-2xl bg-[#FAF6F0] p-4 border border-[#ECE5DA] space-y-1">
            <div className="text-xs text-[#5A6A65]">ডেলিভারি সাফল্যের হার</div>
            <div data-testid="analytics-delivery-rate" className="text-2xl font-bold brand-text tabular-nums">
              {formatNumber(analytics.deliveryRatePct)}%
            </div>
            <div className="text-xs text-[#5A6A65] tabular-nums">
              সফল: {formatNumber(analytics.sentCount)} · ব্যর্থ: {formatNumber(analytics.failedCount)}
            </div>
          </div>

          <div className="rounded-2xl bg-[#FAF6F0] p-4 border border-[#ECE5DA] space-y-1">
            <div className="text-xs text-[#5A6A65]">মোট বার্তা (সময়কালে)</div>
            <div className="text-2xl font-bold text-[#122622] tabular-nums">
              {formatNumber(analytics.totalMessages)}
            </div>
            <div className="text-xs text-[#5A6A65] tabular-nums">
              অপেক্ষমাণ: {formatNumber(analytics.pendingCount)}
            </div>
          </div>

          {!singleUserMode && (
            <>
              <div className="rounded-2xl bg-[#FAF6F0] p-4 border border-[#ECE5DA] space-y-1">
                <div className="text-xs text-[#5A6A65]">নিশ্চিত আয়</div>
                <div data-testid="analytics-revenue" className="text-2xl font-bold text-[#122622] tabular-nums">
                  ৳{formatNumber(analytics.confirmedRevenueBdt)}
                </div>
                <div className="text-xs text-[#5A6A65] tabular-nums">
                  পরিশোধিত অর্ডার: {formatNumber(analytics.paidOrdersCount)}টি
                </div>
              </div>

              <div className="rounded-2xl bg-[#FAF6F0] p-4 border border-[#ECE5DA] space-y-1">
                <div className="text-xs text-[#5A6A65]">নতুন গ্রাহক</div>
                <div className="text-2xl font-bold text-[#122622] tabular-nums">
                  {formatNumber(analytics.newCustomersCount)}
                </div>
                <div className="text-xs text-[#5A6A65]">নির্বাচিত সময়ে নিবন্ধিত</div>
              </div>
            </>
          )}
        </div>

        <div className={`grid grid-cols-1 ${!singleUserMode ? 'lg:grid-cols-12' : ''} gap-5`}>
          <div className={`${!singleUserMode ? 'lg:col-span-7' : ''} rounded-2xl bg-[#FAF6F0]/70 p-4 border border-[#ECE5DA] space-y-3`}>
            <div className="flex items-center justify-between text-xs font-semibold text-[#4E5E59]">
              <span className="inline-flex items-center gap-1.5">
                <TrendingUp className="w-4 h-4 brand-text" />
                দৈনিক SMS প্রবণতা
              </span>
              <span className="tabular-nums">সফল / ব্যর্থ</span>
            </div>

            {analytics.totalMessages === 0 ? (
              <p className="text-sm text-[#5A6A65] py-6 text-center">
                নির্বাচিত সময়কালে কোনো SMS পাঠানো হয়নি।
              </p>
            ) : (
              <>
                <p
                  data-testid="daily-trend-text-summary"
                  className="text-xs text-[#4E5E59] bg-white/80 dark:bg-[#132421] rounded-xl px-3 py-2 border border-[#ECE5DA] tabular-nums"
                >
                  সারাংশ: মোট {formatNumber(analytics.totalMessages)} বার্তা · সফল{' '}
                  {formatNumber(analytics.sentCount)} · ব্যর্থ {formatNumber(analytics.failedCount)} ·
                  ডেলিভারি হার {formatNumber(analytics.deliveryRatePct)}%
                </p>
                <div
                  role="img"
                  aria-label={`দৈনিক SMS প্রবণতা চার্ট: মোট ${analytics.totalMessages}, সফল ${analytics.sentCount}, ব্যর্থ ${analytics.failedCount}`}
                  className="space-y-2 max-h-60 overflow-y-auto pr-1"
                >
                  {analytics.dailyBuckets
                    .slice()
                    .reverse()
                    .map((b) => {
                      const total = b.sentOrDelivered + b.failed;
                      const successPct = Math.round((b.sentOrDelivered / maxDailyVolume) * 100);
                      const failPct = Math.round((b.failed / maxDailyVolume) * 100);
                      return (
                        <div key={b.dateKey} className="grid grid-cols-12 items-center gap-2 text-xs">
                          <span className="col-span-3 text-[#4E5E59] truncate">{b.labelBn}</span>
                          <div className="col-span-7 h-3 bg-white dark:bg-[#132421] rounded-full overflow-hidden border border-[#E5DED3] flex">
                            {b.sentOrDelivered > 0 && (
                              <div
                                className="h-full brand-bg"
                                style={{ width: `${Math.max(4, successPct)}%` }}
                              />
                            )}
                            {b.failed > 0 && (
                              <div
                                className="h-full bg-[#C0392B] dark:bg-[#E5735C]"
                                style={{ width: `${Math.max(4, failPct)}%` }}
                              />
                            )}
                          </div>
                          <span className="col-span-2 text-right font-semibold text-[#122622] tabular-nums">
                            {formatNumber(total)}
                          </span>
                        </div>
                      );
                    })}
                </div>
              </>
            )}
          </div>

          {!singleUserMode && (
            <div className="lg:col-span-5 rounded-2xl bg-[#FAF6F0]/70 p-4 border border-[#ECE5DA] space-y-3">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-[#4E5E59]">
                <Users className="w-4 h-4 brand-text" />
                শীর্ষ ৫ গ্রাহক
              </div>
              {analytics.topCustomers.length === 0 ? (
                <p className="text-sm text-[#5A6A65] py-6 text-center">
                  এই সময়ে কোনো গ্রাহকের SMS নেই।
                </p>
              ) : (
                <div className="space-y-2">
                  {analytics.topCustomers.map((c, idx) => (
                    <div
                      key={c.userId}
                      className="flex items-center justify-between gap-2 bg-white rounded-xl px-3 py-2 border border-[#ECE5DA] text-xs"
                    >
                      <span className="font-semibold text-[#122622] truncate">
                        {formatNumber(idx + 1)}. <span data-no-translate="true">{c.userName}</span>
                      </span>
                      <span className="text-[#4E5E59] tabular-nums shrink-0">
                        {formatNumber(c.totalMessages)} বার্তা ·{' '}
                        <strong className="brand-text">{formatNumber(c.totalParts)} পার্ট</strong>
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      </section>

      {/* Prompt 08: Delivery Intelligence Section */}
      <section
        data-testid="delivery-intelligence-section"
        className="card-surface p-5 border border-[#ECE5DA] space-y-5"
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Activity className="w-5 h-5 brand-text" />
            <h2 className="text-lg font-bold text-[#122622]">ডেলিভারি বিশ্লেষণ</h2>
          </div>
          <div className="flex flex-wrap items-center gap-2 text-xs text-[#5A6A65] tabular-nums">
            <span className="inline-flex items-center gap-1 rounded-lg bg-[#FAF6F0] px-2.5 py-1 border border-[#E8E2D9]">
              <Clock className="w-3.5 h-3.5 brand-text" />
              গড় প্রেরণ গতি:{' '}
              <strong className="text-[#122622]">
                {deliveryIntel.avgClaimToSentSec !== null
                  ? `${formatNumber(deliveryIntel.avgClaimToSentSec)} সে.`
                  : 'তথ্য নেই'}
              </strong>
            </span>
            <span className="inline-flex items-center gap-1 rounded-lg bg-[#FAF6F0] px-2.5 py-1 border border-[#E8E2D9]">
              সাফল্যের হার:{' '}
              <strong className="brand-text">
                {deliveryIntel.lowData || deliveryIntel.deliveryRatePct === null
                  ? 'তথ্য কম (< ২০)'
                  : `${formatNumber(deliveryIntel.deliveryRatePct)}%`}
              </strong>
            </span>
          </div>
        </div>

        {/* Breakdown Tabs (Device / SIM / Recipient Prefix / Message Type) */}
        <div className="space-y-3">
          <div className="flex flex-wrap gap-2">
            {(
              [
                { id: 'device', label: 'ফোন অনুযায়ী' },
                { id: 'sim', label: 'SIM অনুযায়ী' },
                { id: 'prefix', label: 'অপারেটর প্রিফিক্স' },
                { id: 'type', label: 'বার্তার ধরন' },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setIntelBreakdownTab(tab.id)}
                className={`min-h-[36px] px-3.5 py-1.5 rounded-xl text-xs font-semibold cursor-pointer ${
                  intelBreakdownTab === tab.id
                    ? 'bg-[#0E6B5C] text-white'
                    : 'bg-[#FAF6F0] border border-[#E5DED3] text-[#44544F]'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          {intelBreakdownTab === 'prefix' && (
            <p className="text-[11px] text-[#5A6A65] bg-[#FAF6F0] px-3 py-2 rounded-xl border border-[#ECE5DA]">
              নোট: প্রিফিক্স (017/013, 018, 016, 019/014, 015) অনুযায়ী আনুমানিক অপারেটর দেখানো হয়েছে। MNP-র মাধ্যমে পোর্ট করা নম্বর প্রকৃতপক্ষে ভিন্ন অপারেটরে থাকতে পারে।
            </p>
          )}

          {activeBreakdownRows.length === 0 ? (
            <p className="text-sm text-[#5A6A65] py-4 text-center">
              নির্বাচিত সময়কালে কোনো বিশ্লেষণযোগ্য বার্তা নেই।
            </p>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
              {activeBreakdownRows.map((row) => (
                <div
                  key={row.key}
                  className="rounded-xl bg-[#FAF6F0]/70 border border-[#ECE5DA] p-3.5 space-y-1.5"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="text-sm font-bold text-[#122622] truncate">{row.label}</div>
                      {row.subLabel && (
                        <div className="text-[11px] text-[#5A6A65] truncate">{row.subLabel}</div>
                      )}
                    </div>
                    <span
                      className={`px-2 py-0.5 rounded-full text-[11px] font-bold shrink-0 tabular-nums ${
                        row.lowData || row.deliveryRatePct === null
                          ? 'bg-[#FFF3DC] text-[#8A5A00]'
                          : row.deliveryRatePct >= 85
                            ? 'bg-[#EEF6F4] text-[#0E6B5C]'
                            : 'bg-[#FDF2F2] text-[#9B1C1C]'
                      }`}
                    >
                      {row.lowData || row.deliveryRatePct === null
                        ? 'তথ্য কম'
                        : `${formatNumber(row.deliveryRatePct)}%`}
                    </span>
                  </div>
                  <div className="text-xs text-[#4E5E59] flex items-center justify-between tabular-nums">
                    <span>মোট: {formatNumber(row.total)}</span>
                    <span>
                      সফল: {formatNumber(row.sentAndDelivered)} · ব্যর্থ: {formatNumber(row.failed)}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* 24h Asia/Dhaka Hourly Activity Chart */}
        <div className="rounded-2xl bg-[#FAF6F0]/70 p-4 border border-[#ECE5DA] space-y-3">
          <div className="flex items-center justify-between text-xs font-semibold text-[#4E5E59]">
            <span>ঘণ্টাভিত্তিক প্রেরণ (বাংলাদেশ সময় · ২৪ ঘণ্টা)</span>
            <span>সবুজ: সফল · লাল: ব্যর্থ</span>
          </div>
          {deliveryIntel.totalMessages === 0 ? (
            <p className="text-xs text-[#5A6A65] py-4 text-center">কোনো ডেটা নেই।</p>
          ) : (
            <>
              {(() => {
                const peak = deliveryIntel.hourlyDhaka.reduce(
                  (best, cur) => (cur.total > best.total ? cur : best),
                  deliveryIntel.hourlyDhaka[0]
                );
                const totalOk = deliveryIntel.hourlyDhaka.reduce((acc, h) => acc + h.sentAndDelivered, 0);
                const totalFail = deliveryIntel.hourlyDhaka.reduce((acc, h) => acc + h.failed, 0);
                return (
                  <p
                    data-testid="hourly-activity-text-summary"
                    className="text-xs text-[#4E5E59] bg-white/80 dark:bg-[#132421] rounded-xl px-3 py-2 border border-[#ECE5DA] tabular-nums"
                  >
                    সারাংশ: মোট {formatNumber(deliveryIntel.totalMessages)} বার্তা · সফল{' '}
                    {formatNumber(totalOk)} · ব্যর্থ {formatNumber(totalFail)}
                    {peak && peak.total > 0
                      ? ` · ব্যস্ততম ঘণ্টা: ${peak.label} (${formatNumber(peak.total)}টি)`
                      : ''}
                  </p>
                );
              })()}
              <div
                role="img"
                aria-label={`২৪ ঘণ্টার SMS প্রেরণ চার্ট: মোট ${deliveryIntel.totalMessages} বার্তা`}
                className="grid grid-cols-12 sm:grid-cols-24 gap-1 items-end h-24 pt-2"
              >
                {deliveryIntel.hourlyDhaka.map((h) => {
                  const okH = Math.round((h.sentAndDelivered / maxHourlyTotal) * 68);
                  const failH = Math.round((h.failed / maxHourlyTotal) * 68);
                  return (
                    <div
                      key={h.key}
                      title={`${h.label} — মোট: ${h.total}, সফল: ${h.sentAndDelivered}, ব্যর্থ: ${h.failed}`}
                      className="flex flex-col items-center justify-end h-full gap-0.5"
                    >
                      <div className="w-full max-w-[14px] flex flex-col justify-end flex-1 bg-white/70 dark:bg-[#132421] rounded-t">
                        {h.failed > 0 && (
                          <div
                            className="w-full bg-[#C0392B] dark:bg-[#E5735C] rounded-t-xs"
                            style={{ height: `${Math.max(3, failH)}px` }}
                          />
                        )}
                        {h.sentAndDelivered > 0 && (
                          <div
                            className="w-full brand-bg"
                            style={{ height: `${Math.max(3, okH)}px` }}
                          />
                        )}
                      </div>
                      <span className="text-[9px] text-[#5A6A65] tabular-nums">
                        {Number(h.key) % 3 === 0 ? h.key : ''}
                      </span>
                    </div>
                  );
                })}
              </div>
            </>
          )}
        </div>

        {/* Failure Reason Breakdown + Top Problem Lists */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          {/* Failure Breakdown (Clickable) */}
          <div className="lg:col-span-5 rounded-2xl bg-[#FAF6F0]/70 p-4 border border-[#ECE5DA] space-y-3">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-bold text-[#122622] inline-flex items-center gap-1.5">
                <AlertOctagon className="w-4 h-4 text-[#9B1C1C]" />
                ব্যর্থতার কারণ বিশ্লেষণ (ক্লিক করে ফিল্টার করুন)
              </span>
              {selectedFailureCategory !== 'all' && (
                <button
                  type="button"
                  onClick={() => setSelectedFailureCategory('all')}
                  className="text-[11px] font-semibold text-[#9B1C1C] underline cursor-pointer"
                >
                  ফিল্টার সরান
                </button>
              )}
            </div>

            {deliveryIntel.failureBreakdown.length === 0 ? (
              <p className="text-xs text-[#5A6A65] py-4 text-center">
                নির্বাচিত সময়কালে কোনো ব্যর্থ SMS নেই।
              </p>
            ) : (
              <div className="space-y-2">
                {deliveryIntel.failureBreakdown.map((f) => {
                  const active = selectedFailureCategory === f.category;
                  return (
                    <button
                      key={f.category}
                      type="button"
                      onClick={() => {
                        if (active) {
                          setSelectedFailureCategory('all');
                        } else {
                          setSelectedFailureCategory(f.category);
                          setSelectedStatus('failed');
                        }
                      }}
                      className={`w-full text-left rounded-xl px-3 py-2 border text-xs transition-colors cursor-pointer space-y-1 ${
                        active
                          ? 'bg-[#FDF2F2] border-[#9B1C1C] ring-1 ring-[#9B1C1C]/20'
                          : 'bg-white border-[#ECE5DA] hover:border-[#D8B4B4]'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold text-[#122622]">{f.labelBn}</span>
                        <span className="font-bold text-[#9B1C1C] tabular-nums">
                          {formatNumber(f.count)} ({formatNumber(f.sharePct)}%)
                        </span>
                      </div>
                      <div className="h-1.5 rounded-full bg-[#F5E6E6] overflow-hidden">
                        <div
                          className="h-full bg-[#C0392B]"
                          style={{ width: `${Math.max(4, f.sharePct)}%` }}
                        />
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {/* Clickable Top Problem Lists */}
          <div className="lg:col-span-7 grid grid-cols-1 sm:grid-cols-2 gap-4">
            {!singleUserMode && (
              <div className="rounded-2xl bg-[#FAF6F0]/70 p-4 border border-[#ECE5DA] space-y-2.5">
                <div className="text-xs font-bold text-[#122622]">
                  অতিরিক্ত ব্যর্থ গ্রাহক (≥ ৫০ প্রেরণ)
                </div>
                {deliveryIntel.topFailingCustomers.length === 0 ? (
                  <p className="text-xs text-[#5A6A65] py-3">
                    সর্বনিম্ন ৫০টি প্রেরণের কোনো উচ্চ-ব্যর্থ গ্রাহক নেই।
                  </p>
                ) : (
                  <div className="space-y-1.5">
                    {deliveryIntel.topFailingCustomers.map((c) => (
                      <button
                        key={c.userId}
                        type="button"
                        onClick={() => {
                          if (onOpenCustomer) {
                            onOpenCustomer(c.userId);
                          } else {
                            setSelectedCustomerId(c.userId);
                          }
                        }}
                        className="w-full text-left bg-white rounded-xl px-3 py-2 border border-[#ECE5DA] hover:border-[#0E6B5C] text-xs flex items-center justify-between gap-2 cursor-pointer"
                      >
                        <span className="font-semibold text-[#122622] truncate" data-no-translate="true">
                          {c.userName}
                        </span>
                        <span className="text-[#9B1C1C] font-bold tabular-nums shrink-0">
                          {formatNumber(c.failureRatePct)}% ({formatNumber(c.failed)}/{formatNumber(c.resolved)})
                        </span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}

            <div className="rounded-2xl bg-[#FAF6F0]/70 p-4 border border-[#ECE5DA] space-y-2.5">
              <div className="text-xs font-bold text-[#122622]">পুনরাবৃত্ত ভুল নম্বর (≥ ২ বার)</div>
              {deliveryIntel.repeatedInvalidNumbers.length === 0 ? (
                <p className="text-xs text-[#5A6A65] py-3">একাধিকবার ভুল নম্বর পাওয়া যায়নি।</p>
              ) : (
                <div className="space-y-1.5">
                  {deliveryIntel.repeatedInvalidNumbers.map((row) => (
                    <button
                      key={`${row.maskedPhone}_${row.count}`}
                      type="button"
                      onClick={() => {
                        setSelectedFailureCategory('invalid_number');
                        setSelectedStatus('failed');
                        if (row.last4) setPhoneSearch(row.last4);
                      }}
                      className="w-full text-left bg-white rounded-xl px-3 py-2 border border-[#ECE5DA] hover:border-[#0E6B5C] text-xs flex items-center justify-between gap-2 cursor-pointer"
                    >
                      <span className="font-mono font-semibold text-[#122622]">
                        {row.maskedPhone} · {row.prefixOperator}
                      </span>
                      <span className="font-bold text-[#9B1C1C] tabular-nums">
                        {formatNumber(row.count)} বার
                      </span>
                    </button>
                  ))}
                </div>
              )}
            </div>

            <div className={`${singleUserMode ? 'sm:col-span-1' : 'sm:col-span-2'} rounded-2xl bg-[#FAF6F0]/70 p-4 border border-[#ECE5DA] space-y-2.5`}>
              <div className="text-xs font-bold text-[#122622]">নিম্ন ডেলিভারি ক্যাম্পেইন</div>
              {deliveryIntel.lowestDeliveryCampaigns.length === 0 ? (
                <p className="text-xs text-[#5A6A65] py-2">কোনো সমস্যাজনক ক্যাম্পেইন পাওয়া যায়নি।</p>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  {deliveryIntel.lowestDeliveryCampaigns.map((camp) => (
                    <button
                      key={camp.campaignId}
                      type="button"
                      onClick={() => setSelectedCampaignId(camp.campaignId)}
                      className={`text-left bg-white rounded-xl px-3 py-2 border text-xs flex items-center justify-between gap-2 cursor-pointer ${
                        selectedCampaignId === camp.campaignId
                          ? 'border-[#0E6B5C] ring-1 ring-[#0E6B5C]/25'
                          : 'border-[#ECE5DA] hover:border-[#0E6B5C]'
                      }`}
                    >
                      <span className="font-semibold text-[#122622] truncate" data-no-translate="true">
                        {camp.campaignName}
                      </span>
                      <span className="font-bold text-[#9B1C1C] tabular-nums shrink-0">
                        {camp.lowData || camp.deliveryRatePct === null
                          ? 'তথ্য কম'
                          : `${formatNumber(camp.deliveryRatePct)}%`}{' '}
                        ({formatNumber(camp.failed)} ব্যর্থ)
                      </span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>

        {(selectedFailureCategory !== 'all' || selectedCampaignId) && (
          <div className="flex flex-wrap items-center gap-2 pt-1">
            {selectedFailureCategory !== 'all' && (
              <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-[#FDF2F2] border border-[#F5C6C6] text-xs font-semibold text-[#9B1C1C]">
                ব্যর্থতা: {FAILURE_CATEGORY_LABELS_BN[selectedFailureCategory]}
                <button
                  type="button"
                  onClick={() => setSelectedFailureCategory('all')}
                  aria-label="ব্যর্থতা ফিল্টার সরান"
                  className="cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </span>
            )}
            {selectedCampaignId && (
              <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-[#EEF6F4] border border-[#C8DFDA] text-xs font-semibold text-[#0E6B5C]">
                ক্যাম্পেইন ফিল্টার সক্রিয়
                <button
                  type="button"
                  onClick={() => setSelectedCampaignId(null)}
                  aria-label="ক্যাম্পেইন ফিল্টার সরান"
                  className="cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </span>
            )}
          </div>
        )}
      </section>

      {/* Mobile Compact Search + Filter Modal Button */}
      <div className="md:hidden flex items-center gap-2">
        <div className="relative flex-1 min-w-0">
          <Search className="w-4 h-4 text-[#6B7A75] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="search"
            value={phoneSearch}
            onChange={(e) => setPhoneSearch(e.target.value)}
            placeholder="নম্বর খুঁজুন..."
            aria-label="প্রাপকের নম্বর খুঁজুন"
            className="w-full min-h-[44px] pl-10 pr-3 py-2 rounded-xl bg-white border border-[#D8D1C5] text-sm font-mono tabular-nums focus:outline-none focus:border-[#0E6B5C]"
          />
        </div>
        <button
          type="button"
          data-testid="mobile-report-filter-btn"
          onClick={() => setMobileFilterOpen(true)}
          className="min-h-[44px] px-4 py-2 rounded-xl bg-white border border-[#D8D1C5] text-sm font-semibold text-[#122622] inline-flex items-center gap-1.5 shrink-0 cursor-pointer"
        >
          <Filter className="w-4 h-4 text-[#0E6B5C]" />
          ফিল্টার{activeFilterCount > 0 ? ` (${activeFilterCount})` : ''}
        </button>
      </div>

      {/* Desktop Inline Filter Bar */}
      <div className="hidden md:block card-surface p-4 border border-[#ECE5DA]">
        <div className="grid grid-cols-12 gap-3 items-end">
          <div className="col-span-3 space-y-1">
            <label htmlFor="report-filter-customer" className="block text-xs font-semibold text-[#4E5E59]">
              গ্রাহক
            </label>
            <select
              id="report-filter-customer"
              value={selectedCustomerId}
              onChange={(e) => setSelectedCustomerId(e.target.value)}
              className="w-full min-h-[42px] px-3 py-2 rounded-xl bg-[#FAF6F0]/60 border border-[#D8D1C5] text-sm text-[#122622] focus:outline-none focus:bg-white focus:border-[#0E6B5C]"
            >
              <option value="all">সব গ্রাহক</option>
              {customers.map((c) => (
                <option key={c.uid} value={c.uid}>
                  {c.name}
                </option>
              ))}
            </select>
          </div>

          <div className="col-span-2 space-y-1">
            <label htmlFor="report-filter-status" className="block text-xs font-semibold text-[#4E5E59]">
              অবস্থা
            </label>
            <select
              id="report-filter-status"
              value={selectedStatus}
              onChange={(e) => setSelectedStatus(e.target.value)}
              className="w-full min-h-[42px] px-3 py-2 rounded-xl bg-[#FAF6F0]/60 border border-[#D8D1C5] text-sm text-[#122622] focus:outline-none focus:bg-white focus:border-[#0E6B5C]"
            >
              <option value="all">সব অবস্থা</option>
              <option value="pending">অপেক্ষমাণ</option>
              <option value="claimed">পাঠানো হচ্ছে</option>
              <option value="sent">পাঠানো হয়েছে</option>
              <option value="delivered">ডেলিভারি হয়েছে</option>
              <option value="failed">ব্যর্থ</option>
            </select>
          </div>

          <div className="col-span-2 space-y-1">
            <label htmlFor="report-filter-from" className="block text-xs font-semibold text-[#4E5E59]">
              তারিখ থেকে
            </label>
            <input
              id="report-filter-from"
              type="date"
              value={fromDate}
              onChange={(e) => setFromDate(e.target.value)}
              className="w-full min-h-[42px] px-3 py-2 rounded-xl bg-[#FAF6F0]/60 border border-[#D8D1C5] text-sm tabular-nums focus:outline-none focus:bg-white focus:border-[#0E6B5C]"
            />
          </div>

          <div className="col-span-2 space-y-1">
            <label htmlFor="report-filter-to" className="block text-xs font-semibold text-[#4E5E59]">
              তারিখ পর্যন্ত
            </label>
            <input
              id="report-filter-to"
              type="date"
              value={toDate}
              onChange={(e) => setToDate(e.target.value)}
              className="w-full min-h-[42px] px-3 py-2 rounded-xl bg-[#FAF6F0]/60 border border-[#D8D1C5] text-sm tabular-nums focus:outline-none focus:bg-white focus:border-[#0E6B5C]"
            />
          </div>

          <div className="col-span-3 space-y-1">
            <label htmlFor="report-filter-phone" className="block text-xs font-semibold text-[#4E5E59]">
              নম্বর খুঁজুন
            </label>
            <div className="flex items-center gap-2">
              <div className="relative flex-1 min-w-0">
                <Search className="w-4 h-4 text-[#6B7A75] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  id="report-filter-phone"
                  type="search"
                  value={phoneSearch}
                  onChange={(e) => setPhoneSearch(e.target.value)}
                  placeholder="017XXXXXXXX"
                  className="w-full min-h-[42px] pl-9 pr-3 py-2 rounded-xl bg-[#FAF6F0]/60 border border-[#D8D1C5] text-sm font-mono tabular-nums focus:outline-none focus:bg-white focus:border-[#0E6B5C]"
                />
              </div>
              {(activeFilterCount > 0 || phoneSearch) && (
                <button
                  type="button"
                  onClick={resetFilters}
                  aria-label="ফিল্টার রিসেট করুন"
                  className="min-h-[42px] min-w-[42px] rounded-xl border border-[#D8D1C5] text-[#4E5E59] hover:bg-[#FAF6F0] flex items-center justify-center shrink-0 cursor-pointer"
                >
                  <RotateCcw className="w-4 h-4" />
                </button>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Empty State vs Data */}
      {filteredMessages.length === 0 ? (
        <div className="card-surface p-8 border border-[#ECE5DA] text-center space-y-2">
          <p className="text-base font-bold text-[#122622]">কোনো SMS রিপোর্ট পাওয়া যায়নি</p>
          <p className="text-sm text-[#5A6A65]">
            {messages.length === 0
              ? 'গ্রাহকরা SMS পাঠালে এখানে সম্পূর্ণ ডেলিভারি রিপোর্ট দেখা যাবে।'
              : 'বর্তমান ফিল্টারের সাথে মিলে এমন কোনো SMS নেই।'}
          </p>
        </div>
      ) : (
        <>
          {/* Mobile Cards View (Zero Wide Table Overflow) */}
          <div className="md:hidden space-y-3">
            {filteredMessages.map((msg) => (
              <div
                key={msg.id}
                data-testid={`report-card-${msg.id}`}
                className="card-surface p-4 border border-[#ECE5DA] space-y-2.5"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="text-sm font-bold text-[#122622] truncate">{msg.userName}</div>
                    {msg.websiteName && (
                      <div className="text-xs text-[#5A6A65] truncate">{msg.websiteName}</div>
                    )}
                  </div>
                  <span className={`text-xs font-bold shrink-0 ${statusColorClass(msg.status)}`}>
                    {getStatusLabelBn(msg.status)}
                  </span>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <span className="font-mono font-semibold text-[#122622] tabular-nums">
                    {msg.recipient}
                  </span>
                  <span className="text-[#5A6A65] tabular-nums">
                    পার্ট: <strong className="text-[#122622]">{msg.parts}</strong>
                    {msg.priority === 'high' ? ' · OTP/জরুরি' : ''}
                  </span>
                </div>

                <p className="text-sm text-[#2A3A35] break-words leading-relaxed">{msg.text}</p>

                {msg.status === 'failed' && msg.failureReason && (
                  <div className="rounded-xl bg-[#FDF2F2] border border-[#F5C6C6] px-3 py-2 text-xs text-[#9B1C1C]">
                    ব্যর্থতার কারণ: {msg.failureReason}
                  </div>
                )}

                {msg.lastStuckNote && msg.status !== 'failed' && (
                  <div className="rounded-xl bg-[#FFF8EB] border border-[#F3D79B] px-3 py-2 text-xs text-[#8A5A00]">
                    {msg.lastStuckNote}
                  </div>
                )}

                {msg.refunded && (
                  <div className="text-xs font-semibold text-[#0E6B5C]">
                    ব্যর্থ SMS ফেরত সম্পন্ন ({msg.parts} SMS)
                  </div>
                )}

                <div className="pt-2 border-t border-[#F0EAE1] space-y-1 text-xs text-[#5A6A65] tabular-nums">
                  {msg.simNumber && (
                    <div>
                      SIM: {msg.simSlot ? `SIM ${msg.simSlot} · ` : ''}
                      <span className="font-mono text-[#122622]">{msg.simNumber}</span>
                    </div>
                  )}
                  <div>তৈরি: {formatDateTime(msg.createdAt)}</div>
                  {msg.sentAt && <div>পাঠানো: {formatDateTime(msg.sentAt)}</div>}
                  {msg.deliveredAt && (
                    <div className="text-[#0E6B5C]">ডেলিভারি: {formatDateTime(msg.deliveredAt)}</div>
                  )}
                </div>
              </div>
            ))}
          </div>

          {/* Desktop Full Table */}
          <div className="hidden md:block card-surface border border-[#ECE5DA] overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="bg-[#FAF6F0] text-[#4E5E59] border-b border-[#ECE5DA]">
                  <tr>
                    <th className="px-4 py-3 font-semibold">গ্রাহক ও ওয়েবসাইট</th>
                    <th className="px-4 py-3 font-semibold">প্রাপক</th>
                    <th className="px-4 py-3 font-semibold">বার্তা</th>
                    <th className="px-4 py-3 font-semibold text-right">পার্ট</th>
                    <th className="px-4 py-3 font-semibold">অবস্থা</th>
                    <th className="px-4 py-3 font-semibold">SIM</th>
                    <th className="px-4 py-3 font-semibold">সময়</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#F0EAE1]">
                  {filteredMessages.map((msg) => (
                    <tr key={msg.id} data-testid={`report-row-${msg.id}`} className="hover:bg-[#FAF6F0]/50 align-top">
                      <td className="px-4 py-3 whitespace-nowrap">
                        <div className="font-semibold text-[#122622]">{msg.userName}</div>
                        <div className="text-xs text-[#5A6A65]">
                          {msg.websiteName || 'সরাসরি প্যানেল'}
                          {msg.priority === 'high' ? ' · OTP/জরুরি' : ''}
                        </div>
                      </td>
                      <td className="px-4 py-3 font-mono text-xs sm:text-sm text-[#122622] tabular-nums whitespace-nowrap">
                        {msg.recipient}
                      </td>
                      <td className="px-4 py-3 text-[#2A3A35] max-w-xs break-words">
                        <div>{msg.text}</div>
                        {msg.status === 'failed' && msg.failureReason && (
                          <div className="text-xs text-[#9B1C1C] mt-1">
                            কারণ: {msg.failureReason}
                          </div>
                        )}
                        {msg.lastStuckNote && msg.status !== 'failed' && (
                          <div className="text-xs text-[#8A5A00] mt-1">{msg.lastStuckNote}</div>
                        )}
                      </td>
                      <td className="px-4 py-3 text-right font-bold tabular-nums">{msg.parts}</td>
                      <td className="px-4 py-3 whitespace-nowrap">
                        <div className={`text-xs font-bold ${statusColorClass(msg.status)}`}>
                          {getStatusLabelBn(msg.status)}
                        </div>
                        {msg.refunded && (
                          <div className="text-[11px] font-semibold text-[#0E6B5C] mt-0.5">
                            ব্যর্থ SMS ফেরত হয়েছে
                          </div>
                        )}
                      </td>
                      <td className="px-4 py-3 text-xs text-[#4E5E59] whitespace-nowrap tabular-nums">
                        {msg.simSlot || msg.simNumber ? (
                          <div>
                            {msg.simSlot ? <div>SIM {msg.simSlot}</div> : null}
                            {msg.simNumber ? (
                              <div className="font-mono text-[#122622]">{msg.simNumber}</div>
                            ) : null}
                          </div>
                        ) : (
                          '—'
                        )}
                      </td>
                      <td className="px-4 py-3 text-xs text-[#5A6A65] whitespace-nowrap tabular-nums space-y-0.5">
                        <div>তৈরি: {formatDateTime(msg.createdAt)}</div>
                        {msg.sentAt && <div>পাঠানো: {formatDateTime(msg.sentAt)}</div>}
                        {msg.deliveredAt && (
                          <div className="text-[#0E6B5C]">
                            ডেলিভারি: {formatDateTime(msg.deliveredAt)}
                          </div>
                        )}
                        {msg.failedAt && (
                          <div className="text-[#9B1C1C]">ব্যর্থ: {formatDateTime(msg.failedAt)}</div>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}

      {/* Mobile Filters Popup Modal */}
      <Modal
        open={mobileFilterOpen}
        title="রিপোর্ট ফিল্টার"
        onClose={() => setMobileFilterOpen(false)}
      >
        <div className="space-y-4">
          <div className="space-y-1.5">
            <label htmlFor="m-filter-customer" className="block text-sm font-medium text-[#2A3A35]">
              গ্রাহক
            </label>
            <select
              id="m-filter-customer"
              value={selectedCustomerId}
              onChange={(e) => setSelectedCustomerId(e.target.value)}
              className="w-full min-h-[44px] px-3.5 py-2 rounded-xl border border-[#D8D1C5] text-sm"
            >
              <option value="all">সব গ্রাহক</option>
              {customers.map((c) => (
                <option key={c.uid} value={c.uid}>
                  {c.name}
                </option>
              ))}
            </select>
          </div>

          <div className="space-y-1.5">
            <label htmlFor="m-filter-status" className="block text-sm font-medium text-[#2A3A35]">
              অবস্থা
            </label>
            <select
              id="m-filter-status"
              value={selectedStatus}
              onChange={(e) => setSelectedStatus(e.target.value)}
              className="w-full min-h-[44px] px-3.5 py-2 rounded-xl border border-[#D8D1C5] text-sm"
            >
              <option value="all">সব অবস্থা</option>
              <option value="pending">অপেক্ষমাণ</option>
              <option value="claimed">পাঠানো হচ্ছে</option>
              <option value="sent">পাঠানো হয়েছে</option>
              <option value="delivered">ডেলিভারি হয়েছে</option>
              <option value="failed">ব্যর্থ</option>
            </select>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <label htmlFor="m-filter-from" className="block text-sm font-medium text-[#2A3A35]">
                তারিখ থেকে
              </label>
              <input
                id="m-filter-from"
                type="date"
                value={fromDate}
                onChange={(e) => setFromDate(e.target.value)}
                className="w-full min-h-[44px] px-3 py-2 rounded-xl border border-[#D8D1C5] text-sm tabular-nums"
              />
            </div>

            <div className="space-y-1.5">
              <label htmlFor="m-filter-to" className="block text-sm font-medium text-[#2A3A35]">
                তারিখ পর্যন্ত
              </label>
              <input
                id="m-filter-to"
                type="date"
                value={toDate}
                onChange={(e) => setToDate(e.target.value)}
                className="w-full min-h-[44px] px-3 py-2 rounded-xl border border-[#D8D1C5] text-sm tabular-nums"
              />
            </div>
          </div>

          <div className="flex justify-between gap-2.5 pt-2">
            <button
              type="button"
              onClick={resetFilters}
              className="min-h-[44px] px-4 py-2 rounded-xl border border-[#D8D1C5] text-sm font-semibold text-[#4E5E59] cursor-pointer"
            >
              রিসেট
            </button>
            <button
              type="button"
              onClick={() => setMobileFilterOpen(false)}
              className="min-h-[44px] px-5 py-2 rounded-xl bg-[#0E6B5C] text-white text-sm font-semibold cursor-pointer"
            >
              প্রয়োগ করুন
            </button>
          </div>
        </div>
      </Modal>
    </div>
  );
}
