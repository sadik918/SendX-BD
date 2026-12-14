import React, { useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  BatteryCharging,
  ChevronDown,
  ChevronUp,
  Clock,
  Radio,
  Signal,
  Smartphone,
  Wifi,
  WifiOff,
} from 'lucide-react';
import type {
  GatewayAlertRecord,
  GatewayDeviceRecord,
  OwnerAlertRecord,
  SimStockEntry,
  SmsMessageRecord,
} from '../../types/models';
import {
  computeGatewayHealthMetrics,
  formatRelativeLastSeenBn,
} from '../../utils/adminTabHelpers';
import type { AdminTabId } from '../../utils/portalRules';
import { formatNumber } from '../../utils/smsUtils';
import { usePreferences } from '../PreferencesContext';

interface AdminGatewayHealthProps {
  devices: GatewayDeviceRecord[];
  messages: SmsMessageRecord[];
  simStockEntries: SimStockEntry[];
  gatewayAlerts: GatewayAlertRecord[];
  ownerAlerts: OwnerAlertRecord[];
  nowMs: number;
  onNavigateTab: (tab: AdminTabId) => void;
}

export function AdminGatewayHealth({
  devices,
  messages,
  simStockEntries,
  gatewayAlerts,
  ownerAlerts,
  nowMs,
  onNavigateTab,
}: AdminGatewayHealthProps) {
  const { tr, formatDateTime } = usePreferences();
  const [collapsedIds, setCollapsedIds] = useState<Record<string, boolean>>({});

  const summary = useMemo(
    () =>
      computeGatewayHealthMetrics({
        devices,
        messages,
        simStockEntries,
        gatewayAlerts,
        ownerAlerts,
        nowMs,
      }),
    [devices, messages, simStockEntries, gatewayAlerts, ownerAlerts, nowMs]
  );

  const togglePhone = (deviceId: string) => {
    setCollapsedIds((prev) => ({ ...prev, [deviceId]: !prev[deviceId] }));
  };

  return (
    <div className="space-y-6" data-testid="admin-gateway-health-view">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="space-y-0.5">
          <h1 className="text-2xl sm:text-3xl font-bold text-[#122622]">
            {tr('গেটওয়ে হেলথ', 'Gateway Health')}
          </h1>
          <p className="text-xs sm:text-sm text-[#4E5E59]">
            {tr(
              'প্রতিটি ফোন ও SIM-এর বাস্তব ডেলিভারি হার, বান্ডেল অবশিষ্ট দিন ও অফলাইন ইতিহাস',
              'Live per-phone and per-SIM delivery rates, remaining bundle forecast, and offline history'
            )}
          </p>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => onNavigateTab('gateway')}
            className="min-h-[42px] px-4 py-2 rounded-xl border border-[#D8D1C5] bg-white text-sm font-semibold text-[#122622] hover:bg-[#FAF6F0] inline-flex items-center gap-1.5 cursor-pointer"
          >
            <Smartphone className="w-4 h-4 brand-text" />
            {tr('গেটওয়ে ফোন', 'Gateway Phone')}
          </button>
          <button
            type="button"
            onClick={() => onNavigateTab('simstock')}
            className="min-h-[42px] px-4 py-2 rounded-xl brand-bg text-white text-sm font-semibold inline-flex items-center gap-1.5 cursor-pointer"
          >
            <Radio className="w-4 h-4" />
            {tr('SIM স্টক', 'SIM Stock')}
          </button>
        </div>
      </div>

      {/* Top Operational Health Strip (Single-level surface, divided columns) */}
      <section className="card-surface border border-[#ECE5DA] bg-white divide-y sm:divide-y-0 sm:divide-x divide-[#ECE5DA] grid grid-cols-1 sm:grid-cols-3">
        <div className="p-5 space-y-1">
          <div className="text-xs font-semibold text-[#5A6A65] flex items-center gap-1.5">
            <Wifi className="w-3.5 h-3.5 brand-text" />
            <span>{tr('অনলাইন গেটওয়ে ফোন', 'Online Gateway Phones')}</span>
          </div>
          <div className="text-2xl sm:text-3xl font-bold text-[#122622] tabular-nums">
            {formatNumber(summary.onlinePhonesCount)} / {formatNumber(summary.totalActivePhonesCount)}
          </div>
          <div className="text-xs text-[#5A6A65]">
            {summary.totalActivePhonesCount === 0
              ? tr('কোনো ফোন যুক্ত নেই', 'No phones paired')
              : summary.onlinePhonesCount === summary.totalActivePhonesCount
                ? tr('সব ফোন সচল আছে', 'All paired phones online')
                : tr('কিছু ফোন অফলাইন আছে', 'Some phones are offline')}
          </div>
        </div>

        <div className="p-5 space-y-1">
          <div className="text-xs font-semibold text-[#5A6A65] flex items-center gap-1.5">
            <Activity className="w-3.5 h-3.5 brand-text" />
            <span>{tr('সামগ্রিক ডেলিভারি হার', 'Overall Delivery Rate')}</span>
          </div>
          <div className="text-2xl sm:text-3xl font-bold text-[#122622] tabular-nums">
            {summary.overallDeliveryRatePct !== null ? `${summary.overallDeliveryRatePct}%` : '—'}
          </div>
          <div className="text-xs text-[#5A6A65] tabular-nums">
            {summary.overallDeliveryRatePct !== null
              ? `${tr('সফল', 'Sent')}: ${formatNumber(summary.totalSentAndDelivered)} · ${tr('ব্যর্থ', 'Failed')}: ${formatNumber(summary.totalFailed)}`
              : tr('এখনও কোনো SMS পাঠানো হয়নি', 'No SMS sent yet')}
          </div>
        </div>

        <div className="p-5 space-y-1">
          <div className="text-xs font-semibold text-[#5A6A65] flex items-center gap-1.5">
            <Signal className="w-3.5 h-3.5 text-[#E9A426]" />
            <span>{tr('মোট SIM বান্ডেল বাকি', 'Total SIM Bundle Remaining')}</span>
          </div>
          <div className="text-2xl sm:text-3xl font-bold text-[#122622] tabular-nums">
            {summary.bundleHasSyncedData ? formatNumber(summary.totalSimBundleRemaining) : '—'}
          </div>
          <div className="text-xs text-[#5A6A65]">
            {summary.bundleHasSyncedData
              ? summary.bundleAnyPhoneOnline
                ? tr('ফোন থেকে sync করা', 'Synced from phone')
                : tr(
                    `শেষ sync: ${formatRelativeLastSeenBn(summary.bundleLastSyncedMs, nowMs)}, ফোন অফলাইন`,
                    `Last sync: ${formatRelativeLastSeenBn(summary.bundleLastSyncedMs, nowMs)}, phone offline`
                  )
              : tr('ফোন থেকে sync হয়নি', 'Not synced from phone yet')}
          </div>
        </div>
      </section>

      {/* Main Content Split: Per-Phone Telemetry Matrix + Offline History Timeline */}
      <div className="grid grid-cols-1 xl:grid-cols-3 gap-6 items-start">
        {/* Left/Center 2 Cols: Per-Phone & Per-SIM Matrix */}
        <section className="xl:col-span-2 space-y-4">
          <h2 className="text-base font-bold text-[#122622]">
            {tr('ফোন ও SIM ভিত্তিক পারফরম্যান্স', 'Per-Phone & Per-SIM Performance')}
          </h2>

          {summary.phones.length === 0 ? (
            <div className="card-surface border border-[#ECE5DA] bg-white p-8 text-center space-y-3">
              <div className="w-12 h-12 rounded-2xl bg-[#FAF6F0] border border-[#E8E2D9] flex items-center justify-center mx-auto text-[#4E5E59]">
                <Smartphone className="w-6 h-6" />
              </div>
              <div className="text-base font-bold text-[#122622]">
                {tr('কোনো গেটওয়ে ফোন যুক্ত নেই', 'No Gateway Phones Connected')}
              </div>
              <p className="text-sm text-[#5A6A65] max-w-md mx-auto">
                {tr(
                  'অ্যান্ড্রয়েড গেটওয়ে ফোন পেয়ার করলে এখানে প্রতিটি SIM-এর ডেলিভারি হার, বান্ডেল অবশিষ্ট দিন ও নেটওয়ার্ক হেলথ দেখা যাবে।',
                  'Pair your Android gateway phone to inspect live delivery rates, remaining bundle days, and network telemetry for every SIM.'
                )}
              </p>
              <button
                type="button"
                onClick={() => onNavigateTab('gateway')}
                className="min-h-[42px] px-4 py-2 rounded-xl brand-bg text-white text-sm font-semibold inline-flex items-center gap-1.5 cursor-pointer"
              >
                {tr('গেটওয়ে ফোন যুক্ত করুন', 'Pair Gateway Phone')}
                <ArrowRight className="w-4 h-4" />
              </button>
            </div>
          ) : (
            <div className="space-y-4">
              {summary.phones.map((phone) => {
                const isCollapsed = Boolean(collapsedIds[phone.deviceId]);
                return (
                  <div
                    key={phone.deviceId}
                    className="card-surface border border-[#ECE5DA] bg-white overflow-hidden"
                  >
                    {/* Phone Header Row */}
                    <button
                      type="button"
                      onClick={() => togglePhone(phone.deviceId)}
                      className="w-full px-5 py-4 flex flex-wrap items-center justify-between gap-3 text-left hover:bg-[#FAF6F0]/60 transition-colors cursor-pointer"
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        <span
                          className={`w-2.5 h-2.5 rounded-full shrink-0 ${
                            phone.online
                              ? phone.paused
                                ? 'bg-[#E9A426]'
                                : 'bg-[#0E6B5C]'
                              : 'bg-[#B42318]'
                          }`}
                          aria-hidden="true"
                        />
                        <div className="min-w-0">
                          <div className="font-bold text-base text-[#122622] truncate" data-no-translate="true">
                            {phone.deviceName}
                          </div>
                          <div className="text-xs text-[#5A6A65] flex flex-wrap items-center gap-x-2 gap-y-0.5 tabular-nums">
                            <span className={phone.online ? 'text-[#0E6B5C] font-semibold' : 'text-[#B42318] font-semibold'}>
                              {phone.online
                                ? phone.paused
                                  ? tr('অনলাইন (বিরতি)', 'Online (Paused)')
                                  : tr('অনলাইন', 'Online')
                                : tr('অফলাইন', 'Offline')}
                            </span>
                            <span>·</span>
                            <span>
                              {tr('শেষ সংকেত:', 'Last seen:')} {formatRelativeLastSeenBn(phone.lastSeenMs, nowMs)}
                            </span>
                            {phone.batteryPct !== null && (
                              <>
                                <span>·</span>
                                <span className="inline-flex items-center gap-1">
                                  <BatteryCharging className="w-3.5 h-3.5" />
                                  {phone.batteryPct}%
                                </span>
                              </>
                            )}
                            {phone.networkType && (
                              <>
                                <span>·</span>
                                <span>{phone.networkType}</span>
                              </>
                            )}
                          </div>
                        </div>
                      </div>

                      <div className="flex items-center gap-4 text-xs tabular-nums">
                        <div className="text-right">
                          <div className="text-[#5A6A65]">{tr('ডেলিভারি হার', 'Delivery Rate')}</div>
                          <div className="font-bold text-sm text-[#122622]">
                            {phone.deliveryRatePct !== null ? `${phone.deliveryRatePct}%` : '—'}
                          </div>
                        </div>
                        <div className="text-right">
                          <div className="text-[#5A6A65]">{tr('সফল / ব্যর্থ', 'Sent / Failed')}</div>
                          <div className="font-bold text-sm text-[#122622]">
                            {formatNumber(phone.sentCount)} /{' '}
                            <span className={phone.failedCount > 0 ? 'text-[#B42318]' : ''}>
                              {formatNumber(phone.failedCount)}
                            </span>
                          </div>
                        </div>
                        {isCollapsed ? (
                          <ChevronDown className="w-4 h-4 text-[#5A6A65]" />
                        ) : (
                          <ChevronUp className="w-4 h-4 text-[#5A6A65]" />
                        )}
                      </div>
                    </button>

                    {/* Per-SIM Breakdown Table */}
                    {!isCollapsed && (
                      <div className="border-t border-[#ECE5DA]">
                        {phone.sims.length === 0 ? (
                          <div className="px-5 py-4 text-xs text-[#5A6A65]">
                            {tr(
                              'এই ফোন থেকে এখনও কোনো SIM তথ্য রিপোর্ট হয়নি।',
                              'No SIM telemetry reported from this phone yet.'
                            )}
                          </div>
                        ) : (
                          <div className="overflow-x-auto">
                            <table className="w-full text-left text-xs sm:text-sm">
                              <thead>
                                <tr className="bg-[#FAF6F0] text-[#4E5E59] text-xs border-b border-[#ECE5DA]">
                                  <th className="py-2.5 px-4 font-semibold">{tr('SIM ও অপারেটর', 'SIM & Operator')}</th>
                                  <th className="py-2.5 px-3 font-semibold text-right">{tr('পাঠানো', 'Sent')}</th>
                                  <th className="py-2.5 px-3 font-semibold text-right">{tr('ব্যর্থ', 'Failed')}</th>
                                  <th className="py-2.5 px-3 font-semibold text-right">{tr('ডেলিভারি %', 'Rate')}</th>
                                  <th className="py-2.5 px-3 font-semibold text-right">{tr('বান্ডেল বাকি', 'Remaining')}</th>
                                  <th className="py-2.5 px-4 font-semibold text-right">{tr('সম্ভাব্য দিন বাকি', 'Est. Days Left')}</th>
                                </tr>
                              </thead>
                              <tbody className="divide-y divide-[#F0EAE1] tabular-nums">
                                {phone.sims.map((sim) => (
                                  <tr key={sim.simKey} className="hover:bg-[#FAF6F0]/40">
                                    <td className="py-3 px-4">
                                      <div className="font-mono font-semibold text-[#122622]" data-no-translate="true">
                                        {sim.simNumber}
                                      </div>
                                      <div className="text-[11px] text-[#5A6A65]">
                                        SIM {sim.slotIndex + 1} · {sim.operator}
                                        {sim.expiryDate ? ` · ${tr('মেয়াদ', 'Exp')}: ${sim.expiryDate}` : ''}
                                      </div>
                                    </td>
                                    <td className="py-3 px-3 text-right font-semibold text-[#122622]">
                                      {formatNumber(sim.sentCount)}
                                    </td>
                                    <td className={`py-3 px-3 text-right font-semibold ${sim.failedCount > 0 ? 'text-[#B42318]' : 'text-[#5A6A65]'}`}>
                                      {formatNumber(sim.failedCount)}
                                    </td>
                                    <td className="py-3 px-3 text-right font-semibold text-[#0E6B5C]">
                                      {sim.deliveryRatePct !== null ? `${sim.deliveryRatePct}%` : '—'}
                                    </td>
                                    <td className="py-3 px-3 text-right font-semibold text-[#122622]">
                                      {sim.bundleRemaining !== null ? formatNumber(sim.bundleRemaining) : '—'}
                                    </td>
                                    <td className="py-3 px-4 text-right">
                                      {sim.estimatedDaysLeft !== null ? (
                                        <span
                                          className={`font-semibold ${
                                            sim.estimatedDaysLeft <= 3
                                              ? 'text-[#B42318]'
                                              : sim.estimatedDaysLeft <= 7
                                                ? 'text-[#9A6700]'
                                                : 'text-[#0E6B5C]'
                                          }`}
                                        >
                                          ~{formatNumber(sim.estimatedDaysLeft)} {tr('দিন', 'days')}
                                        </span>
                                      ) : (
                                        <span className="text-xs text-[#6B7A75]">
                                          {tr('পর্যাপ্ত ডেটা নেই', 'Insufficient data')}
                                        </span>
                                      )}
                                    </td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </section>

        {/* Right Col: Chronological Offline & Alert History Timeline */}
        <section className="space-y-4">
          <h2 className="text-base font-bold text-[#122622]">
            {tr('অফলাইন ও বান্ডেল অ্যালার্ট ইতিহাস', 'Offline & Bundle Alert History')}
          </h2>

          <div className="card-surface border border-[#ECE5DA] bg-white p-5">
            {summary.timeline.length === 0 ? (
              <div className="py-8 text-center space-y-2">
                <WifiOff className="w-7 h-7 text-[#6B7A75] mx-auto opacity-60" />
                <div className="text-sm font-semibold text-[#122622]">
                  {tr('কোনো অফলাইন বা বান্ডেল অ্যালার্ট রেকর্ড নেই', 'No offline or bundle alerts logged')}
                </div>
                <p className="text-xs text-[#5A6A65]">
                  {tr(
                    'ফোন অফলাইন হলে বা SIM বান্ডেল কমে গেলে এখানে সময়ানুক্রমিক ইতিহাস দেখা যাবে।',
                    'Chronological offline incidents and low-bundle warnings will appear here.'
                  )}
                </p>
              </div>
            ) : (
              <ol className="space-y-4">
                {summary.timeline.map((ev) => (
                  <li key={ev.id} className="flex items-start gap-3 pb-3.5 border-b border-[#F0EAE1] last:border-b-0 last:pb-0">
                    <span
                      className={`mt-1 w-2 h-2 rounded-full shrink-0 ${
                        ev.severity === 'critical'
                          ? 'bg-[#B42318]'
                          : ev.severity === 'warning'
                            ? 'bg-[#E9A426]'
                            : 'bg-[#0E6B5C]'
                      }`}
                      aria-hidden="true"
                    />
                    <div className="min-w-0 space-y-0.5 flex-1">
                      <div className="text-xs font-bold text-[#122622] flex items-center gap-1.5">
                        {ev.severity === 'critical' && (
                          <AlertTriangle className="w-3.5 h-3.5 text-[#B42318] shrink-0" />
                        )}
                        <span className="truncate">{ev.titleBn}</span>
                      </div>
                      <p className="text-xs text-[#4E5E59] leading-relaxed">{ev.messageBn}</p>
                      <div className="text-[11px] text-[#6B7A75] flex items-center gap-1.5 tabular-nums pt-0.5">
                        <Clock className="w-3 h-3 shrink-0" />
                        <span>{ev.timestampMs ? formatDateTime(ev.timestampMs) : tr('চলমান', 'Live')}</span>
                        {ev.deviceName && (
                          <>
                            <span>·</span>
                            <span data-no-translate="true">{ev.deviceName}</span>
                          </>
                        )}
                      </div>
                    </div>
                  </li>
                ))}
              </ol>
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
