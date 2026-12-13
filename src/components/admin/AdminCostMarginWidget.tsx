import React, { useMemo } from 'react';
import { ArrowUpRight, Calculator, TrendingUp } from 'lucide-react';
import type { PlanRecord, PurchaseRecord, SimStockEntry } from '../../types/models';
import { computeLiveCostMarginMetrics } from '../../utils/adminTabHelpers';
import type { AdminTabId } from '../../utils/portalRules';
import { formatNumber } from '../../utils/smsUtils';
import { usePreferences } from '../PreferencesContext';

interface AdminCostMarginWidgetProps {
  simStockEntries: SimStockEntry[];
  purchases: PurchaseRecord[];
  plans: PlanRecord[];
  isSingleUser: boolean;
  onNavigateTab: (tab: AdminTabId) => void;
}

function formatBdtDecimal(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return '—';
  return `৳${value.toFixed(2)}`;
}

export function AdminCostMarginWidget({
  simStockEntries,
  purchases,
  plans,
  isSingleUser,
  onNavigateTab,
}: AdminCostMarginWidgetProps) {
  const { tr } = usePreferences();

  const metrics = useMemo(
    () =>
      computeLiveCostMarginMetrics({
        simStockEntries,
        purchases,
        plans,
      }),
    [simStockEntries, purchases, plans]
  );

  const clampedBarPct =
    metrics.marginPct !== null ? Math.max(0, Math.min(100, metrics.marginPct)) : 0;

  return (
    <section
      className="card-surface border border-[#ECE5DA] bg-white overflow-hidden"
      data-testid="admin-cost-margin-widget"
    >
      <div className="px-5 py-3.5 border-b border-[#F0EAE1] flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Calculator className="w-4 h-4 brand-text shrink-0" />
          <h2 className="text-sm sm:text-base font-bold text-[#122622]">
            {isSingleUser
              ? tr('প্রতি SMS খরচ (লাইভ)', 'Live SMS Cost Tracker')
              : tr('SMS খরচ ও মার্জিন (লাইভ)', 'Live SMS Cost & Margin')}
          </h2>
        </div>

        <div className="flex items-center gap-3 text-xs font-semibold">
          <button
            type="button"
            onClick={() => onNavigateTab('simstock')}
            className="brand-text hover:underline inline-flex items-center gap-1 cursor-pointer"
          >
            {tr('SIM স্টক', 'SIM Stock')}
            <ArrowUpRight className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => onNavigateTab('profit')}
            className="text-[#4E5E59] hover:text-[#122622] hover:underline inline-flex items-center gap-1 cursor-pointer"
          >
            {isSingleUser ? tr('খরচের রিপোর্ট', 'Cost Report') : tr('লাভের হিসাব', 'Profit Report')}
            <ArrowUpRight className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      <div
        className={`grid grid-cols-1 ${
          isSingleUser ? 'sm:grid-cols-2' : 'md:grid-cols-3'
        } divide-y md:divide-y-0 md:divide-x divide-[#F0EAE1]`}
      >
        {/* 1. Avg Cost per SMS */}
        <div className="p-5 space-y-1.5">
          <div className="text-xs font-medium text-[#5A6A65]">
            {tr('গড় খরচ / SMS', 'Avg Cost / SMS')}
          </div>
          <div className="text-2xl font-bold text-[#122622] tabular-nums">
            {formatBdtDecimal(metrics.avgCostPerSmsBdt)}
          </div>
          <div className="text-xs text-[#6B7A75] tabular-nums">
            {metrics.avgCostPerSmsBdt !== null
              ? `${tr('মোট ব্যয়', 'Total spend')}: ৳${formatNumber(metrics.totalSimSpendBdt)} · ${formatNumber(metrics.totalSimSmsBought)} SMS`
              : tr(
                  'SIM স্টকে বান্ডেল মূল্য যোগ করলে খরচ হিসাব হবে',
                  'Add SIM bundle purchase prices to compute cost'
                )}
          </div>
        </div>

        {/* 2. Avg Revenue per SMS (Provider Mode) OR Total SIM Spend (Single-User) */}
        {isSingleUser ? (
          <div className="p-5 space-y-1.5">
            <div className="text-xs font-medium text-[#5A6A65]">
              {tr('মোট নথিভুক্ত SIM ব্যয়', 'Total Recorded SIM Spend')}
            </div>
            <div className="text-2xl font-bold text-[#122622] tabular-nums">
              {metrics.totalSimSpendBdt > 0 ? `৳${formatNumber(metrics.totalSimSpendBdt)}` : '—'}
            </div>
            <div className="text-xs text-[#6B7A75]">
              {metrics.totalSimSmsBought > 0
                ? `${formatNumber(metrics.totalSimSmsBought)} ${tr('টি বান্ডেল SMS কেনা হয়েছে', 'bundle SMS purchased')}`
                : tr('কোনো বান্ডেল খরচ নথিভুক্ত নেই', 'No bundle spend recorded yet')}
            </div>
          </div>
        ) : (
          <>
            <div className="p-5 space-y-1.5">
              <div className="text-xs font-medium text-[#5A6A65]">
                {tr('গড় বিক্রয়মূল্য / SMS', 'Avg Revenue / SMS')}
              </div>
              <div className="text-2xl font-bold text-[#122622] tabular-nums">
                {formatBdtDecimal(metrics.avgRevenuePerSmsBdt)}
              </div>
              <div className="text-xs text-[#6B7A75] tabular-nums">
                {metrics.revenueSource === 'paid_purchases'
                  ? `${tr('পেইড বিক্রয়', 'Paid sales')}: ৳${formatNumber(metrics.totalPaidRevenueBdt)} · ${formatNumber(metrics.totalPaidSmsSold)} SMS`
                  : metrics.revenueSource === 'active_plans'
                    ? tr('সক্রিয় প্ল্যান রেট অনুযায়ী (এখনও পেইড বিক্রয় নেই)', 'Based on active plan pricing (no paid sales yet)')
                    : tr('প্ল্যান বা পেমেন্ট ডেটা নেই', 'No plan or payment data yet')}
              </div>
            </div>

            {/* 3. Live Margin */}
            <div className="p-5 space-y-2">
              <div className="flex items-center justify-between gap-2 text-xs font-medium text-[#5A6A65]">
                <span className="inline-flex items-center gap-1">
                  <TrendingUp className="w-3.5 h-3.5 brand-text" />
                  {tr('প্রতি SMS নিট মার্জিন', 'Net Margin / SMS')}
                </span>
                {metrics.marginPct !== null && (
                  <span
                    className={`font-bold tabular-nums ${
                      metrics.marginPct >= 30
                        ? 'text-[#0E6B5C]'
                        : metrics.marginPct >= 0
                          ? 'text-[#9A6700]'
                          : 'text-[#B42318]'
                    }`}
                  >
                    {metrics.marginPct}%
                  </span>
                )}
              </div>

              <div
                className={`text-2xl font-bold tabular-nums ${
                  metrics.marginPerSmsBdt === null
                    ? 'text-[#122622]'
                    : metrics.marginPerSmsBdt >= 0
                      ? 'text-[#0E6B5C]'
                      : 'text-[#B42318]'
                }`}
              >
                {formatBdtDecimal(metrics.marginPerSmsBdt)}
              </div>

              {metrics.marginPct !== null ? (
                <div className="h-2 rounded-full bg-[#EFE9DF] overflow-hidden">
                  <div
                    className={`h-full rounded-full transition-all ${
                      metrics.marginPct >= 30
                        ? 'bg-[#0E6B5C]'
                        : metrics.marginPct >= 0
                          ? 'bg-[#E9A426]'
                          : 'bg-[#B42318]'
                    }`}
                    style={{ width: `${clampedBarPct}%` }}
                  />
                </div>
              ) : (
                <div className="text-xs text-[#6B7A75]">
                  {tr(
                    'মার্জিন দেখতে SIM খরচ ও প্ল্যান মূল্য উভয়ই প্রয়োজন',
                    'Requires both SIM bundle cost and plan/sales data'
                  )}
                </div>
              )}
            </div>
          </>
        )}
      </div>
    </section>
  );
}
