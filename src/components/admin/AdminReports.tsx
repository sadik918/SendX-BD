import React, { useMemo, useState } from 'react';
import { BarChart3, Download, Filter, RotateCcw, Search, TrendingUp, Users } from 'lucide-react';
import type { PurchaseRecord, SmsMessageRecord, UserProfile } from '../../types/models';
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
import { formatDateTime, formatNumber } from '../../utils/smsUtils';
import { Modal } from '../Modal';

interface AdminReportsProps {
  messages: SmsMessageRecord[];
  customers: UserProfile[];
  purchases?: PurchaseRecord[];
  singleUserMode?: boolean;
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
  messages,
  customers,
  purchases = [],
  singleUserMode = false,
}: AdminReportsProps) {
  const [selectedCustomerId, setSelectedCustomerId] = useState<string>('all');
  const [selectedStatus, setSelectedStatus] = useState<string>('all');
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

  const filteredMessages = useMemo(() => {
    const cleanSearch = phoneSearch.trim().toLowerCase();
    return messages.filter((msg) => {
      if (selectedCustomerId !== 'all' && msg.userId !== selectedCustomerId) return false;
      if (selectedStatus !== 'all' && msg.status !== selectedStatus) return false;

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
  }, [messages, selectedCustomerId, selectedStatus, fromDate, toDate, phoneSearch]);

  const activeFilterCount =
    (selectedCustomerId !== 'all' ? 1 : 0) +
    (selectedStatus !== 'all' ? 1 : 0) +
    (fromDate ? 1 : 0) +
    (toDate ? 1 : 0);

  const resetFilters = () => {
    setSelectedCustomerId('all');
    setSelectedStatus('all');
    setFromDate('');
    setToDate('');
    setPhoneSearch('');
  };

  const handleExportCsv = () => {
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
          {filteredMessages.length > 0 && (
            <button
              type="button"
              onClick={handleExportCsv}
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
              <div className="space-y-2 max-h-60 overflow-y-auto pr-1">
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
                        <div className="col-span-7 h-3 bg-white rounded-full overflow-hidden border border-[#E5DED3] flex">
                          {b.sentOrDelivered > 0 && (
                            <div
                              className="h-full brand-bg"
                              style={{ width: `${Math.max(4, successPct)}%` }}
                            />
                          )}
                          {b.failed > 0 && (
                            <div
                              className="h-full bg-[#C0392B]"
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
                        {formatNumber(idx + 1)}. {c.userName}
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
