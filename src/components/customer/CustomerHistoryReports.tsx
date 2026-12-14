import React, { useMemo, useState } from 'react';
import {
  Calendar,
  CheckCircle2,
  Clock,
  Download,
  FileBarChart2,
  RotateCcw,
  Search,
  Send,
  XCircle,
} from 'lucide-react';
import type { SmsMessageRecord } from '../../types/models';
import {
  buildFilteredSmsCsv,
  filterMerchantSmsMessages,
  summarizeFilteredSmsMessages,
  type HistoryDatePreset,
  type HistoryStatusFilter,
} from '../../utils/merchantFeatureRules';
import { formatDateTime, formatNumber } from '../../utils/smsUtils';
import { usePreferences } from '../PreferencesContext';

interface CustomerHistoryReportsProps {
  messages: SmsMessageRecord[];
  onGoToSendSms?: () => void;
}

function downloadCsvFile(filename: string, content: string) {
  const blob = new Blob([`\uFEFF${content}`], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

export function CustomerHistoryReports({
  messages,
  onGoToSendSms,
}: CustomerHistoryReportsProps) {
  const { language, tr } = usePreferences();

  const [datePreset, setDatePreset] = useState<HistoryDatePreset>('all');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [statusFilter, setStatusFilter] = useState<HistoryStatusFilter>('all');
  const [searchQuery, setSearchQuery] = useState('');

  const filteredMessages = useMemo(
    () =>
      filterMerchantSmsMessages(messages, {
        datePreset,
        fromDate,
        toDate,
        status: statusFilter,
        query: searchQuery,
      }),
    [messages, datePreset, fromDate, toDate, statusFilter, searchQuery]
  );

  const summary = useMemo(
    () => summarizeFilteredSmsMessages(filteredMessages),
    [filteredMessages]
  );

  const hasActiveFilter =
    datePreset !== 'all' ||
    statusFilter !== 'all' ||
    searchQuery.trim().length > 0 ||
    fromDate.length > 0 ||
    toDate.length > 0;

  const handleResetFilters = () => {
    setDatePreset('all');
    setFromDate('');
    setToDate('');
    setStatusFilter('all');
    setSearchQuery('');
  };

  const handleExportCsv = () => {
    if (filteredMessages.length === 0) return;
    const csv = buildFilteredSmsCsv(filteredMessages);
    const stamp = new Date().toISOString().slice(0, 10);
    downloadCsvFile(`sendx-sms-report-${stamp}.csv`, csv);
  };

  const renderStatusLabel = (status: string) => {
    if (status === 'delivered') {
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-bold text-[#0E6B5C]">
          <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
          {tr('ডেলিভারড', 'Delivered')}
        </span>
      );
    }
    if (status === 'sent') {
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-bold text-[#1E5AA8]">
          <Send className="w-3.5 h-3.5 shrink-0" />
          {tr('পাঠানো হয়েছে', 'Sent')}
        </span>
      );
    }
    if (status === 'failed') {
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-bold text-[#9B1C1C]">
          <XCircle className="w-3.5 h-3.5 shrink-0" />
          {tr('ব্যর্থ', 'Failed')}
        </span>
      );
    }
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-bold text-[#A66E0A]">
        <Clock className="w-3.5 h-3.5 shrink-0" />
        {tr('অপেক্ষমাণ', 'Pending')}
      </span>
    );
  };

  const datePresetOptions: ReadonlyArray<{ id: HistoryDatePreset; bn: string; en: string }> = [
    { id: 'all', bn: 'সব সময়', en: 'All Time' },
    { id: 'today', bn: 'আজ', en: 'Today' },
    { id: '7d', bn: '৭ দিন', en: '7 Days' },
    { id: '30d', bn: '৩০ দিন', en: '30 Days' },
    { id: 'custom', bn: 'কাস্টম', en: 'Custom' },
  ];

  return (
    <div className="space-y-5" data-testid="customer-history-reports-page">
      {/* Header + Export Filtered CSV */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="space-y-0.5">
          <h1 className="text-2xl sm:text-3xl font-bold text-[#122622]">
            {tr('হিস্ট্রি ও রিপোর্ট', 'History & Reports')}
          </h1>
          <p className="text-xs sm:text-sm text-[#5A6A65] tabular-nums">
            {tr(
              `মোট ${formatNumber(messages.length)}টির মধ্যে ${formatNumber(filteredMessages.length)}টি বার্তা দেখাচ্ছে`,
              `Showing ${formatNumber(filteredMessages.length)} of ${formatNumber(messages.length)} messages`
            )}
          </p>
        </div>

        <button
          type="button"
          disabled={filteredMessages.length === 0}
          onClick={handleExportCsv}
          data-testid="history-export-csv-btn"
          className="min-h-[42px] px-4 py-2 rounded-xl brand-bg text-white text-sm font-semibold inline-flex items-center gap-2 disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer"
        >
          <Download className="w-4 h-4" />
          {tr('CSV ডাউনলোড (ফিল্টার করা)', 'Export Filtered CSV')}
        </button>
      </div>

      {/* Analytical Filter Toolbar */}
      <section className="card-surface p-4 border border-[#ECE5DA] space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5">
            {datePresetOptions.map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setDatePreset(opt.id)}
                className={`min-h-[36px] px-3 py-1 rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
                  datePreset === opt.id
                    ? 'brand-bg text-white'
                    : 'bg-[#FAF6F0] text-[#44544F] hover:bg-[#EFEAE0]'
                }`}
              >
                {language === 'en' ? opt.en : opt.bn}
              </button>
            ))}
          </div>

          {hasActiveFilter && (
            <button
              type="button"
              onClick={handleResetFilters}
              className="min-h-[34px] px-2.5 py-1 rounded-lg text-xs font-semibold text-[#5A6A65] hover:text-[#122622] inline-flex items-center gap-1 cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              {tr('ফিল্টার রিসেট', 'Reset filters')}
            </button>
          )}
        </div>

        {datePreset === 'custom' && (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
            <div className="space-y-1">
              <label htmlFor="hist-from" className="text-xs font-semibold text-[#4E5E59] inline-flex items-center gap-1">
                <Calendar className="w-3.5 h-3.5" />
                {tr('শুরুর তারিখ', 'From Date')}
              </label>
              <input
                id="hist-from"
                type="date"
                value={fromDate}
                onChange={(e) => setFromDate(e.target.value)}
                className="w-full min-h-[40px] px-3 py-1.5 rounded-xl border border-[#DFD8CC] bg-white text-sm tabular-nums"
              />
            </div>
            <div className="space-y-1">
              <label htmlFor="hist-to" className="text-xs font-semibold text-[#4E5E59] inline-flex items-center gap-1">
                <Calendar className="w-3.5 h-3.5" />
                {tr('শেষ তারিখ', 'To Date')}
              </label>
              <input
                id="hist-to"
                type="date"
                value={toDate}
                onChange={(e) => setToDate(e.target.value)}
                className="w-full min-h-[40px] px-3 py-1.5 rounded-xl border border-[#DFD8CC] bg-white text-sm tabular-nums"
              />
            </div>
          </div>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div className="relative sm:col-span-2">
            <Search className="w-4 h-4 text-[#5A6A65] absolute left-3.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder={tr(
                'নম্বর, বার্তার লেখা বা ওয়েবসাইট খুঁজুন...',
                'Search recipient number, message text, or website...'
              )}
              data-testid="history-search-input"
              className="w-full min-h-[42px] pl-10 pr-3.5 py-2 rounded-xl border border-[#DFD8CC] bg-[#FAF6F0]/50 text-sm focus:outline-none focus:bg-white focus:border-[#0E6B5C]"
            />
          </div>

          <select
            aria-label={tr('অবস্থা ফিল্টার', 'Status filter')}
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value as HistoryStatusFilter)}
            data-testid="history-status-select"
            className="w-full min-h-[42px] px-3.5 py-2 rounded-xl border border-[#DFD8CC] bg-white text-sm font-medium text-[#122622] focus:outline-none focus:border-[#0E6B5C]"
          >
            <option value="all">{tr('সব অবস্থা', 'All Statuses')}</option>
            <option value="delivered">{tr('ডেলিভারড', 'Delivered')}</option>
            <option value="sent">{tr('পাঠানো হয়েছে', 'Sent')}</option>
            <option value="queued">{tr('অপেক্ষমাণ / কিউ', 'Pending / Queued')}</option>
            <option value="failed">{tr('ব্যর্থ', 'Failed')}</option>
          </select>
        </div>
      </section>

      {/* Compact 4-Metric Inline Summary Band (Computed from Filtered Rows) */}
      <section
        data-testid="history-summary-band"
        className="card-surface border border-[#ECE5DA] grid grid-cols-2 lg:grid-cols-4 divide-y lg:divide-y-0 lg:divide-x divide-[#ECE5DA]"
      >
        <div className="px-4 py-3.5">
          <div className="text-xs font-medium text-[#5A6A65]">{tr('প্রেরিত', 'Sent')}</div>
          <div className="text-xl sm:text-2xl font-bold text-[#122622] tabular-nums mt-0.5">
            {formatNumber(summary.sent)}
          </div>
        </div>
        <div className="px-4 py-3.5 border-l border-[#ECE5DA] lg:border-l-0">
          <div className="text-xs font-medium text-[#5A6A65]">
            {tr('ডেলিভারড', 'Delivered')}
          </div>
          <div className="text-xl sm:text-2xl font-bold text-[#0E6B5C] tabular-nums mt-0.5">
            {formatNumber(summary.delivered)}
          </div>
        </div>
        <div className="px-4 py-3.5">
          <div className="text-xs font-medium text-[#5A6A65]">{tr('ব্যর্থ', 'Failed')}</div>
          <div className="text-xl sm:text-2xl font-bold text-[#9B1C1C] tabular-nums mt-0.5">
            {formatNumber(summary.failed)}
          </div>
        </div>
        <div className="px-4 py-3.5 border-l border-[#ECE5DA] lg:border-l-0">
          <div className="text-xs font-medium text-[#5A6A65]">
            {tr('মোট পার্ট', 'Total Parts')}
          </div>
          <div className="text-xl sm:text-2xl font-bold text-[#122622] tabular-nums mt-0.5">
            {formatNumber(summary.totalParts)}
          </div>
        </div>
      </section>

      {/* Empty State or Filtered Results */}
      {filteredMessages.length === 0 ? (
        <div className="card-surface p-10 border border-[#ECE5DA] text-center space-y-2.5">
          <FileBarChart2 className="w-8 h-8 text-[#5A6A65] mx-auto" />
          <p className="text-base font-semibold text-[#122622]">
            {messages.length === 0
              ? tr('এখনও কোনো SMS পাঠানো হয়নি', 'No SMS messages sent yet')
              : tr('এই ফিল্টারে কোনো SMS পাওয়া যায়নি', 'No SMS matches these filters')}
          </p>
          <p className="text-sm text-[#5A6A65]">
            {messages.length === 0
              ? tr(
                  'প্রথম SMS পাঠালে এখানে ডেলিভারি রিপোর্ট এবং CSV এক্সপোর্ট দেখতে পাবেন।',
                  'Once you send your first SMS, delivery metrics and CSV exports will appear here.'
                )
              : tr(
                  'অন্য তারিখ, অবস্থা বা সার্চ শব্দ চেষ্টা করুন।',
                  'Try adjusting the date range, status, or search term.'
                )}
          </p>
          {messages.length === 0 && onGoToSendSms && (
            <div className="pt-2">
              <button
                type="button"
                onClick={onGoToSendSms}
                className="min-h-[40px] px-4 py-2 rounded-xl brand-bg text-white text-xs sm:text-sm font-semibold cursor-pointer"
              >
                {tr('প্রথম SMS পাঠান', 'Send Your First SMS')}
              </button>
            </div>
          )}
        </div>
      ) : (
        <>
          {/* Mobile Stacked Analytical Cards */}
          <div className="space-y-3 md:hidden">
            {filteredMessages.map((m) => (
              <div key={m.id} className="card-surface p-4 border border-[#ECE5DA] space-y-2.5">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="font-mono text-sm font-bold text-[#122622] tabular-nums">
                      {m.recipient}
                    </div>
                    <div className="text-[11px] text-[#6B7A75] tabular-nums">
                      {formatDateTime(m.createdAt)}
                      {m.websiteName ? ` · ${m.websiteName}` : ''}
                    </div>
                  </div>
                  {renderStatusLabel(m.status)}
                </div>

                <p
                  data-no-translate="true"
                  className="text-xs text-[#2A3A35] leading-relaxed break-words bg-[#FAF6F0]/60 p-2.5 rounded-xl border border-[#F0EAE1]"
                >
                  {m.text}
                </p>

                <div className="flex items-center justify-between text-[11px] text-[#5A6A65] tabular-nums">
                  <span>
                    {m.encoding === 'unicode' ? 'Unicode' : 'GSM-7'} ·{' '}
                    {formatNumber(m.parts || 1)} {tr('পার্ট', 'part(s)')}
                  </span>
                  <span>
                    {m.source === 'api' ? 'API' : tr('প্যানেল', 'Panel')}
                  </span>
                </div>

                {m.status === 'failed' && m.failureReason && (
                  <div className="text-[11px] text-[#9B1C1C]">
                    {m.failureReason}
                    {m.refunded ? tr(' (রিফান্ড হয়েছে)', ' (Refunded)') : ''}
                  </div>
                )}
              </div>
            ))}
          </div>

          {/* Desktop Analytical Table */}
          <div className="hidden md:block card-surface border border-[#ECE5DA] overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="bg-[#FAF6F0] text-[#4E5E59] border-b border-[#ECE5DA]">
                  <tr>
                    <th className="px-4 py-3 font-semibold">{tr('প্রাপক', 'Recipient')}</th>
                    <th className="px-4 py-3 font-semibold">{tr('বার্তা', 'Message')}</th>
                    <th className="px-4 py-3 font-semibold">{tr('উৎস', 'Source')}</th>
                    <th className="px-4 py-3 font-semibold text-right">{tr('পার্ট', 'Parts')}</th>
                    <th className="px-4 py-3 font-semibold">{tr('অবস্থা', 'Status')}</th>
                    <th className="px-4 py-3 font-semibold">{tr('সময়', 'Date & Time')}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#F0EAE1]">
                  {filteredMessages.map((m) => (
                    <tr key={m.id} className="align-top hover:bg-[#FAF6F0]/40">
                      <td className="px-4 py-3 font-mono text-xs font-bold text-[#122622] tabular-nums whitespace-nowrap">
                        {m.recipient}
                      </td>
                      <td className="px-4 py-3 max-w-md">
                        <div data-no-translate="true" className="text-xs text-[#2A3A35] break-words">
                          {m.text}
                        </div>
                        {m.status === 'failed' && m.failureReason && (
                          <div className="text-[11px] text-[#9B1C1C] mt-1">
                            {m.failureReason}
                            {m.refunded ? tr(' (রিফান্ড হয়েছে)', ' (Refunded)') : ''}
                          </div>
                        )}
                      </td>
                      <td className="px-4 py-3 text-xs text-[#5A6A65] whitespace-nowrap">
                        {m.websiteName || (m.source === 'api' ? 'API' : tr('প্যানেল', 'Panel'))}
                      </td>
                      <td className="px-4 py-3 text-right text-xs font-semibold tabular-nums whitespace-nowrap">
                        {formatNumber(m.parts || 1)}
                      </td>
                      <td className="px-4 py-3 whitespace-nowrap">{renderStatusLabel(m.status)}</td>
                      <td className="px-4 py-3 text-xs text-[#5A6A65] tabular-nums whitespace-nowrap">
                        {formatDateTime(m.createdAt)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
