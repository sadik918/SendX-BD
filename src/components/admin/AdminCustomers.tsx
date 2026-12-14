import React, { useEffect, useMemo, useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  Clock,
  Eye,
  FlaskConical,
  Link2,
  Mail,
  PlusCircle,
  Power,
  Search,
  ShieldAlert,
  Sliders,
  Users,
  Webhook,
  X,
} from 'lucide-react';
import { adminAssistEmailChangeApi } from '../../services/featureService';
import {
  adminAdjustCustomerBalanceApi,
  adminToggleCustomerStatusApi,
  fetchAdminAbuseCustomersUsageApi,
  fetchAdminAbuseSettingsApi,
  fetchCustomerDetailsForAdmin,
  saveAdminCustomerAbuseLimitsApi,
  type AdminCustomerAbuseUsageResponse,
} from '../../services/firestoreService';
import {
  adminToggleCustomerSandboxApi,
  adminToggleCustomerWebhookApi,
  fetchAdminSandboxWebhooksSummaryApi,
} from '../../services/prompt12Service';
import type {
  AdminActorSession,
  ApiKeyRecord,
  CustomerSandboxAdminSummary,
  GlobalAbuseSettings,
  LedgerEntry,
  PlanRecord,
  SmsMessageRecord,
  SupportTicketRecord,
  UserProfile,
  WebsiteRecord,
} from '../../types/models';
import { filterAndPaginateCustomers } from '../../utils/adminTabHelpers';
import { formatLinkedProvidersSummaryBn } from '../../utils/checkoutRecoveryRules';
import { DEFAULT_GLOBAL_ABUSE_SETTINGS } from '../../utils/prompt08Rules';
import {
  canActorPerformPermission,
  createOwnerActorSession,
} from '../../utils/prompt09Rules';
import { formatDateOnly, formatNumber } from '../../utils/smsUtils';
import { Modal } from '../Modal';
import { useOffline } from '../OfflineContext';
import { Customer360Drawer } from './Customer360Drawer';

interface AdminCustomersProps {
  adminUid: string;
  actorSession?: AdminActorSession;
  customers: UserProfile[];
  plans: PlanRecord[];
  supportTickets?: SupportTicketRecord[];
  inspectUserId?: string | null;
  onClearInspectUser?: () => void;
  onShowToast?: (message: string, type?: 'success' | 'error') => void;
}

export function AdminCustomers({
  actorSession = createOwnerActorSession(),
  customers,
  plans,
  supportTickets = [],
  inspectUserId = null,
  onClearInspectUser,
  onShowToast,
}: AdminCustomersProps) {
  const { isOnline, getBlockedMessage } = useOffline();
  const canAdjustBalance = canActorPerformPermission(actorSession, 'adjustCustomerBalance');
  const canToggleStatus = canActorPerformPermission(actorSession, 'toggleCustomerStatus');
  const canManageAbuse = canActorPerformPermission(actorSession, 'manageBlockedWordsOptOut');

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

  // Deactivation mandatory reason modal
  const [deactivateTarget, setDeactivateTarget] = useState<UserProfile | null>(null);
  const [deactivateReason, setDeactivateReason] = useState('');
  const [deactivateError, setDeactivateError] = useState<string | null>(null);
  const [togglingUid, setTogglingUid] = useState<string | null>(null);
  const [actionBanner, setActionBanner] = useState<{ ok: boolean; text: string } | null>(null);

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

  // Prompt 12: Per-customer sandbox & webhook health summary + owner controls
  const [sandboxWebhookMap, setSandboxWebhookMap] = useState<
    Record<string, CustomerSandboxAdminSummary>
  >({});
  const [devControlTarget, setDevControlTarget] = useState<{
    customer: UserProfile;
    kind: 'sandbox' | 'webhook';
    nextDisabled: boolean;
  } | null>(null);
  const [devControlReason, setDevControlReason] = useState('');
  const [devControlSaving, setDevControlSaving] = useState(false);
  const [devControlError, setDevControlError] = useState<string | null>(null);

  // Admin-assisted email change/transfer modal
  const [assistEmailTarget, setAssistEmailTarget] = useState<UserProfile | null>(null);
  const [assistNewEmail, setAssistNewEmail] = useState('');
  const [assistReason, setAssistReason] = useState('');
  const [assistSaving, setAssistSaving] = useState(false);
  const [assistError, setAssistError] = useState<string | null>(null);

  const reloadAbuseData = async () => {
    if (canManageAbuse) {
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
    }
    if (actorSession.isOwner || canManageAbuse) {
      try {
        const map = await fetchAdminSandboxWebhooksSummaryApi();
        setSandboxWebhookMap(map);
      } catch {
        // Non-fatal
      }
    }
  };

  useEffect(() => {
    void reloadAbuseData();
  }, [canManageAbuse, actorSession.isOwner]);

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
    if (!canManageAbuse) return;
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
    if (!limitTarget || limitSaving) return;
    setLimitError(null);
    if (!isOnline) {
      const msg = getBlockedMessage();
      setLimitError(msg);
      onShowToast?.(msg, 'error');
      return;
    }
    if (limitUnlimited && !confirmUnlimitedChecked) {
      setLimitError('সীমাহীন সীমা চালু করতে নিচের নিশ্চিতকরণ চেকবক্সে টিক দিন।');
      return;
    }
    if (limitSuspended && limitSuspendReason.trim().length < 4) {
      setLimitError('প্রেরণ স্থগিত করার কারণ লেখা বাধ্যতামূলক (কমপক্ষে ৪ অক্ষর)।');
      return;
    }
    setLimitSaving(true);
    try {
      const res = await saveAdminCustomerAbuseLimitsApi(limitTarget.uid, {
        maxCampaignPartsPerDay: Math.max(0, Math.floor(limitMaxCampaignDaily || 0)),
        maxRecipientsPerCampaign: Math.max(0, Math.floor(limitMaxRecipients || 0)),
        maxIdenticalCampaignPerHour: Math.max(0, Math.floor(limitMaxIdenticalHourly || 0)),
        maxOtpPartsPerDay: Math.max(0, Math.floor(limitMaxOtpDaily || 0)),
        unlimited: limitUnlimited,
        isTrustedCustomer: limitTrusted,
        sendingSuspended: limitSuspended,
        sendingSuspendedReasonBn: limitSuspended ? limitSuspendReason.trim() || null : null,
        reason: limitSuspended ? limitSuspendReason.trim() : undefined,
      });
      await reloadAbuseData();
      setLimitTarget(null);
      setActionBanner({ ok: true, text: res.message });
      onShowToast?.(res.message, 'success');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'সীমা সংরক্ষণ করা যায়নি।';
      setLimitError(msg);
      onShowToast?.(msg, 'error');
    } finally {
      setLimitSaving(false);
    }
  };

  const openAdjustModal = (customer: UserProfile) => {
    if (!canAdjustBalance) return;
    setAdjustTarget(customer);
    setAdjustType('credit');
    setAdjustAmount('');
    setAdjustReason('');
    setAdjustPlanId(customer.planId ?? '');
    setAdjustError(null);
  };

  const handleAdjustSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!adjustTarget || adjustSaving) return;
    setAdjustError(null);
    if (!isOnline) {
      const msg = getBlockedMessage();
      setAdjustError(msg);
      onShowToast?.(msg, 'error');
      return;
    }

    const amountNum = Number(adjustAmount);
    if (!Number.isFinite(amountNum) || amountNum <= 0) {
      setAdjustError('সঠিক SMS সংখ্যা লিখুন।');
      return;
    }
    if (adjustReason.trim().length < 4) {
      setAdjustError('লেনদেনের কারণ লেখা বাধ্যতামূলক (কমপক্ষে ৪ অক্ষর)।');
      return;
    }

    const pickedPlan = plans.find((p) => p.id === adjustPlanId) ?? null;

    setAdjustSaving(true);
    try {
      const res = await adminAdjustCustomerBalanceApi({
        targetUserId: adjustTarget.uid,
        type: adjustType,
        amount: Math.floor(amountNum),
        reason: adjustReason.trim(),
        assignPlan: pickedPlan ? { id: pickedPlan.id, name: pickedPlan.name } : null,
      });
      setAdjustTarget(null);
      setActionBanner({ ok: true, text: res.message });
      onShowToast?.(res.message, 'success');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'ব্যালেন্স আপডেট করা যায়নি।';
      setAdjustError(msg);
      onShowToast?.(msg, 'error');
    } finally {
      setAdjustSaving(false);
    }
  };

  const handleToggleActiveClick = async (customer: UserProfile) => {
    if (!canToggleStatus || togglingUid) return;
    setActionBanner(null);
    if (!isOnline) {
      const msg = getBlockedMessage();
      setActionBanner({ ok: false, text: msg });
      onShowToast?.(msg, 'error');
      return;
    }
    if (customer.isActive) {
      // Mandatory written reason when deactivating
      setDeactivateTarget(customer);
      setDeactivateReason('');
      setDeactivateError(null);
      return;
    }
    setTogglingUid(customer.uid);
    try {
      const res = await adminToggleCustomerStatusApi(customer.uid, true, 'অ্যাডমিন কর্তৃক পুনরায় সক্রিয়');
      setActionBanner({ ok: true, text: res.message });
      onShowToast?.(res.message, 'success');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'অবস্থা পরিবর্তন করা যায়নি।';
      setActionBanner({ ok: false, text: msg });
      onShowToast?.(msg, 'error');
    } finally {
      setTogglingUid(null);
    }
  };

  const handleConfirmDeactivate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!deactivateTarget || togglingUid) return;
    setDeactivateError(null);
    if (!isOnline) {
      const msg = getBlockedMessage();
      setDeactivateError(msg);
      onShowToast?.(msg, 'error');
      return;
    }
    if (deactivateReason.trim().length < 4) {
      setDeactivateError('গ্রাহক নিষ্ক্রিয় করার কারণ লেখা বাধ্যতামূলক (কমপক্ষে ৪ অক্ষর)।');
      return;
    }
    setTogglingUid(deactivateTarget.uid);
    try {
      const res = await adminToggleCustomerStatusApi(
        deactivateTarget.uid,
        false,
        deactivateReason.trim()
      );
      setDeactivateTarget(null);
      setDeactivateReason('');
      setActionBanner({ ok: true, text: res.message });
      onShowToast?.(res.message, 'success');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'নিষ্ক্রিয় করা যায়নি।';
      setDeactivateError(msg);
      onShowToast?.(msg, 'error');
    } finally {
      setTogglingUid(null);
    }
  };

  const openDevControlModal = (
    customer: UserProfile,
    kind: 'sandbox' | 'webhook',
    nextDisabled: boolean
  ) => {
    if (!actorSession.isOwner) return;
    setDevControlTarget({ customer, kind, nextDisabled });
    setDevControlReason('');
    setDevControlError(null);
  };

  const handleConfirmDevControl = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!devControlTarget || devControlSaving) return;
    setDevControlError(null);
    if (!isOnline) {
      const msg = getBlockedMessage();
      setDevControlError(msg);
      onShowToast?.(msg, 'error');
      return;
    }
    if (devControlReason.trim().length < 4) {
      setDevControlError('কারণ লেখা বাধ্যতামূলক (কমপক্ষে ৪ অক্ষর)।');
      return;
    }
    setDevControlSaving(true);
    try {
      const msg =
        devControlTarget.kind === 'sandbox'
          ? (
              await adminToggleCustomerSandboxApi(
                devControlTarget.customer.uid,
                devControlTarget.nextDisabled,
                devControlReason.trim()
              )
            ).message
          : (
              await adminToggleCustomerWebhookApi(
                devControlTarget.customer.uid,
                devControlTarget.nextDisabled,
                devControlReason.trim()
              )
            ).message;
      await reloadAbuseData();
      setDevControlTarget(null);
      setDevControlReason('');
      setActionBanner({ ok: true, text: msg });
      onShowToast?.(msg, 'success');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'আপডেট করা যায়নি।';
      setDevControlError(msg);
      onShowToast?.(msg, 'error');
    } finally {
      setDevControlSaving(false);
    }
  };

  const openAssistEmailModal = (customer: UserProfile) => {
    if (!canToggleStatus && !canAdjustBalance) return;
    setAssistEmailTarget(customer);
    setAssistNewEmail('');
    setAssistReason('');
    setAssistError(null);
  };

  const handleConfirmAssistEmail = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!assistEmailTarget || assistSaving) return;
    setAssistError(null);
    if (!isOnline) {
      const msg = getBlockedMessage();
      setAssistError(msg);
      onShowToast?.(msg, 'error');
      return;
    }
    const cleanNewEmail = assistNewEmail.trim().toLowerCase();
    if (!cleanNewEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanNewEmail)) {
      setAssistError('সঠিক নতুন ইমেইল ঠিকানা লিখুন।');
      return;
    }
    if (assistReason.trim().length < 4) {
      setAssistError('ইমেইল পরিবর্তনের কারণ লেখা বাধ্যতামূলক (কমপক্ষে ৪ অক্ষর)।');
      return;
    }
    setAssistSaving(true);
    try {
      const res = await adminAssistEmailChangeApi(
        assistEmailTarget.uid,
        cleanNewEmail,
        assistReason.trim()
      );
      setAssistEmailTarget(null);
      setAssistNewEmail('');
      setAssistReason('');
      setActionBanner({ ok: true, text: res.message });
      onShowToast?.(res.message, 'success');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'ইমেইল পরিবর্তন সহায়তা সম্পন্ন করা যায়নি।';
      setAssistError(msg);
      onShowToast?.(msg, 'error');
    } finally {
      setAssistSaving(false);
    }
  };

  const [searchQuery, setSearchQuery] = useState('');
  const [planFilter, setPlanFilter] = useState('all');
  const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'inactive'>('all');
  const [page, setPage] = useState(1);
  const PAGE_SIZE = 10;

  useEffect(() => {
    setPage(1);
  }, [searchQuery, planFilter, statusFilter]);

  const paginated = useMemo(
    () =>
      filterAndPaginateCustomers(customers, {
        search: searchQuery,
        planFilter,
        statusFilter,
        page,
        pageSize: PAGE_SIZE,
      }),
    [customers, searchQuery, planFilter, statusFilter, page]
  );

  const hasActiveFilters =
    searchQuery.trim() !== '' || planFilter !== 'all' || statusFilter !== 'all';

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-2xl sm:text-3xl font-bold text-[#122622]">গ্রাহক তালিকা</h1>
        <span className="text-sm font-medium text-[#5A6A65] tabular-nums">
          {hasActiveFilters
            ? `ফিল্টারকৃত: ${formatNumber(paginated.totalFiltered)} / মোট ${formatNumber(customers.length)}`
            : `মোট গ্রাহক: ${formatNumber(customers.length)}`}
        </span>
      </div>

      {actionBanner && (
        <div
          role={actionBanner.ok ? 'status' : 'alert'}
          className={`rounded-xl px-4 py-3 text-sm border ${
            actionBanner.ok
              ? 'bg-[#EEF6F4] border-[#BBDAD3] text-[#0E6B5C]'
              : 'bg-[#FDF2F2] border-[#F5C6C6] text-[#9B1C1C]'
          }`}
        >
          {actionBanner.text}
        </div>
      )}

      {/* Search & Filters Bar */}
      {customers.length > 0 && (
        <div className="card-surface p-4 border border-[#ECE5DA] grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-12 gap-3 items-center">
          <div className="relative lg:col-span-5">
            <Search className="w-4 h-4 text-[#6B7A75] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="search"
              data-testid="customers-search-input"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="নাম, ইমেইল বা ফোন নম্বর খুঁজুন..."
              aria-label="গ্রাহক খুঁজুন"
              className="w-full min-h-[42px] pl-10 pr-3.5 py-2 rounded-xl border border-[#D8D1C5] bg-white text-sm focus:outline-none focus:border-[#0E6B5C]"
            />
          </div>

          <div className="lg:col-span-3">
            <select
              data-testid="customers-plan-filter"
              value={planFilter}
              onChange={(e) => setPlanFilter(e.target.value)}
              aria-label="প্ল্যান অনুযায়ী ফিল্টার"
              className="w-full min-h-[42px] px-3 py-2 rounded-xl border border-[#D8D1C5] bg-white text-sm focus:outline-none focus:border-[#0E6B5C]"
            >
              <option value="all">সব প্ল্যান</option>
              <option value="none">কোনো প্ল্যান নেই</option>
              {plans.map((pl) => (
                <option key={pl.id} value={pl.id}>
                  {pl.name}
                </option>
              ))}
            </select>
          </div>

          <div className="lg:col-span-3">
            <select
              data-testid="customers-status-filter"
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value as 'all' | 'active' | 'inactive')}
              aria-label="অবস্থা অনুযায়ী ফিল্টার"
              className="w-full min-h-[42px] px-3 py-2 rounded-xl border border-[#D8D1C5] bg-white text-sm focus:outline-none focus:border-[#0E6B5C]"
            >
              <option value="all">সব অবস্থা</option>
              <option value="active">সক্রিয়</option>
              <option value="inactive">নিষ্ক্রিয়</option>
            </select>
          </div>

          <div className="lg:col-span-1 flex justify-end">
            {hasActiveFilters && (
              <button
                type="button"
                onClick={() => {
                  setSearchQuery('');
                  setPlanFilter('all');
                  setStatusFilter('all');
                }}
                aria-label="ফিল্টার রিসেট করুন"
                className="min-h-[42px] px-3 rounded-xl border border-[#D8D1C5] text-xs font-semibold text-[#4E5E59] hover:bg-[#FAF6F0] inline-flex items-center gap-1 cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
                মুছুন
              </button>
            )}
          </div>
        </div>
      )}

      {customers.length === 0 ? (
        <div className="card-surface p-8 border border-[#ECE5DA] text-center space-y-2">
          <div className="w-11 h-11 rounded-2xl bg-[#EEF6F4] text-[#0E6B5C] mx-auto flex items-center justify-center">
            <Users className="w-5 h-5" />
          </div>
          <p className="text-base font-semibold text-[#122622]">এখনও কোনো গ্রাহক নিবন্ধন করেনি</p>
        </div>
      ) : paginated.totalFiltered === 0 ? (
        <div className="card-surface p-8 border border-[#ECE5DA] text-center space-y-2">
          <p className="text-base font-semibold text-[#122622]">কোনো মিল পাওয়া যায়নি</p>
          <p className="text-sm text-[#5A6A65]">
            আপনার অনুসন্ধান বা ফিল্টার পরিবর্তন করে আবার চেষ্টা করুন।
          </p>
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
                {paginated.pageItems.map((cust) => {
                  const ov = abuseData.overridesByUser[cust.uid];
                  const usage = abuseData.usageByUser[cust.uid] ?? {
                    campaignPartsToday: 0,
                    otpPartsToday: 0,
                  };
                  const devSum = sandboxWebhookMap[cust.uid];
                  return (
                    <tr
                      key={cust.uid}
                      onClick={() => void openCustomerDetails(cust)}
                      className="hover:bg-[#FAF6F0]/60 cursor-pointer transition-colors"
                    >
                      <td className="px-4 py-3">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="font-semibold text-[#122622]" data-no-translate="true">
                            {cust.name}
                          </span>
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
                          {devSum?.sandboxDisabledByAdmin && (
                            <span className="px-1.5 py-0.5 rounded bg-[#FDF2F2] text-[#9B1C1C] text-[10px] font-bold">
                              স্যান্ডবক্স বন্ধ
                            </span>
                          )}
                          {devSum?.webhooksPaused && (
                            <span className="px-1.5 py-0.5 rounded bg-[#FFF3DC] text-[#8A5A00] text-[10px] font-bold">
                              Webhook স্থগিত
                            </span>
                          )}
                        </div>
                        <div className="text-xs text-[#5A6A65]" data-no-translate="true">
                          {cust.email}
                        </div>
                        <div className="text-[11px] text-[#0E6B5C] font-medium inline-flex flex-wrap items-center gap-1.5 mt-0.5">
                          <span className="inline-flex items-center gap-1">
                            <Link2 className="w-3 h-3 shrink-0" />
                            <span data-no-translate="true">
                              {formatLinkedProvidersSummaryBn(cust.linkedProviders, cust.googleEmail)}
                            </span>
                          </span>
                          {cust.pendingEmailChange && (
                            <span className="px-1.5 py-0.5 rounded bg-[#FFF8EB] text-[#7A4F00] text-[10px] font-bold">
                              ইমেইল পরিবর্তন অপেক্ষমাণ
                            </span>
                          )}
                        </div>
                        <div className="text-[11px] text-[#6B7A75] tabular-nums mt-0.5">
                          আজ: ক্যাম্পেইন {formatNumber(usage.campaignPartsToday)} · OTP{' '}
                          {formatNumber(usage.otpPartsToday)}
                          {devSum ? (
                            <>
                              {' '}
                              · স্যান্ডবক্স {formatNumber(devSum.sandboxCallsTotal)} · Webhook ব্যর্থ{' '}
                              {formatNumber(devSum.webhookFailuresTotal)}
                            </>
                          ) : null}
                        </div>
                      </td>
                      <td
                        className="px-4 py-3 text-[#2A3A35] whitespace-nowrap"
                        data-no-translate={cust.planName ? 'true' : undefined}
                      >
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
                      <td className="px-4 py-3" onClick={(e) => e.stopPropagation()}>
                        <div className="flex flex-wrap items-center justify-end gap-1.5">
                          <button
                            type="button"
                            onClick={() => void openCustomerDetails(cust)}
                            aria-label={`${cust.name} ৩৬০° বিস্তারিত দেখুন`}
                            className="min-h-[38px] px-2.5 py-1.5 rounded-lg border border-[#D8D1C5] text-xs font-semibold text-[#2A3A35] inline-flex items-center gap-1 hover:bg-[#FAF6F0] whitespace-nowrap cursor-pointer"
                          >
                            <Eye className="w-3.5 h-3.5" />
                            ৩৬০° দেখুন
                          </button>
                          {canManageAbuse && (
                            <button
                              type="button"
                              onClick={() => openLimitModal(cust)}
                              aria-label={`${cust.name} সীমা ও অবস্থা`}
                              className="min-h-[38px] px-2.5 py-1.5 rounded-lg border border-[#D8D1C5] text-xs font-semibold text-[#122622] inline-flex items-center gap-1 hover:bg-[#FAF6F0] whitespace-nowrap cursor-pointer"
                            >
                              <Sliders className="w-3.5 h-3.5" />
                              সীমা
                            </button>
                          )}
                          {canAdjustBalance && (
                            <button
                              type="button"
                              onClick={() => openAdjustModal(cust)}
                              aria-label={`${cust.name} ব্যালেন্স সমন্বয়`}
                              className="min-h-[38px] px-2.5 py-1.5 rounded-lg bg-[#EEF6F4] text-xs font-semibold text-[#0E6B5C] inline-flex items-center gap-1 hover:bg-[#DDF0EB] whitespace-nowrap cursor-pointer"
                            >
                              <PlusCircle className="w-3.5 h-3.5" />
                              ব্যালেন্স
                            </button>
                          )}
                          {actorSession.isOwner && (
                            <>
                              <button
                                type="button"
                                onClick={() =>
                                  openDevControlModal(
                                    cust,
                                    'sandbox',
                                    !devSum?.sandboxDisabledByAdmin
                                  )
                                }
                                className="min-h-[38px] px-2.5 py-1.5 rounded-lg border border-[#D8D1C5] text-xs font-semibold text-[#8A5A00] inline-flex items-center gap-1 hover:bg-[#FFF8EB] whitespace-nowrap cursor-pointer"
                              >
                                <FlaskConical className="w-3.5 h-3.5" />
                                {devSum?.sandboxDisabledByAdmin ? 'স্যান্ডবক্স চালু' : 'স্যান্ডবক্স বন্ধ'}
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  openDevControlModal(cust, 'webhook', !devSum?.webhooksPaused)
                                }
                                className="min-h-[38px] px-2.5 py-1.5 rounded-lg border border-[#D8D1C5] text-xs font-semibold text-[#3B4B46] inline-flex items-center gap-1 hover:bg-[#FAF6F0] whitespace-nowrap cursor-pointer"
                              >
                                <Webhook className="w-3.5 h-3.5" />
                                {devSum?.webhooksPaused ? 'Webhook চালু' : 'Webhook স্থগিত'}
                              </button>
                            </>
                          )}
                          {canToggleStatus && (
                            <button
                              type="button"
                              disabled={togglingUid === cust.uid}
                              onClick={() => void handleToggleActiveClick(cust)}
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
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {/* Pagination Footer */}
          {paginated.totalPages > 1 && (
            <div
              data-testid="customers-pagination"
              className="px-4 py-3 border-t border-[#F0EAE1] bg-[#FAF6F0]/60 flex flex-wrap items-center justify-between gap-3 text-xs text-[#4E5E59]"
            >
              <span className="tabular-nums">
                পৃষ্ঠা <strong>{formatNumber(paginated.currentPage)}</strong> /{' '}
                {formatNumber(paginated.totalPages)} (মোট {formatNumber(paginated.totalFiltered)} জন)
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={paginated.currentPage <= 1}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                  className="min-h-[36px] px-3 py-1.5 rounded-lg border border-[#D8D1C5] bg-white hover:bg-[#FAF6F0] font-semibold inline-flex items-center gap-1 disabled:opacity-50 cursor-pointer"
                >
                  <ChevronLeft className="w-3.5 h-3.5" />
                  আগের পাতা
                </button>
                <button
                  type="button"
                  disabled={paginated.currentPage >= paginated.totalPages}
                  onClick={() => setPage((p) => Math.min(paginated.totalPages, p + 1))}
                  className="min-h-[36px] px-3 py-1.5 rounded-lg border border-[#D8D1C5] bg-white hover:bg-[#FAF6F0] font-semibold inline-flex items-center gap-1 disabled:opacity-50 cursor-pointer"
                >
                  পরের পাতা
                  <ChevronRight className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Slide-Over Customer 360 Drawer */}
      <Customer360Drawer
        customer={
          selectedCustomer
            ? customers.find((c) => c.uid === selectedCustomer.uid) ?? selectedCustomer
            : null
        }
        details={details}
        loading={detailLoading}
        supportTickets={supportTickets}
        canAdjustBalance={canAdjustBalance}
        canManageAbuse={canManageAbuse}
        canToggleStatus={canToggleStatus}
        toggling={Boolean(selectedCustomer && togglingUid === selectedCustomer.uid)}
        onClose={() => setSelectedCustomer(null)}
        onOpenAdjust={(c) => openAdjustModal(c)}
        onOpenLimits={(c) => openLimitModal(c)}
        onOpenAssistEmail={(c) => openAssistEmailModal(c)}
        onToggleStatus={(c) => void handleToggleActiveClick(c)}
      />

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

      {/* Mandatory Reason Modal for Deactivating Customer */}
      <Modal
        open={Boolean(deactivateTarget)}
        title="গ্রাহক অ্যাকাউন্ট নিষ্ক্রিয় করুন"
        onClose={() => !togglingUid && setDeactivateTarget(null)}
      >
        {deactivateTarget && (
          <form onSubmit={handleConfirmDeactivate} className="space-y-4">
            <div className="rounded-xl bg-[#FDF2F2] border border-[#F5C6C6] p-3.5 text-sm text-[#9B1C1C]">
              <strong>{deactivateTarget.name}</strong> ({deactivateTarget.email}) নিষ্ক্রিয় করলে তিনি লগইন বা API ব্যবহার করতে পারবেন না। নিষ্ক্রিয় করার কারণ অডিট লগে সংরক্ষিত হবে।
            </div>
            <div className="space-y-1.5">
              <label htmlFor="deactivate-reason" className="block text-sm font-medium text-[#2A3A35]">
                নিষ্ক্রিয় করার কারণ (বাধ্যতামূলক)
              </label>
              <textarea
                id="deactivate-reason"
                rows={3}
                required
                maxLength={240}
                value={deactivateReason}
                onChange={(e) => setDeactivateReason(e.target.value)}
                placeholder="যেমন: নীতিমালা লঙ্ঘন বা গ্রাহকের অনুরোধে অ্যাকাউন্ট বন্ধ করা হলো..."
                className="w-full px-3.5 py-2.5 rounded-xl border border-[#D8D1C5] text-sm focus:outline-none focus:border-[#0E6B5C]"
              />
            </div>
            {deactivateError && (
              <div role="alert" className="rounded-xl bg-[#FDF2F2] border border-[#F5C6C6] px-3 py-2 text-xs text-[#9B1C1C]">
                {deactivateError}
              </div>
            )}
            <div className="flex justify-end gap-2">
              <button
                type="button"
                disabled={Boolean(togglingUid)}
                onClick={() => setDeactivateTarget(null)}
                className="min-h-[42px] px-4 rounded-xl border border-[#D8D1C5] text-sm font-semibold text-[#4E5E59] cursor-pointer"
              >
                বাতিল
              </button>
              <button
                type="submit"
                disabled={Boolean(togglingUid)}
                className="min-h-[42px] px-5 rounded-xl bg-[#9B1C1C] text-white text-sm font-semibold cursor-pointer disabled:opacity-60"
              >
                {togglingUid ? 'প্রক্রিয়াধীন...' : 'নিষ্ক্রিয় নিশ্চিত করুন'}
              </button>
            </div>
          </form>
        )}
      </Modal>

      {/* Owner-only Sandbox / Webhook Control Modal */}
      <Modal
        open={Boolean(devControlTarget)}
        title={
          devControlTarget
            ? devControlTarget.kind === 'sandbox'
              ? devControlTarget.nextDisabled
                ? 'স্যান্ডবক্স অ্যাক্সেস বন্ধ করুন'
                : 'স্যান্ডবক্স অ্যাক্সেস চালু করুন'
              : devControlTarget.nextDisabled
                ? 'Webhook ডেলিভারি স্থগিত করুন'
                : 'Webhook ডেলিভারি পুনরায় চালু করুন'
            : ''
        }
        onClose={() => !devControlSaving && setDevControlTarget(null)}
      >
        {devControlTarget && (
          <form onSubmit={handleConfirmDevControl} className="space-y-4">
            <div className="rounded-xl bg-[#FAF6F0] border border-[#E8E2D9] p-3 text-xs sm:text-sm text-[#122622]">
              <strong>{devControlTarget.customer.name}</strong> ({devControlTarget.customer.email})
            </div>

            <div className="space-y-1.5">
              <label htmlFor="dev-control-reason" className="block text-sm font-medium text-[#2A3A35]">
                কারণ (বাধ্যতামূলক — অডিট লগে সংরক্ষিত হবে)
              </label>
              <textarea
                id="dev-control-reason"
                rows={3}
                required
                maxLength={240}
                value={devControlReason}
                onChange={(e) => setDevControlReason(e.target.value)}
                placeholder="কারণ লিখুন..."
                className="w-full px-3.5 py-2.5 rounded-xl border border-[#D8D1C5] text-sm focus:outline-none focus:border-[#0E6B5C]"
              />
            </div>

            {devControlError && (
              <div
                role="alert"
                className="rounded-xl bg-[#FDF2F2] border border-[#F5C6C6] px-3 py-2 text-xs text-[#9B1C1C]"
              >
                {devControlError}
              </div>
            )}

            <div className="flex justify-end gap-2">
              <button
                type="button"
                disabled={devControlSaving}
                onClick={() => setDevControlTarget(null)}
                className="min-h-[42px] px-4 rounded-xl border border-[#D8D1C5] text-sm font-semibold text-[#4E5E59] cursor-pointer"
              >
                বাতিল
              </button>
              <button
                type="submit"
                disabled={devControlSaving}
                className="min-h-[42px] px-5 rounded-xl bg-[#0E6B5C] text-white text-sm font-semibold cursor-pointer disabled:opacity-60"
              >
                {devControlSaving ? 'প্রক্রিয়াধীন...' : 'নিশ্চিত করুন'}
              </button>
            </div>
          </form>
        )}
      </Modal>

      {/* Owner/Admin Email Change Assist Modal */}
      <Modal
        open={Boolean(assistEmailTarget)}
        title="ইমেইল পরিবর্তন সহায়তা"
        onClose={() => !assistSaving && setAssistEmailTarget(null)}
      >
        {assistEmailTarget && (
          <form onSubmit={handleConfirmAssistEmail} className="space-y-4">
            <div className="rounded-xl bg-[#FAF6F0] border border-[#E8E2D9] p-3.5 text-xs sm:text-sm space-y-1 text-[#122622]">
              <div className="font-bold flex items-center gap-1.5">
                <Mail className="w-4 h-4 text-[#0E6B5C]" />
                <span>{assistEmailTarget.name}</span>
              </div>
              <div className="text-[#5A6A65]">
                বর্তমান ইমেইল:{' '}
                <strong data-no-translate="true" className="text-[#122622]">
                  {assistEmailTarget.email}
                </strong>
              </div>
              <div className="text-[11px] text-[#0E6B5C]">
                লগইন পদ্ধতি:{' '}
                <span data-no-translate="true">
                  {formatLinkedProvidersSummaryBn(
                    assistEmailTarget.linkedProviders,
                    assistEmailTarget.googleEmail
                  )}
                </span>
              </div>
            </div>

            <p className="text-xs text-[#4E5E59] leading-relaxed">
              গ্রাহকের ওয়ালেট, প্ল্যান ও API Key অপরিবর্তিত রেখে নতুন ইমেইলে অ্যাকাউন্ট স্থানান্তর করা হবে। সম্পূর্ণ কার্যক্রম অডিট লগে সংরক্ষিত হবে।
            </p>

            <div className="space-y-1.5">
              <label htmlFor="assist-new-email" className="block text-sm font-medium text-[#2A3A35]">
                নতুন ইমেইল ঠিকানা
              </label>
              <input
                id="assist-new-email"
                type="email"
                required
                value={assistNewEmail}
                onChange={(e) => setAssistNewEmail(e.target.value)}
                placeholder="new-email@example.com"
                className="w-full min-h-[42px] px-3.5 py-2 rounded-xl border border-[#D8D1C5] text-sm focus:outline-none focus:border-[#0E6B5C]"
              />
            </div>

            <div className="space-y-1.5">
              <label htmlFor="assist-email-reason" className="block text-sm font-medium text-[#2A3A35]">
                কারণ (বাধ্যতামূলক — অডিট লগে সংরক্ষিত হবে)
              </label>
              <textarea
                id="assist-email-reason"
                rows={3}
                required
                maxLength={240}
                value={assistReason}
                onChange={(e) => setAssistReason(e.target.value)}
                placeholder="যেমন: গ্রাহকের সাপোর্ট টিকেট ও পরিচয় যাচাই শেষে ইমেইল আপডেট করা হলো..."
                className="w-full px-3.5 py-2.5 rounded-xl border border-[#D8D1C5] text-sm focus:outline-none focus:border-[#0E6B5C]"
              />
            </div>

            {assistError && (
              <div
                role="alert"
                className="rounded-xl bg-[#FDF2F2] border border-[#F5C6C6] px-3 py-2 text-xs text-[#9B1C1C]"
              >
                {assistError}
              </div>
            )}

            <div className="flex justify-end gap-2">
              <button
                type="button"
                disabled={assistSaving}
                onClick={() => setAssistEmailTarget(null)}
                className="min-h-[42px] px-4 rounded-xl border border-[#D8D1C5] text-sm font-semibold text-[#4E5E59] cursor-pointer"
              >
                বাতিল
              </button>
              <button
                type="submit"
                disabled={assistSaving}
                className="min-h-[42px] px-5 rounded-xl bg-[#0E6B5C] hover:bg-[#0B564A] text-white text-sm font-semibold cursor-pointer disabled:opacity-60"
              >
                {assistSaving ? 'প্রক্রিয়াধীন...' : 'ইমেইল পরিবর্তন নিশ্চিত করুন'}
              </button>
            </div>
          </form>
        )}
      </Modal>
    </div>
  );
}
