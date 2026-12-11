import React, { useEffect, useState } from 'react';
import { Clock, Eye, PlusCircle, Power, ShieldAlert, Sliders, Users } from 'lucide-react';
import {
  adminAdjustCustomerBalance,
  fetchAdminAbuseCustomersUsageApi,
  fetchAdminAbuseSettingsApi,
  fetchCustomerDetailsForAdmin,
  recordAdminAuditApi,
  saveAdminCustomerAbuseLimitsApi,
  toggleCustomerActiveStatus,
  type AdminCustomerAbuseUsageResponse,
} from '../../services/firestoreService';
import type {
  ApiKeyRecord,
  GlobalAbuseSettings,
  LedgerEntry,
  PlanRecord,
  SmsMessageRecord,
  UserProfile,
  WebsiteRecord,
} from '../../types/models';
import { DEFAULT_GLOBAL_ABUSE_SETTINGS } from '../../utils/prompt08Rules';
import { formatDateOnly, formatDateTime, formatNumber } from '../../utils/smsUtils';
import { Modal } from '../Modal';

interface AdminCustomersProps {
  adminUid: string;
  customers: UserProfile[];
  plans: PlanRecord[];
  inspectUserId?: string | null;
  onClearInspectUser?: () => void;
}

export function AdminCustomers({
  adminUid,
  customers,
  plans,
  inspectUserId = null,
  onClearInspectUser,
}: AdminCustomersProps) {
  const [selectedCustomer, setSelectedCustomer] = useState<UserProfile | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [details, setDetails] = useState<{
    ledger: LedgerEntry[];
    messages: SmsMessageRecord[];
    websites: WebsiteRecord[];
    apiKey: ApiKeyRecord | null;
  } | null>(null);

  // Balance adjustment popup
  const [adjustTarget, setAdjustTarget] = useState<UserProfile | null>(null);
  const [adjustType, setAdjustType] = useState<'credit' | 'debit'>('credit');
  const [adjustAmount, setAdjustAmount] = useState('');
  const [adjustReason, setAdjustReason] = useState('');
  const [adjustPlanId, setAdjustPlanId] = useState<string>('');
  const [adjustSaving, setAdjustSaving] = useState(false);
  const [adjustError, setAdjustError] = useState<string | null>(null);

  const [togglingUid, setTogglingUid] = useState<string | null>(null);

  // Prompt 08: Per-customer abuse usage & limits override
  const [abuseData, setAbuseData] = useState<AdminCustomerAbuseUsageResponse>({
    usageByUser: {},
    overridesByUser: {},
  });
  const [globalAbuse, setGlobalAbuse] = useState<Omit<GlobalAbuseSettings, 'updatedAt'>>({
    ...DEFAULT_GLOBAL_ABUSE_SETTINGS,
  });
  const [limitTarget, setLimitTarget] = useState<UserProfile | null>(null);
  const [limitMaxCampaignDaily, setLimitMaxCampaignDaily] = useState(0);
  const [limitMaxRecipients, setLimitMaxRecipients] = useState(0);
  const [limitMaxIdenticalHourly, setLimitMaxIdenticalHourly] = useState(0);
  const [limitMaxOtpDaily, setLimitMaxOtpDaily] = useState(0);
  const [limitUnlimited, setLimitUnlimited] = useState(false);
  const [confirmUnlimitedChecked, setConfirmUnlimitedChecked] = useState(false);
  const [limitTrusted, setLimitTrusted] = useState(false);
  const [limitSuspended, setLimitSuspended] = useState(false);
  const [limitSuspendReason, setLimitSuspendReason] = useState('');
  const [limitSaving, setLimitSaving] = useState(false);
  const [limitError, setLimitError] = useState<string | null>(null);

  const reloadAbuseData = async () => {
    try {
      const [uRes, gRes] = await Promise.all([
        fetchAdminAbuseCustomersUsageApi(),
        fetchAdminAbuseSettingsApi(),
      ]);
      setAbuseData(uRes);
      setGlobalAbuse(gRes);
    } catch {
      // Non-fatal
    }
  };

  useEffect(() => {
    void reloadAbuseData();
  }, []);

  const openCustomerDetails = async (customer: UserProfile) => {
    setSelectedCustomer(customer);
    setDetails(null);
    setDetailLoading(true);
    try {
      const data = await fetchCustomerDetailsForAdmin(customer.uid);
      setDetails(data);
    } finally {
      setDetailLoading(false);
    }
  };

  useEffect(() => {
    if (!inspectUserId) return;
    const match = customers.find((c) => c.uid === inspectUserId);
    if (match) {
      void openCustomerDetails(match);
      onClearInspectUser?.();
    }
  }, [inspectUserId, customers]);

  const openLimitModal = (customer: UserProfile) => {
    const ov = abuseData.overridesByUser[customer.uid];
    setLimitTarget(customer);
    setLimitMaxCampaignDaily(ov?.maxCampaignPartsPerDay ?? 0);
    setLimitMaxRecipients(ov?.maxRecipientsPerCampaign ?? 0);
    setLimitMaxIdenticalHourly(ov?.maxIdenticalCampaignPerHour ?? 0);
    setLimitMaxOtpDaily(ov?.maxOtpPartsPerDay ?? 0);
    setLimitUnlimited(Boolean(ov?.unlimited));
    setConfirmUnlimitedChecked(Boolean(ov?.unlimited));
    setLimitTrusted(Boolean(ov?.isTrustedCustomer));
    setLimitSuspended(Boolean(ov?.sendingSuspended));
    setLimitSuspendReason(ov?.sendingSuspendedReasonBn ?? '');
    setLimitError(null);
  };

  const handleSaveLimitModal = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!limitTarget) return;
    setLimitError(null);
    if (limitUnlimited && !confirmUnlimitedChecked) {
      setLimitError('সীমাহীন সীমা চালু করতে নিচের নিশ্চিতকরণ চেকবক্সে টিক দিন।');
      return;
    }
    setLimitSaving(true);
    try {
      await saveAdminCustomerAbuseLimitsApi(limitTarget.uid, {
        maxCampaignPartsPerDay: Math.max(0, Math.floor(limitMaxCampaignDaily || 0)),
        maxRecipientsPerCampaign: Math.max(0, Math.floor(limitMaxRecipients || 0)),
        maxIdenticalCampaignPerHour: Math.max(0, Math.floor(limitMaxIdenticalHourly || 0)),
        maxOtpPartsPerDay: Math.max(0, Math.floor(limitMaxOtpDaily || 0)),
        unlimited: limitUnlimited,
        isTrustedCustomer: limitTrusted,
        sendingSuspended: limitSuspended,
        sendingSuspendedReasonBn: limitSuspended ? limitSuspendReason.trim() || null : null,
      });
      await reloadAbuseData();
      setLimitTarget(null);
    } catch (err) {
      setLimitError(err instanceof Error ? err.message : 'সীমা সংরক্ষণ করা যায়নি।');
    } finally {
      setLimitSaving(false);
    }
  };

  const openAdjustModal = (customer: UserProfile) => {
    setAdjustTarget(customer);
    setAdjustType('credit');
    setAdjustAmount('');
    setAdjustReason('');
    setAdjustPlanId(customer.planId ?? '');
    setAdjustError(null);
  };

  const handleAdjustSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!adjustTarget) return;
    setAdjustError(null);

    const amountNum = Number(adjustAmount);
    if (!Number.isFinite(amountNum) || amountNum <= 0) {
      setAdjustError('সঠিক SMS সংখ্যা লিখুন।');
      return;
    }
    if (!adjustReason.trim()) {
      setAdjustError('লেনদেনের কারণ লেখা বাধ্যতামূলক।');
      return;
    }

    const pickedPlan = plans.find((p) => p.id === adjustPlanId) ?? null;

    setAdjustSaving(true);
    try {
      await adminAdjustCustomerBalance({
        adminUid,
        targetUserId: adjustTarget.uid,
        type: adjustType,
        amount: Math.floor(amountNum),
        reason: adjustReason.trim(),
        assignPlan: pickedPlan ? { id: pickedPlan.id, name: pickedPlan.name } : null,
      });
      void recordAdminAuditApi({
        category: 'money',
        action: 'wallet_adjustment',
        detailBn: `${adjustTarget.name}-এর ওয়ালেটে ${adjustType === 'credit' ? '+' : '-'}${Math.floor(amountNum)} SMS সমন্বয়`,
        reason: adjustReason.trim(),
        targetId: adjustTarget.uid,
      });
      setAdjustTarget(null);
    } catch (err) {
      setAdjustError(err instanceof Error ? err.message : 'ব্যালেন্স আপডেট করা যায়নি।');
    } finally {
      setAdjustSaving(false);
    }
  };

  const handleToggleActive = async (customer: UserProfile) => {
    setTogglingUid(customer.uid);
    try {
      const nextActive = !customer.isActive;
      await toggleCustomerActiveStatus(customer.uid, nextActive);
      void recordAdminAuditApi({
        category: 'customer',
        action: 'customer_status_toggle',
        detailBn: `${customer.name}-এর অ্যাকাউন্ট ${nextActive ? 'সক্রিয়' : 'নিষ্ক্রিয়'} করা হয়েছে`,
        targetId: customer.uid,
      });
    } finally {
      setTogglingUid(null);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-2xl sm:text-3xl font-bold text-[#122622]">গ্রাহক তালিকা</h1>
        <span className="text-sm font-medium text-[#5A6A65] tabular-nums">
          মোট গ্রাহক: {formatNumber(customers.length)}
        </span>
      </div>

      {customers.length === 0 ? (
        <div className="card-surface p-8 border border-[#ECE5DA] text-center space-y-2">
          <div className="w-11 h-11 rounded-2xl bg-[#EEF6F4] text-[#0E6B5C] mx-auto flex items-center justify-center">
            <Users className="w-5 h-5" />
          </div>
          <p className="text-base font-semibold text-[#122622]">এখনও কোনো গ্রাহক নিবন্ধন করেনি</p>
        </div>
      ) : (
        <div className="card-surface border border-[#ECE5DA] overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="bg-[#FAF6F0] text-[#4E5E59] border-b border-[#ECE5DA]">
                <tr>
                  <th className="px-4 py-3 font-semibold">নাম ও ইমেইল</th>
                  <th className="px-4 py-3 font-semibold">প্ল্যান</th>
                  <th className="px-4 py-3 font-semibold text-right">ব্যালেন্স</th>
                  <th className="px-4 py-3 font-semibold text-right">পাঠানো</th>
                  <th className="px-4 py-3 font-semibold">যোগদানের তারিখ</th>
                  <th className="px-4 py-3 font-semibold">অবস্থা</th>
                  <th className="px-4 py-3 font-semibold text-right">অ্যাকশন</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#F0EAE1]">
                {customers.map((cust) => {
                  const ov = abuseData.overridesByUser[cust.uid];
                  const usage = abuseData.usageByUser[cust.uid] ?? {
                    campaignPartsToday: 0,
                    otpPartsToday: 0,
                  };
                  return (
                    <tr key={cust.uid} className="hover:bg-[#FAF6F0]/50">
                      <td className="px-4 py-3">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="font-semibold text-[#122622]">{cust.name}</span>
                          {ov?.isTrustedCustomer && (
                            <span className="px-1.5 py-0.5 rounded bg-[#EEF6F4] text-[#0E6B5C] text-[10px] font-bold">
                              বিশ্বস্ত
                            </span>
                          )}
                          {ov?.unlimited && (
                            <span className="px-1.5 py-0.5 rounded bg-[#FFF3DC] text-[#8A5A00] text-[10px] font-bold">
                              সীমাহীন
                            </span>
                          )}
                          {ov?.sendingSuspended && (
                            <span className="px-1.5 py-0.5 rounded bg-[#FDF2F2] text-[#9B1C1C] text-[10px] font-bold">
                              প্রেরণ স্থগিত
                            </span>
                          )}
                        </div>
                        <div className="text-xs text-[#5A6A65]">{cust.email}</div>
                        <div className="text-[11px] text-[#6B7A75] tabular-nums mt-0.5">
                          আজ: ক্যাম্পেইন {formatNumber(usage.campaignPartsToday)} · OTP{' '}
                          {formatNumber(usage.otpPartsToday)}
                        </div>
                      </td>
                      <td className="px-4 py-3 text-[#2A3A35] whitespace-nowrap">
                        {cust.planName ?? 'কোনো প্ল্যান নেই'}
                      </td>
                      <td className="px-4 py-3 text-right font-bold text-[#0E6B5C] tabular-nums whitespace-nowrap">
                        {formatNumber(cust.smsBalance)} SMS
                      </td>
                      <td className="px-4 py-3 text-right tabular-nums text-[#4E5E59]">
                        {formatNumber(cust.totalSent)}
                      </td>
                      <td className="px-4 py-3 text-xs text-[#5A6A65] tabular-nums whitespace-nowrap">
                        {formatDateOnly(cust.createdAt)}
                      </td>
                      <td className="px-4 py-3 whitespace-nowrap">
                        <span
                          className={`text-xs font-semibold ${
                            cust.isActive ? 'text-[#0E6B5C]' : 'text-[#9B1C1C]'
                          }`}
                        >
                          {cust.isActive ? 'সক্রিয়' : 'নিষ্ক্রিয়'}
                        </span>
                      </td>
                      <td className="px-4 py-3">
                        <div className="flex items-center justify-end gap-1.5">
                          <button
                            type="button"
                            onClick={() => void openCustomerDetails(cust)}
                            aria-label={`${cust.name} বিস্তারিত দেখুন`}
                            className="min-h-[38px] px-2.5 py-1.5 rounded-lg border border-[#D8D1C5] text-xs font-semibold text-[#2A3A35] inline-flex items-center gap-1 hover:bg-[#FAF6F0] whitespace-nowrap cursor-pointer"
                          >
                            <Eye className="w-3.5 h-3.5" />
                            বিস্তারিত
                          </button>
                          <button
                            type="button"
                            onClick={() => openLimitModal(cust)}
                            aria-label={`${cust.name} সীমা ও অবস্থা`}
                            className="min-h-[38px] px-2.5 py-1.5 rounded-lg border border-[#D8D1C5] text-xs font-semibold text-[#122622] inline-flex items-center gap-1 hover:bg-[#FAF6F0] whitespace-nowrap cursor-pointer"
                          >
                            <Sliders className="w-3.5 h-3.5" />
                            সীমা
                          </button>
                          <button
                            type="button"
                            onClick={() => openAdjustModal(cust)}
                            aria-label={`${cust.name} ব্যালেন্স সমন্বয়`}
                            className="min-h-[38px] px-2.5 py-1.5 rounded-lg bg-[#EEF6F4] text-xs font-semibold text-[#0E6B5C] inline-flex items-center gap-1 hover:bg-[#DDF0EB] whitespace-nowrap cursor-pointer"
                          >
                            <PlusCircle className="w-3.5 h-3.5" />
                            ব্যালেন্স
                          </button>
                          <button
                            type="button"
                            disabled={togglingUid === cust.uid}
                            onClick={() => void handleToggleActive(cust)}
                            aria-label={cust.isActive ? `${cust.name} নিষ্ক্রিয় করুন` : `${cust.name} সক্রিয় করুন`}
                            className={`min-h-[38px] px-2.5 py-1.5 rounded-lg text-xs font-semibold inline-flex items-center gap-1 whitespace-nowrap cursor-pointer ${
                              cust.isActive
                                ? 'text-[#9B1C1C] hover:bg-[#FDF2F2]'
                                : 'text-[#0E6B5C] hover:bg-[#EEF6F4]'
                            }`}
                          >
                            <Power className="w-3.5 h-3.5" />
                            {cust.isActive ? 'নিষ্ক্রিয়' : 'সক্রিয়'}
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Read-Only Customer Detail Popup */}
      <Modal
        open={Boolean(selectedCustomer)}
        title={selectedCustomer ? `${selectedCustomer.name} — বিস্তারিত` : ''}
        onClose={() => setSelectedCustomer(null)}
        maxWidthClass="max-w-2xl"
      >
        {selectedCustomer && (
          <div className="space-y-6">
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-sm">
              <div className="rounded-xl bg-[#FAF6F0] p-3">
                <div className="text-xs text-[#5A6A65]">ব্যালেন্স</div>
                <div className="font-bold text-[#0E6B5C] tabular-nums">
                  {formatNumber(selectedCustomer.smsBalance)} SMS
                </div>
              </div>
              <div className="rounded-xl bg-[#FAF6F0] p-3">
                <div className="text-xs text-[#5A6A65]">প্ল্যান</div>
                <div className="font-bold text-[#122622] truncate">
                  {selectedCustomer.planName ?? 'নেই'}
                </div>
              </div>
              <div className="rounded-xl bg-[#FAF6F0] p-3">
                <div className="text-xs text-[#5A6A65]">অবস্থা</div>
                <div className={`font-bold ${selectedCustomer.isActive ? 'text-[#0E6B5C]' : 'text-[#9B1C1C]'}`}>
                  {selectedCustomer.isActive ? 'সক্রিয়' : 'নিষ্ক্রিয়'}
                </div>
              </div>
              <div className="rounded-xl bg-[#FAF6F0] p-3">
                <div className="text-xs text-[#5A6A65]">API Key</div>
                <div className="font-mono text-xs text-[#2A3A35] truncate">
                  {details?.apiKey ? details.apiKey.maskedKey : 'তৈরি হয়নি'}
                </div>
              </div>
            </div>

            {detailLoading ? (
              <div className="py-8 text-center text-sm text-[#5A6A65]">লোড হচ্ছে...</div>
            ) : details ? (
              <>
                <div className="space-y-2">
                  <h3 className="text-base font-bold text-[#122622]">ওয়ালেট লেনদেন (শুধুমাত্র দেখার জন্য)</h3>
                  {details.ledger.length === 0 ? (
                    <p className="text-sm text-[#5A6A65]">কোনো লেনদেন নেই।</p>
                  ) : (
                    <div className="border border-[#ECE5DA] rounded-xl overflow-hidden">
                      <table className="w-full text-left text-xs sm:text-sm">
                        <thead className="bg-[#FAF6F0] text-[#4E5E59] border-b border-[#ECE5DA]">
                          <tr>
                            <th className="px-3 py-2 font-semibold">তারিখ</th>
                            <th className="px-3 py-2 font-semibold">কারণ</th>
                            <th className="px-3 py-2 font-semibold text-right">পরিমাণ</th>
                            <th className="px-3 py-2 font-semibold text-right">ব্যালেন্স</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[#F0EAE1]">
                          {details.ledger.map((l) => (
                            <tr key={l.id}>
                              <td className="px-3 py-2 text-xs text-[#5A6A65] tabular-nums whitespace-nowrap">
                                {formatDateTime(l.createdAt)}
                              </td>
                              <td className="px-3 py-2 text-[#1A2421]">{l.reason}</td>
                              <td
                                className={`px-3 py-2 text-right font-bold tabular-nums whitespace-nowrap ${
                                  l.type === 'credit' ? 'text-[#0E6B5C]' : 'text-[#9B1C1C]'
                                }`}
                              >
                                {l.type === 'credit' ? '+' : '-'}
                                {formatNumber(l.amount)}
                              </td>
                              <td className="px-3 py-2 text-right tabular-nums">{formatNumber(l.balanceAfter)}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>

                <div className="space-y-2">
                  <h3 className="text-base font-bold text-[#122622]">SMS ইতিহাস (শুধুমাত্র দেখার জন্য)</h3>
                  {details.messages.length === 0 ? (
                    <p className="text-sm text-[#5A6A65]">কোনো SMS নেই।</p>
                  ) : (
                    <div className="border border-[#ECE5DA] rounded-xl overflow-hidden">
                      <table className="w-full text-left text-xs sm:text-sm">
                        <thead className="bg-[#FAF6F0] text-[#4E5E59] border-b border-[#ECE5DA]">
                          <tr>
                            <th className="px-3 py-2 font-semibold">নম্বর</th>
                            <th className="px-3 py-2 font-semibold">বার্তা</th>
                            <th className="px-3 py-2 font-semibold text-right">পার্ট</th>
                            <th className="px-3 py-2 font-semibold">অবস্থা</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[#F0EAE1]">
                          {details.messages.map((m) => (
                            <tr key={m.id}>
                              <td className="px-3 py-2 font-mono text-xs tabular-nums whitespace-nowrap">
                                {m.recipient}
                              </td>
                              <td className="px-3 py-2 text-[#2A3A35] break-words max-w-[200px]">
                                {m.text}
                              </td>
                              <td className="px-3 py-2 text-right tabular-nums">{m.parts}</td>
                              <td className="px-3 py-2 whitespace-nowrap">
                                <span className="inline-flex items-center gap-1 text-xs font-semibold text-[#A66E0A]">
                                  <Clock className="w-3 h-3" />
                                  {m.status === 'pending'
                                    ? 'অপেক্ষমাণ'
                                    : m.status === 'sent'
                                      ? 'পাঠানো হয়েছে'
                                      : 'ব্যর্থ'}
                                </span>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              </>
            ) : null}
          </div>
        )}
      </Modal>

      {/* Super Admin Wallet Ledger Adjustment Popup */}
      <Modal
        open={Boolean(adjustTarget)}
        title="ব্যালেন্স সমন্বয় (Ledger Adjustment)"
        onClose={() => !adjustSaving && setAdjustTarget(null)}
      >
        {adjustTarget && (
          <form onSubmit={handleAdjustSubmit} className="space-y-4" noValidate>
            <div className="rounded-xl bg-[#FAF6F0] p-3.5 text-sm space-y-0.5">
              <div className="font-bold text-[#122622]">{adjustTarget.name}</div>
              <div className="text-xs text-[#5A6A65]">{adjustTarget.email}</div>
              <div className="text-xs font-semibold text-[#0E6B5C] tabular-nums pt-1">
                বর্তমান ব্যালেন্স: {formatNumber(adjustTarget.smsBalance)} SMS
              </div>
            </div>

            <div className="grid grid-cols-2 gap-1 p-1 rounded-xl bg-[#FAF6F0] border border-[#E8E2D9]">
              <button
                type="button"
                onClick={() => setAdjustType('credit')}
                className={`min-h-[40px] rounded-lg text-sm font-semibold cursor-pointer ${
                  adjustType === 'credit'
                    ? 'bg-white text-[#0E6B5C] shadow-xs'
                    : 'text-[#5A6A65]'
                }`}
              >
                ক্রেডিট (+ যোগ)
              </button>
              <button
                type="button"
                onClick={() => setAdjustType('debit')}
                className={`min-h-[40px] rounded-lg text-sm font-semibold cursor-pointer ${
                  adjustType === 'debit'
                    ? 'bg-white text-[#9B1C1C] shadow-xs'
                    : 'text-[#5A6A65]'
                }`}
              >
                ডেবিট (- বিয়োগ)
              </button>
            </div>

            <div className="space-y-1.5">
              <label htmlFor="adjust-amount" className="block text-sm font-medium text-[#2A3A35]">
                SMS পরিমাণ
              </label>
              <input
                id="adjust-amount"
                type="number"
                min={1}
                step={1}
                value={adjustAmount}
                onChange={(e) => setAdjustAmount(e.target.value)}
                placeholder="যেমন: 50"
                required
                className="w-full min-h-[44px] px-3.5 py-2 rounded-xl border border-[#D8D1C5] font-mono text-sm tabular-nums focus:outline-none focus:border-[#0E6B5C]"
              />
            </div>

            <div className="space-y-1.5">
              <label htmlFor="adjust-plan" className="block text-sm font-medium text-[#2A3A35]">
                প্ল্যান নির্ধারণ (ঐচ্ছিক)
              </label>
              <select
                id="adjust-plan"
                value={adjustPlanId}
                onChange={(e) => setAdjustPlanId(e.target.value)}
                className="w-full min-h-[44px] px-3.5 py-2 rounded-xl border border-[#D8D1C5] bg-white text-sm focus:outline-none focus:border-[#0E6B5C]"
              >
                <option value="">অপরিবর্তিত রাখুন</option>
                {plans.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name} ({formatNumber(p.smsCount)} SMS)
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-1.5">
              <label htmlFor="adjust-reason" className="block text-sm font-medium text-[#2A3A35]">
                কারণ (বাধ্যতামূলক)
              </label>
              <input
                id="adjust-reason"
                type="text"
                value={adjustReason}
                onChange={(e) => setAdjustReason(e.target.value)}
                placeholder="যেমন: ম্যানুয়াল রিচার্জ / টেস্ট ক্রেডিট"
                maxLength={200}
                required
                className="w-full min-h-[44px] px-3.5 py-2 rounded-xl border border-[#D8D1C5] text-sm focus:outline-none focus:border-[#0E6B5C]"
              />
            </div>

            {adjustError && (
              <div role="alert" className="rounded-xl bg-[#FDF2F2] border border-[#F5C6C6] px-3.5 py-2.5 text-sm text-[#9B1C1C]">
                {adjustError}
              </div>
            )}

            <div className="flex justify-end gap-2.5 pt-2">
              <button
                type="button"
                disabled={adjustSaving}
                onClick={() => setAdjustTarget(null)}
                className="min-h-[44px] px-4 py-2 rounded-xl border border-[#D8D1C5] text-sm font-semibold text-[#4E5E59] cursor-pointer"
              >
                বাতিল
              </button>
              <button
                type="submit"
                disabled={adjustSaving}
                className="min-h-[44px] px-5 py-2 rounded-xl bg-[#0E6B5C] text-white text-sm font-semibold hover:bg-[#0B564A] disabled:opacity-60 cursor-pointer"
              >
                {adjustSaving ? 'সংরক্ষণ হচ্ছে...' : 'সমন্বয় নিশ্চিত করুন'}
              </button>
            </div>
          </form>
        )}
      </Modal>

      {/* Prompt 08: Customer Abuse Limits & Suspension Modal */}
      <Modal
        open={Boolean(limitTarget)}
        title={limitTarget ? `${limitTarget.name} — প্রেরণ সীমা ও অবস্থা` : ''}
        onClose={() => !limitSaving && setLimitTarget(null)}
      >
        {limitTarget && (
          <form onSubmit={handleSaveLimitModal} className="space-y-4">
            <p className="text-xs text-[#5A6A65] bg-[#FAF6F0] rounded-xl p-3 border border-[#E8E2D9]">
              মান <strong>0</strong> রাখলে গ্লোবাল ডিফল্ট প্রযোজ্য হবে (ক্যাম্পেইন/দিন:{' '}
              {formatNumber(globalAbuse.defaultMaxCampaignPartsPerDay)}, OTP/দিন:{' '}
              {formatNumber(globalAbuse.defaultMaxOtpPartsPerDay)})।
            </p>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1">
                <label className="block text-xs font-semibold text-[#2A3A35]">
                  দৈনিক সাধারণ/ক্যাম্পেইন পার্ট (0 = ডিফল্ট)
                </label>
                <input
                  type="number"
                  min={0}
                  disabled={limitUnlimited}
                  value={limitMaxCampaignDaily}
                  onChange={(e) => setLimitMaxCampaignDaily(Math.max(0, Number(e.target.value) || 0))}
                  className="w-full min-h-[40px] px-3 rounded-xl border border-[#D8D1C5] disabled:bg-[#FAF6F0] text-sm tabular-nums"
                />
              </div>
              <div className="space-y-1">
                <label className="block text-xs font-semibold text-[#2A3A35]">
                  দৈনিক OTP পার্ট (0 = ডিফল্ট)
                </label>
                <input
                  type="number"
                  min={0}
                  disabled={limitUnlimited}
                  value={limitMaxOtpDaily}
                  onChange={(e) => setLimitMaxOtpDaily(Math.max(0, Number(e.target.value) || 0))}
                  className="w-full min-h-[40px] px-3 rounded-xl border border-[#D8D1C5] disabled:bg-[#FAF6F0] text-sm tabular-nums"
                />
              </div>
              <div className="space-y-1">
                <label className="block text-xs font-semibold text-[#2A3A35]">
                  প্রতি ক্যাম্পেইন সর্বোচ্চ প্রাপক (0 = ডিফল্ট)
                </label>
                <input
                  type="number"
                  min={0}
                  disabled={limitUnlimited}
                  value={limitMaxRecipients}
                  onChange={(e) => setLimitMaxRecipients(Math.max(0, Number(e.target.value) || 0))}
                  className="w-full min-h-[40px] px-3 rounded-xl border border-[#D8D1C5] disabled:bg-[#FAF6F0] text-sm tabular-nums"
                />
              </div>
              <div className="space-y-1">
                <label className="block text-xs font-semibold text-[#2A3A35]">
                  ঘণ্টায় একই ক্যাম্পেইন (0 = ডিফল্ট)
                </label>
                <input
                  type="number"
                  min={0}
                  disabled={limitUnlimited}
                  value={limitMaxIdenticalHourly}
                  onChange={(e) => setLimitMaxIdenticalHourly(Math.max(0, Number(e.target.value) || 0))}
                  className="w-full min-h-[40px] px-3 rounded-xl border border-[#D8D1C5] disabled:bg-[#FAF6F0] text-sm tabular-nums"
                />
              </div>
            </div>

            <div className="space-y-2.5 pt-2 border-t border-[#ECE5DA]">
              <label className="flex items-center justify-between gap-2 text-sm font-medium text-[#122622] cursor-pointer">
                <span>বিশ্বস্ত গ্রাহক (নতুন ক্যাম্পেইন অনুমোদন মুক্ত)</span>
                <input
                  type="checkbox"
                  checked={limitTrusted}
                  onChange={(e) => setLimitTrusted(e.target.checked)}
                  className="w-4 h-4 accent-[#0E6B5C]"
                />
              </label>

              <label className="flex items-center justify-between gap-2 text-sm font-medium text-[#8A5A00] cursor-pointer">
                <span>সীমাহীন সীমা (Unlimited Sending Limits)</span>
                <input
                  type="checkbox"
                  checked={limitUnlimited}
                  onChange={(e) => {
                    setLimitUnlimited(e.target.checked);
                    if (!e.target.checked) setConfirmUnlimitedChecked(false);
                  }}
                  className="w-4 h-4 accent-[#E9A426]"
                />
              </label>

              {limitUnlimited && (
                <label className="flex items-start gap-2 rounded-xl bg-[#FFF8EB] border border-[#F3D79B] p-3 text-xs text-[#8A5A00] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={confirmUnlimitedChecked}
                    onChange={(e) => setConfirmUnlimitedChecked(e.target.checked)}
                    className="mt-0.5 w-4 h-4 accent-[#E9A426]"
                  />
                  <span>
                    নিশ্চিত করুন: সীমাহীন মোডে এই গ্রাহকের দৈনিক বা ক্যাম্পেইন সংখ্যা সীমা থাকবে না।
                  </span>
                </label>
              )}

              <label className="flex items-center justify-between gap-2 text-sm font-bold text-[#9B1C1C] cursor-pointer pt-1">
                <span className="inline-flex items-center gap-1.5">
                  <ShieldAlert className="w-4 h-4" />
                  SMS পাঠানো সাময়িকভাবে স্থগিত করুন
                </span>
                <input
                  type="checkbox"
                  checked={limitSuspended}
                  onChange={(e) => setLimitSuspended(e.target.checked)}
                  className="w-4 h-4 accent-[#9B1C1C]"
                />
              </label>

              {limitSuspended && (
                <input
                  type="text"
                  value={limitSuspendReason}
                  onChange={(e) => setLimitSuspendReason(e.target.value)}
                  placeholder="স্থগিতের কারণ লিখুন (গ্রাহক দেখতে পাবেন)..."
                  maxLength={240}
                  className="w-full min-h-[40px] px-3 rounded-xl border border-[#F5C6C6] text-xs sm:text-sm"
                />
              )}
            </div>

            {limitError && (
              <div role="alert" className="rounded-xl bg-[#FDF2F2] border border-[#F5C6C6] px-3 py-2 text-xs text-[#9B1C1C]">
                {limitError}
              </div>
            )}

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                disabled={limitSaving}
                onClick={() => setLimitTarget(null)}
                className="min-h-[42px] px-4 rounded-xl border border-[#D8D1C5] text-sm font-semibold text-[#4E5E59] cursor-pointer"
              >
                বাতিল
              </button>
              <button
                type="submit"
                disabled={limitSaving}
                className="min-h-[42px] px-5 rounded-xl bg-[#0E6B5C] text-white text-sm font-semibold cursor-pointer disabled:opacity-60"
              >
                {limitSaving ? 'সংরক্ষণ হচ্ছে...' : 'সংরক্ষণ করুন'}
              </button>
            </div>
          </form>
        )}
      </Modal>
    </div>
  );
}
