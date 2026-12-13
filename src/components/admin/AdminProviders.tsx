import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Banknote,
  Building2,
  Check,
  Copy,
  Download,
  ExternalLink,
  Eye,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Settings2,
  ShieldAlert,
  ShieldCheck,
  Smartphone,
  Trash2,
  Users,
} from 'lucide-react';
import {
  createProviderTenantApi,
  exportProviderMetadataApi,
  fetchLicencePaymentsApi,
  fetchPlatformProvidersApi,
  inspectProviderDiagnosticsApi,
  purgeProviderApi,
  reactivateProviderApi,
  recordProviderPaymentApi,
  resetProviderBindingApi,
  restoreProviderApi,
  softDeleteProviderApi,
  suspendProviderApi,
  updateProviderLimitsApi,
  type CreatedProviderResponse,
  type ProviderSupportInspection,
} from '../../services/prompt13Service';
import type { LicencePaymentRecord, TenantOwnerAggregateRow } from '../../types/models';
import type { LicenceEdition } from '../../utils/prompt04Rules';
import { slugifyTenantBrand } from '../../utils/prompt13Rules';
import { Modal } from '../Modal';
import { useOffline } from '../OfflineContext';
import { usePreferences } from '../PreferencesContext';

function toDateInputValue(ms: number | null | undefined): string {
  const base = ms ? new Date(ms) : new Date(Date.now() + 365 * 24 * 60 * 60 * 1000);
  const y = base.getUTCFullYear();
  const m = String(base.getUTCMonth() + 1).padStart(2, '0');
  const d = String(base.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function UsageBar({
  label,
  used,
  max,
}: {
  label: string;
  used: number;
  max: number;
}) {
  const unlimited = max <= 0;
  const pct = unlimited ? 0 : Math.min(100, Math.round((used / max) * 100));
  const nearMax = !unlimited && pct >= 85;
  return (
    <div className="space-y-1">
      <div className="flex items-center justify-between text-xs tabular-nums">
        <span className="text-[#4E5E59] font-medium">{label}</span>
        <span className={`font-semibold ${nearMax ? 'text-[#B42318]' : 'text-[#122622]'}`}>
          {used.toLocaleString('en-US')} / {unlimited ? 'সীমাহীন' : max.toLocaleString('en-US')}
        </span>
      </div>
      <div className="h-1.5 rounded-full bg-[#EFE9DF] overflow-hidden">
        <div
          className={`h-full rounded-full transition-all ${
            nearMax ? 'bg-[#B42318]' : 'brand-bg'
          }`}
          style={{ width: `${unlimited ? 15 : Math.max(4, pct)}%` }}
        />
      </div>
    </div>
  );
}

interface AdminProvidersProps {
  onShowToast?: (msg: string, type?: 'success' | 'error') => void;
}

export function AdminProviders({ onShowToast }: AdminProvidersProps = {}) {
  const { tr, formatDateTime } = usePreferences();
  const { isOnline, getBlockedMessage } = useOffline();

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [providers, setProviders] = useState<TenantOwnerAggregateRow[]>([]);
  const [revenueSummary, setRevenueSummary] = useState({
    totalLicenceRevenueBdt: 0,
    paymentCount: 0,
  });
  const [licencePayments, setLicencePayments] = useState<LicencePaymentRecord[]>([]);
  const [paymentsModalOpen, setPaymentsModalOpen] = useState(false);

  const [statusFilter, setStatusFilter] = useState<
    'all' | 'pending_setup' | 'active' | 'grace_window' | 'expired_paused' | 'suspended' | 'deleted'
  >('all');
  const [searchQuery, setSearchQuery] = useState('');

  // Create modal
  const [createOpen, setCreateOpen] = useState(false);
  const [cBrandName, setCBrandName] = useState('');
  const [cBuyerName, setCBuyerName] = useState('');
  const [cBuyerContact, setCBuyerContact] = useState('');
  const [cSlug, setCSlug] = useState('');
  const [cSlugManual, setCSlugManual] = useState(false);
  const [cEdition, setCEdition] = useState<LicenceEdition>('provider');
  const [cBoundDomain, setCBoundDomain] = useState('');
  const [cAllowedDomains, setCAllowedDomains] = useState('');
  const [cIsLifetime, setCIsLifetime] = useState(false);
  const [cExpiryDate, setCExpiryDate] = useState(() => toDateInputValue(null));
  const [cAllowedPhones, setCAllowedPhones] = useState('2');
  const [cMaxCustomers, setCMaxCustomers] = useState('100');
  const [cMaxWebsites, setCMaxWebsites] = useState('5');
  const [cMonthlySmsCap, setCMonthlySmsCap] = useState('50000');
  const [cSupportNote, setCSupportNote] = useState('');
  const [cPricePaidBdt, setCPricePaidBdt] = useState('');
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);

  const [createdResult, setCreatedResult] = useState<CreatedProviderResponse | null>(null);
  const [copiedField, setCopiedField] = useState<string | null>(null);

  // Selected Provider Detail Modal
  const [selectedTenantId, setSelectedTenantId] = useState<string | null>(null);
  const selectedRow = useMemo(
    () => providers.find((p) => p.tenant.id === selectedTenantId) ?? null,
    [providers, selectedTenantId]
  );

  // Detail sub-actions
  const [actionMode, setActionMode] = useState<
    null | 'limits' | 'payment' | 'suspend' | 'reactivate' | 'reset_binding' | 'soft_delete'
  >(null);
  const [actionBusy, setActionBusy] = useState(false);
  const [actionFeedback, setActionFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(
    null
  );

  // Limits form
  const [lEdition, setLEdition] = useState<LicenceEdition>('provider');
  const [lBoundDomain, setLBoundDomain] = useState('');
  const [lAllowedDomains, setLAllowedDomains] = useState('');
  const [lAllowedPhones, setLAllowedPhones] = useState('2');
  const [lMaxCustomers, setLMaxCustomers] = useState('0');
  const [lMaxWebsites, setLMaxWebsites] = useState('0');
  const [lMonthlySmsCap, setLMonthlySmsCap] = useState('0');
  const [lIsLifetime, setLIsLifetime] = useState(false);
  const [lExpiryDate, setLExpiryDate] = useState('');
  const [lSupportNote, setLSupportNote] = useState('');
  const [lReason, setLReason] = useState('');

  // Payment form
  const [pAmount, setPAmount] = useState('');
  const [pMethod, setPMethod] = useState('বিকাশ / ব্যাংক ট্রান্সফার');
  const [pReference, setPReference] = useState('');
  const [pNote, setPNote] = useState('');

  // Reason / Soft delete confirm
  const [mReason, setMReason] = useState('');
  const [mConfirmText, setMConfirmText] = useState('');

  // Support Inspection Modal
  const [inspectionResult, setInspectionResult] = useState<ProviderSupportInspection | null>(null);
  const [inspecting, setInspecting] = useState(false);

  const loadProviders = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [provData, payList] = await Promise.all([
        fetchPlatformProvidersApi(),
        fetchLicencePaymentsApi(),
      ]);
      setProviders(provData.providers);
      setRevenueSummary(provData.licenceRevenueSummary);
      setLicencePayments(payList);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'প্রোভাইডার তালিকা লোড করা যায়নি।');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadProviders();
  }, [loadProviders]);

  const filteredProviders = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return providers.filter((row) => {
      if (statusFilter !== 'all') {
        if (statusFilter === 'grace_window' || statusFilter === 'expired_paused') {
          if (row.lifecycle.phase !== statusFilter) return false;
        } else if (row.tenant.status !== statusFilter) {
          return false;
        }
      }
      if (!q) return true;
      return (
        row.tenant.brandName.toLowerCase().includes(q) ||
        row.tenant.slug.toLowerCase().includes(q) ||
        row.tenant.boundDomain.toLowerCase().includes(q) ||
        (row.tenant.ownerEmail || '').toLowerCase().includes(q)
      );
    });
  }, [providers, statusFilter, searchQuery]);

  const copyText = async (key: string, value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedField(key);
      setTimeout(() => setCopiedField(null), 2000);
    } catch {
      // Ignore clipboard failures
    }
  };

  const handleOpenCreate = () => {
    setCBrandName('');
    setCBuyerName('');
    setCBuyerContact('');
    setCSlug('');
    setCSlugManual(false);
    setCEdition('provider');
    setCBoundDomain('');
    setCAllowedDomains('');
    setCIsLifetime(false);
    setCExpiryDate(toDateInputValue(null));
    setCAllowedPhones('2');
    setCMaxCustomers('100');
    setCMaxWebsites('5');
    setCMonthlySmsCap('50000');
    setCSupportNote('');
    setCPricePaidBdt('');
    setCreateError(null);
    setCreateOpen(true);
  };

  const handleBrandInputChange = (val: string) => {
    setCBrandName(val);
    if (!cSlugManual) {
      setCSlug(val.trim() ? slugifyTenantBrand(val) : '');
    }
  };

  const handleCreateSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (creating) return;
    setCreateError(null);
    if (!isOnline) {
      const msg = getBlockedMessage();
      setCreateError(msg);
      onShowToast?.(msg, 'error');
      return;
    }
    if (cBrandName.trim().length < 2) {
      const msg = 'ব্র্যান্ডের নাম কমপক্ষে ২ অক্ষরের হতে হবে।';
      setCreateError(msg);
      return;
    }
    if (!cBoundDomain.trim() || !cBoundDomain.trim().includes('.')) {
      const msg = 'সঠিক ডোমেইন নাম লিখুন (যেমন: sms.example.com)।';
      setCreateError(msg);
      return;
    }
    if (!cIsLifetime && !cExpiryDate) {
      const msg = 'লাইসেন্সের মেয়াদের তারিখ নির্বাচন করুন অথবা লাইফটাইম চালু করুন।';
      setCreateError(msg);
      return;
    }
    if (cPricePaidBdt.trim() && (Number.isNaN(Number(cPricePaidBdt)) || Number(cPricePaidBdt) < 0)) {
      const msg = 'সঠিক পরিশোধিত টাকার পরিমাণ দিন।';
      setCreateError(msg);
      return;
    }
    setCreating(true);
    try {
      const res = await createProviderTenantApi({
        brandName: cBrandName.trim(),
        buyerName: cBuyerName.trim() || undefined,
        buyerContact: cBuyerContact.trim() || undefined,
        slug: cSlug.trim() || undefined,
        edition: cEdition,
        boundDomain: cBoundDomain.trim(),
        allowedDomains: cAllowedDomains.trim() || undefined,
        isLifetime: cIsLifetime,
        expiryDate: cIsLifetime ? undefined : cExpiryDate,
        allowedPhones: Math.max(1, Math.floor(Number(cAllowedPhones) || 2)),
        maxCustomers: Math.max(0, Math.floor(Number(cMaxCustomers) || 0)),
        maxWebsitesPerCustomer: Math.max(0, Math.floor(Number(cMaxWebsites) || 0)),
        monthlySmsCap: Math.max(0, Math.floor(Number(cMonthlySmsCap) || 0)),
        supportLevelNote: cSupportNote.trim() || undefined,
        pricePaidBdt: cPricePaidBdt.trim() ? Number(cPricePaidBdt) : null,
      });
      setCreateOpen(false);
      setCreatedResult(res);
      onShowToast?.(`"${cBrandName.trim()}" প্রোভাইডার তৈরি হয়েছে।`, 'success');
      await loadProviders();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'প্রোভাইডার তৈরি করা যায়নি।';
      setCreateError(msg);
      onShowToast?.(msg, 'error');
    } finally {
      setCreating(false);
    }
  };

  const openDetailAction = (
    mode: 'limits' | 'payment' | 'suspend' | 'reactivate' | 'reset_binding' | 'soft_delete'
  ) => {
    if (!selectedRow) return;
    setActionMode(mode);
    setActionFeedback(null);
    setMReason('');
    setMConfirmText('');
    if (mode === 'limits') {
      const lim = selectedRow.licence?.limits;
      setLEdition(selectedRow.tenant.edition);
      setLBoundDomain(selectedRow.tenant.boundDomain);
      setLAllowedDomains((selectedRow.tenant.allowedDomains || []).join(', '));
      setLAllowedPhones(String(lim?.allowedPhones ?? 2));
      setLMaxCustomers(String(lim?.maxCustomers ?? 0));
      setLMaxWebsites(String(lim?.maxWebsitesPerCustomer ?? 0));
      setLMonthlySmsCap(String(lim?.monthlySmsCap ?? 0));
      setLIsLifetime(Boolean(selectedRow.licence?.isLifetime));
      setLExpiryDate(toDateInputValue(selectedRow.licence?.expiresAtMs));
      setLSupportNote(lim?.supportLevelNote || '');
      setLReason('');
    }
    if (mode === 'payment') {
      setPAmount('');
      setPMethod('বিকাশ / ব্যাংক ট্রান্সফার');
      setPReference('');
      setPNote('');
    }
  };

  const handleDetailActionSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (actionBusy || !selectedRow || !actionMode) return;
    if (!isOnline) {
      const msg = getBlockedMessage();
      setActionFeedback({ type: 'err', text: msg });
      onShowToast?.(msg, 'error');
      return;
    }
    if (actionMode === 'payment' && (!Number.isFinite(Number(pAmount)) || Number(pAmount) <= 0)) {
      const msg = 'সঠিক পেমেন্ট পরিমাণ লিখুন (০-এর বেশি)।';
      setActionFeedback({ type: 'err', text: msg });
      onShowToast?.(msg, 'error');
      return;
    }
    if (
      (actionMode === 'suspend' || actionMode === 'reset_binding' || actionMode === 'soft_delete') &&
      mReason.trim().length < 3
    ) {
      const msg = 'এই কাজের জন্য কারণ লেখা বাধ্যতামূলক (কমপক্ষে ৩ অক্ষর)।';
      setActionFeedback({ type: 'err', text: msg });
      onShowToast?.(msg, 'error');
      return;
    }
    setActionBusy(true);
    setActionFeedback(null);
    try {
      let msg = '';
      const tid = selectedRow.tenant.id;
      if (actionMode === 'limits') {
        msg = await updateProviderLimitsApi(tid, {
          reason: lReason.trim(),
          edition: lEdition,
          boundDomain: lBoundDomain.trim(),
          allowedDomains: lAllowedDomains.trim(),
          allowedPhones: Math.max(1, Math.floor(Number(lAllowedPhones) || 1)),
          maxCustomers: Math.max(0, Math.floor(Number(lMaxCustomers) || 0)),
          maxWebsitesPerCustomer: Math.max(0, Math.floor(Number(lMaxWebsites) || 0)),
          monthlySmsCap: Math.max(0, Math.floor(Number(lMonthlySmsCap) || 0)),
          isLifetime: lIsLifetime,
          expiryDate: lIsLifetime ? undefined : lExpiryDate,
          supportLevelNote: lSupportNote.trim() || undefined,
        });
      } else if (actionMode === 'payment') {
        const res = await recordProviderPaymentApi(tid, {
          amountBdt: Number(pAmount),
          paymentMethod: pMethod.trim(),
          reference: pReference.trim() || undefined,
          note: pNote.trim() || undefined,
        });
        msg = res.message;
      } else if (actionMode === 'suspend') {
        msg = await suspendProviderApi(tid, mReason.trim());
      } else if (actionMode === 'reactivate') {
        msg = await reactivateProviderApi(tid, mReason.trim() || undefined);
      } else if (actionMode === 'reset_binding') {
        msg = await resetProviderBindingApi(tid, mReason.trim());
      } else if (actionMode === 'soft_delete') {
        msg = await softDeleteProviderApi(tid, mReason.trim(), mConfirmText.trim());
      }
      setActionFeedback({ type: 'ok', text: msg });
      onShowToast?.(msg || 'আপডেট সম্পন্ন হয়েছে।', 'success');
      setActionMode(null);
      await loadProviders();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'কাজটি সম্পন্ন করা যায়নি।';
      setActionFeedback({ type: 'err', text: msg });
      onShowToast?.(msg, 'error');
    } finally {
      setActionBusy(false);
    }
  };

  const handleRestore = async (tid: string) => {
    if (actionBusy) return;
    setActionBusy(true);
    setActionFeedback(null);
    try {
      const msg = await restoreProviderApi(tid);
      setActionFeedback({ type: 'ok', text: msg });
      onShowToast?.(msg, 'success');
      await loadProviders();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'পুনরুদ্ধার করা যায়নি।';
      setActionFeedback({ type: 'err', text: msg });
      onShowToast?.(msg, 'error');
    } finally {
      setActionBusy(false);
    }
  };

  const handlePurge = async (tid: string) => {
    if (actionBusy) return;
    setActionBusy(true);
    setActionFeedback(null);
    try {
      const msg = await purgeProviderApi(tid);
      setActionFeedback({ type: 'ok', text: msg });
      onShowToast?.(msg, 'success');
      setSelectedTenantId(null);
      await loadProviders();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'মুছে ফেলা যায়নি।';
      setActionFeedback({ type: 'err', text: msg });
      onShowToast?.(msg, 'error');
    } finally {
      setActionBusy(false);
    }
  };

  const handleInspect = async (tid: string) => {
    if (inspecting) return;
    setInspecting(true);
    setActionFeedback(null);
    try {
      const data = await inspectProviderDiagnosticsApi(tid);
      setInspectionResult(data);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'ডায়াগনস্টিকস লোড করা যায়নি।';
      setActionFeedback({ type: 'err', text: msg });
      onShowToast?.(msg, 'error');
    } finally {
      setInspecting(false);
    }
  };

  const handleExport = async (tid: string, slug: string) => {
    try {
      await exportProviderMetadataApi(tid, slug);
      const msg = tr('টেন্যান্ট মেটাডাটা JSON ডাউনলোড হয়েছে।', 'Tenant metadata JSON downloaded.');
      setActionFeedback({ type: 'ok', text: msg });
      onShowToast?.(msg, 'success');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'এক্সপোর্ট করা যায়নি।';
      setActionFeedback({ type: 'err', text: msg });
      onShowToast?.(msg, 'error');
    }
  };

  const renderStatusBadge = (row: TenantOwnerAggregateRow) => {
    const st = row.tenant.status;
    const phase = row.lifecycle.phase;
    if (st === 'deleted') {
      return (
        <span className="px-2.5 py-1 rounded-lg text-xs font-semibold bg-[#FDF2F2] text-[#9B1C1C]">
          সফট-ডিলিট ({row.softDeleteState.daysUntilPurge ?? 0} দিন)
        </span>
      );
    }
    if (st === 'suspended') {
      return (
        <span className="px-2.5 py-1 rounded-lg text-xs font-semibold bg-[#FDF2F2] text-[#9B1C1C]">
          স্থগিত
        </span>
      );
    }
    if (phase === 'grace_window') {
      return (
        <span className="px-2.5 py-1 rounded-lg text-xs font-semibold bg-[#FFF8EB] text-[#8A5A00]">
          গ্রেস ({row.lifecycle.graceDaysRemaining ?? 0} দিন)
        </span>
      );
    }
    if (phase === 'expired_paused' || phase === 'revoked') {
      return (
        <span className="px-2.5 py-1 rounded-lg text-xs font-semibold bg-[#FDF2F2] text-[#9B1C1C]">
          মেয়াদ শেষ / বন্ধ
        </span>
      );
    }
    if (st === 'pending_setup' || !row.tenant.setupCompleted) {
      return (
        <span className="px-2.5 py-1 rounded-lg text-xs font-semibold bg-[#FFF8EB] text-[#8A5A00]">
          সেটআপ বাকি
        </span>
      );
    }
    return (
      <span className="px-2.5 py-1 rounded-lg text-xs font-semibold brand-soft-bg brand-text">
        সক্রিয়
      </span>
    );
  };

  const statusCounts = useMemo(() => {
    let active = 0;
    let pending = 0;
    let graceOrExpired = 0;
    let suspendedOrDeleted = 0;
    for (const r of providers) {
      if (r.tenant.status === 'deleted' || r.tenant.status === 'suspended') {
        suspendedOrDeleted += 1;
      } else if (r.lifecycle.phase === 'grace_window' || r.lifecycle.phase === 'expired_paused') {
        graceOrExpired += 1;
      } else if (r.tenant.status === 'pending_setup' || !r.tenant.setupCompleted) {
        pending += 1;
      } else {
        active += 1;
      }
    }
    return { active, pending, graceOrExpired, suspendedOrDeleted };
  }, [providers]);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl sm:text-3xl font-bold text-[#122622]">
          {tr('প্রোভাইডার (রিসেলার টেন্যান্ট)', 'Providers (Reseller Tenants)')}
        </h1>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void loadProviders()}
            disabled={loading}
            className="min-h-[44px] px-3.5 py-2 rounded-xl border border-[#D8D1C5] bg-white text-sm font-semibold text-[#2A3A35] inline-flex items-center gap-1.5 cursor-pointer"
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
            {tr('রিফ্রেশ', 'Refresh')}
          </button>
          <button
            type="button"
            onClick={handleOpenCreate}
            data-testid="create-provider-btn"
            className="min-h-[44px] px-4 py-2 rounded-xl brand-bg text-white text-sm font-semibold inline-flex items-center gap-2 cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            {tr('নতুন প্রোভাইডার তৈরি', 'New Provider')}
          </button>
        </div>
      </div>

      {/* Strictly Separated Licence Fee Revenue & Tenant Summary */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
        <div className="card-surface p-4 border border-[#ECE5DA] space-y-1.5">
          <div className="flex items-center justify-between text-xs font-semibold text-[#5A6A65]">
            <span>{tr('মোট লাইসেন্স ফি আয় (SMS আয় থেকে আলাদা)', 'Licence Fee Revenue (Separate)')}</span>
            <Banknote className="w-4 h-4 brand-text" />
          </div>
          <div className="text-2xl font-bold text-[#122622] tabular-nums">
            ৳{revenueSummary.totalLicenceRevenueBdt.toLocaleString('en-US')}
          </div>
          <div className="flex items-center justify-between text-xs text-[#5A6A65]">
            <span>{revenueSummary.paymentCount}টি পেমেন্ট</span>
            <button
              type="button"
              onClick={() => setPaymentsModalOpen(true)}
              className="brand-text font-semibold hover:underline cursor-pointer"
            >
              তালিকা দেখুন
            </button>
          </div>
        </div>

        <div className="card-surface p-4 border border-[#ECE5DA] space-y-1.5">
          <div className="flex items-center justify-between text-xs font-semibold text-[#5A6A65]">
            <span>{tr('সক্রিয় প্রোভাইডার', 'Active Providers')}</span>
            <Building2 className="w-4 h-4 brand-text" />
          </div>
          <div className="text-2xl font-bold text-[#122622] tabular-nums">{statusCounts.active}</div>
          <div className="text-xs text-[#5A6A65]">মোট {providers.length}টি টেন্যান্ট</div>
        </div>

        <div className="card-surface p-4 border border-[#ECE5DA] space-y-1.5">
          <div className="flex items-center justify-between text-xs font-semibold text-[#5A6A65]">
            <span>{tr('সেটআপ বাকি / গ্রেস', 'Pending Setup / Grace')}</span>
            <AlertTriangle className="w-4 h-4 text-[#A66E0A]" />
          </div>
          <div className="text-2xl font-bold text-[#122622] tabular-nums">
            {statusCounts.pending} / {statusCounts.graceOrExpired}
          </div>
          <div className="text-xs text-[#5A6A65]">সেটআপ / মেয়াদ-সতর্কতা</div>
        </div>

        <div className="card-surface p-4 border border-[#ECE5DA] space-y-1.5">
          <div className="flex items-center justify-between text-xs font-semibold text-[#5A6A65]">
            <span>{tr('স্থগিত / সফট-ডিলিট', 'Suspended / Soft-Deleted')}</span>
            <ShieldAlert className="w-4 h-4 text-[#B42318]" />
          </div>
          <div className="text-2xl font-bold text-[#122622] tabular-nums">
            {statusCounts.suspendedOrDeleted}
          </div>
          <div className="text-xs text-[#5A6A65]">৩০ দিনের মধ্যে পুনরুদ্ধারযোগ্য</div>
        </div>
      </div>

      {/* Isolation & Privacy Notice */}
      <div className="card-surface p-4 border border-[#ECE5DA] flex items-start gap-3 text-sm text-[#3B4B46]">
        <ShieldCheck className="w-5 h-5 brand-text shrink-0 mt-0.5" />
        <p className="leading-relaxed">
          প্রতিটি প্রোভাইডার টেন্যান্টের গ্রাহক, SMS, ফোন, পেমেন্ট ও ব্র্যান্ডিং সম্পূর্ণ আলাদা। আপনি এখানে শুধুমাত্র সারসংক্ষেপ ও সীমা দেখতে পাবেন — ক্রেতা অ্যাডমিন অনুমতি (Support-Access) চালু না করলে কোনো বিস্তারিত ডায়াগনস্টিকস দেখা যায় না।
        </p>
      </div>

      {/* Filter & Search Bar */}
      <div className="card-surface p-4 border border-[#ECE5DA] flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-1.5">
          {(
            [
              { id: 'all', label: 'সব' },
              { id: 'active', label: 'সক্রিয়' },
              { id: 'pending_setup', label: 'সেটআপ বাকি' },
              { id: 'grace_window', label: 'গ্রেস পিরিয়ড' },
              { id: 'expired_paused', label: 'মেয়াদ শেষ' },
              { id: 'suspended', label: 'স্থগিত' },
              { id: 'deleted', label: 'সফট-ডিলিট' },
            ] as const
          ).map((f) => (
            <button
              key={f.id}
              type="button"
              onClick={() => setStatusFilter(f.id)}
              className={`min-h-[36px] px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer transition-colors ${
                statusFilter === f.id
                  ? 'brand-bg text-white'
                  : 'bg-[#FAF6F0] text-[#3B4B46] hover:bg-[#EFE9DF]'
              }`}
            >
              {f.label}
            </button>
          ))}
        </div>

        <div className="relative w-full sm:w-64">
          <Search className="w-4 h-4 text-[#6A7974] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="search"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder={tr('নাম, স্লাগ বা ডোমেইন খুঁজুন...', 'Search brand, slug or domain...')}
            className="w-full min-h-[40px] pl-9 pr-3 py-1.5 rounded-xl border border-[#D8D1C5] text-sm focus:outline-none focus:border-[var(--brand-primary)]"
          />
        </div>
      </div>

      {error && (
        <div role="alert" className="rounded-2xl bg-[#FDF2F2] border border-[#F5C6C6] p-4 text-sm text-[#9B1C1C]">
          {error}
        </div>
      )}

      {/* Provider Cards Grid */}
      {loading ? (
        <div className="card-surface p-8 border border-[#ECE5DA] text-center text-sm text-[#5A6A65]">
          {tr('প্রোভাইডার তথ্য লোড হচ্ছে...', 'Loading providers...')}
        </div>
      ) : filteredProviders.length === 0 ? (
        <div className="card-surface p-8 border border-[#ECE5DA] text-center space-y-2.5">
          <div className="w-12 h-12 rounded-2xl brand-soft-bg brand-text mx-auto flex items-center justify-center">
            <Building2 className="w-6 h-6" />
          </div>
          <p className="text-base font-semibold text-[#122622]">
            {providers.length === 0
              ? 'এখনও কোনো প্রোভাইডার টেন্যান্ট তৈরি করা হয়নি'
              : 'নির্বাচিত ফিল্টারে কোনো প্রোভাইডার পাওয়া যায়নি'}
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {filteredProviders.map((row) => (
            <div
              key={row.tenant.id}
              className="card-surface p-5 border border-[#ECE5DA] space-y-4 flex flex-col justify-between"
            >
              <div className="space-y-3">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <h3 className="text-lg font-bold text-[#122622] truncate">
                        {row.tenant.brandName}
                      </h3>
                      <span className="text-[11px] px-2 py-0.5 rounded-md bg-[#FAF6F0] border border-[#E2DBD0] font-semibold text-[#3B4B46]">
                        {row.tenant.edition === 'single_user' ? 'Single-User' : 'Provider'}
                      </span>
                    </div>
                    <div className="text-xs text-[#5A6A65] mt-0.5 font-mono break-all" data-no-translate="true">
                      /t/{row.tenant.slug} · {row.tenant.boundDomain}
                    </div>
                    {row.tenant.ownerEmail && (
                      <div className="text-xs text-[#6A7974] mt-0.5" data-no-translate="true">
                        মালিক: {row.tenant.ownerEmail}
                      </div>
                    )}
                  </div>
                  {renderStatusBadge(row)}
                </div>

                {/* Usage Limits Progress */}
                <div className="rounded-xl bg-[#FAF6F0] border border-[#E5DED3] p-3.5 space-y-2.5">
                  <UsageBar
                    label="গ্রাহক অ্যাকাউন্ট"
                    used={row.aggregates.customerCount}
                    max={row.aggregates.maxCustomers}
                  />
                  <UsageBar
                    label="গেটওয়ে ফোন"
                    used={row.aggregates.totalPhonesCount}
                    max={row.aggregates.allowedPhones}
                  />
                  <UsageBar
                    label="মাসিক SMS পার্ট"
                    used={row.aggregates.monthlySmsUsed}
                    max={row.aggregates.monthlySmsCap}
                  />
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[#5A6A65] tabular-nums">
                  <span>
                    লাইসেন্স:{' '}
                    <strong className="font-mono text-[#122622]" data-no-translate="true">
                      {row.licence?.maskedKey || '—'}
                    </strong>
                  </span>
                  <span>
                    লাইসেন্স ফি:{' '}
                    <strong className="text-[#122622]">
                      ৳{row.aggregates.totalLicencePaidBdt.toLocaleString('en-US')}
                    </strong>
                  </span>
                  <span>
                    সাপোর্ট অ্যাক্সেস:{' '}
                    <strong className={row.supportAccessActive ? 'brand-text' : 'text-[#6A7974]'}>
                      {row.supportAccessActive ? 'অনুমোদিত' : 'বন্ধ'}
                    </strong>
                  </span>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 pt-3 border-t border-[#F0EAE0]">
                <a
                  href={`/t/${encodeURIComponent(row.tenant.slug)}`}
                  target="_blank"
                  rel="noreferrer"
                  className="text-xs font-semibold brand-text inline-flex items-center gap-1 hover:underline"
                >
                  পোর্টাল দেখুন <ExternalLink className="w-3.5 h-3.5" />
                </a>
                <div className="flex items-center gap-2">
                  {row.supportAccessActive && (
                    <button
                      type="button"
                      onClick={() => void handleInspect(row.tenant.id)}
                      disabled={inspecting}
                      className="min-h-[38px] px-3 py-1.5 rounded-lg border border-[var(--brand-primary)]/40 brand-soft-bg brand-text text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                    >
                      <Eye className="w-3.5 h-3.5" />
                      ডায়াগনস্টিকস
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedTenantId(row.tenant.id);
                      setActionMode(null);
                      setActionFeedback(null);
                    }}
                    className="min-h-[38px] px-3.5 py-1.5 rounded-lg brand-bg text-white text-xs font-semibold cursor-pointer"
                  >
                    ব্যবস্থাপনা
                  </button>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Create New Provider Modal */}
      <Modal
        open={createOpen}
        title="নতুন প্রোভাইডার / রিসেলার তৈরি করুন"
        onClose={() => !creating && setCreateOpen(false)}
        maxWidthClass="max-w-xl"
      >
        <form onSubmit={handleCreateSubmit} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            <div className="space-y-1">
              <label className="block text-sm font-medium text-[#2A3A35]">ব্র্যান্ডের নাম *</label>
              <input
                type="text"
                required
                maxLength={60}
                value={cBrandName}
                onChange={(e) => handleBrandInputChange(e.target.value)}
                placeholder="যেমন: MetroSMS BD"
                className="w-full min-h-[42px] px-3 py-2 rounded-xl border border-[#D8D1C5] text-sm"
              />
            </div>

            <div className="space-y-1">
              <label className="block text-sm font-medium text-[#2A3A35]">টেন্যান্ট স্লাগ (/t/slug) *</label>
              <input
                type="text"
                required
                maxLength={48}
                value={cSlug}
                onChange={(e) => {
                  setCSlugManual(true);
                  setCSlug(e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, ''));
                }}
                placeholder="metrosms-bd"
                className="w-full min-h-[42px] px-3 py-2 rounded-xl border border-[#D8D1C5] font-mono text-sm"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            <div className="space-y-1">
              <label className="block text-sm font-medium text-[#2A3A35]">ক্রেতার নাম</label>
              <input
                type="text"
                maxLength={100}
                value={cBuyerName}
                onChange={(e) => setCBuyerName(e.target.value)}
                placeholder="প্রোভাইডার মালিক"
                className="w-full min-h-[42px] px-3 py-2 rounded-xl border border-[#D8D1C5] text-sm"
              />
            </div>

            <div className="space-y-1">
              <label className="block text-sm font-medium text-[#2A3A35]">যোগাযোগ (ফোন/ইমেইল)</label>
              <input
                type="text"
                maxLength={120}
                value={cBuyerContact}
                onChange={(e) => setCBuyerContact(e.target.value)}
                placeholder="017XXXXXXXX"
                className="w-full min-h-[42px] px-3 py-2 rounded-xl border border-[#D8D1C5] text-sm"
              />
            </div>
          </div>

          <div className="space-y-1.5">
            <span className="block text-sm font-medium text-[#2A3A35]">এডিশন</span>
            <div className="grid grid-cols-2 gap-2.5">
              {(
                [
                  { id: 'provider', label: 'Provider Edition (রিসেলার)' },
                  { id: 'single_user', label: 'Single-User Edition' },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setCEdition(opt.id)}
                  className={`min-h-[42px] px-3 py-2 rounded-xl border text-xs sm:text-sm font-semibold cursor-pointer ${
                    cEdition === opt.id
                      ? 'brand-soft-bg brand-text border-[var(--brand-primary)]'
                      : 'bg-white border-[#D8D1C5] text-[#4E5E59]'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            <div className="space-y-1">
              <label className="block text-sm font-medium text-[#2A3A35]">প্রাইমারি ডোমেইন *</label>
              <input
                type="text"
                required
                value={cBoundDomain}
                onChange={(e) => setCBoundDomain(e.target.value)}
                placeholder="sms.metrosms.bd"
                className="w-full min-h-[42px] px-3 py-2 rounded-xl border border-[#D8D1C5] font-mono text-sm"
              />
            </div>
            <div className="space-y-1">
              <label className="block text-sm font-medium text-[#2A3A35]">অতিরিক্ত অনুমোদিত ডোমেইন</label>
              <input
                type="text"
                value={cAllowedDomains}
                onChange={(e) => setCAllowedDomains(e.target.value)}
                placeholder="panel.metrosms.bd, app.metrosms.bd"
                className="w-full min-h-[42px] px-3 py-2 rounded-xl border border-[#D8D1C5] font-mono text-sm"
              />
            </div>
          </div>

          <div className="rounded-xl bg-[#FAF6F0] border border-[#E5DED3] p-3.5 space-y-3">
            <div className="text-xs font-bold text-[#122622]">প্যাকেজ সীমা (০ দিলে সীমাহীন)</div>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
              <div className="space-y-1">
                <label className="block text-xs text-[#4E5E59]">ফোন সংখ্যা</label>
                <input
                  type="number"
                  min={1}
                  max={200}
                  required
                  value={cAllowedPhones}
                  onChange={(e) => setCAllowedPhones(e.target.value)}
                  className="w-full min-h-[38px] px-2.5 py-1.5 rounded-lg border border-[#D8D1C5] text-sm tabular-nums bg-white"
                />
              </div>
              <div className="space-y-1">
                <label className="block text-xs text-[#4E5E59]">সর্বোচ্চ গ্রাহক</label>
                <input
                  type="number"
                  min={0}
                  value={cMaxCustomers}
                  onChange={(e) => setCMaxCustomers(e.target.value)}
                  className="w-full min-h-[38px] px-2.5 py-1.5 rounded-lg border border-[#D8D1C5] text-sm tabular-nums bg-white"
                />
              </div>
              <div className="space-y-1">
                <label className="block text-xs text-[#4E5E59]">ওয়েবসাইট/গ্রাহক</label>
                <input
                  type="number"
                  min={0}
                  value={cMaxWebsites}
                  onChange={(e) => setCMaxWebsites(e.target.value)}
                  className="w-full min-h-[38px] px-2.5 py-1.5 rounded-lg border border-[#D8D1C5] text-sm tabular-nums bg-white"
                />
              </div>
              <div className="space-y-1">
                <label className="block text-xs text-[#4E5E59]">মাসিক SMS সীমা</label>
                <input
                  type="number"
                  min={0}
                  value={cMonthlySmsCap}
                  onChange={(e) => setCMonthlySmsCap(e.target.value)}
                  className="w-full min-h-[38px] px-2.5 py-1.5 rounded-lg border border-[#D8D1C5] text-sm tabular-nums bg-white"
                />
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5 items-end">
            <div className="rounded-xl bg-[#FAF6F0] border border-[#E5DED3] p-3 space-y-2">
              <label className="flex items-center justify-between text-sm font-semibold text-[#122622] cursor-pointer">
                <span>আজীবন লাইসেন্স (Lifetime)</span>
                <input
                  type="checkbox"
                  checked={cIsLifetime}
                  onChange={(e) => setCIsLifetime(e.target.checked)}
                  className="w-4 h-4 accent-[var(--brand-primary)]"
                />
              </label>
              {!cIsLifetime && (
                <input
                  type="date"
                  required
                  value={cExpiryDate}
                  onChange={(e) => setCExpiryDate(e.target.value)}
                  className="w-full min-h-[38px] px-2.5 py-1.5 rounded-lg border border-[#D8D1C5] text-sm bg-white tabular-nums"
                />
              )}
            </div>

            <div className="space-y-1">
              <label className="block text-sm font-medium text-[#2A3A35]">প্রাথমিক লাইসেন্স ফি (৳)</label>
              <input
                type="number"
                min={0}
                value={cPricePaidBdt}
                onChange={(e) => setCPricePaidBdt(e.target.value)}
                placeholder="যেমন: 25000"
                className="w-full min-h-[42px] px-3 py-2 rounded-xl border border-[#D8D1C5] text-sm tabular-nums"
              />
            </div>
          </div>

          <div className="space-y-1">
            <label className="block text-sm font-medium text-[#2A3A35]">সাপোর্ট স্তর / চুক্তি নোট (ঐচ্ছিক)</label>
            <input
              type="text"
              maxLength={250}
              value={cSupportNote}
              onChange={(e) => setCSupportNote(e.target.value)}
              placeholder="Priority Support / White-label Agreement"
              className="w-full min-h-[42px] px-3 py-2 rounded-xl border border-[#D8D1C5] text-sm"
            />
          </div>

          {createError && (
            <div role="alert" className="rounded-xl bg-[#FDF2F2] border border-[#F5C6C6] p-3 text-sm text-[#9B1C1C]">
              {createError}
            </div>
          )}

          <div className="flex justify-end gap-2.5 pt-2">
            <button
              type="button"
              disabled={creating}
              onClick={() => setCreateOpen(false)}
              className="min-h-[42px] px-4 py-2 rounded-xl border border-[#D8D1C5] text-sm font-semibold text-[#4E5E59] cursor-pointer"
            >
              বাতিল
            </button>
            <button
              type="submit"
              disabled={creating}
              className="min-h-[42px] px-5 py-2 rounded-xl brand-bg text-white text-sm font-semibold cursor-pointer disabled:opacity-60"
            >
              {creating ? 'তৈরি হচ্ছে...' : 'প্রোভাইডার তৈরি করুন'}
            </button>
          </div>
        </form>
      </Modal>

      {/* One-time Created Setup Link & Licence Key Modal */}
      <Modal
        open={Boolean(createdResult)}
        title="নতুন প্রোভাইডার তৈরি সম্পন্ন হয়েছে"
        onClose={() => setCreatedResult(null)}
        maxWidthClass="max-w-lg"
      >
        {createdResult && (
          <div className="space-y-4">
            <div className="rounded-xl bg-[#FFF8EB] border border-[#F3D79B] p-3.5 flex items-start gap-2.5 text-sm text-[#7A4F00]">
              <AlertTriangle className="w-5 h-5 shrink-0 mt-0.5" />
              <p>
                নিচের <strong>সেটআপ লিংক</strong> এবং <strong>লাইসেন্স কী</strong> শুধুমাত্র একবারই পূর্ণভাবে দেখানো হচ্ছে। কপি করে প্রোভাইডার ক্রেতাকে পাঠান।
              </p>
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-xs font-semibold text-[#4E5E59]">
                <span>গাইডেড সেটআপ লিংক</span>
                <button
                  type="button"
                  onClick={() => void copyText('setupUrl', createdResult.setupUrl)}
                  className="brand-text inline-flex items-center gap-1 cursor-pointer"
                >
                  {copiedField === 'setupUrl' ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                  {copiedField === 'setupUrl' ? 'কপি হয়েছে' : 'কপি'}
                </button>
              </div>
              <div
                data-no-translate="true"
                className="p-3 rounded-xl bg-[#122622] text-[#EEF6F4] font-mono text-xs break-all select-all"
              >
                {createdResult.setupUrl}
              </div>
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-xs font-semibold text-[#4E5E59]">
                <span>পূর্ণ লাইসেন্স কী</span>
                <button
                  type="button"
                  onClick={() => void copyText('licKey', createdResult.licenceKey)}
                  className="brand-text inline-flex items-center gap-1 cursor-pointer"
                >
                  {copiedField === 'licKey' ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                  {copiedField === 'licKey' ? 'কপি হয়েছে' : 'কপি'}
                </button>
              </div>
              <div
                data-no-translate="true"
                className="p-3 rounded-xl bg-[#122622] text-[#EEF6F4] font-mono text-xs break-all select-all"
              >
                {createdResult.licenceKey}
              </div>
            </div>

            <div className="flex justify-end pt-2">
              <button
                type="button"
                onClick={() => setCreatedResult(null)}
                className="min-h-[42px] px-5 py-2 rounded-xl brand-bg text-white text-sm font-semibold cursor-pointer"
              >
                সংরক্ষণ করেছি, বন্ধ করুন
              </button>
            </div>
          </div>
        )}
      </Modal>

      {/* Provider Detail & Management Modal */}
      <Modal
        open={Boolean(selectedRow)}
        title={selectedRow ? `${selectedRow.tenant.brandName} (/t/${selectedRow.tenant.slug})` : ''}
        onClose={() => !actionBusy && setSelectedTenantId(null)}
        maxWidthClass="max-w-2xl"
      >
        {selectedRow && (
          <div className="space-y-5 max-h-[78vh] overflow-y-auto pr-1">
            {selectedRow.lifecycle.bannerBn && (
              <div className="rounded-xl bg-[#FFF8EB] border border-[#F3D79B] p-3.5 text-xs text-[#7A4F00]">
                {selectedRow.lifecycle.bannerBn}
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 rounded-xl bg-[#FAF6F0] border border-[#E5DED3] p-4 text-xs text-[#3B4B46]">
              <div>
                <strong>স্লাগ ও পোর্টাল:</strong>{' '}
                <span className="font-mono" data-no-translate="true">/t/{selectedRow.tenant.slug}</span>
              </div>
              <div>
                <strong>প্রাইমারি ডোমেইন:</strong>{' '}
                <span className="font-mono" data-no-translate="true">{selectedRow.tenant.boundDomain}</span>
              </div>
              <div>
                <strong>মালিক ইমেইল:</strong>{' '}
                <span data-no-translate="true">{selectedRow.tenant.ownerEmail || 'এখনও ক্লেইম হয়নি'}</span>
              </div>
              <div>
                <strong>অনলাইন ফোন:</strong>{' '}
                {selectedRow.aggregates.onlinePhonesCount} / {selectedRow.aggregates.allowedPhones}
              </div>
              <div>
                <strong>মোট গ্রাহক:</strong>{' '}
                {selectedRow.aggregates.customerCount} / {selectedRow.aggregates.maxCustomers || 'সীমাহীন'}
              </div>
              <div>
                <strong>সর্বশেষ সক্রিয়তা:</strong>{' '}
                {formatDateTime(selectedRow.aggregates.lastActivityAtMs)}
              </div>
            </div>

            {actionFeedback && (
              <div
                role={actionFeedback.type === 'err' ? 'alert' : 'status'}
                className={`rounded-xl px-3.5 py-2.5 text-xs font-medium ${
                  actionFeedback.type === 'err'
                    ? 'bg-[#FDF2F2] border border-[#F5C6C6] text-[#9B1C1C]'
                    : 'brand-soft-bg border border-[var(--brand-primary)]/20 brand-text'
                }`}
              >
                {actionFeedback.text}
              </div>
            )}

            {/* Action Toolbar */}
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => openDetailAction('limits')}
                className="min-h-[40px] px-3 py-1.5 rounded-xl border border-[#D8D1C5] text-xs font-semibold text-[#122622] hover:bg-[#FAF6F0] inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Settings2 className="w-3.5 h-3.5 brand-text" />
                সীমা ও এডিশন পরিবর্তন
              </button>

              <button
                type="button"
                onClick={() => openDetailAction('payment')}
                className="min-h-[40px] px-3 py-1.5 rounded-xl border border-[#D8D1C5] text-xs font-semibold text-[#122622] hover:bg-[#FAF6F0] inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Banknote className="w-3.5 h-3.5 brand-text" />
                লাইসেন্স পেমেন্ট যোগ
              </button>

              <button
                type="button"
                onClick={() => openDetailAction('reset_binding')}
                className="min-h-[40px] px-3 py-1.5 rounded-xl border border-[#F3D79B] bg-[#FFF8EB] text-[#8A5A00] text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                ফোন বাইন্ডিং রিসেট
              </button>

              <button
                type="button"
                onClick={() => void handleExport(selectedRow.tenant.id, selectedRow.tenant.slug)}
                className="min-h-[40px] px-3 py-1.5 rounded-xl border border-[#D8D1C5] text-xs font-semibold text-[#122622] hover:bg-[#FAF6F0] inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" />
                মেটাডাটা এক্সপোর্ট
              </button>

              {selectedRow.supportAccessActive ? (
                <button
                  type="button"
                  onClick={() => void handleInspect(selectedRow.tenant.id)}
                  disabled={inspecting}
                  className="min-h-[40px] px-3 py-1.5 rounded-xl brand-soft-bg brand-text text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <Eye className="w-3.5 h-3.5" />
                  সাপোর্ট ডায়াগনস্টিকস দেখুন
                </button>
              ) : (
                <span className="min-h-[40px] px-3 py-1.5 rounded-xl bg-[#FAF6F0] border border-[#E2DBD0] text-[11px] text-[#6A7974] inline-flex items-center">
                  সাপোর্ট-অ্যাক্সেস চালু নেই (ক্রেতা চালু করলে দেখা যাবে)
                </span>
              )}

              {selectedRow.tenant.status === 'suspended' ? (
                <button
                  type="button"
                  onClick={() => openDetailAction('reactivate')}
                  className="min-h-[40px] px-3 py-1.5 rounded-xl brand-bg text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  পুনরায় চালু
                </button>
              ) : selectedRow.tenant.status !== 'deleted' ? (
                <button
                  type="button"
                  onClick={() => openDetailAction('suspend')}
                  className="min-h-[40px] px-3 py-1.5 rounded-xl border border-[#F0C8C8] bg-[#FDF2F2] text-[#9B1C1C] text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <ShieldAlert className="w-3.5 h-3.5" />
                  স্থগিত করুন
                </button>
              ) : null}

              {selectedRow.tenant.status !== 'deleted' ? (
                <button
                  type="button"
                  onClick={() => openDetailAction('soft_delete')}
                  className="min-h-[40px] px-3 py-1.5 rounded-xl border border-[#F0C8C8] bg-[#FDF2F2] text-[#9B1C1C] text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  সফট-ডিলিট (৩০ দিন)
                </button>
              ) : (
                <>
                  {selectedRow.softDeleteState.canRestore && (
                    <button
                      type="button"
                      disabled={actionBusy}
                      onClick={() => void handleRestore(selectedRow.tenant.id)}
                      className="min-h-[40px] px-3 py-1.5 rounded-xl brand-bg text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                    >
                      <RotateCcw className="w-3.5 h-3.5" />
                      পুনরুদ্ধার করুন
                    </button>
                  )}
                  {selectedRow.softDeleteState.canPurgePermanently && (
                    <button
                      type="button"
                      disabled={actionBusy}
                      onClick={() => void handlePurge(selectedRow.tenant.id)}
                      className="min-h-[40px] px-3 py-1.5 rounded-xl bg-[#9B1C1C] text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      স্থায়ীভাবে মুছুন
                    </button>
                  )}
                </>
              )}
            </div>

            {/* Inline Detail Action Form */}
            {actionMode && (
              <form
                onSubmit={handleDetailActionSubmit}
                className="rounded-xl bg-[#FAF6F0] border border-[#D8D1C5] p-4 space-y-3"
              >
                {actionMode === 'limits' && (
                  <>
                    <div className="text-sm font-bold text-[#122622]">
                      সীমা, মেয়াদ ও এডিশন পরিবর্তন (পুরোনো ডেটা মুছে যাবে না)
                    </div>
                    <div className="grid grid-cols-2 gap-2.5">
                      <div>
                        <label className="block text-xs text-[#4E5E59] mb-1">এডিশন</label>
                        <select
                          value={lEdition}
                          onChange={(e) => setLEdition(e.target.value as LicenceEdition)}
                          className="w-full min-h-[38px] px-2.5 rounded-lg border border-[#D8D1C5] text-xs bg-white"
                        >
                          <option value="provider">Provider Edition</option>
                          <option value="single_user">Single-User Edition</option>
                        </select>
                        {selectedRow.tenant.edition === 'provider' &&
                          lEdition === 'single_user' &&
                          selectedRow.aggregates.customerCount > 0 && (
                            <p className="text-[11px] text-[#9B1C1C] mt-1">
                              গ্রাহক ({selectedRow.aggregates.customerCount}) থাকা অবস্থায় ডাউনগ্রেড অনুমোদিত নয়।
                            </p>
                          )}
                      </div>
                      <div>
                        <label className="block text-xs text-[#4E5E59] mb-1">প্রাইমারি ডোমেইন</label>
                        <input
                          type="text"
                          value={lBoundDomain}
                          onChange={(e) => setLBoundDomain(e.target.value)}
                          className="w-full min-h-[38px] px-2.5 rounded-lg border border-[#D8D1C5] font-mono text-xs bg-white"
                        />
                      </div>
                    </div>
                    <div>
                      <label className="block text-xs text-[#4E5E59] mb-1">অনুমোদিত ডোমেইনসমূহ (কমা দিয়ে)</label>
                      <input
                        type="text"
                        value={lAllowedDomains}
                        onChange={(e) => setLAllowedDomains(e.target.value)}
                        className="w-full min-h-[38px] px-2.5 rounded-lg border border-[#D8D1C5] font-mono text-xs bg-white"
                      />
                    </div>
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                      <div>
                        <label className="block text-[11px] text-[#4E5E59]">ফোন সীমা</label>
                        <input
                          type="number"
                          min={1}
                          value={lAllowedPhones}
                          onChange={(e) => setLAllowedPhones(e.target.value)}
                          className="w-full min-h-[36px] px-2 rounded-lg border border-[#D8D1C5] text-xs bg-white tabular-nums"
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] text-[#4E5E59]">সর্বোচ্চ গ্রাহক</label>
                        <input
                          type="number"
                          min={0}
                          value={lMaxCustomers}
                          onChange={(e) => setLMaxCustomers(e.target.value)}
                          className="w-full min-h-[36px] px-2 rounded-lg border border-[#D8D1C5] text-xs bg-white tabular-nums"
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] text-[#4E5E59]">ওয়েবসাইট/গ্রাহক</label>
                        <input
                          type="number"
                          min={0}
                          value={lMaxWebsites}
                          onChange={(e) => setLMaxWebsites(e.target.value)}
                          className="w-full min-h-[36px] px-2 rounded-lg border border-[#D8D1C5] text-xs bg-white tabular-nums"
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] text-[#4E5E59]">মাসিক SMS সীমা</label>
                        <input
                          type="number"
                          min={0}
                          value={lMonthlySmsCap}
                          onChange={(e) => setLMonthlySmsCap(e.target.value)}
                          className="w-full min-h-[36px] px-2 rounded-lg border border-[#D8D1C5] text-xs bg-white tabular-nums"
                        />
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center gap-3">
                      <label className="inline-flex items-center gap-2 text-xs font-semibold text-[#122622] cursor-pointer">
                        <input
                          type="checkbox"
                          checked={lIsLifetime}
                          onChange={(e) => setLIsLifetime(e.target.checked)}
                          className="w-4 h-4 accent-[var(--brand-primary)]"
                        />
                        আজীবন মেয়াদ
                      </label>
                      {!lIsLifetime && (
                        <input
                          type="date"
                          required
                          value={lExpiryDate}
                          onChange={(e) => setLExpiryDate(e.target.value)}
                          className="min-h-[36px] px-2.5 rounded-lg border border-[#D8D1C5] text-xs bg-white tabular-nums"
                        />
                      )}
                    </div>
                    <div>
                      <label className="block text-xs text-[#4E5E59] mb-1">সাপোর্ট স্তর নোট</label>
                      <input
                        type="text"
                        value={lSupportNote}
                        onChange={(e) => setLSupportNote(e.target.value)}
                        className="w-full min-h-[38px] px-2.5 rounded-lg border border-[#D8D1C5] text-xs bg-white"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-[#122622] mb-1">কারণ (বাধ্যতামূলক) *</label>
                      <input
                        type="text"
                        required
                        minLength={3}
                        value={lReason}
                        onChange={(e) => setLReason(e.target.value)}
                        placeholder="যেমন: প্যাকেজ আপগ্রেড ও নবায়ন"
                        className="w-full min-h-[38px] px-2.5 rounded-lg border border-[#D8D1C5] text-xs bg-white"
                      />
                    </div>
                  </>
                )}

                {actionMode === 'payment' && (
                  <>
                    <div className="text-sm font-bold text-[#122622]">লাইসেন্স ফি পেমেন্ট রেকর্ড করুন</div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      <div>
                        <label className="block text-xs text-[#4E5E59] mb-1">পরিমাণ (৳) *</label>
                        <input
                          type="number"
                          min={1}
                          required
                          value={pAmount}
                          onChange={(e) => setPAmount(e.target.value)}
                          className="w-full min-h-[38px] px-2.5 rounded-lg border border-[#D8D1C5] text-xs bg-white tabular-nums"
                        />
                      </div>
                      <div>
                        <label className="block text-xs text-[#4E5E59] mb-1">মাধ্যম</label>
                        <input
                          type="text"
                          value={pMethod}
                          onChange={(e) => setPMethod(e.target.value)}
                          className="w-full min-h-[38px] px-2.5 rounded-lg border border-[#D8D1C5] text-xs bg-white"
                        />
                      </div>
                      <div>
                        <label className="block text-xs text-[#4E5E59] mb-1">রেফারেন্স / ট্রানজেকশন ID</label>
                        <input
                          type="text"
                          value={pReference}
                          onChange={(e) => setPReference(e.target.value)}
                          className="w-full min-h-[38px] px-2.5 rounded-lg border border-[#D8D1C5] text-xs bg-white font-mono"
                        />
                      </div>
                      <div>
                        <label className="block text-xs text-[#4E5E59] mb-1">নোট</label>
                        <input
                          type="text"
                          value={pNote}
                          onChange={(e) => setPNote(e.target.value)}
                          className="w-full min-h-[38px] px-2.5 rounded-lg border border-[#D8D1C5] text-xs bg-white"
                        />
                      </div>
                    </div>
                  </>
                )}

                {(actionMode === 'suspend' || actionMode === 'reset_binding' || actionMode === 'reactivate') && (
                  <>
                    <div className="text-sm font-bold text-[#122622]">
                      {actionMode === 'suspend' && 'প্রোভাইডার স্থগিত করার কারণ'}
                      {actionMode === 'reset_binding' && 'ফোন বাইন্ডিং রিসেট করার কারণ'}
                      {actionMode === 'reactivate' && 'প্রোভাইডার পুনরায় চালু করুন'}
                    </div>
                    <input
                      type="text"
                      required={actionMode !== 'reactivate'}
                      minLength={actionMode === 'suspend' ? 4 : actionMode === 'reset_binding' ? 3 : 0}
                      value={mReason}
                      onChange={(e) => setMReason(e.target.value)}
                      placeholder="কারণ লিখুন..."
                      className="w-full min-h-[38px] px-3 rounded-lg border border-[#D8D1C5] text-xs bg-white"
                    />
                  </>
                )}

                {actionMode === 'soft_delete' && (
                  <>
                    <div className="text-sm font-bold text-[#9B1C1C]">
                      সফট-ডিলিট নিশ্চিতকরণ (৩০ দিন পুনরুদ্ধারযোগ্য)
                    </div>
                    <p className="text-xs text-[#5A6A65]">
                      নিশ্চিত করতে নিচের ঘরে <strong className="font-mono" data-no-translate="true">{selectedRow.tenant.slug}</strong> টাইপ করুন এবং কারণ লিখুন।
                    </p>
                    <input
                      type="text"
                      required
                      value={mConfirmText}
                      onChange={(e) => setMConfirmText(e.target.value)}
                      placeholder={selectedRow.tenant.slug}
                      className="w-full min-h-[38px] px-3 rounded-lg border border-[#D8D1C5] text-xs font-mono bg-white"
                    />
                    <input
                      type="text"
                      required
                      minLength={4}
                      value={mReason}
                      onChange={(e) => setMReason(e.target.value)}
                      placeholder="ডিলিট করার কারণ লিখুন..."
                      className="w-full min-h-[38px] px-3 rounded-lg border border-[#D8D1C5] text-xs bg-white"
                    />
                  </>
                )}

                <div className="flex justify-end gap-2">
                  <button
                    type="button"
                    disabled={actionBusy}
                    onClick={() => setActionMode(null)}
                    className="min-h-[36px] px-3 rounded-lg border border-[#D8D1C5] text-xs font-semibold text-[#4E5E59] cursor-pointer"
                  >
                    বাতিল
                  </button>
                  <button
                    type="submit"
                    disabled={actionBusy}
                    className="min-h-[36px] px-4 rounded-lg brand-bg text-white text-xs font-semibold cursor-pointer disabled:opacity-60"
                  >
                    {actionBusy ? 'অপেক্ষা করুন...' : 'নিশ্চিত করুন'}
                  </button>
                </div>
              </form>
            )}
          </div>
        )}
      </Modal>

      {/* Support-Access Diagnostics Modal (Buyer-Authorized Only) */}
      <Modal
        open={Boolean(inspectionResult)}
        title={inspectionResult ? `সাপোর্ট ডায়াগনস্টিকস — ${inspectionResult.brandName}` : ''}
        onClose={() => setInspectionResult(null)}
        maxWidthClass="max-w-lg"
      >
        {inspectionResult && (
          <div className="space-y-4">
            <div className="rounded-xl brand-soft-bg border border-[var(--brand-primary)]/20 p-3 text-xs brand-text">
              ক্রেতা সাপোর্ট-অ্যাক্সেস চালু রেখেছেন (বাকি: {inspectionResult.remainingHours ?? 0} ঘণ্টা)। এই পরিদর্শনটি ক্রেতার অডিট লগে দৃশ্যমান রয়েছে।
            </div>

            <div className="grid grid-cols-2 gap-3 text-xs">
              <div className="rounded-xl bg-[#FAF6F0] border border-[#E5DED3] p-3">
                <div className="text-[#5A6A65]">অপেক্ষমাণ কিউ</div>
                <div className="text-lg font-bold text-[#122622] tabular-nums">
                  {inspectionResult.queueDepth}
                </div>
              </div>
              <div className="rounded-xl bg-[#FAF6F0] border border-[#E5DED3] p-3">
                <div className="text-[#5A6A65]">যুক্ত ফোন</div>
                <div className="text-lg font-bold text-[#122622] tabular-nums">
                  {inspectionResult.devices.length}
                </div>
              </div>
            </div>

            <div className="space-y-2">
              <div className="text-xs font-bold text-[#122622] flex items-center gap-1.5">
                <Smartphone className="w-3.5 h-3.5 brand-text" /> গেটওয়ে ফোন অবস্থা
              </div>
              {inspectionResult.devices.length === 0 ? (
                <p className="text-xs text-[#6A7974]">কোনো ফোন যুক্ত নেই।</p>
              ) : (
                <div className="space-y-1.5">
                  {inspectionResult.devices.map((d) => (
                    <div
                      key={d.deviceId}
                      className="rounded-xl border border-[#ECE5DA] p-2.5 flex items-center justify-between text-xs"
                    >
                      <span className="font-semibold text-[#122622]">{d.deviceName}</span>
                      <span className="text-[#5A6A65]">
                        {d.paused ? 'বিরতিতে' : d.status} · {formatDateTime(d.lastSeenMs)}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="space-y-2">
              <div className="text-xs font-bold text-[#122622] flex items-center gap-1.5">
                <Users className="w-3.5 h-3.5 text-[#B42318]" /> সাম্প্রতিক ব্যর্থতা (মাস্কড)
              </div>
              {inspectionResult.recentFailures.length === 0 ? (
                <p className="text-xs text-[#6A7974]">সাম্প্রতিক ব্যর্থতা নেই।</p>
              ) : (
                <div className="space-y-1.5 max-h-48 overflow-y-auto">
                  {inspectionResult.recentFailures.map((f) => (
                    <div
                      key={f.id}
                      className="rounded-xl border border-[#ECE5DA] p-2.5 text-xs flex items-center justify-between gap-2"
                    >
                      <span className="font-mono text-[#122622]" data-no-translate="true">
                        {f.maskedRecipient}
                      </span>
                      <span className="text-[#9B1C1C] truncate">{f.failureReason}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}
      </Modal>

      {/* Licence Revenue Payments History Modal */}
      <Modal
        open={paymentsModalOpen}
        title="লাইসেন্স ফি পেমেন্ট ইতিহাস (SMS আয় থেকে আলাদা)"
        onClose={() => setPaymentsModalOpen(false)}
        maxWidthClass="max-w-xl"
      >
        <div className="space-y-3 max-h-[65vh] overflow-y-auto">
          {licencePayments.length === 0 ? (
            <p className="text-sm text-[#5A6A65] text-center py-6">
              এখনও কোনো লাইসেন্স ফি পেমেন্ট রেকর্ড হয়নি।
            </p>
          ) : (
            licencePayments.map((lp) => (
              <div
                key={lp.id}
                className="rounded-xl border border-[#ECE5DA] p-3.5 flex flex-wrap items-center justify-between gap-2 text-xs"
              >
                <div>
                  <div className="font-bold text-[#122622]">{lp.tenantBrandName}</div>
                  <div className="text-[#5A6A65] font-mono" data-no-translate="true">
                    {lp.reference} · {lp.paymentMethod}
                  </div>
                  {lp.note && <div className="text-[#6A7974] mt-0.5">{lp.note}</div>}
                </div>
                <div className="text-right tabular-nums">
                  <div className="text-sm font-bold brand-text">
                    ৳{lp.amountBdt.toLocaleString('en-US')}
                  </div>
                  <div className="text-[11px] text-[#6A7974]">{formatDateTime(lp.paidAtMs)}</div>
                </div>
              </div>
            ))
          )}
        </div>
      </Modal>
    </div>
  );
}
