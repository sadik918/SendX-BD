import React, { useMemo, useState } from 'react';
import {
  CheckCircle2,
  Download,
  Package,
  Plus,
  RotateCcw,
  Search,
  X,
} from 'lucide-react';
import type {
  AdminActorSession,
  AdminAuditRecord,
  PaymentAuditRecord,
  PlanRecord,
  PurchaseRecord,
  RechargePackageRecord,
  UserProfile,
} from '../../types/models';
import {
  buildAdminRechargePaymentRows,
  buildRechargePaymentsCsv,
  computeRechargeAccountingSummary,
  filterAdminRechargePaymentRows,
  type AccountingDateFilter,
  type RechargeAccountingStatus,
  type RechargeAccountingStatusFilter,
} from '../../utils/adminAccountingRules';
import {
  isPurchaseManuallyMarkable,
  isPurchaseReversible,
} from '../../utils/adminManualOrderRules';
import { formatBdtAmount } from '../../utils/paymentClientUtils';
import type { AdminTabId } from '../../utils/portalRules';
import { canActorAccessTab, canActorPerformPermission } from '../../utils/prompt09Rules';
import { formatDateTime, formatNumber } from '../../utils/smsUtils';
import { AdminActionButton, AdminSegmentedControl } from './AdminActionUI';
import { AdminBillingNavStrip } from './AdminBillingNavStrip';
import { AdminManualActivityLog } from './AdminManualActivityLog';
import { AdminManualMarkPaidModal } from './AdminManualMarkPaidModal';
import { AdminManualOrderModal } from './AdminManualOrderModal';
import { AdminManualReverseModal } from './AdminManualReverseModal';

interface AdminRechargePaymentsProps {
  purchases: PurchaseRecord[];
  users: UserProfile[];
  actorSession?: AdminActorSession;
  plans?: PlanRecord[];
  rechargePackages?: RechargePackageRecord[];
  topUpRateBdt?: number;
  tenantId?: string | null;
  paymentAudits?: PaymentAuditRecord[];
  adminAudits?: AdminAuditRecord[];
  nowMs?: number;
  onNavigateTab?: (tab: AdminTabId) => void;
  onShowToast?: (msg: string, type?: 'success' | 'error') => void;
}

const DATE_OPTIONS: ReadonlyArray<{ id: AccountingDateFilter; label: string }> = [
  { id: 'today', label: 'আজ' },
  { id: '7d', label: '৭ দিন' },
  { id: 'month', label: 'এই মাস' },
  { id: 'all', label: 'সব' },
];

const STATUS_OPTIONS: ReadonlyArray<{ id: RechargeAccountingStatusFilter; label: string }> = [
  { id: 'all', label: 'সব' },
  { id: 'paid', label: 'সফল' },
  { id: 'pending', label: 'অপেক্ষমাণ' },
  { id: 'failed', label: 'ব্যর্থ' },
];

function downloadCsv(filename: string, csvContent: string): void {
  const blob = new Blob([`\uFEFF${csvContent}`], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

function getStatusClass(bucket: RechargeAccountingStatus): string {
  switch (bucket) {
    case 'paid':
      return 'text-[#0E6B5C] font-bold';
    case 'pending':
      return 'text-[#8A5A00] font-semibold';
    default:
      return 'text-[#9B1C1C] font-semibold';
  }
}

export function AdminRechargePayments({
  purchases,
  users,
  actorSession,
  plans = [],
  rechargePackages = [],
  topUpRateBdt = 0.3,
  tenantId = null,
  paymentAudits = [],
  adminAudits = [],
  nowMs = Date.now(),
  onNavigateTab,
  onShowToast,
}: AdminRechargePaymentsProps) {
  const [search, setSearch] = useState('');
  const [dateFilter, setDateFilter] = useState<AccountingDateFilter>('all');
  const [statusFilter, setStatusFilter] = useState<RechargeAccountingStatusFilter>('all');

  const [manualOrderOpen, setManualOrderOpen] = useState(false);
  const [markPaidTarget, setMarkPaidTarget] = useState<PurchaseRecord | null>(null);
  const [reverseTarget, setReverseTarget] = useState<PurchaseRecord | null>(null);

  const canManual = !actorSession || canActorPerformPermission(actorSession, 'manualMarkPaid');
  const canOpenPackages = Boolean(
    onNavigateTab && (!actorSession || canActorAccessTab(actorSession, 'recharge_packages'))
  );

  const allRechargeRows = useMemo(
    () => buildAdminRechargePaymentRows(purchases, users),
    [purchases, users]
  );

  const summary = useMemo(
    () => computeRechargeAccountingSummary(allRechargeRows, nowMs),
    [allRechargeRows, nowMs]
  );

  const filteredRows = useMemo(
    () =>
      filterAdminRechargePaymentRows(allRechargeRows, {
        search,
        dateFilter,
        statusFilter,
        nowMs,
      }),
    [allRechargeRows, search, dateFilter, statusFilter, nowMs]
  );

  const handleExportCsv = () => {
    if (filteredRows.length === 0) return;
    const csv = buildRechargePaymentsCsv(filteredRows);
    const stamp = new Date(nowMs).toISOString().slice(0, 10);
    downloadCsv(`sendx-recharge-payments-${stamp}.csv`, csv);
    onShowToast?.(`${formatNumber(filteredRows.length)}টি রিচার্জ পেমেন্ট CSV ডাউনলোড হয়েছে।`, 'success');
  };

  return (
    <div className="space-y-6" data-testid="admin-recharge-payments-page">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl sm:text-3xl font-bold text-[#1A2E2A]">রিচার্জ পেমেন্ট</h1>
        <div className="flex flex-wrap items-center gap-2">
          {canManual && (
            <AdminActionButton
              variant="primary"
              icon={<Plus />}
              data-testid="recharge-manual-order-btn"
              onClick={() => setManualOrderOpen(true)}
            >
              ম্যানুয়াল অর্ডার তৈরি করুন
            </AdminActionButton>
          )}
          {canOpenPackages && (
            <AdminActionButton
              variant="secondary"
              icon={<Package />}
              data-testid="recharge-payments-go-packages-btn"
              onClick={() => onNavigateTab?.('recharge_packages')}
            >
              রিচার্জ প্যাকেজ
            </AdminActionButton>
          )}
          <AdminActionButton
            variant="secondary"
            icon={<Download />}
            data-testid="recharge-payments-export-csv"
            disabled={filteredRows.length === 0}
            disabledReason="ডাউনলোড করার মতো কোনো রেকর্ড নেই"
            onClick={handleExportCsv}
          >
            CSV ডাউনলোড
          </AdminActionButton>
        </div>
      </div>

      {/* Cross-Navigation Strip */}
      <AdminBillingNavStrip
        activeTab="recharge_payments"
        actorSession={actorSession}
        onNavigateTab={onNavigateTab}
      />

      {/* Distinct Split Accounting Header: Left Revenue Band, Right Top-Up vs Package Split */}
      <section className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-stretch">
        <div className="lg:col-span-7 card-surface overflow-hidden flex flex-col justify-between">
          <div className="card-header-teal px-5 py-3 text-xs font-bold text-[#1A2E2A]">
            রিচার্জ আয় (সফল পেমেন্ট)
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-3 divide-y sm:divide-y-0 sm:divide-x divide-[#ECE5DA] flex-1">
            <div className="p-5 space-y-1 flex flex-col justify-center">
              <div className="text-xs font-semibold text-[#5C6B66]">আজকের আয়</div>
              <div
                data-testid="recharge-today-revenue"
                className="text-2xl font-bold text-[#1A2E2A] tabular-nums"
              >
                ৳{formatBdtAmount(summary.todayRevenueBdt)}
              </div>
            </div>
            <div className="p-5 space-y-1 flex flex-col justify-center">
              <div className="text-xs font-semibold text-[#5C6B66]">এই মাসের আয়</div>
              <div
                data-testid="recharge-month-revenue"
                className="text-2xl font-bold text-[#1A2E2A] tabular-nums"
              >
                ৳{formatBdtAmount(summary.monthRevenueBdt)}
              </div>
            </div>
            <div className="p-5 space-y-1 flex flex-col justify-center">
              <div className="text-xs font-semibold text-[#5C6B66]">মোট আয়</div>
              <div
                data-testid="recharge-total-revenue"
                className="text-2xl font-bold text-[#0E6B5C] tabular-nums"
              >
                ৳{formatBdtAmount(summary.totalRevenueBdt)}
              </div>
            </div>
          </div>
        </div>

        <div className="lg:col-span-5 card-surface overflow-hidden flex flex-col justify-between">
          <div className="card-header-marigold px-5 py-3 text-xs font-bold text-[#1A2E2A]">
            টপ-আপ বনাম প্যাকেজ
          </div>
          <div className="grid grid-cols-2 divide-x divide-[#ECE5DA] flex-1">
            <div className="p-5 space-y-1.5 flex flex-col justify-center">
              <div className="text-xs font-semibold text-[#5C6B66]">টপ-আপ</div>
              <div className="text-xl font-bold text-[#1A2E2A] tabular-nums">
                ৳{formatBdtAmount(summary.topupRevenueBdt)}
              </div>
              <div className="text-xs font-semibold text-[#5C6B66] tabular-nums">
                {formatNumber(summary.topupCount)}টি
              </div>
            </div>
            <div className="p-5 space-y-1.5 flex flex-col justify-center">
              <div className="text-xs font-semibold text-[#5C6B66]">প্যাকেজ</div>
              <div className="text-xl font-bold text-[#9A5E06] tabular-nums">
                ৳{formatBdtAmount(summary.packageRevenueBdt)}
              </div>
              <div className="text-xs font-semibold text-[#5C6B66] tabular-nums">
                {formatNumber(summary.packageCount)}টি
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Search & Filters */}
      <section className="card-surface p-4 sm:p-5 space-y-3.5">
        <div className="relative">
          <Search className="w-4 h-4 text-[#5C6B66] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="মার্চেন্ট, মোবাইল, TrxID বা রেফারেন্স খুঁজুন"
            data-testid="recharge-payments-search"
            className="w-full min-h-[44px] pl-10 pr-10 py-2 rounded-xl border border-[#DDD4C7] bg-white text-sm text-[#1A2E2A] focus:outline-none focus:border-[#0E6B5C]"
          />
          {search && (
            <button
              type="button"
              onClick={() => setSearch('')}
              aria-label="খোঁজা মুছুন"
              className="absolute right-2.5 top-1/2 -translate-y-1/2 w-8 h-8 rounded-lg flex items-center justify-center text-[#5C6B66] hover:text-[#1A2E2A] cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3">
          <AdminSegmentedControl<AccountingDateFilter>
            ariaLabel="তারিখ ফিল্টার"
            value={dateFilter}
            onChange={setDateFilter}
            options={DATE_OPTIONS.map((opt) => ({
              value: opt.id,
              label: opt.label,
              testId: `recharge-date-filter-${opt.id}`,
            }))}
          />

          <AdminSegmentedControl<RechargeAccountingStatusFilter>
            ariaLabel="অবস্থা ফিল্টার"
            value={statusFilter}
            onChange={setStatusFilter}
            options={STATUS_OPTIONS.map((opt) => ({
              value: opt.id,
              label: opt.label,
              testId: `recharge-status-filter-${opt.id}`,
            }))}
          />
        </div>
      </section>

      {/* Rows */}
      {filteredRows.length === 0 ? (
        <div
          data-testid="recharge-payments-empty"
          className="card-surface p-10 text-center text-sm font-semibold text-[#5C6B66]"
        >
          কোনো রিচার্জ পেমেন্ট পাওয়া যায়নি।
        </div>
      ) : (
        <section className="card-surface overflow-hidden">
          {/* Mobile Card List */}
          <div className="md:hidden divide-y divide-[#EFE9DF]">
            {filteredRows.map((row) => {
              const markable = canManual && isPurchaseManuallyMarkable(row.purchase);
              const reversible = canManual && isPurchaseReversible(row.purchase);
              const smsText =
                row.smsCount < 0
                  ? `-${formatNumber(Math.abs(row.smsCount))} SMS`
                  : `+${formatNumber(row.smsCount)} SMS`;
              const amountText =
                row.amountBdt < 0
                  ? `-৳${formatBdtAmount(Math.abs(row.amountBdt))}`
                  : `৳${formatBdtAmount(row.amountBdt)}`;

              return (
                <div key={row.id} className="p-4 space-y-2.5">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span data-no-translate="true" className="text-sm font-bold text-[#1A2E2A] truncate">
                          {row.merchantName}
                        </span>
                        {row.isManual && (
                          <span className="marigold-badge px-1.5 py-0.5 rounded text-[10px] font-bold">
                            ম্যানুয়াল
                          </span>
                        )}
                      </div>
                      <div data-no-translate="true" className="text-xs text-[#5C6B66] truncate">
                        {[row.merchantPhone, row.merchantEmail].filter(Boolean).join(' · ') || '—'}
                      </div>
                    </div>
                    <div className="text-right shrink-0 tabular-nums">
                      <div
                        className={`text-base font-bold ${
                          row.amountBdt < 0 ? 'text-[#9B1C1C]' : 'text-[#1A2E2A]'
                        }`}
                      >
                        {amountText}
                      </div>
                      <div className={`text-xs ${getStatusClass(row.statusBucket)}`}>
                        {row.statusLabelBn}
                      </div>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-[#5C6B66] tabular-nums">
                    <span
                      data-no-translate={row.rechargeType === 'package' ? 'true' : undefined}
                      className={`font-semibold ${
                        row.isReversal
                          ? 'text-[#9B1C1C]'
                          : row.rechargeType === 'package'
                            ? 'text-[#9A5E06]'
                            : 'text-[#0E6B5C]'
                      }`}
                    >
                      {row.kindLabelBn}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span
                      className={`font-bold ${
                        row.smsCount < 0 ? 'text-[#9B1C1C]' : 'text-[#0E6B5C]'
                      }`}
                    >
                      {smsText}
                    </span>
                    {row.paymentMethod && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span>{row.paymentMethod}</span>
                      </>
                    )}
                    <span aria-hidden="true">·</span>
                    <span>{row.dateMs ? formatDateTime(new Date(row.dateMs)) : '—'}</span>
                  </div>

                  <div className="flex items-center justify-between gap-2 text-xs font-mono text-[#5C6B66] tabular-nums">
                    <span className="truncate">TrxID: {row.trxId || '—'}</span>
                    {row.reference && <span className="shrink-0">{row.reference}</span>}
                  </div>

                  {(markable || reversible) && (
                    <div className="pt-2 border-t border-[#F0EAE1] flex flex-wrap items-center gap-2">
                      {markable && (
                        <AdminActionButton
                          variant="secondary"
                          icon={<CheckCircle2 />}
                          data-testid={`recharge-mark-paid-${row.id}`}
                          onClick={() => setMarkPaidTarget(row.purchase)}
                        >
                          পেইড চিহ্নিত
                        </AdminActionButton>
                      )}
                      {reversible && (
                        <AdminActionButton
                          variant="danger"
                          icon={<RotateCcw />}
                          data-testid={`recharge-reverse-${row.id}`}
                          onClick={() => setReverseTarget(row.purchase)}
                        >
                          রিভার্স এন্ট্রি
                        </AdminActionButton>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          {/* Desktop Table */}
          <div className="hidden md:block overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead>
                <tr>
                  <th className="px-4 py-3 font-semibold whitespace-nowrap">তারিখ</th>
                  <th className="px-4 py-3 font-semibold whitespace-nowrap">মার্চেন্ট</th>
                  <th className="px-4 py-3 font-semibold whitespace-nowrap">ধরন</th>
                  <th className="px-4 py-3 font-semibold text-right whitespace-nowrap">SMS</th>
                  <th className="px-4 py-3 font-semibold text-right whitespace-nowrap">পরিমাণ</th>
                  <th className="px-4 py-3 font-semibold whitespace-nowrap">TrxID / মাধ্যম</th>
                  <th className="px-4 py-3 font-semibold whitespace-nowrap">অবস্থা</th>
                  {canManual && (
                    <th className="px-4 py-3 font-semibold text-right whitespace-nowrap">কার্যক্রম</th>
                  )}
                </tr>
              </thead>
              <tbody>
                {filteredRows.map((row) => {
                  const markable = canManual && isPurchaseManuallyMarkable(row.purchase);
                  const reversible = canManual && isPurchaseReversible(row.purchase);
                  const smsText =
                    row.smsCount < 0
                      ? `-${formatNumber(Math.abs(row.smsCount))}`
                      : `+${formatNumber(row.smsCount)}`;
                  const amountText =
                    row.amountBdt < 0
                      ? `-৳${formatBdtAmount(Math.abs(row.amountBdt))}`
                      : `৳${formatBdtAmount(row.amountBdt)}`;

                  return (
                    <tr key={row.id}>
                      <td className="px-4 py-3.5 text-xs text-[#5C6B66] tabular-nums whitespace-nowrap">
                        {row.dateMs ? formatDateTime(new Date(row.dateMs)) : '—'}
                      </td>
                      <td className="px-4 py-3.5 max-w-[230px]">
                        <div className="flex items-center gap-1.5">
                          <span data-no-translate="true" className="font-semibold text-[#1A2E2A] truncate">
                            {row.merchantName}
                          </span>
                          {row.isManual && (
                            <span className="marigold-badge px-1.5 py-0.5 rounded text-[10px] font-bold shrink-0">
                              ম্যানুয়াল
                            </span>
                          )}
                        </div>
                        <div data-no-translate="true" className="text-xs text-[#5C6B66] truncate">
                          {[row.merchantPhone, row.merchantEmail].filter(Boolean).join(' · ') || '—'}
                        </div>
                      </td>
                      <td
                        data-no-translate={row.rechargeType === 'package' ? 'true' : undefined}
                        className={`px-4 py-3.5 text-xs font-bold whitespace-nowrap ${
                          row.isReversal
                            ? 'text-[#9B1C1C]'
                            : row.rechargeType === 'package'
                              ? 'text-[#9A5E06]'
                              : 'text-[#0E6B5C]'
                        }`}
                      >
                        {row.kindLabelBn}
                      </td>
                      <td
                        className={`px-4 py-3.5 text-right font-bold tabular-nums whitespace-nowrap ${
                          row.smsCount < 0 ? 'text-[#9B1C1C]' : 'text-[#0E6B5C]'
                        }`}
                      >
                        {smsText}
                      </td>
                      <td
                        className={`px-4 py-3.5 text-right font-bold tabular-nums whitespace-nowrap ${
                          row.amountBdt < 0 ? 'text-[#9B1C1C]' : 'text-[#1A2E2A]'
                        }`}
                      >
                        {amountText}
                      </td>
                      <td className="px-4 py-3.5 font-mono text-xs text-[#4E5E59] whitespace-nowrap">
                        <div>{row.trxId || row.paymentMethod || '—'}</div>
                        <div className="text-[11px] text-[#7A8883]">
                          {[row.paymentMethod && row.trxId ? row.paymentMethod : '', row.reference]
                            .filter(Boolean)
                            .join(' · ')}
                        </div>
                      </td>
                      <td className={`px-4 py-3.5 text-xs whitespace-nowrap ${getStatusClass(row.statusBucket)}`}>
                        {row.statusLabelBn}
                      </td>
                      {canManual && (
                        <td className="px-4 py-3.5 text-right whitespace-nowrap">
                          {markable ? (
                            <AdminActionButton
                              variant="secondary"
                              icon={<CheckCircle2 />}
                              data-testid={`recharge-mark-paid-${row.id}`}
                              onClick={() => setMarkPaidTarget(row.purchase)}
                            >
                              পেইড চিহ্নিত
                            </AdminActionButton>
                          ) : reversible ? (
                            <AdminActionButton
                              variant="danger"
                              icon={<RotateCcw />}
                              data-testid={`recharge-reverse-${row.id}`}
                              onClick={() => setReverseTarget(row.purchase)}
                            >
                              রিভার্স
                            </AdminActionButton>
                          ) : (
                            <span className="text-xs text-[#8E9B96]">—</span>
                          )}
                        </td>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* Immutable Manual Activity Log */}
      <AdminManualActivityLog
        paymentAudits={paymentAudits}
        adminAudits={adminAudits}
        categoryFilter="recharge"
      />

      {/* Modals (Closed by default) */}
      <AdminManualOrderModal
        open={manualOrderOpen}
        defaultCategory="recharge"
        users={users}
        plans={plans}
        rechargePackages={rechargePackages}
        topUpRateBdt={topUpRateBdt}
        tenantId={tenantId}
        onClose={() => setManualOrderOpen(false)}
        onShowToast={onShowToast}
      />

      <AdminManualMarkPaidModal
        purchase={markPaidTarget}
        users={users}
        onClose={() => setMarkPaidTarget(null)}
        onShowToast={onShowToast}
      />

      <AdminManualReverseModal
        purchase={reverseTarget}
        onClose={() => setReverseTarget(null)}
        onShowToast={onShowToast}
      />
    </div>
  );
}

