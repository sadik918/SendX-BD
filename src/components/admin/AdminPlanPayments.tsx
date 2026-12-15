import React, { useMemo, useState } from 'react';
import {
  CheckCircle2,
  CreditCard,
  Download,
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
  buildAdminPlanPaymentRows,
  buildPlanPaymentsCsv,
  computePlanAccountingSummary,
  filterAdminPlanPaymentRows,
  type AccountingDateFilter,
  type PlanAccountingStatus,
  type PlanAccountingStatusFilter,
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

interface AdminPlanPaymentsProps {
  purchases: PurchaseRecord[];
  plans: PlanRecord[];
  users: UserProfile[];
  actorSession?: AdminActorSession;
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

const STATUS_OPTIONS: ReadonlyArray<{ id: PlanAccountingStatusFilter; label: string }> = [
  { id: 'all', label: 'সব' },
  { id: 'paid', label: 'সফল' },
  { id: 'pending', label: 'অপেক্ষমাণ' },
  { id: 'failed', label: 'ব্যর্থ' },
  { id: 'unclaimed', label: 'অদাবিকৃত' },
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

function getStatusClass(bucket: PlanAccountingStatus): string {
  switch (bucket) {
    case 'paid':
      return 'text-[#0E6B5C] font-bold';
    case 'unclaimed':
      return 'text-[#9A5E06] font-bold';
    case 'pending':
      return 'text-[#8A5A00] font-semibold';
    default:
      return 'text-[#9B1C1C] font-semibold';
  }
}

export function AdminPlanPayments({
  purchases,
  plans,
  users,
  actorSession,
  rechargePackages = [],
  topUpRateBdt = 0.3,
  tenantId = null,
  paymentAudits = [],
  adminAudits = [],
  nowMs = Date.now(),
  onNavigateTab,
  onShowToast,
}: AdminPlanPaymentsProps) {
  const [search, setSearch] = useState('');
  const [dateFilter, setDateFilter] = useState<AccountingDateFilter>('all');
  const [statusFilter, setStatusFilter] = useState<PlanAccountingStatusFilter>('all');

  const [manualOrderOpen, setManualOrderOpen] = useState(false);
  const [markPaidTarget, setMarkPaidTarget] = useState<PurchaseRecord | null>(null);
  const [reverseTarget, setReverseTarget] = useState<PurchaseRecord | null>(null);

  const canManual = !actorSession || canActorPerformPermission(actorSession, 'manualMarkPaid');
  const canOpenPlans = Boolean(
    onNavigateTab && (!actorSession || canActorAccessTab(actorSession, 'plans'))
  );

  const allPlanRows = useMemo(
    () => buildAdminPlanPaymentRows(purchases, plans, users),
    [purchases, plans, users]
  );

  const summary = useMemo(
    () => computePlanAccountingSummary(allPlanRows, nowMs),
    [allPlanRows, nowMs]
  );

  const filteredRows = useMemo(
    () =>
      filterAdminPlanPaymentRows(allPlanRows, {
        search,
        dateFilter,
        statusFilter,
        nowMs,
      }),
    [allPlanRows, search, dateFilter, statusFilter, nowMs]
  );

  const handleExportCsv = () => {
    if (filteredRows.length === 0) return;
    const csv = buildPlanPaymentsCsv(filteredRows);
    const stamp = new Date(nowMs).toISOString().slice(0, 10);
    downloadCsv(`sendx-plan-payments-${stamp}.csv`, csv);
    onShowToast?.(`${formatNumber(filteredRows.length)}টি প্ল্যান পেমেন্ট CSV ডাউনলোড হয়েছে।`, 'success');
  };

  return (
    <div className="space-y-6" data-testid="admin-plan-payments-page">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl sm:text-3xl font-bold text-[#1A2E2A]">প্ল্যান পেমেন্ট</h1>
        <div className="flex flex-wrap items-center gap-2">
          {canManual && (
            <AdminActionButton
              variant="primary"
              icon={<Plus />}
              data-testid="plan-manual-order-btn"
              onClick={() => setManualOrderOpen(true)}
            >
              ম্যানুয়াল অর্ডার তৈরি করুন
            </AdminActionButton>
          )}
          {canOpenPlans && (
            <AdminActionButton
              variant="secondary"
              icon={<CreditCard />}
              data-testid="plan-payments-go-plans-btn"
              onClick={() => onNavigateTab?.('plans')}
            >
              প্ল্যানসমূহ দেখুন
            </AdminActionButton>
          )}
          <AdminActionButton
            variant="secondary"
            icon={<Download />}
            data-testid="plan-payments-export-csv"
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
        activeTab="plan_payments"
        actorSession={actorSession}
        onNavigateTab={onNavigateTab}
      />

      {/* Revenue Band + Change-Type Breakdown */}
      <section className="space-y-4">
        <div className="hero-teal-surface rounded-[16px] p-5 sm:p-6">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-5 sm:gap-6 sm:divide-x sm:divide-white/15">
            <div className="space-y-1">
              <div className="text-xs font-semibold text-white/80">আজকের আয়</div>
              <div
                data-testid="plan-today-revenue"
                className="text-2xl sm:text-3xl font-bold text-white tabular-nums"
              >
                ৳{formatBdtAmount(summary.todayRevenueBdt)}
              </div>
            </div>
            <div className="sm:pl-6 space-y-1">
              <div className="text-xs font-semibold text-white/80">এই মাসের আয়</div>
              <div
                data-testid="plan-month-revenue"
                className="text-2xl sm:text-3xl font-bold text-white tabular-nums"
              >
                ৳{formatBdtAmount(summary.monthRevenueBdt)}
              </div>
            </div>
            <div className="sm:pl-6 space-y-1">
              <div className="text-xs font-semibold text-white/80">মোট আয়</div>
              <div
                data-testid="plan-total-revenue"
                className="text-2xl sm:text-3xl font-bold text-[#FFE4A8] tabular-nums"
              >
                ৳{formatBdtAmount(summary.totalRevenueBdt)}
              </div>
            </div>
          </div>
          {summary.unclaimedCount > 0 && (
            <div className="mt-4 pt-3 border-t border-white/15 flex flex-wrap items-center justify-between gap-2 text-xs text-white/90 tabular-nums">
              <span>অদাবিকৃত প্ল্যান পেমেন্ট</span>
              <span className="font-bold text-[#FFE4A8]">
                {formatNumber(summary.unclaimedCount)}টি · ৳{formatBdtAmount(summary.unclaimedAmountBdt)}
              </span>
            </div>
          )}
        </div>

        {/* Count by Change Type */}
        <div className="card-surface overflow-hidden">
          <div className="grid grid-cols-2 sm:grid-cols-4 divide-x divide-y sm:divide-y-0 divide-[#ECE5DA]">
            <div className="px-4 sm:px-5 py-3.5 space-y-1">
              <div className="text-xs font-semibold text-[#5C6B66]">নতুন</div>
              <div className="text-xl font-bold text-[#1A2E2A] tabular-nums">
                {formatNumber(summary.countsByChangeType.new)}
              </div>
            </div>
            <div className="px-4 sm:px-5 py-3.5 space-y-1">
              <div className="text-xs font-semibold text-[#5C6B66]">রিনিউ</div>
              <div className="text-xl font-bold text-[#0E6B5C] tabular-nums">
                {formatNumber(summary.countsByChangeType.renew)}
              </div>
            </div>
            <div className="px-4 sm:px-5 py-3.5 space-y-1">
              <div className="text-xs font-semibold text-[#5C6B66]">আপগ্রেড</div>
              <div className="text-xl font-bold text-[#9A5E06] tabular-nums">
                {formatNumber(summary.countsByChangeType.upgrade)}
              </div>
            </div>
            <div className="px-4 sm:px-5 py-3.5 space-y-1">
              <div className="text-xs font-semibold text-[#5C6B66]">ডাউনগ্রেড</div>
              <div className="text-xl font-bold text-[#5C6B66] tabular-nums">
                {formatNumber(summary.countsByChangeType.downgrade)}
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
            data-testid="plan-payments-search"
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
              testId: `plan-date-filter-${opt.id}`,
            }))}
          />

          <AdminSegmentedControl<PlanAccountingStatusFilter>
            ariaLabel="অবস্থা ফিল্টার"
            value={statusFilter}
            onChange={setStatusFilter}
            options={STATUS_OPTIONS.map((opt) => ({
              value: opt.id,
              label: opt.label,
              testId: `plan-status-filter-${opt.id}`,
            }))}
          />
        </div>
      </section>

      {/* Rows */}
      {filteredRows.length === 0 ? (
        <div
          data-testid="plan-payments-empty"
          className="card-surface p-10 text-center text-sm font-semibold text-[#5C6B66]"
        >
          কোনো প্ল্যান পেমেন্ট পাওয়া যায়নি।
        </div>
      ) : (
        <section className="card-surface overflow-hidden">
          {/* Mobile Card List */}
          <div className="md:hidden divide-y divide-[#EFE9DF]">
            {filteredRows.map((row) => {
              const markable = canManual && isPurchaseManuallyMarkable(row.purchase);
              const reversible = canManual && isPurchaseReversible(row.purchase);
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
                    <span data-no-translate="true" className="font-semibold text-[#1A2E2A]">
                      {row.planName}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span className="font-semibold text-[#0E6B5C]">{row.changeLabelBn}</span>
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
                          data-testid={`plan-mark-paid-${row.id}`}
                          onClick={() => setMarkPaidTarget(row.purchase)}
                        >
                          পেইড চিহ্নিত
                        </AdminActionButton>
                      )}
                      {reversible && (
                        <AdminActionButton
                          variant="danger"
                          icon={<RotateCcw />}
                          data-testid={`plan-reverse-${row.id}`}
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
                  <th className="px-4 py-3 font-semibold whitespace-nowrap">প্ল্যান</th>
                  <th className="px-4 py-3 font-semibold whitespace-nowrap">ধরন</th>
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
                      <td data-no-translate="true" className="px-4 py-3.5 font-semibold text-[#1A2E2A] whitespace-nowrap">
                        {row.planName}
                      </td>
                      <td className="px-4 py-3.5 text-xs font-bold text-[#0E6B5C] whitespace-nowrap">
                        {row.changeLabelBn}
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
                              data-testid={`plan-mark-paid-${row.id}`}
                              onClick={() => setMarkPaidTarget(row.purchase)}
                            >
                              পেইড চিহ্নিত
                            </AdminActionButton>
                          ) : reversible ? (
                            <AdminActionButton
                              variant="danger"
                              icon={<RotateCcw />}
                              data-testid={`plan-reverse-${row.id}`}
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
        categoryFilter="plan"
      />

      {/* Modals (Closed by default) */}
      <AdminManualOrderModal
        open={manualOrderOpen}
        defaultCategory="plan"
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

