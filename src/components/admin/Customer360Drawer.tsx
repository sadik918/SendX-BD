import React, { useEffect, useMemo, useState } from 'react';
import {
  CheckCircle2,
  Clock,
  Globe,
  KeyRound,
  LifeBuoy,
  Link2,
  Mail,
  MessageSquare,
  PlusCircle,
  Power,
  ReceiptText,
  Sliders,
  X,
  XCircle,
} from 'lucide-react';
import type {
  ApiKeyRecord,
  LedgerEntry,
  SmsMessageRecord,
  SupportTicketRecord,
  UserProfile,
  WebsiteRecord,
} from '../../types/models';
import { buildCustomer7DayUsageSeries } from '../../utils/adminTabHelpers';
import { formatLinkedProvidersSummaryBn } from '../../utils/checkoutRecoveryRules';
import { formatDateOnly, formatDateTime, formatNumber } from '../../utils/smsUtils';
import { usePreferences } from '../PreferencesContext';

export interface Customer360Details {
  ledger: LedgerEntry[];
  messages: SmsMessageRecord[];
  websites: WebsiteRecord[];
  apiKey: ApiKeyRecord | null;
}

interface Customer360DrawerProps {
  customer: UserProfile | null;
  details: Customer360Details | null;
  loading: boolean;
  supportTickets: SupportTicketRecord[];
  canAdjustBalance: boolean;
  canManageAbuse: boolean;
  canToggleStatus: boolean;
  toggling: boolean;
  onClose: () => void;
  onOpenAdjust: (customer: UserProfile) => void;
  onOpenLimits: (customer: UserProfile) => void;
  onOpenAssistEmail?: (customer: UserProfile) => void;
  onToggleStatus: (customer: UserProfile) => void;
}

type DrawerSection = 'websites' | 'messages' | 'tickets' | 'ledger';

export function Customer360Drawer({
  customer,
  details,
  loading,
  supportTickets,
  canAdjustBalance,
  canManageAbuse,
  canToggleStatus,
  toggling,
  onClose,
  onOpenAdjust,
  onOpenLimits,
  onOpenAssistEmail,
  onToggleStatus,
}: Customer360DrawerProps) {
  const { tr } = usePreferences();
  const [section, setSection] = useState<DrawerSection>('websites');

  useEffect(() => {
    if (!customer) return;
    setSection('websites');
  }, [customer?.uid]);

  useEffect(() => {
    if (!customer) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [customer, onClose]);

  const customerTickets = useMemo(() => {
    if (!customer) return [];
    return supportTickets.filter((t) => t.userId === customer.uid);
  }, [customer, supportTickets]);

  const usageSeries = useMemo(() => {
    return buildCustomer7DayUsageSeries(details?.messages ?? []);
  }, [details?.messages]);

  const usageStats = useMemo(() => {
    const msgs = details?.messages ?? [];
    let sent = 0;
    let pending = 0;
    let failed = 0;
    for (const m of msgs) {
      if (m.status === 'sent' || m.status === 'delivered') sent += 1;
      else if (m.status === 'pending') pending += 1;
      else if (m.status === 'failed') failed += 1;
    }
    const ledgerCredits = (details?.ledger ?? [])
      .filter((l) => l.type === 'credit')
      .reduce((sum, l) => sum + (l.amount || 0), 0);
    const total7d = usageSeries.reduce((sum, p) => sum + p.total, 0);
    const max7d = usageSeries.reduce((max, p) => Math.max(max, p.total), 0);
    return { sent, pending, failed, ledgerCredits, total7d, max7d };
  }, [details, usageSeries]);

  if (!customer) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end"
      role="dialog"
      aria-modal="true"
      aria-label={`${customer.name} — Customer 360`}
      data-testid="customer-360-drawer"
    >
      {/* Backdrop */}
      <button
        type="button"
        aria-label={tr('প্যানেল বন্ধ করুন', 'Close drawer')}
        onClick={onClose}
        className="fixed inset-0 bg-[#122622]/45 backdrop-blur-[1px] cursor-pointer"
      />

      {/* Slide-over panel */}
      <div className="relative z-10 w-full max-w-2xl h-full bg-white border-l border-[#E8E2D9] shadow-2xl flex flex-col overflow-hidden">
        {/* Top Header */}
        <div className="px-5 py-4 border-b border-[#ECE5DA] bg-[#FAF6F0]/70 flex items-start justify-between gap-3 shrink-0">
          <div className="min-w-0 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <h2
                data-no-translate="true"
                className="text-lg font-bold text-[#122622] truncate"
              >
                {customer.name}
              </h2>
              <span
                className={`text-xs font-bold ${
                  customer.isActive ? 'text-[#0E6B5C]' : 'text-[#9B1C1C]'
                }`}
              >
                {customer.isActive ? tr('● সক্রিয়', '● Active') : tr('● বন্ধ', '● Inactive')}
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-[#5A6A65]">
              <span data-no-translate="true" className="truncate">
                {customer.email}
              </span>
              {customer.phone ? (
                <span data-no-translate="true" className="font-mono tabular-nums">
                  {customer.phone}
                </span>
              ) : null}
              <span>
                {tr('প্ল্যান:', 'Plan:')}{' '}
                <strong className="text-[#122622]">
                  {customer.planName || tr('নির্ধারিত নয়', 'None')}
                </strong>
              </span>
              {customer.createdAt && (
                <span className="tabular-nums">
                  {tr('যোগদান:', 'Joined:')} {formatDateOnly(customer.createdAt)}
                </span>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[11px] text-[#4E5E59] pt-0.5">
              <span className="inline-flex items-center gap-1 font-semibold text-[#0E6B5C]">
                <Link2 className="w-3 h-3" />
                {tr('যুক্ত লগইন:', 'Sign-in:')}{' '}
                <span data-no-translate="true">
                  {formatLinkedProvidersSummaryBn(customer.linkedProviders, customer.googleEmail)}
                </span>
              </span>
              {customer.pendingEmailChange && (
                <span className="px-2 py-0.5 rounded bg-[#FFF8EB] border border-[#F3D79B] text-[#7A4F00] font-semibold">
                  {tr('অপেক্ষমাণ ইমেইল:', 'Pending email:')}{' '}
                  <span data-no-translate="true" className="font-mono">
                    {customer.pendingEmailChange}
                  </span>
                </span>
              )}
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label={tr('বন্ধ করুন', 'Close')}
            className="min-h-[40px] min-w-[40px] rounded-xl border border-[#E5DED3] bg-white text-[#4E5E59] hover:text-[#122622] hover:bg-[#FAF6F0] flex items-center justify-center shrink-0 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Quick Actions Bar */}
        {(canAdjustBalance || canManageAbuse || canToggleStatus) && (
          <div className="px-5 py-2.5 border-b border-[#F0EAE1] bg-white flex flex-wrap items-center gap-2 shrink-0">
            {canAdjustBalance && (
              <button
                type="button"
                onClick={() => onOpenAdjust(customer)}
                className="min-h-[36px] px-3 py-1.5 rounded-lg bg-[#0E6B5C] hover:bg-[#0B564A] text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
              >
                <PlusCircle className="w-3.5 h-3.5" />
                {tr('ব্যালেন্স সমন্বয়', 'Adjust Balance')}
              </button>
            )}
            {canManageAbuse && (
              <button
                type="button"
                onClick={() => onOpenLimits(customer)}
                className="min-h-[36px] px-3 py-1.5 rounded-lg border border-[#D8D1C5] hover:bg-[#FAF6F0] text-xs font-semibold text-[#122622] inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Sliders className="w-3.5 h-3.5" />
                {tr('লিমিট সেটিংস', 'Limits')}
              </button>
            )}
            {onOpenAssistEmail && (canToggleStatus || canAdjustBalance) && (
              <button
                type="button"
                onClick={() => onOpenAssistEmail(customer)}
                data-testid="drawer-assist-email-btn"
                className="min-h-[36px] px-3 py-1.5 rounded-lg border border-[#D8D1C5] hover:bg-[#FAF6F0] text-xs font-semibold text-[#122622] inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Mail className="w-3.5 h-3.5 text-[#0E6B5C]" />
                {tr('ইমেইল পরিবর্তন সহায়তা', 'Assist Email Change')}
              </button>
            )}
            {canToggleStatus && (
              <button
                type="button"
                disabled={toggling}
                onClick={() => onToggleStatus(customer)}
                className={`min-h-[36px] px-3 py-1.5 rounded-lg border text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50 ${
                  customer.isActive
                    ? 'border-[#F0C8C8] text-[#9B1C1C] hover:bg-[#FDF2F2]'
                    : 'border-[#0E6B5C]/30 text-[#0E6B5C] hover:bg-[#EEF6F4]'
                }`}
              >
                <Power className="w-3.5 h-3.5" />
                {customer.isActive
                  ? tr('অ্যাকাউন্ট বন্ধ করুন', 'Deactivate')
                  : tr('অ্যাকাউন্ট চালু করুন', 'Activate')}
              </button>
            )}
          </div>
        )}

        {/* Scrollable Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-5">
          {/* 4-stat Balance / Usage Strip */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <div className="rounded-xl border border-[#ECE5DA] bg-[#FAF6F0]/60 p-3">
              <div className="text-[11px] font-semibold text-[#5A6A65]">
                {tr('বর্তমান ব্যালেন্স', 'Current Balance')}
              </div>
              <div className="text-lg font-bold text-[#0E6B5C] tabular-nums mt-0.5">
                {formatNumber(customer.smsBalance)} SMS
              </div>
            </div>

            <div className="rounded-xl border border-[#ECE5DA] bg-[#FAF6F0]/60 p-3">
              <div className="text-[11px] font-semibold text-[#5A6A65]">
                {tr('মোট ক্রেডিট (সাম্প্রতিক)', 'Recent Credits')}
              </div>
              <div className="text-lg font-bold text-[#122622] tabular-nums mt-0.5">
                {loading ? '…' : formatNumber(usageStats.ledgerCredits)}
              </div>
            </div>

            <div className="rounded-xl border border-[#ECE5DA] bg-[#FAF6F0]/60 p-3">
              <div className="text-[11px] font-semibold text-[#5A6A65]">
                {tr('সফল SMS', 'Sent SMS')}
              </div>
              <div className="text-lg font-bold text-[#122622] tabular-nums mt-0.5">
                {loading ? '…' : formatNumber(usageStats.sent)}
              </div>
            </div>

            <div className="rounded-xl border border-[#ECE5DA] bg-[#FAF6F0]/60 p-3">
              <div className="text-[11px] font-semibold text-[#5A6A65]">
                {tr('অপেক্ষমাণ / ব্যর্থ', 'Pending / Failed')}
              </div>
              <div className="text-lg font-bold tabular-nums mt-0.5">
                {loading ? (
                  '…'
                ) : (
                  <>
                    <span className="text-[#8A5A00]">{formatNumber(usageStats.pending)}</span>
                    <span className="text-[#9AA8A3] mx-1">/</span>
                    <span className="text-[#9B1C1C]">{formatNumber(usageStats.failed)}</span>
                  </>
                )}
              </div>
            </div>
          </div>

          {/* 7-Day SMS Usage Bar Chart */}
          <section className="rounded-2xl border border-[#ECE5DA] bg-white p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-bold text-[#122622]">
                {tr('গত ৭ দিনের SMS ব্যবহার', '7-Day SMS Usage')}
              </h3>
              <span className="text-xs text-[#5A6A65] tabular-nums">
                {tr('মোট ৭ দিনে:', '7-day total:')}{' '}
                <strong className="text-[#122622]">{formatNumber(usageStats.total7d)}</strong>
              </span>
            </div>

            {loading ? (
              <div className="h-28 flex items-center justify-center text-xs text-[#5A6A65]">
                {tr('তথ্য লোড হচ্ছে...', 'Loading usage data...')}
              </div>
            ) : usageStats.total7d === 0 ? (
              <div className="rounded-xl bg-[#FAF6F0] px-4 py-6 text-center text-xs text-[#5A6A65]">
                {tr(
                  'গত ৭ দিনে এই গ্রাহকের কোনো SMS পাঠানো হয়নি।',
                  'No SMS sent by this customer in the last 7 days.'
                )}
              </div>
            ) : (
              <div className="space-y-2">
                <div className="grid grid-cols-7 gap-2 items-end h-28 pt-4">
                  {usageSeries.map((day) => {
                    const heightPct =
                      usageStats.max7d > 0
                        ? Math.max(day.total > 0 ? 12 : 4, Math.round((day.total / usageStats.max7d) * 100))
                        : 4;
                    const failedRatio = day.total > 0 ? (day.failed / day.total) * 100 : 0;
                    return (
                      <div key={day.dateKey} className="flex flex-col items-center gap-1 h-full justify-end">
                        <span className="text-[10px] font-semibold text-[#4E5E59] tabular-nums">
                          {day.total > 0 ? formatNumber(day.total) : '0'}
                        </span>
                        <div
                          className="w-full max-w-[32px] rounded-t-md bg-[#E8EFEA] overflow-hidden flex flex-col justify-end"
                          style={{ height: `${heightPct}%` }}
                          title={`${day.dateKey}: ${day.sent} sent, ${day.failed} failed`}
                        >
                          {day.failed > 0 && (
                            <div
                              className="w-full bg-[#C83E3E]"
                              style={{ height: `${Math.max(15, failedRatio)}%` }}
                            />
                          )}
                          {day.sent > 0 && (
                            <div className="w-full flex-1 bg-[#0E6B5C]" />
                          )}
                        </div>
                        <span className="text-[10px] text-[#5A6A65] tabular-nums">
                          {day.labelShort}
                        </span>
                      </div>
                    );
                  })}
                </div>
                <div className="flex items-center justify-end gap-4 text-[11px] text-[#5A6A65]">
                  <span className="inline-flex items-center gap-1.5">
                    <span className="w-2.5 h-2.5 rounded-xs bg-[#0E6B5C]" />
                    {tr('সফল', 'Sent')}
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <span className="w-2.5 h-2.5 rounded-xs bg-[#C83E3E]" />
                    {tr('ব্যর্থ', 'Failed')}
                  </span>
                </div>
              </div>
            )}
          </section>

          {/* Segmented Tabs inside Drawer */}
          <div className="border-b border-[#ECE5DA] flex items-center gap-1 overflow-x-auto">
            {(
              [
                {
                  id: 'websites',
                  label: tr('ওয়েবসাইট ও API Key', 'Websites & API Key'),
                  icon: Globe,
                  count: details?.websites.length ?? 0,
                },
                {
                  id: 'messages',
                  label: tr('সাম্প্রতিক SMS', 'Recent SMS'),
                  icon: MessageSquare,
                  count: details?.messages.length ?? 0,
                },
                {
                  id: 'tickets',
                  label: tr('সাপোর্ট টিকেট', 'Support Tickets'),
                  icon: LifeBuoy,
                  count: customerTickets.length,
                },
                {
                  id: 'ledger',
                  label: tr('ওয়ালেট লেজার', 'Wallet Ledger'),
                  icon: ReceiptText,
                  count: details?.ledger.length ?? 0,
                },
              ] as const
            ).map((tab) => {
              const Icon = tab.icon;
              const active = section === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setSection(tab.id)}
                  className={`min-h-[40px] px-3 py-2 text-xs font-semibold inline-flex items-center gap-1.5 border-b-2 whitespace-nowrap cursor-pointer transition-colors ${
                    active
                      ? 'border-[#0E6B5C] text-[#0E6B5C]'
                      : 'border-transparent text-[#5A6A65] hover:text-[#122622]'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" />
                  <span>{tab.label}</span>
                  <span className="tabular-nums opacity-75">({formatNumber(tab.count)})</span>
                </button>
              );
            })}
          </div>

          {/* Section Content */}
          {loading && section !== 'tickets' ? (
            <div className="py-10 text-center text-sm text-[#5A6A65]">
              {tr('লোড হচ্ছে...', 'Loading...')}
            </div>
          ) : section === 'websites' ? (
            <div className="space-y-4">
              {/* Masked API Key Block */}
              <div className="rounded-xl border border-[#ECE5DA] bg-[#FAF6F0]/60 p-4 space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-xs font-bold text-[#122622]">
                    <KeyRound className="w-4 h-4 text-[#0E6B5C]" />
                    {tr('লাইভ API Key', 'Live API Key')}
                  </div>
                  {details?.apiKey ? (
                    <span className="text-xs font-bold text-[#0E6B5C]">
                      {tr('সংরক্ষিত', 'Saved')}
                    </span>
                  ) : (
                    <span className="text-xs text-[#5A6A65]">
                      {tr('তৈরি হয়নি', 'Not generated')}
                    </span>
                  )}
                </div>
                {details?.apiKey ? (
                  <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                    <code
                      data-no-translate="true"
                      className="text-xs font-mono text-[#1A2421] bg-white border border-[#E5DED3] rounded-lg px-2.5 py-1.5"
                    >
                      {details.apiKey.maskedKey}
                    </code>
                    <span className="text-[11px] text-[#5A6A65]">
                      {tr(
                        'নিরাপত্তার জন্য সম্পূর্ণ Key গোপন রাখা হয়েছে।',
                        'Full key is hidden for security.'
                      )}
                    </span>
                  </div>
                ) : (
                  <p className="text-xs text-[#5A6A65]">
                    {tr(
                      'এই গ্রাহক এখনো কোনো API Key তৈরি করেননি।',
                      'This customer has not created an API key yet.'
                    )}
                  </p>
                )}
              </div>

              {/* Websites List */}
              <div className="space-y-2">
                <h4 className="text-xs font-bold text-[#4E5E59] uppercase tracking-wide">
                  {tr('সংযুক্ত ওয়েবসাইট', 'Connected Websites')}
                </h4>
                {!details || details.websites.length === 0 ? (
                  <div className="rounded-xl border border-dashed border-[#DFD7CB] p-5 text-center text-xs text-[#5A6A65]">
                    {tr('কোনো ওয়েবসাইট যুক্ত করা হয়নি।', 'No websites connected yet.')}
                  </div>
                ) : (
                  <div className="divide-y divide-[#F0EAE1] rounded-xl border border-[#ECE5DA] bg-white overflow-hidden">
                    {details.websites.map((site) => (
                      <div
                        key={site.id}
                        className="px-4 py-3 flex flex-wrap items-center justify-between gap-2 text-xs"
                      >
                        <div className="min-w-0">
                          <div data-no-translate="true" className="font-bold text-[#122622] truncate">
                            {site.name}
                          </div>
                          <div data-no-translate="true" className="text-[#5A6A65] font-mono truncate">
                            {site.domain}
                          </div>
                        </div>
                        <span className="font-semibold text-[#0E6B5C] tabular-nums">
                          {site.createdAt ? formatDateOnly(site.createdAt) : tr('সংযুক্ত', 'Connected')}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          ) : section === 'messages' ? (
            !details || details.messages.length === 0 ? (
              <div className="rounded-xl border border-dashed border-[#DFD7CB] p-6 text-center text-xs text-[#5A6A65]">
                {tr('কোনো SMS ইতিহাস নেই।', 'No SMS history yet.')}
              </div>
            ) : (
              <div className="border border-[#ECE5DA] rounded-xl overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-[#FAF6F0] text-[#4E5E59] border-b border-[#ECE5DA]">
                    <tr>
                      <th className="px-3 py-2 font-semibold">{tr('নম্বর', 'Recipient')}</th>
                      <th className="px-3 py-2 font-semibold">{tr('বার্তা', 'Message')}</th>
                      <th className="px-3 py-2 font-semibold text-right">{tr('পার্ট', 'Parts')}</th>
                      <th className="px-3 py-2 font-semibold">{tr('অবস্থা', 'Status')}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#F0EAE1]">
                    {details.messages.slice(0, 30).map((m) => (
                      <tr key={m.id}>
                        <td className="px-3 py-2 font-mono tabular-nums whitespace-nowrap">
                          {m.recipient}
                        </td>
                        <td
                          data-no-translate="true"
                          className="px-3 py-2 text-[#2A3A35] break-words max-w-[240px]"
                        >
                          {m.text}
                        </td>
                        <td className="px-3 py-2 text-right tabular-nums">{m.parts}</td>
                        <td className="px-3 py-2 whitespace-nowrap">
                          {m.status === 'sent' || m.status === 'delivered' ? (
                            <span className="inline-flex items-center gap-1 font-semibold text-[#0E6B5C]">
                              <CheckCircle2 className="w-3.5 h-3.5" />
                              {tr('পাঠানো হয়েছে', 'Sent')}
                            </span>
                          ) : m.status === 'failed' ? (
                            <span className="inline-flex items-center gap-1 font-semibold text-[#9B1C1C]">
                              <XCircle className="w-3.5 h-3.5" />
                              {tr('ব্যর্থ', 'Failed')}
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 font-semibold text-[#8A5A00]">
                              <Clock className="w-3.5 h-3.5" />
                              {tr('অপেক্ষমাণ', 'Pending')}
                            </span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )
          ) : section === 'tickets' ? (
            customerTickets.length === 0 ? (
              <div className="rounded-xl border border-dashed border-[#DFD7CB] p-6 text-center text-xs text-[#5A6A65]">
                {tr('এই গ্রাহকের কোনো সাপোর্ট টিকেট নেই।', 'No support tickets for this customer.')}
              </div>
            ) : (
              <div className="divide-y divide-[#F0EAE1] rounded-xl border border-[#ECE5DA] bg-white overflow-hidden">
                {customerTickets.map((tk) => (
                  <div key={tk.id} className="p-3.5 space-y-1 text-xs">
                    <div className="flex items-center justify-between gap-2">
                      <span data-no-translate="true" className="font-bold text-[#122622]">
                        {tk.subject}
                      </span>
                      <span
                        className={`font-semibold ${
                          tk.status === 'closed'
                            ? 'text-[#5A6A65]'
                            : tk.status === 'replied'
                              ? 'text-[#0E6B5C]'
                              : 'text-[#8A5A00]'
                        }`}
                      >
                        {tk.status === 'open'
                          ? tr('খোলা', 'Open')
                          : tk.status === 'replied'
                            ? tr('উত্তর দেওয়া হয়েছে', 'Replied')
                            : tr('বন্ধ', 'Closed')}
                      </span>
                    </div>
                    {tk.lastMessagePreview && (
                      <p data-no-translate="true" className="text-[#4E5E59] line-clamp-2">
                        {tk.lastMessagePreview}
                      </p>
                    )}
                    <div className="text-[11px] text-[#7A8A85] tabular-nums">
                      {formatDateTime(tk.updatedAt ?? tk.createdAt)} ·{' '}
                      {formatNumber(tk.messageCount)} {tr('বার্তা', 'messages')}
                    </div>
                  </div>
                ))}
              </div>
            )
          ) : !details || details.ledger.length === 0 ? (
            <div className="rounded-xl border border-dashed border-[#DFD7CB] p-6 text-center text-xs text-[#5A6A65]">
              {tr('কোনো ওয়ালেট লেনদেন নেই।', 'No wallet transactions yet.')}
            </div>
          ) : (
            <div className="border border-[#ECE5DA] rounded-xl overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-[#FAF6F0] text-[#4E5E59] border-b border-[#ECE5DA]">
                  <tr>
                    <th className="px-3 py-2 font-semibold">{tr('তারিখ', 'Date')}</th>
                    <th className="px-3 py-2 font-semibold">{tr('কারণ', 'Reason')}</th>
                    <th className="px-3 py-2 font-semibold text-right">{tr('পরিমাণ', 'Amount')}</th>
                    <th className="px-3 py-2 font-semibold text-right">{tr('ব্যালেন্স', 'Balance')}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#F0EAE1]">
                  {details.ledger.map((l) => (
                    <tr key={l.id}>
                      <td className="px-3 py-2 text-[#5A6A65] tabular-nums whitespace-nowrap">
                        {formatDateTime(l.createdAt)}
                      </td>
                      <td data-no-translate="true" className="px-3 py-2 text-[#1A2421]">
                        {l.reason}
                      </td>
                      <td
                        className={`px-3 py-2 text-right font-bold tabular-nums whitespace-nowrap ${
                          l.type === 'credit' ? 'text-[#0E6B5C]' : 'text-[#9B1C1C]'
                        }`}
                      >
                        {l.type === 'credit' ? '+' : '-'}
                        {formatNumber(l.amount)}
                      </td>
                      <td className="px-3 py-2 text-right tabular-nums">
                        {formatNumber(l.balanceAfter)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
