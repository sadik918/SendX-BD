import React, { useMemo, useState } from 'react';
import {
  ArrowUpRight,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  Mail,
  MessageCircle,
  Pause,
  Phone,
  Radio,
  ShoppingBag,
  Smartphone,
  Trash2,
  Trophy,
  Unplug,
  Wifi,
  WifiOff,
} from 'lucide-react';
import type {
  AdminActorSession,
  GatewayDeviceRecord,
  PlanRecord,
  PurchaseRecord,
  SmsMessageRecord,
  UserProfile,
} from '../../types/models';
import type { AccountingDateFilter } from '../../utils/adminAccountingRules';
import {
  buildAbandonedCheckoutCopyTextBn,
  buildAdminDashboardOverview,
  type DashboardAbandonedCheckoutItem,
} from '../../utils/adminDashboardRules';
import { isPurchaseManuallyMarkable } from '../../utils/adminManualOrderRules';
import {
  copyTextWithFallback,
  formatRelativeLastSeenBn,
} from '../../utils/adminTabHelpers';
import {
  extractFlexibleTimestampMs,
  formatGatewayDateTimeBn,
  getGatewayDisplayStatusLabelBn,
  getTodayDateKey,
  maskSimPhoneNumber,
  planGatewayDeviceCleanup,
  resolveGatewayDisplayStatus,
  selectLastConnectedGatewayDevice,
  type GatewayDisplayStatus,
} from '../../utils/gatewayRules';
import { formatBdtAmount } from '../../utils/paymentClientUtils';
import type { AdminTabId } from '../../utils/portalRules';
import { canActorAccessTab, canActorPerformPermission } from '../../utils/prompt09Rules';
import { formatDateTime, formatNumber } from '../../utils/smsUtils';
import {
  AdminActionButton,
  AdminConfirmDialog,
  AdminSegmentedControl,
} from './AdminActionUI';
import { AdminBillingNavStrip } from './AdminBillingNavStrip';
import { AdminManualMarkPaidModal } from './AdminManualMarkPaidModal';

interface AdminDashboardOverviewProps {
  actorSession: AdminActorSession;
  isSingleUser: boolean;
  purchases: PurchaseRecord[];
  plans: PlanRecord[];
  users: UserProfile[];
  gatewayDevices: GatewayDeviceRecord[];
  rawGatewayDevices: GatewayDeviceRecord[];
  pendingMessages: SmsMessageRecord[];
  todaySentSms: number | null;
  dataReady: {
    devices: boolean;
    messages: boolean;
  };
  nowMs: number;
  onNavigateTab: (tab: AdminTabId) => void;
  onOpenCustomer: (uid: string) => void;
  onCleanupGatewayDevices: () => Promise<void>;
  onShowToast?: (msg: string, type?: 'success' | 'error') => void;
}

const RANGE_OPTIONS: ReadonlyArray<{ value: AccountingDateFilter; label: string; testId: string }> = [
  { value: 'today', label: 'আজ', testId: 'dashboard-range-today' },
  { value: '7d', label: '৭ দিন', testId: 'dashboard-range-7d' },
  { value: 'month', label: 'এই মাস', testId: 'dashboard-range-month' },
  { value: 'all', label: 'সব', testId: 'dashboard-range-all' },
];

function getGatewayStatusPillClass(status: GatewayDisplayStatus): string {
  switch (status) {
    case 'online':
      return 'status-pill-success';
    case 'paused':
      return 'status-pill-warning';
    case 'disconnected':
    case 'blocked':
      return 'status-pill-danger';
    default:
      return 'status-pill-neutral';
  }
}

function getRecentStatusTextClass(bucket: 'paid' | 'unclaimed' | 'pending' | 'failed'): string {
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

export function AdminDashboardOverview({
  actorSession,
  isSingleUser,
  purchases,
  plans,
  users,
  gatewayDevices,
  rawGatewayDevices,
  pendingMessages,
  todaySentSms,
  dataReady,
  nowMs,
  onNavigateTab,
  onOpenCustomer,
  onCleanupGatewayDevices,
  onShowToast,
}: AdminDashboardOverviewProps) {
  const [dateFilter, setDateFilter] = useState<AccountingDateFilter>('month');
  const [copiedAbandonedId, setCopiedAbandonedId] = useState<string | null>(null);
  const [cleanupDialogOpen, setCleanupDialogOpen] = useState(false);
  const [cleanupBusy, setCleanupBusy] = useState(false);
  const [markPaidTarget, setMarkPaidTarget] = useState<PurchaseRecord | null>(null);

  const canViewPayments = canActorAccessTab(actorSession, 'plan_payments');
  const canViewCustomers = canActorAccessTab(actorSession, 'customers');
  const canManualMarkPaid = canActorPerformPermission(actorSession, 'manualMarkPaid');

  const purchaseById = useMemo(() => {
    const map = new Map<string, PurchaseRecord>();
    for (const p of purchases) {
      map.set(p.id, p);
    }
    return map;
  }, [purchases]);

  const overview = useMemo(
    () =>
      buildAdminDashboardOverview({
        purchases,
        plans,
        users,
        dateFilter,
        nowMs,
      }),
    [purchases, plans, users, dateFilter, nowMs]
  );

  const todayKey = getTodayDateKey(new Date(nowMs));
  const lastGatewayPhone = useMemo(
    () => selectLastConnectedGatewayDevice(gatewayDevices, nowMs, todayKey),
    [gatewayDevices, nowMs, todayKey]
  );

  const onlinePhonesCount = useMemo(() => {
    return gatewayDevices.filter((d) => {
      const lsMs = d.lastSeenAtMs ?? extractFlexibleTimestampMs(d.lastSeenAt);
      return resolveGatewayDisplayStatus(d, lsMs, nowMs) === 'online';
    }).length;
  }, [gatewayDevices, nowMs]);

  const cleanupPlan = useMemo(
    () => planGatewayDeviceCleanup(rawGatewayDevices.length > 0 ? rawGatewayDevices : gatewayDevices, nowMs),
    [rawGatewayDevices, gatewayDevices, nowMs]
  );

  const handleCopyAbandoned = async (item: DashboardAbandonedCheckoutItem) => {
    const text = buildAbandonedCheckoutCopyTextBn(item);
    const ok = await copyTextWithFallback(text);
    if (ok) {
      setCopiedAbandonedId(item.id);
      onShowToast?.('অসম্পূর্ণ অর্ডারের তথ্য কপি করা হয়েছে।', 'success');
      setTimeout(() => {
        setCopiedAbandonedId((prev) => (prev === item.id ? null : prev));
      }, 2000);
    } else {
      onShowToast?.('তথ্য কপি করা যায়নি।', 'error');
    }
  };

  const handleConfirmCleanup = async () => {
    if (cleanupBusy) return;
    setCleanupBusy(true);
    try {
      await onCleanupGatewayDevices();
      setCleanupDialogOpen(false);
    } finally {
      setCleanupBusy(false);
    }
  };

  const lastPhoneStatus = lastGatewayPhone
    ? resolveGatewayDisplayStatus(
        lastGatewayPhone,
        lastGatewayPhone.lastSeenAtMs ?? extractFlexibleTimestampMs(lastGatewayPhone.lastSeenAt),
        nowMs
      )
    : null;
  const lastPhoneSeenMs = lastGatewayPhone
    ? lastGatewayPhone.lastSeenAtMs ?? extractFlexibleTimestampMs(lastGatewayPhone.lastSeenAt)
    : null;
  const lastPhoneBundleRemaining = lastGatewayPhone
    ? (lastGatewayPhone.sims ?? []).reduce((sum, s) => sum + (s.bundleRemaining || 0), 0)
    : 0;
  const lastPhoneHasSims = Boolean(lastGatewayPhone && (lastGatewayPhone.sims ?? []).length > 0);

  return (
    <div className="space-y-6" data-testid="admin-dashboard-overview">
      {/* Top Overview Toolbar: Date Range Selector (Provider Mode) */}
      {!isSingleUser && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="text-lg sm:text-xl font-bold text-[#122622]">ব্যবসার সারসংক্ষেপ</h2>
            <AdminSegmentedControl<AccountingDateFilter>
              ariaLabel="ড্যাশবোর্ড সময়সীমা"
              value={dateFilter}
              onChange={setDateFilter}
              options={RANGE_OPTIONS.map((o) => ({
                value: o.value,
                label: o.label,
                testId: o.testId,
              }))}
            />
          </div>

          {canViewPayments && (
            <AdminBillingNavStrip
              activeTab="dashboard"
              actorSession={actorSession}
              onNavigateTab={onNavigateTab}
            />
          )}
        </div>
      )}

      {/* 1. INCOME CARDS (Real data only; Plan / Recharge split; Unclaimed separate, never double-counted) */}
      {!isSingleUser && (
        <section data-testid="dashboard-income-section" className="hero-teal-surface rounded-[18px] p-5 sm:p-6">
          <div
            className={`grid grid-cols-1 sm:grid-cols-3 ${
              dateFilter === '7d' ? 'xl:grid-cols-4' : ''
            } gap-5 sm:gap-6 sm:divide-x sm:divide-white/15`}
          >
            {/* আজকের আয় */}
            <div
              data-testid="dashboard-income-today"
              className={`space-y-2 ${
                dateFilter === 'today' ? 'rounded-xl bg-white/10 p-3 -m-3 sm:m-0 sm:p-3' : ''
              }`}
            >
              <div className="text-xs font-semibold text-white/80">আজকের আয়</div>
              <div className="text-2xl sm:text-3xl font-bold text-white tabular-nums">
                ৳{formatBdtAmount(overview.income.today.totalBdt)}
              </div>
              <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-xs text-white/85 tabular-nums">
                <span>প্ল্যান ৳{formatBdtAmount(overview.income.today.planBdt)}</span>
                <span aria-hidden="true" className="text-white/40">/</span>
                <span>রিচার্জ ৳{formatBdtAmount(overview.income.today.rechargeBdt)}</span>
              </div>
            </div>

            {/* গত ৭ দিনের আয় (shown when 7d range selected) */}
            {dateFilter === '7d' && (
              <div
                data-testid="dashboard-income-7d"
                className="sm:pl-6 space-y-2 rounded-xl bg-white/10 p-3 -m-3 sm:m-0 sm:p-3"
              >
                <div className="text-xs font-semibold text-[#FFE4A8]">গত ৭ দিনের আয়</div>
                <div className="text-2xl sm:text-3xl font-bold text-[#FFE4A8] tabular-nums">
                  ৳{formatBdtAmount(overview.income.selectedRange.totalBdt)}
                </div>
                <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-xs text-white/90 tabular-nums">
                  <span>প্ল্যান ৳{formatBdtAmount(overview.income.selectedRange.planBdt)}</span>
                  <span aria-hidden="true" className="text-white/40">/</span>
                  <span>রিচার্জ ৳{formatBdtAmount(overview.income.selectedRange.rechargeBdt)}</span>
                </div>
              </div>
            )}

            {/* এই মাসের আয় */}
            <div
              data-testid="dashboard-income-month"
              className={`sm:pl-6 space-y-2 ${
                dateFilter === 'month' ? 'rounded-xl bg-white/10 p-3 -m-3 sm:m-0 sm:p-3' : ''
              }`}
            >
              <div className="text-xs font-semibold text-white/80">এই মাসের আয়</div>
              <div className="text-2xl sm:text-3xl font-bold text-white tabular-nums">
                ৳{formatBdtAmount(overview.income.month.totalBdt)}
              </div>
              <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-xs text-white/85 tabular-nums">
                <span>প্ল্যান ৳{formatBdtAmount(overview.income.month.planBdt)}</span>
                <span aria-hidden="true" className="text-white/40">/</span>
                <span>রিচার্জ ৳{formatBdtAmount(overview.income.month.rechargeBdt)}</span>
              </div>
            </div>

            {/* মোট আয় */}
            <div
              data-testid="dashboard-income-total"
              className={`sm:pl-6 space-y-2 ${
                dateFilter === 'all' ? 'rounded-xl bg-white/10 p-3 -m-3 sm:m-0 sm:p-3' : ''
              }`}
            >
              <div className="text-xs font-semibold text-white/80">মোট আয়</div>
              <div className="text-2xl sm:text-3xl font-bold text-[#FFE4A8] tabular-nums">
                ৳{formatBdtAmount(overview.income.total.totalBdt)}
              </div>
              <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-xs text-white/85 tabular-nums">
                <span>প্ল্যান ৳{formatBdtAmount(overview.income.total.planBdt)}</span>
                <span aria-hidden="true" className="text-white/40">/</span>
                <span>রিচার্জ ৳{formatBdtAmount(overview.income.total.rechargeBdt)}</span>
              </div>
            </div>
          </div>

          {/* Unclaimed counted separately (never mixed into paid totals) */}
          {(overview.income.unclaimedRangeCount > 0 || overview.income.unclaimedTotalCount > 0) && (
            <div
              data-testid="dashboard-income-unclaimed-strip"
              className="mt-4 pt-3.5 border-t border-white/15 flex flex-wrap items-center justify-between gap-2 text-xs text-white/90 tabular-nums"
            >
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                <span>অদাবিকৃত পেমেন্ট (আলাদা হিসাব)</span>
                <span aria-hidden="true" className="text-white/40">·</span>
                <strong className="text-[#FFE4A8]">
                  {formatNumber(overview.income.unclaimedRangeCount)}টি · ৳
                  {formatBdtAmount(overview.income.unclaimedRangeBdt)}
                </strong>
                {dateFilter !== 'all' &&
                  overview.income.unclaimedTotalCount !== overview.income.unclaimedRangeCount && (
                    <span className="text-white/75">
                      (মোট {formatNumber(overview.income.unclaimedTotalCount)}টি · ৳
                      {formatBdtAmount(overview.income.unclaimedTotalBdt)})
                    </span>
                  )}
              </div>
              {canActorAccessTab(actorSession, 'unclaimed_payments') && (
                <button
                  type="button"
                  onClick={() => onNavigateTab('unclaimed_payments')}
                  className="text-xs font-bold text-[#FFE4A8] hover:underline inline-flex items-center gap-1 cursor-pointer"
                >
                  দেখুন
                  <ArrowUpRight className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          )}
        </section>
      )}

      {/* 2. GATEWAY HEALTH STRIP + LAST CONNECTED GATEWAY PHONE CARD */}
      <section className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-stretch">
        {/* Gateway Health Strip (5 cols) */}
        <div
          data-testid="dashboard-gateway-health-strip"
          className="lg:col-span-5 card-surface overflow-hidden flex flex-col justify-between"
        >
          <div className="card-header-teal px-5 py-3 flex items-center justify-between gap-2">
            <span className="text-xs font-bold text-[#122622]">গেটওয়ে অবস্থা</span>
            {canActorAccessTab(actorSession, 'gateway_health') && (
              <button
                type="button"
                onClick={() => onNavigateTab('gateway_health')}
                className="text-xs font-bold brand-text hover:underline inline-flex items-center gap-1 cursor-pointer"
              >
                হেলথ
                <ArrowUpRight className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
          <div className="grid grid-cols-3 divide-x divide-[#ECE5DA] flex-1">
            <button
              type="button"
              onClick={() => onNavigateTab('gateway')}
              data-testid="dashboard-health-online-phones"
              className="p-4 text-left hover:bg-[#FAF6F0]/60 transition-colors cursor-pointer flex flex-col justify-center gap-1"
            >
              <span className="text-xs font-semibold text-[#5C6B66]">অনলাইন ফোন</span>
              <span
                className={`text-2xl font-bold tabular-nums ${
                  onlinePhonesCount > 0 ? 'brand-text' : 'text-[#1A2E2A]'
                }`}
              >
                {dataReady.devices ? formatNumber(onlinePhonesCount) : '—'}
              </span>
            </button>

            <button
              type="button"
              onClick={() => onNavigateTab('queue')}
              data-testid="dashboard-health-queue"
              className="p-4 text-left hover:bg-[#FAF6F0]/60 transition-colors cursor-pointer flex flex-col justify-center gap-1"
            >
              <span className="text-xs font-semibold text-[#5C6B66]">কিউ অপেক্ষমাণ</span>
              <span className="text-2xl font-bold text-[#9A5E06] tabular-nums">
                {dataReady.messages ? formatNumber(pendingMessages.length) : '—'}
              </span>
            </button>

            <button
              type="button"
              onClick={() => onNavigateTab('reports')}
              data-testid="dashboard-health-sent-today"
              className="p-4 text-left hover:bg-[#FAF6F0]/60 transition-colors cursor-pointer flex flex-col justify-center gap-1"
            >
              <span className="text-xs font-semibold text-[#5C6B66]">আজ পাঠানো</span>
              <span className="text-2xl font-bold text-[#1A2E2A] tabular-nums">
                {todaySentSms !== null ? formatNumber(todaySentSms) : '—'}
              </span>
            </button>
          </div>
        </div>

        {/* Last Connected Gateway Phone Card (7 cols) */}
        <div
          data-testid="dashboard-last-gateway-phone"
          className="lg:col-span-7 card-surface p-5 flex flex-col justify-between gap-4"
        >
          {!lastGatewayPhone ? (
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 py-1">
              <div className="flex items-center gap-3 min-w-0">
                <span className="w-10 h-10 rounded-xl icon-tile-teal flex items-center justify-center shrink-0">
                  <Smartphone className="w-5 h-5" />
                </span>
                <div className="min-w-0">
                  <div className="text-xs font-semibold text-[#5C6B66]">সর্বশেষ গেটওয়ে ফোন</div>
                  <div className="text-sm font-bold text-[#1A2E2A]">কোনো গেটওয়ে ফোন যুক্ত নেই</div>
                </div>
              </div>
              {canActorAccessTab(actorSession, 'gateway') && (
                <AdminActionButton
                  variant="primary"
                  icon={<Radio />}
                  onClick={() => onNavigateTab('gateway')}
                >
                  ফোন যোগ করুন
                </AdminActionButton>
              )}
            </div>
          ) : (
            <>
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="flex items-start gap-3 min-w-0">
                  <span className="w-10 h-10 rounded-xl icon-tile-teal flex items-center justify-center shrink-0">
                    <Smartphone className="w-5 h-5" />
                  </span>
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        data-no-translate="true"
                        data-testid="dashboard-last-phone-model"
                        className="text-base font-bold text-[#122622] truncate"
                      >
                        {lastGatewayPhone.model || lastGatewayPhone.deviceName}
                      </span>
                      {lastPhoneStatus && (
                        <span
                          data-testid="dashboard-last-phone-status"
                          className={getGatewayStatusPillClass(lastPhoneStatus)}
                        >
                          {lastPhoneStatus === 'online' ? (
                            <Wifi className="w-3 h-3" aria-hidden="true" />
                          ) : lastPhoneStatus === 'paused' ? (
                            <Pause className="w-3 h-3" aria-hidden="true" />
                          ) : lastPhoneStatus === 'disconnected' ? (
                            <Unplug className="w-3 h-3" aria-hidden="true" />
                          ) : (
                            <WifiOff className="w-3 h-3" aria-hidden="true" />
                          )}
                          {getGatewayDisplayStatusLabelBn(lastPhoneStatus)}
                        </span>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-[#5C6B66] tabular-nums">
                      <span className="inline-flex items-center gap-1">
                        <Clock className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                        শেষ সংযোগ: {formatRelativeLastSeenBn(lastPhoneSeenMs, nowMs)}
                      </span>
                      {lastPhoneSeenMs && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span>{formatGatewayDateTimeBn(lastPhoneSeenMs)}</span>
                        </>
                      )}
                      {lastGatewayPhone.androidVersion && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span data-no-translate="true">{lastGatewayPhone.androidVersion}</span>
                        </>
                      )}
                      {lastGatewayPhone.appVersion && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span data-no-translate="true">v{lastGatewayPhone.appVersion}</span>
                        </>
                      )}
                    </div>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  {actorSession.isOwner && cleanupPlan.removableCount > 0 && (
                    <AdminActionButton
                      variant="warning"
                      icon={<Trash2 />}
                      data-testid="dashboard-gateway-cleanup-btn"
                      onClick={() => setCleanupDialogOpen(true)}
                    >
                      পুরনো ফোনের ডেটা পরিষ্কার করুন ({formatNumber(cleanupPlan.removableCount)})
                    </AdminActionButton>
                  )}
                  {canActorAccessTab(actorSession, 'gateway') && (
                    <AdminActionButton
                      variant="secondary"
                      icon={<ArrowUpRight />}
                      onClick={() => onNavigateTab('gateway')}
                    >
                      গেটওয়ে ফোন
                    </AdminActionButton>
                  )}
                </div>
              </div>

              {/* SIMs + Bundle Remaining Strip */}
              <div className="pt-3 border-t border-[#EFE9DF] flex flex-wrap items-center justify-between gap-3 text-xs">
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-[#3B4B46] tabular-nums">
                  {lastPhoneHasSims ? (
                    (lastGatewayPhone.sims ?? []).map((sim) => (
                      <span key={`${sim.slot}-${sim.number}`} className="inline-flex items-center gap-1.5">
                        <strong className="text-[#1A2E2A]">SIM {formatNumber(sim.slot)}</strong>
                        <span data-no-translate="true">{sim.operator}</span>
                        <span className="font-mono text-[#5C6B66]">
                          {maskSimPhoneNumber(sim.number)}
                        </span>
                        <span className="font-bold brand-text">
                          {formatNumber(sim.bundleRemaining || 0)} SMS
                        </span>
                      </span>
                    ))
                  ) : (
                    <span className="text-[#5C6B66]">SIM তথ্য: —</span>
                  )}
                </div>

                <div className="font-semibold text-[#1A2E2A] tabular-nums shrink-0">
                  বান্ডেল বাকি:{' '}
                  <span className="font-bold brand-text">
                    {lastPhoneHasSims ? `${formatNumber(lastPhoneBundleRemaining)} SMS` : '—'}
                  </span>
                </div>
              </div>
            </>
          )}
        </div>
      </section>

      {/* Provider Mode Business Analytics Sections */}
      {!isSingleUser && (
        <>
          {/* 3. PLAN OVERVIEW + RECHARGE OVERVIEW (Asymmetric 7/5 Split) */}
          <section className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-stretch">
            {/* Plan Overview (7 cols) */}
            <div
              data-testid="dashboard-plan-overview"
              className="lg:col-span-7 card-surface p-5 sm:p-6 flex flex-col justify-between gap-4"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <h3 className="text-base font-bold text-[#122622]">প্ল্যান বিক্রি</h3>
                  <span className="text-xs font-semibold text-[#5C6B66] tabular-nums">
                    · {formatNumber(overview.planOverview.totalSalesCount)}টি · ৳
                    {formatBdtAmount(overview.planOverview.totalIncomeBdt)}
                  </span>
                </div>
                {canViewPayments && (
                  <AdminActionButton
                    variant="quiet"
                    icon={<ArrowUpRight />}
                    onClick={() => onNavigateTab('plan_payments')}
                  >
                    প্ল্যান হিসাব
                  </AdminActionButton>
                )}
              </div>

              {overview.planOverview.items.length === 0 ? (
                <div className="py-8 text-center text-sm font-semibold text-[#5C6B66]">
                  কোনো প্ল্যান পাওয়া যায়নি।
                </div>
              ) : (
                <div className="space-y-4">
                  {overview.planOverview.items.map((item) => (
                    <div
                      key={item.planKey}
                      data-testid={`dashboard-plan-row-${item.planId || item.planKey}`}
                      className="space-y-1.5"
                    >
                      <div className="flex flex-wrap items-baseline justify-between gap-2">
                        <div className="flex items-center gap-2 min-w-0">
                          <span
                            data-no-translate="true"
                            className="text-sm font-bold text-[#1A2E2A] truncate"
                          >
                            {item.planName}
                          </span>
                          {item.isTopSeller && (
                            <span className="text-xs font-bold text-[#9A5E06] shrink-0">
                              সর্বাধিক বিক্রি
                            </span>
                          )}
                        </div>
                        <div className="flex items-center gap-2.5 text-xs tabular-nums shrink-0">
                          <span className="text-[#5C6B66]">
                            {formatNumber(item.buyersCount)} ক্রেতা
                          </span>
                          <span aria-hidden="true" className="text-[#C8BFB2]">·</span>
                          <span className="text-sm font-bold text-[#1A2E2A]">
                            ৳{formatBdtAmount(item.incomeBdt)}
                          </span>
                        </div>
                      </div>

                      {/* Proportional Horizontal Bar */}
                      <div className="w-full h-2.5 rounded-full bg-[#EFE9DF] overflow-hidden">
                        <div
                          className={`h-full rounded-full transition-all duration-300 ${
                            item.isTopSeller ? 'bg-[#E9A426]' : 'bg-[#0E6B5C]'
                          }`}
                          style={{
                            width: `${item.salesCount > 0 ? Math.max(6, item.barPct) : 0}%`,
                          }}
                        />
                      </div>

                      {/* Renew / Upgrade / Downgrade counts */}
                      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-xs text-[#5C6B66] tabular-nums">
                        <span>নতুন {formatNumber(item.newCount)}</span>
                        <span aria-hidden="true">·</span>
                        <span>রিনিউ {formatNumber(item.renewCount)}</span>
                        <span aria-hidden="true">·</span>
                        <span>আপগ্রেড {formatNumber(item.upgradeCount)}</span>
                        <span aria-hidden="true">·</span>
                        <span>ডাউনগ্রেড {formatNumber(item.downgradeCount)}</span>
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {/* Totals footer */}
              <div className="pt-3 border-t border-[#EFE9DF] grid grid-cols-4 gap-2 text-center tabular-nums">
                <div>
                  <div className="text-[11px] font-semibold text-[#5C6B66]">নতুন</div>
                  <div className="text-sm font-bold text-[#1A2E2A]">
                    {formatNumber(overview.planOverview.countsByChangeType.new)}
                  </div>
                </div>
                <div>
                  <div className="text-[11px] font-semibold text-[#5C6B66]">রিনিউ</div>
                  <div className="text-sm font-bold text-[#0E6B5C]">
                    {formatNumber(overview.planOverview.countsByChangeType.renew)}
                  </div>
                </div>
                <div>
                  <div className="text-[11px] font-semibold text-[#5C6B66]">আপগ্রেড</div>
                  <div className="text-sm font-bold text-[#9A5E06]">
                    {formatNumber(overview.planOverview.countsByChangeType.upgrade)}
                  </div>
                </div>
                <div>
                  <div className="text-[11px] font-semibold text-[#5C6B66]">ডাউনগ্রেড</div>
                  <div className="text-sm font-bold text-[#5C6B66]">
                    {formatNumber(overview.planOverview.countsByChangeType.downgrade)}
                  </div>
                </div>
              </div>
            </div>

            {/* Recharge Overview (5 cols) */}
            <div
              data-testid="dashboard-recharge-overview"
              className="lg:col-span-5 card-surface overflow-hidden flex flex-col justify-between"
            >
              <div className="card-header-marigold px-5 py-3 flex items-center justify-between gap-2">
                <span className="text-sm font-bold text-[#122622]">রিচার্জ বিক্রি</span>
                {canViewPayments && (
                  <button
                    type="button"
                    onClick={() => onNavigateTab('recharge_payments')}
                    className="text-xs font-bold text-[#7A4B00] hover:underline inline-flex items-center gap-1 cursor-pointer"
                  >
                    রিচার্জ হিসাব
                    <ArrowUpRight className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>

              {/* Top-up vs Package split */}
              <div className="grid grid-cols-2 divide-x divide-[#ECE5DA]">
                <div className="p-5 space-y-1">
                  <div className="text-xs font-semibold text-[#5C6B66]">টপ-আপ</div>
                  <div
                    data-testid="dashboard-recharge-topup-income"
                    className="text-xl sm:text-2xl font-bold text-[#1A2E2A] tabular-nums"
                  >
                    ৳{formatBdtAmount(overview.rechargeOverview.topupIncomeBdt)}
                  </div>
                  <div className="text-xs text-[#5C6B66] tabular-nums">
                    {formatNumber(overview.rechargeOverview.topupCount)}টি ·{' '}
                    {formatNumber(overview.rechargeOverview.topupSmsSold)} SMS
                  </div>
                </div>

                <div className="p-5 space-y-1">
                  <div className="text-xs font-semibold text-[#5C6B66]">প্যাকেজ</div>
                  <div
                    data-testid="dashboard-recharge-package-income"
                    className="text-xl sm:text-2xl font-bold text-[#9A5E06] tabular-nums"
                  >
                    ৳{formatBdtAmount(overview.rechargeOverview.packageIncomeBdt)}
                  </div>
                  <div className="text-xs text-[#5C6B66] tabular-nums">
                    {formatNumber(overview.rechargeOverview.packageCount)}টি ·{' '}
                    {formatNumber(overview.rechargeOverview.packageSmsSold)} SMS
                  </div>
                </div>
              </div>

              {/* Best-selling package + Total SMS sold via recharge */}
              <div className="border-t border-[#ECE5DA] divide-y divide-[#ECE5DA] flex-1 flex flex-col justify-end">
                <div className="px-5 py-3.5 flex items-center justify-between gap-3">
                  <span className="text-xs font-semibold text-[#5C6B66]">সর্বাধিক বিক্রিত প্যাকেজ</span>
                  {overview.rechargeOverview.bestSellingPackage ? (
                    <div className="text-right min-w-0 tabular-nums">
                      <div
                        data-no-translate="true"
                        data-testid="dashboard-best-recharge-package"
                        className="text-sm font-bold text-[#1A2E2A] truncate"
                      >
                        {overview.rechargeOverview.bestSellingPackage.packageName}
                      </div>
                      <div className="text-xs text-[#5C6B66]">
                        {formatNumber(overview.rechargeOverview.bestSellingPackage.salesCount)}টি · ৳
                        {formatBdtAmount(overview.rechargeOverview.bestSellingPackage.incomeBdt)}
                      </div>
                    </div>
                  ) : (
                    <span
                      data-testid="dashboard-best-recharge-package"
                      className="text-sm font-bold text-[#5C6B66]"
                    >
                      —
                    </span>
                  )}
                </div>

                <div className="px-5 py-3.5 flex items-center justify-between gap-3 bg-[#FAF6F0]/50">
                  <span className="text-xs font-semibold text-[#5C6B66]">রিচার্জে মোট SMS বিক্রি</span>
                  <span
                    data-testid="dashboard-recharge-total-sms"
                    className="text-base font-bold brand-text tabular-nums"
                  >
                    {formatNumber(overview.rechargeOverview.totalSmsSold)} SMS
                  </span>
                </div>
              </div>
            </div>
          </section>

          {/* 4. TOP 5 BUYERS + RECENT PURCHASES FEED */}
          <section className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
            {/* Top 5 Buyers Ranked List (5 cols) */}
            <div
              data-testid="dashboard-top-buyers"
              className="lg:col-span-5 card-surface overflow-hidden"
            >
              <div className="px-5 py-4 border-b border-[#EFE9DF] flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Trophy className="w-4 h-4 text-[#E9A426] shrink-0" aria-hidden="true" />
                  <h3 className="text-base font-bold text-[#122622]">শীর্ষ ৫ ক্রেতা</h3>
                </div>
                {canViewCustomers && (
                  <button
                    type="button"
                    onClick={() => onNavigateTab('customers')}
                    className="text-xs font-bold brand-text hover:underline inline-flex items-center gap-1 cursor-pointer"
                  >
                    সব গ্রাহক
                    <ArrowUpRight className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>

              {overview.topBuyers.length === 0 ? (
                <div
                  data-testid="dashboard-top-buyers-empty"
                  className="p-8 text-center text-sm font-semibold text-[#5C6B66]"
                >
                  নির্বাচিত সময়ে কোনো সফল ক্রেতা নেই।
                </div>
              ) : (
                <ol className="divide-y divide-[#EFE9DF]">
                  {overview.topBuyers.map((buyer, index) => {
                    const canOpen = Boolean(buyer.userId && canViewCustomers);
                    const content = (
                      <>
                        <div className="flex items-start gap-3 min-w-0">
                          <span
                            className={`w-7 h-7 rounded-lg text-xs font-bold flex items-center justify-center shrink-0 tabular-nums ${
                              index === 0
                                ? 'bg-[#FEF3D9] text-[#8A5600]'
                                : 'bg-[#FAF6F0] text-[#5C6B66]'
                            }`}
                          >
                            {formatNumber(index + 1)}
                          </span>
                          <div className="min-w-0 space-y-0.5">
                            <div
                              data-no-translate="true"
                              className="text-sm font-bold text-[#1A2E2A] truncate"
                            >
                              {buyer.name}
                            </div>
                            <div
                              data-no-translate="true"
                              className="text-xs text-[#5C6B66] truncate"
                            >
                              {[buyer.phone, buyer.email].filter(Boolean).join(' · ') || '—'}
                            </div>
                            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-[#5C6B66] tabular-nums">
                              {buyer.currentPlanName && (
                                <span data-no-translate="true" className="font-semibold brand-text">
                                  {buyer.currentPlanName}
                                </span>
                              )}
                              {buyer.currentPlanName && <span aria-hidden="true">·</span>}
                              <span>
                                শেষ ক্রয়:{' '}
                                {buyer.lastPurchaseMs
                                  ? formatDateTime(new Date(buyer.lastPurchaseMs))
                                  : '—'}
                              </span>
                            </div>
                          </div>
                        </div>

                        <div className="text-right shrink-0 tabular-nums space-y-0.5">
                          <div className="text-sm font-bold text-[#122622]">
                            ৳{formatBdtAmount(buyer.totalPaidBdt)}
                          </div>
                          <div className="text-[11px] text-[#5C6B66]">
                            {formatNumber(buyer.purchaseCount)} বার
                          </div>
                        </div>
                      </>
                    );

                    return (
                      <li key={buyer.merchantKey}>
                        {canOpen ? (
                          <button
                            type="button"
                            onClick={() => buyer.userId && onOpenCustomer(buyer.userId)}
                            data-testid={`dashboard-top-buyer-${index}`}
                            className="w-full px-5 py-3.5 text-left flex items-start justify-between gap-3 hover:bg-[#FAF6F0]/70 transition-colors cursor-pointer"
                          >
                            {content}
                          </button>
                        ) : (
                          <div
                            data-testid={`dashboard-top-buyer-${index}`}
                            className="w-full px-5 py-3.5 flex items-start justify-between gap-3"
                          >
                            {content}
                          </div>
                        )}
                      </li>
                    );
                  })}
                </ol>
              )}
            </div>

            {/* Recent Purchases Feed (7 cols) */}
            <div
              data-testid="dashboard-recent-purchases"
              className="lg:col-span-7 card-surface overflow-hidden"
            >
              <div className="px-5 py-4 border-b border-[#EFE9DF] flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <ShoppingBag className="w-4 h-4 brand-text shrink-0" aria-hidden="true" />
                  <h3 className="text-base font-bold text-[#122622]">সাম্প্রতিক ক্রয়</h3>
                </div>
                <span className="text-xs font-semibold text-[#5C6B66] tabular-nums">
                  সর্বশেষ {formatNumber(overview.recentPurchases.length)}টি
                </span>
              </div>

              {overview.recentPurchases.length === 0 ? (
                <div
                  data-testid="dashboard-recent-purchases-empty"
                  className="p-8 text-center text-sm font-semibold text-[#5C6B66]"
                >
                  নির্বাচিত সময়ে কোনো ক্রয় রেকর্ড নেই।
                </div>
              ) : (
                <div className="divide-y divide-[#EFE9DF]">
                  {overview.recentPurchases.map((entry) => (
                    <div
                      key={`${entry.category}-${entry.id}`}
                      data-testid="dashboard-recent-purchase-row"
                      className="px-5 py-3.5 flex items-start justify-between gap-3"
                    >
                      <div className="min-w-0 space-y-1">
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                          <span
                            data-no-translate="true"
                            className="text-sm font-bold text-[#1A2E2A] truncate"
                          >
                            {entry.buyerName}
                          </span>
                          <span aria-hidden="true" className="text-[#C8BFB2]">·</span>
                          <span
                            data-no-translate="true"
                            className="text-xs font-semibold text-[#3B4B46]"
                          >
                            {entry.itemTitle}
                          </span>
                          <span className="text-xs font-semibold brand-text">
                            ({entry.categoryLabelBn} · {entry.itemMeta})
                          </span>
                        </div>
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-[#5C6B66] tabular-nums">
                          <span data-no-translate="true" className="truncate max-w-[220px]">
                            {entry.buyerContact}
                          </span>
                          <span aria-hidden="true">·</span>
                          <span>
                            {entry.dateMs ? formatDateTime(new Date(entry.dateMs)) : '—'}
                          </span>
                        </div>
                      </div>

                      <div className="text-right shrink-0 tabular-nums space-y-0.5">
                        <div className="text-sm font-bold text-[#122622]">
                          ৳{formatBdtAmount(entry.amountBdt)}
                        </div>
                        <div className={`text-xs ${getRecentStatusTextClass(entry.statusBucket)}`}>
                          {entry.statusLabelBn}
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </section>

          {/* 5. ABANDONED CHECKOUTS ("অসম্পূর্ণ অর্ডার") */}
          <section data-testid="dashboard-abandoned-checkouts" className="space-y-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2.5">
                <h3 className="text-base sm:text-lg font-bold text-[#122622]">অসম্পূর্ণ অর্ডার</h3>
                {overview.abandonedCheckouts.length > 0 && (
                  <span
                    data-testid="abandoned-checkouts-count-badge"
                    className="px-2.5 py-0.5 rounded-full bg-[#FEF3D9] text-[#8A5600] text-xs font-bold tabular-nums"
                  >
                    {formatNumber(overview.abandonedCheckouts.length)}
                  </span>
                )}
              </div>
            </div>

            {overview.abandonedCheckouts.length === 0 ? (
              <div
                data-testid="abandoned-checkouts-empty"
                className="card-surface p-8 text-center text-sm font-semibold text-[#5C6B66]"
              >
                কোনো অসম্পূর্ণ অর্ডার নেই।
              </div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {overview.abandonedCheckouts.map((item) => {
                  const isCopied = copiedAbandonedId === item.id;
                  const rawPurchase = purchaseById.get(item.id) ?? null;
                  const canMarkPaidHere = Boolean(
                    canManualMarkPaid && rawPurchase && isPurchaseManuallyMarkable(rawPurchase)
                  );
                  return (
                    <article
                      key={item.id}
                      data-testid={`abandoned-checkout-card-${item.id}`}
                      className="card-surface p-5 flex flex-col justify-between gap-4"
                    >
                      <div className="space-y-3">
                        <div className="flex items-start justify-between gap-3">
                          <div className="min-w-0 space-y-0.5">
                            <div
                              data-no-translate="true"
                              className="text-base font-bold text-[#122622] truncate"
                            >
                              {item.buyerName}
                            </div>
                            <div
                              data-no-translate="true"
                              className="text-xs text-[#5C6B66] truncate"
                            >
                              {[item.buyerPhone, item.buyerEmail].filter(Boolean).join(' · ') ||
                                'যোগাযোগের তথ্য নেই'}
                            </div>
                          </div>

                          <div className="text-right shrink-0 tabular-nums space-y-0.5">
                            <div className="text-base font-bold text-[#122622]">
                              ৳{formatBdtAmount(item.amountBdt)}
                            </div>
                            <div className="text-xs font-bold text-[#9B1C1C]">
                              {item.statusLabelBn}
                            </div>
                          </div>
                        </div>

                        <div className="pt-2.5 border-t border-[#EFE9DF] flex flex-wrap items-center justify-between gap-2 text-xs text-[#3B4B46] tabular-nums">
                          <span data-no-translate="true" className="font-semibold text-[#1A2E2A]">
                            {item.itemName}
                            {item.smsCount > 0 ? ` · ${formatNumber(item.smsCount)} SMS` : ''}
                          </span>
                          <span className="text-[#5C6B66]">
                            {item.startedAtMs ? formatDateTime(new Date(item.startedAtMs)) : '—'}
                          </span>
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-2 pt-1">
                        {canMarkPaidHere && rawPurchase && (
                          <AdminActionButton
                            variant="primary"
                            icon={<CheckCircle2 />}
                            data-testid={`abandoned-mark-paid-btn-${item.id}`}
                            onClick={() => setMarkPaidTarget(rawPurchase)}
                          >
                            পেইড চিহ্নিত
                          </AdminActionButton>
                        )}

                        <AdminActionButton
                          variant="secondary"
                          icon={isCopied ? <Check /> : <Copy />}
                          data-testid={`abandoned-copy-btn-${item.id}`}
                          onClick={() => void handleCopyAbandoned(item)}
                        >
                          {isCopied ? 'কপি হয়েছে' : 'তথ্য কপি করুন'}
                        </AdminActionButton>

                        {item.whatsappUrl && (
                          <a
                            href={item.whatsappUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            data-testid={`abandoned-whatsapp-btn-${item.id}`}
                            className={`admin-btn ${canMarkPaidHere ? 'admin-btn-secondary' : 'admin-btn-primary'}`}
                          >
                            <MessageCircle className="w-4 h-4 shrink-0" aria-hidden="true" />
                            <span>WhatsApp</span>
                          </a>
                        )}

                        {item.telUrl && (
                          <a
                            href={item.telUrl}
                            data-testid={`abandoned-call-btn-${item.id}`}
                            className="admin-btn admin-btn-secondary"
                          >
                            <Phone className="w-4 h-4 shrink-0" aria-hidden="true" />
                            <span>কল করুন</span>
                          </a>
                        )}

                        {!item.telUrl && item.buyerEmail && (
                          <a
                            href={`mailto:${item.buyerEmail}`}
                            data-testid={`abandoned-email-btn-${item.id}`}
                            className="admin-btn admin-btn-secondary"
                          >
                            <Mail className="w-4 h-4 shrink-0" aria-hidden="true" />
                            <span>ইমেইল</span>
                          </a>
                        )}
                      </div>
                    </article>
                  );
                })}
              </div>
            )}
          </section>
        </>
      )}

      {/* Old Excess Gateway Phone Data Cleanup Confirmation Dialog */}
      <AdminConfirmDialog
        open={cleanupDialogOpen}
        title="পুরনো ফোনের ডেটা পরিষ্কার করুন"
        tone="danger"
        loading={cleanupBusy}
        loadingLabel="পরিষ্কার হচ্ছে..."
        confirmLabel="হ্যাঁ, পরিষ্কার করুন"
        confirmTestId="confirm-gateway-cleanup-btn"
        onConfirm={() => void handleConfirmCleanup()}
        onClose={() => setCleanupDialogOpen(false)}
        description={
          <div className="space-y-2.5">
            <p>
              মোট{' '}
              <strong className="tabular-nums">
                {formatNumber(cleanupPlan.removableCount)}টি
              </strong>{' '}
              পুরনো ও ডুপ্লিকেট গেটওয়ে ফোনের রেকর্ড স্থায়ীভাবে মুছে ফেলা হবে।
            </p>
            {cleanupPlan.keepDevices.length > 0 && (
              <p className="text-xs text-[#4E5E59]">
                রাখা হবে ({formatNumber(cleanupPlan.keepDevices.length)}টি আসল ফোন):{' '}
                <strong data-no-translate="true" className="text-[#122622]">
                  {cleanupPlan.keepDevices
                    .map((d) => d.model || d.deviceName)
                    .join(', ')}
                </strong>
              </p>
            )}
            <p className="text-xs text-[#4E5E59]">
              বর্তমানে সংযুক্ত ফোন, SMS ইতিহাস, পেমেন্ট ও গ্রাহকের কোনো ডেটা মুছে ফেলা হবে না।
            </p>
          </div>
        }
      />

      {/* Manual Mark-Paid Modal for Abandoned Checkouts */}
      <AdminManualMarkPaidModal
        purchase={markPaidTarget}
        users={users}
        onClose={() => setMarkPaidTarget(null)}
        onShowToast={onShowToast}
      />
    </div>
  );
}
