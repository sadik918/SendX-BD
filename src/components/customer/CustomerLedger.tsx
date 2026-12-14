import React, { useMemo, useState } from 'react';
import { ArrowDownLeft, ArrowUpRight, Download, Receipt } from 'lucide-react';
import type { LedgerEntry, PurchaseRecord } from '../../types/models';
import {
  buildMerchantLedgerCsv,
  computeMerchantLedgerSummary,
} from '../../utils/merchantFeatureRules';
import { formatDateOnly, formatDateTime, formatNumber } from '../../utils/smsUtils';
import { usePreferences } from '../PreferencesContext';

interface CustomerLedgerProps {
  currentBalance: number;
  ledger: LedgerEntry[];
  purchases: PurchaseRecord[];
  onGoToPlans?: () => void;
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

export function CustomerLedger({
  currentBalance,
  ledger,
  purchases,
  onGoToPlans,
}: CustomerLedgerProps) {
  const { language, tr } = usePreferences();
  const [typeFilter, setTypeFilter] = useState<'all' | 'credit' | 'debit'>('all');

  const summary = useMemo(
    () =>
      computeMerchantLedgerSummary({
        currentBalance,
        ledger,
        purchases,
      }),
    [currentBalance, ledger, purchases]
  );

  const visibleRows = useMemo(() => {
    if (typeFilter === 'all') return ledger;
    return ledger.filter((e) => e.type === typeFilter);
  }, [ledger, typeFilter]);

  const handleExportCsv = () => {
    if (visibleRows.length === 0) return;
    const csv = buildMerchantLedgerCsv(visibleRows);
    const stamp = new Date().toISOString().slice(0, 10);
    downloadCsvFile(`sendx-ledger-statement-${stamp}.csv`, csv);
  };

  return (
    <div className="space-y-6" data-testid="customer-ledger-page">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="space-y-0.5">
          <h1 className="text-2xl sm:text-3xl font-bold text-[#122622]">
            {tr('ব্যালেন্স লেজার', 'Balance Ledger')}
          </h1>
          <p className="text-xs sm:text-sm text-[#5A6A65]">
            {tr(
              'আপনার অ্যাকাউন্টের প্রতিটি SMS ক্রেডিট ও খরচের পূর্ণাঙ্গ হিসাব বিবরণী।',
              'Complete statement of every SMS credit added and deducted from your account.'
            )}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {onGoToPlans && (
            <button
              type="button"
              onClick={onGoToPlans}
              className="min-h-[42px] px-4 py-2 rounded-xl border border-[#DFD8CC] bg-white text-sm font-semibold text-[#122622] hover:bg-[#FAF6F0] cursor-pointer"
            >
              {tr('ব্যালেন্স রিচার্জ', 'Recharge Balance')}
            </button>
          )}
          <button
            type="button"
            disabled={visibleRows.length === 0}
            onClick={handleExportCsv}
            data-testid="ledger-export-csv-btn"
            className="min-h-[42px] px-4 py-2 rounded-xl brand-bg text-white text-sm font-semibold inline-flex items-center gap-2 disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer"
          >
            <Download className="w-4 h-4" />
            {tr('স্টেটমেন্ট CSV', 'Export Statement')}
          </button>
        </div>
      </div>

      {/* Financial Statement Summary Band */}
      <section
        data-testid="ledger-statement-summary"
        className="card-surface border border-[#ECE5DA] overflow-hidden"
      >
        <div className="px-5 py-3 bg-[#FAF6F0] border-b border-[#ECE5DA] flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs font-bold text-[#4E5E59]">
            {tr('অ্যাকাউন্ট স্টেটমেন্ট সারাংশ', 'Account Statement Summary')}
          </span>
          <span className="text-xs text-[#5A6A65] tabular-nums">
            {tr(
              `মোট ${formatNumber(ledger.length)}টি লেনদেন`,
              `${formatNumber(ledger.length)} ledger entries`
            )}
          </span>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 divide-y sm:divide-y-0 sm:divide-x divide-[#ECE5DA]">
          <div className="p-5 space-y-1">
            <div className="text-xs font-medium text-[#5A6A65]">
              {tr('বর্তমান ব্যালেন্স', 'Current Balance')}
            </div>
            <div className="text-2xl font-bold brand-text tabular-nums">
              {formatNumber(summary.currentBalance)}{' '}
              <span className="text-sm font-semibold text-[#4E5E59]">SMS</span>
            </div>
          </div>

          <div className="p-5 space-y-1">
            <div className="text-xs font-medium text-[#5A6A65]">
              {tr('মোট ক্রেডিট (যোগ)', 'Total Credits')}
            </div>
            <div className="text-2xl font-bold text-[#0E6B5C] tabular-nums">
              +{formatNumber(summary.totalCredits)}
            </div>
            <div className="text-[11px] text-[#6B7A75] tabular-nums">
              {language === 'en'
                ? `${formatNumber(summary.creditCount)} credit entries`
                : `${formatNumber(summary.creditCount)}টি ক্রেডিট এন্ট্রি`}
            </div>
          </div>

          <div className="p-5 space-y-1">
            <div className="text-xs font-medium text-[#5A6A65]">
              {tr('মোট ডেবিট (খরচ)', 'Total Debits')}
            </div>
            <div className="text-2xl font-bold text-[#9B1C1C] tabular-nums">
              -{formatNumber(summary.totalDebits)}
            </div>
            <div className="text-[11px] text-[#6B7A75] tabular-nums">
              {language === 'en'
                ? `${formatNumber(summary.debitCount)} debit entries`
                : `${formatNumber(summary.debitCount)}টি ডেবিট এন্ট্রি`}
            </div>
          </div>

          <div className="p-5 space-y-1">
            <div className="text-xs font-medium text-[#5A6A65]">
              {tr('সর্বশেষ রিচার্জ', 'Last Recharge')}
            </div>
            {summary.lastRecharge ? (
              <>
                <div className="text-lg font-bold text-[#122622] tabular-nums">
                  +{formatNumber(summary.lastRecharge.smsAmount)} SMS
                  {summary.lastRecharge.amountBdt !== null && (
                    <span className="text-xs font-semibold text-[#5A6A65] ml-1.5">
                      (৳{formatNumber(summary.lastRecharge.amountBdt)})
                    </span>
                  )}
                </div>
                <div className="text-[11px] text-[#6B7A75] tabular-nums">
                  {summary.lastRecharge.timestampMs > 0
                    ? formatDateOnly(new Date(summary.lastRecharge.timestampMs))
                    : '—'}
                </div>
              </>
            ) : (
              <>
                <div className="text-lg font-bold text-[#5A6A65]">—</div>
                <div className="text-[11px] text-[#6B7A75]">
                  {tr('এখনও কোনো রিচার্জ নেই', 'No recharges yet')}
                </div>
              </>
            )}
          </div>
        </div>
      </section>

      {/* Filter Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="inline-flex rounded-xl bg-white border border-[#E5DED3] p-1 gap-1">
          {[
            { id: 'all' as const, label: tr('সব লেনদেন', 'All Entries') },
            { id: 'credit' as const, label: tr('শুধু ক্রেডিট (+)', 'Credits (+)') },
            { id: 'debit' as const, label: tr('শুধু ডেবিট (-)', 'Debits (-)') },
          ].map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setTypeFilter(tab.id)}
              className={`min-h-[34px] px-3 py-1 rounded-lg text-xs font-semibold cursor-pointer transition-colors ${
                typeFilter === tab.id
                  ? 'brand-bg text-white'
                  : 'text-[#4E5E59] hover:text-[#122622]'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>
        <span className="text-xs text-[#5A6A65] tabular-nums">
          {language === 'en'
            ? `${formatNumber(visibleRows.length)} rows`
            : `${formatNumber(visibleRows.length)}টি সারি`}
        </span>
      </div>

      {/* Ledger Entries */}
      {visibleRows.length === 0 ? (
        <div className="card-surface p-10 border border-[#ECE5DA] text-center space-y-2">
          <Receipt className="w-8 h-8 text-[#5A6A65] mx-auto" />
          <p className="text-base font-semibold text-[#122622]">
            {ledger.length === 0
              ? tr('এখনও কোনো লেনদেন রেকর্ড নেই', 'No ledger transactions recorded yet')
              : tr('এই ফিল্টারে কোনো এন্ট্রি নেই', 'No entries match this filter')}
          </p>
          <p className="text-sm text-[#5A6A65]">
            {tr(
              'প্ল্যান রিচার্জ বা SMS পাঠালে প্রতিটি হিসাব এখানে স্বয়ংক্রিয়ভাবে যুক্ত হবে।',
              'Every plan recharge and SMS deduction is automatically recorded here.'
            )}
          </p>
        </div>
      ) : (
        <>
          {/* Mobile Ledger Cards */}
          <div className="space-y-3 md:hidden">
            {visibleRows.map((entry) => (
              <div key={entry.id} className="card-surface p-4 border border-[#ECE5DA] space-y-2">
                <div className="flex items-start justify-between gap-2">
                  <div className="space-y-0.5 min-w-0">
                    <div className="text-xs font-semibold text-[#122622] break-words">
                      {entry.reason}
                    </div>
                    <div className="text-[11px] text-[#6B7A75] tabular-nums">
                      {formatDateTime(entry.createdAt)}
                    </div>
                  </div>
                  <div className="text-right shrink-0 tabular-nums">
                    <div
                      className={`text-sm font-bold ${
                        entry.type === 'credit' ? 'text-[#0E6B5C]' : 'text-[#9B1C1C]'
                      }`}
                    >
                      {entry.type === 'credit' ? '+' : '-'}
                      {formatNumber(entry.amount)} SMS
                    </div>
                    <div className="text-[11px] text-[#5A6A65]">
                      {tr('ব্যালেন্স:', 'Bal:')} {formatNumber(entry.balanceAfter)}
                    </div>
                  </div>
                </div>
              </div>
            ))}
          </div>

          {/* Desktop Financial Statement Table */}
          <div className="hidden md:block card-surface border border-[#ECE5DA] overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="bg-[#FAF6F0] text-[#4E5E59] border-b border-[#ECE5DA]">
                  <tr>
                    <th className="px-4 py-3 font-semibold">{tr('ধরন', 'Type')}</th>
                    <th className="px-4 py-3 font-semibold">{tr('বিবরণ', 'Description')}</th>
                    <th className="px-4 py-3 font-semibold text-right">{tr('পরিমাণ (SMS)', 'Amount')}</th>
                    <th className="px-4 py-3 font-semibold text-right">{tr('পরবর্তী ব্যালেন্স', 'Balance After')}</th>
                    <th className="px-4 py-3 font-semibold">{tr('তারিখ ও সময়', 'Date & Time')}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#F0EAE1]">
                  {visibleRows.map((entry) => (
                    <tr key={entry.id} className="hover:bg-[#FAF6F0]/40">
                      <td className="px-4 py-3 whitespace-nowrap">
                        {entry.type === 'credit' ? (
                          <span className="inline-flex items-center gap-1 text-xs font-bold text-[#0E6B5C]">
                            <ArrowDownLeft className="w-3.5 h-3.5" />
                            {tr('ক্রেডিট', 'Credit')}
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 text-xs font-bold text-[#9B1C1C]">
                            <ArrowUpRight className="w-3.5 h-3.5" />
                            {tr('ডেবিট', 'Debit')}
                          </span>
                        )}
                      </td>
                      <td className="px-4 py-3 text-xs sm:text-sm text-[#2A3A35]">
                        {entry.reason}
                      </td>
                      <td
                        className={`px-4 py-3 text-right font-bold tabular-nums whitespace-nowrap ${
                          entry.type === 'credit' ? 'text-[#0E6B5C]' : 'text-[#9B1C1C]'
                        }`}
                      >
                        {entry.type === 'credit' ? '+' : '-'}
                        {formatNumber(entry.amount)}
                      </td>
                      <td className="px-4 py-3 text-right font-semibold text-[#122622] tabular-nums whitespace-nowrap">
                        {formatNumber(entry.balanceAfter)}
                      </td>
                      <td className="px-4 py-3 text-xs text-[#5A6A65] tabular-nums whitespace-nowrap">
                        {formatDateTime(entry.createdAt)}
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
