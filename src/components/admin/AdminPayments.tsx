import React, { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  Edit3,
  Info,
  Lock,
  ShieldAlert,
  ShieldCheck,
  Unlink2,
  Wifi,
} from 'lucide-react';
import {
  fetchAdminPaymentSettings,
  markPurchasePaidManually,
  saveAdminPaymentSettings,
  testAdminPayVerifyConnection,
  type AdminPaymentSettingsDto,
  type PayVerifyDashboardSummaryDto,
} from '../../services/firestoreService';
import type {
  AdminActorSession,
  CheckoutReturnSessionDiagnostic,
  PaymentAuditRecord,
  PurchaseRecord,
  WebhookRejectionRecord,
} from '../../types/models';
import {
  DEFAULT_MIN_TOPUP_SMS,
  DEFAULT_PAYVERIFY_BASE_URL_HINT,
  DEFAULT_TOPUP_RATE_BDT,
  formatBdtAmount,
  getPurchaseStatusLabelBn,
  isMaskedSecretPlaceholder,
  resolvePayVerifyStatus,
  type PurchaseStatusV3,
} from '../../utils/paymentClientUtils';
import { isForbiddenCheckoutReturnHost } from '../../utils/environmentRules';
import { getDefaultPayVerifyWebhookUrl } from '../../config/apiConfig';
import { IS_TEST_ENVIRONMENT } from '../../config/firebaseConfig';
import {
  canActorPerformPermission,
  createOwnerActorSession,
} from '../../utils/prompt09Rules';
import { copyTextWithFallback } from '../../utils/adminTabHelpers';
import { formatDateTime, formatNumber } from '../../utils/smsUtils';
import { Modal } from '../Modal';
import { useOffline } from '../OfflineContext';
import { AdminActionButton, AdminSegmentedControl } from './AdminActionUI';

interface AdminPaymentsProps {
  actorSession?: AdminActorSession;
  purchases: PurchaseRecord[];
  audits: PaymentAuditRecord[];
  rejections: WebhookRejectionRecord[];
  onShowToast?: (msg: string, type?: 'success' | 'error') => void;
  onPaymentConfigChanged?: (summary: PayVerifyDashboardSummaryDto) => void;
}

type PaymentSubTab = 'settings' | 'purchases' | 'audits';
type StatusFilter = 'all' | PurchaseStatusV3;

function formatIsoDate(iso: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return formatDateTime(d);
}

export function AdminPayments({
  actorSession = createOwnerActorSession(),
  purchases,
  audits,
  rejections,
  onShowToast,
  onPaymentConfigChanged,
}: AdminPaymentsProps) {
  const { isOnline, getBlockedMessage } = useOffline();
  const isOwner = actorSession.isOwner;
  const canMarkManualPaid = canActorPerformPermission(actorSession, 'manualMarkPaid');

  const [subTab, setSubTab] = useState<PaymentSubTab>(isOwner ? 'settings' : 'purchases');
  const [loading, setLoading] = useState(isOwner);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [config, setConfig] = useState<AdminPaymentSettingsDto>({
    baseUrl: '',
    storeId: null,
    storeIdMasked: null,
    storeIdSaved: false,
    storeIdSavedAt: null,
    storeKeyMasked: null,
    storeKeySaved: false,
    storeKeySavedAt: null,
    webhookSecretMasked: null,
    webhookSecretSaved: false,
    webhookSecretSavedAt: null,
    lastTestOk: null,
    lastTestedAt: null,
    lastTestMessageBn: null,
    payverifyConnected: false,
    topUpRateBdt: DEFAULT_TOPUP_RATE_BDT,
    minTopUpSms: DEFAULT_MIN_TOPUP_SMS,
    updatedAt: null,
  });
  const defaultEnvWebhookUrl = getDefaultPayVerifyWebhookUrl();
  const [webhookUrl, setWebhookUrl] = useState(defaultEnvWebhookUrl);
  const [lastReturnDiagnostic, setLastReturnDiagnostic] =
    useState<CheckoutReturnSessionDiagnostic | null>(null);
  const [copiedWebhook, setCopiedWebhook] = useState(false);
  const [copiedBaseUrl, setCopiedBaseUrl] = useState(false);

  // PayVerify credentials form (locked until Edit; Edit preserves all saved values)
  const [editingPv, setEditingPv] = useState(false);
  const [pvBaseUrl, setPvBaseUrl] = useState('');
  const [pvStoreId, setPvStoreId] = useState('');
  const [pvStoreKey, setPvStoreKey] = useState('');
  const [pvWebhookSecret, setPvWebhookSecret] = useState('');
  const initialEditStoreIdRef = useRef('');
  const [savingPv, setSavingPv] = useState(false);
  const [pvNotice, setPvNotice] = useState<{ ok: boolean; text: string } | null>(null);

  // Connection test state
  const [testingConn, setTestingConn] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; text: string } | null>(null);

  // Top-up rate & minimum SMS form (locked until Edit)
  const [editingRate, setEditingRate] = useState(false);
  const [rateInput, setRateInput] = useState(String(DEFAULT_TOPUP_RATE_BDT));
  const [minSmsInput, setMinSmsInput] = useState(String(DEFAULT_MIN_TOPUP_SMS));
  const [savingRate, setSavingRate] = useState(false);
  const [rateNotice, setRateNotice] = useState<{ ok: boolean; text: string } | null>(null);

  // Purchases filter & manual mark-as-paid popup
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [manualTarget, setManualTarget] = useState<PurchaseRecord | null>(null);
  const [manualReason, setManualReason] = useState('');
  const [manualBusy, setManualBusy] = useState(false);
  const [manualError, setManualError] = useState<string | null>(null);
  const [manualSuccess, setManualSuccess] = useState<string | null>(null);

  const computePvStatus = (cfg: AdminPaymentSettingsDto) =>
    resolvePayVerifyStatus({
      baseUrl: cfg.baseUrl,
      storeIdSaved: Boolean(cfg.storeId || cfg.storeIdMasked || cfg.storeIdSaved),
      storeKeySaved: Boolean(cfg.storeKeyMasked || cfg.storeKeySaved),
      webhookSecretSaved: Boolean(cfg.webhookSecretMasked || cfg.webhookSecretSaved),
      lastTestOk: cfg.lastTestOk,
      lastTestMessageBn: cfg.lastTestMessageBn,
    });

  const pvStatus = computePvStatus(config);
  const storeIdSavedDisplay = config.storeId || config.storeIdMasked || (config.storeIdSaved ? 'সংরক্ষিত আছে' : '');
  const storeKeySavedDisplay = config.storeKeyMasked || (config.storeKeySaved ? 'সংরক্ষিত আছে' : '');
  const webhookSecretSavedDisplay = config.webhookSecretMasked || (config.webhookSecretSaved ? 'সংরক্ষিত আছে' : '');

  const emitConfigSummary = (nextCfg: AdminPaymentSettingsDto) => {
    const nextStatus = computePvStatus(nextCfg);
    onPaymentConfigChanged?.({
      status: nextStatus.status,
      payverifyConnected: nextStatus.connected,
      lastTestOk: nextCfg.lastTestOk,
      lastTestedAt: nextCfg.lastTestedAt,
      lastTestMessageBn: nextCfg.lastTestMessageBn,
      reasonBn: nextStatus.reasonBn,
    });
  };

  const effectiveWebhookUrl = webhookUrl || defaultEnvWebhookUrl;

  const loadSettings = async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const res = await fetchAdminPaymentSettings();
      setConfig(res.config);
      setWebhookUrl(res.webhookEndpointUrl || defaultEnvWebhookUrl);
      setLastReturnDiagnostic(res.lastReturnDiagnostic);
      setPvBaseUrl(res.config.baseUrl);
      setPvStoreId(res.config.storeId || res.config.storeIdMasked || '');
      setRateInput(String(res.config.topUpRateBdt));
      setMinSmsInput(String(res.config.minTopUpSms));
      emitConfigSummary(res.config);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'পেমেন্ট সেটিংস লোড করা যায়নি।');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!isOwner) {
      setLoading(false);
      if (subTab === 'settings') setSubTab('purchases');
      return;
    }
    void loadSettings();
  }, [isOwner]);

  const handleCopyWebhookUrl = async () => {
    const ok = await copyTextWithFallback(effectiveWebhookUrl);
    if (ok) {
      setCopiedWebhook(true);
      onShowToast?.('ওয়েবহুক URL কপি করা হয়েছে।', 'success');
      setTimeout(() => setCopiedWebhook(false), 2000);
    } else {
      onShowToast?.('ওয়েবহুক URL কপি করা যায়নি। ম্যানুয়ালি কপি করুন।', 'error');
    }
  };

  const handleCopyBaseUrl = async () => {
    if (!config.baseUrl) return;
    const ok = await copyTextWithFallback(config.baseUrl);
    if (ok) {
      setCopiedBaseUrl(true);
      onShowToast?.('PayVerify Base URL কপি করা হয়েছে।', 'success');
      setTimeout(() => setCopiedBaseUrl(false), 2000);
    } else {
      onShowToast?.('Base URL কপি করা যায়নি। ম্যানুয়ালি কপি করুন।', 'error');
    }
  };

  const handleStartEditPv = () => {
    // Keep saved Base URL and Store ID pre-filled; masked secrets remain visibly locked (never wipe)
    const savedStoreId = config.storeId || config.storeIdMasked || '';
    initialEditStoreIdRef.current = savedStoreId;
    setPvBaseUrl(config.baseUrl);
    setPvStoreId(savedStoreId);
    setPvStoreKey('');
    setPvWebhookSecret('');
    setPvNotice(null);
    setEditingPv(true);
  };

  const handleCancelEditPv = () => {
    const savedStoreId = config.storeId || config.storeIdMasked || '';
    initialEditStoreIdRef.current = savedStoreId;
    setPvBaseUrl(config.baseUrl);
    setPvStoreId(savedStoreId);
    setPvStoreKey('');
    setPvWebhookSecret('');
    setPvNotice(null);
    setEditingPv(false);
  };

  const handleSavePv = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isOnline) {
      const msg = getBlockedMessage();
      setPvNotice({ ok: false, text: msg });
      onShowToast?.(msg, 'error');
      return;
    }

    const payload: {
      baseUrl?: string;
      storeId?: string;
      storeKey?: string;
      webhookSecret?: string;
    } = {};
    const trimmedBase = pvBaseUrl.trim();
    if (trimmedBase && (trimmedBase !== config.baseUrl || !config.baseUrl)) {
      payload.baseUrl = trimmedBase;
    }
    const trimmedStoreId = pvStoreId.trim();
    if (
      trimmedStoreId &&
      !isMaskedSecretPlaceholder(trimmedStoreId) &&
      (trimmedStoreId !== initialEditStoreIdRef.current || !config.storeIdSaved)
    ) {
      payload.storeId = trimmedStoreId;
    }
    const trimmedStoreKey = pvStoreKey.trim();
    if (trimmedStoreKey && !isMaskedSecretPlaceholder(trimmedStoreKey)) {
      payload.storeKey = trimmedStoreKey;
    }
    const trimmedWebhookSecret = pvWebhookSecret.trim();
    if (trimmedWebhookSecret && !isMaskedSecretPlaceholder(trimmedWebhookSecret)) {
      payload.webhookSecret = trimmedWebhookSecret;
    }

    if (Object.keys(payload).length === 0) {
      setEditingPv(false);
      setPvNotice({ ok: true, text: 'কোনো পরিবর্তন হয়নি — পূর্বের সংরক্ষিত তথ্য অপরিবর্তিত আছে।' });
      return;
    }

    setSavingPv(true);
    setPvNotice(null);
    setTestResult(null);
    try {
      const res = await saveAdminPaymentSettings(payload);
      setConfig(res.config);
      setPvBaseUrl(res.config.baseUrl);
      const nextStoreId = res.config.storeId || res.config.storeIdMasked || '';
      initialEditStoreIdRef.current = nextStoreId;
      setPvStoreId(nextStoreId);
      setPvStoreKey('');
      setPvWebhookSecret('');
      setEditingPv(false);
      emitConfigSummary(res.config);
      setPvNotice({ ok: true, text: res.message });
      onShowToast?.(res.message || 'PayVerify সেটিংস সংরক্ষিত ও লক করা হয়েছে।', 'success');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'PayVerify সেটিংস সংরক্ষণ করা যায়নি।';
      setPvNotice({ ok: false, text: msg });
      onShowToast?.(msg, 'error');
    } finally {
      setSavingPv(false);
    }
  };

  const handleTestConnection = async () => {
    if (!isOnline) {
      const msg = getBlockedMessage();
      setTestResult({ ok: false, text: msg });
      onShowToast?.(msg, 'error');
      return;
    }
    setTestingConn(true);
    setTestResult(null);
    try {
      const res = await testAdminPayVerifyConnection();
      const testedAt = res.lastTestedAt ?? new Date().toISOString();
      const nextConfig: AdminPaymentSettingsDto = {
        ...config,
        storeIdSaved:
          res.checks !== undefined
            ? res.checks.storeIdSaved
            : config.storeIdSaved || Boolean(config.storeId || config.storeIdMasked) || res.payverifyConnected,
        storeIdMasked:
          config.storeIdMasked ||
          config.storeId ||
          ((res.checks?.storeIdSaved || res.payverifyConnected) ? 'সংরক্ষিত আছে' : null),
        storeKeySaved:
          res.checks !== undefined
            ? res.checks.storeKeySaved
            : config.storeKeySaved || Boolean(config.storeKeyMasked) || res.payverifyConnected,
        storeKeyMasked:
          config.storeKeyMasked ||
          ((res.checks?.storeKeySaved || res.payverifyConnected) ? 'সংরক্ষিত আছে' : null),
        webhookSecretSaved:
          res.checks !== undefined
            ? res.checks.webhookSecretSaved
            : config.webhookSecretSaved || Boolean(config.webhookSecretMasked) || res.payverifyConnected,
        webhookSecretMasked:
          config.webhookSecretMasked ||
          ((res.checks?.webhookSecretSaved || res.payverifyConnected) ? 'সংরক্ষিত আছে' : null),
        lastTestOk: res.lastTestOk,
        lastTestedAt: testedAt,
        lastTestMessageBn: res.messageBn,
        payverifyConnected: res.payverifyConnected,
      };
      setConfig(nextConfig);
      emitConfigSummary(nextConfig);
      setTestResult({ ok: res.ok, text: res.messageBn });
      onShowToast?.(res.messageBn, res.ok ? 'success' : 'error');
    } catch (err) {
      const msg =
        err instanceof Error && err.message.trim()
          ? err.message
          : 'PayVerify সংযোগ পরীক্ষা ব্যর্থ হয়েছে।';
      const nextConfig: AdminPaymentSettingsDto = {
        ...config,
        lastTestOk: false,
        lastTestedAt: new Date().toISOString(),
        lastTestMessageBn: msg,
        payverifyConnected: false,
      };
      setConfig(nextConfig);
      emitConfigSummary(nextConfig);
      setTestResult({ ok: false, text: msg });
      onShowToast?.(msg, 'error');
    } finally {
      setTestingConn(false);
    }
  };

  const handleStartEditRate = () => {
    setRateInput(String(config.topUpRateBdt));
    setMinSmsInput(String(config.minTopUpSms));
    setRateNotice(null);
    setEditingRate(true);
  };

  const handleCancelEditRate = () => {
    setRateInput(String(config.topUpRateBdt));
    setMinSmsInput(String(config.minTopUpSms));
    setRateNotice(null);
    setEditingRate(false);
  };

  const handleSaveRate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isOnline) {
      const msg = getBlockedMessage();
      setRateNotice({ ok: false, text: msg });
      onShowToast?.(msg, 'error');
      return;
    }
    setSavingRate(true);
    setRateNotice(null);
    try {
      const parsedRate = Number(rateInput);
      const parsedMin = Math.floor(Number(minSmsInput));
      const res = await saveAdminPaymentSettings({
        topUpRateBdt: parsedRate,
        minTopUpSms: parsedMin,
      });
      setConfig(res.config);
      setRateInput(String(res.config.topUpRateBdt));
      setMinSmsInput(String(res.config.minTopUpSms));
      setEditingRate(false);
      const okMsg = 'টপ-আপ রেট ও সর্বনিম্ন SMS সংখ্যা সংরক্ষিত হয়েছে।';
      setRateNotice({ ok: true, text: okMsg });
      onShowToast?.(okMsg, 'success');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'রেট সংরক্ষণ করা যায়নি।';
      setRateNotice({ ok: false, text: msg });
      onShowToast?.(msg, 'error');
    } finally {
      setSavingRate(false);
    }
  };

  const handleConfirmManualPaid = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!manualTarget) return;
    setManualError(null);
    if (!isOnline) {
      setManualError(getBlockedMessage());
      return;
    }
    if (manualReason.trim().length < 3) {
      setManualError('কারণ লেখা বাধ্যতামূলক (কমপক্ষে ৩ অক্ষর)।');
      return;
    }
    setManualBusy(true);
    try {
      const res = await markPurchasePaidManually(manualTarget.id, manualReason.trim());
      setManualSuccess(res.message);
      setManualTarget(null);
      setManualReason('');
    } catch (err) {
      setManualError(err instanceof Error ? err.message : 'ম্যানুয়াল পেমেন্ট নিশ্চিত করা যায়নি।');
    } finally {
      setManualBusy(false);
    }
  };

  const filteredPurchases =
    statusFilter === 'all' ? purchases : purchases.filter((p) => p.status === statusFilter);

  const pendingCount = purchases.filter((p) => p.status === 'payment_pending').length;
  const paidCount = purchases.filter((p) => p.status === 'paid').length;
  const mismatchCount = purchases.filter((p) => p.status === 'amount_mismatch').length;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl sm:text-3xl font-bold text-[#122622]">
          {isOwner ? 'পেমেন্ট সেটিংস' : 'পেমেন্ট অর্ডার'}
        </h1>
        <AdminSegmentedControl<PaymentSubTab>
          ariaLabel="পেমেন্ট সেকশন"
          value={subTab}
          onChange={setSubTab}
          options={[
            ...(isOwner ? [{ value: 'settings' as const, label: 'PayVerify ও রেট' }] : []),
            {
              value: 'purchases' as const,
              label: 'অর্ডার',
              badge: formatNumber(purchases.length),
            },
            {
              value: 'audits' as const,
              label: 'অডিট',
              badge: formatNumber(audits.length + rejections.length),
            },
          ]}
        />
      </div>

      {isOwner && subTab === 'settings' && (
        <div className="space-y-6 max-w-3xl">
          {/* Honest PayVerify Single Source of Truth Line */}
          <div className="card-surface p-4 border border-[#ECE5DA] flex items-start gap-3">
            <Info className="w-5 h-5 text-[#0E6B5C] shrink-0 mt-0.5" />
            <p className="text-sm text-[#3B4B46] leading-relaxed">
              bKash, Nagad, Rocket ও Upay পেমেন্ট নম্বর PayVerify-এর ভেতর থেকেই পরিচালিত হয় — এখানে কোনো পেমেন্ট নম্বর দিতে হবে না।
            </p>
          </div>

          {loadError && (
            <div
              role="alert"
              className="rounded-[16px] bg-[#FDF2F2] border border-[#F5C6C6] p-4 text-sm text-[#9B1C1C] flex flex-wrap items-center justify-between gap-3"
            >
              <span>{loadError}</span>
              <AdminActionButton
                variant="danger"
                loading={loading}
                onClick={() => void loadSettings()}
              >
                আবার চেষ্টা করুন
              </AdminActionButton>
            </div>
          )}

          {/* PayVerify Credentials Form (Locked until Edit) */}
          <div className="card-surface border border-[#ECE5DA] overflow-hidden">
            <div className="card-header-teal px-5 sm:px-6 py-4 flex flex-wrap items-start justify-between gap-3">
              <div className="space-y-1.5 min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="text-lg font-bold text-[#122622] whitespace-nowrap">
                    PayVerify কনফিগারেশন
                  </h2>
                  <span
                    data-testid="payverify-connection-badge"
                    className={
                      pvStatus.status === 'connected'
                        ? 'status-pill-success'
                        : pvStatus.status === 'untested'
                          ? 'status-pill-neutral'
                          : 'status-pill-danger'
                    }
                  >
                    {pvStatus.status === 'connected' ? (
                      <span
                        className="w-2 h-2 rounded-full bg-[#0E6B5C] shrink-0"
                        aria-hidden="true"
                      />
                    ) : pvStatus.status === 'untested' ? (
                      <Clock className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                    ) : (
                      <Unlink2 className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                    )}
                    <span>{pvStatus.labelBn}</span>
                  </span>
                  {!editingPv && (
                    <span className="inline-flex items-center gap-1 text-xs font-semibold text-[#0E6B5C] whitespace-nowrap">
                      <Lock className="w-3.5 h-3.5 shrink-0" />
                      লক করা
                    </span>
                  )}
                </div>
                {pvStatus.reasonBn && (
                  <p
                    data-testid="payverify-status-reason"
                    className={`text-xs leading-relaxed break-words ${
                      pvStatus.status === 'disconnected' ? 'text-[#9B1C1C] font-medium' : 'text-[#5A6A65]'
                    }`}
                  >
                    {pvStatus.reasonBn}
                  </p>
                )}
                <div
                  data-testid="payverify-last-tested"
                  className="text-xs text-[#5A6A65] tabular-nums flex flex-wrap items-center gap-1.5"
                >
                  <Clock className="w-3.5 h-3.5 shrink-0 text-[#5C6B66]" />
                  <span className="break-words">
                    সর্বশেষ পরীক্ষা:{' '}
                    {config.lastTestedAt ? formatIsoDate(config.lastTestedAt) : 'এখনও পরীক্ষা করা হয়নি'}
                  </span>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto shrink-0">
                {!editingPv && (
                  <>
                    <AdminActionButton
                      variant="secondary"
                      icon={<Wifi />}
                      loading={testingConn}
                      loadingLabel="পরীক্ষা চলছে..."
                      disabled={loading}
                      data-testid="payverify-test-conn-btn"
                      onClick={() => void handleTestConnection()}
                    >
                      সংযোগ পরীক্ষা করুন
                    </AdminActionButton>
                    <AdminActionButton
                      variant="primary"
                      icon={<Edit3 />}
                      disabled={loading}
                      data-testid="payverify-edit-btn"
                      onClick={handleStartEditPv}
                    >
                      সম্পাদনা করুন
                    </AdminActionButton>
                  </>
                )}
              </div>
            </div>
            <div className="p-5 sm:p-6 space-y-5">
            {IS_TEST_ENVIRONMENT && (
              <div
                role="note"
                data-testid="payverify-test-env-note"
                className="rounded-xl px-4 py-3 text-xs sm:text-sm bg-[#FFFBEB] border border-[#F59E0B] text-[#78350F] flex items-start gap-2.5"
              >
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-[#D97706]" />
                <span>
                  এটি TEST পরিবেশ — এখানে শুধুমাত্র PayVerify-এর আলাদা টেস্ট Store ID, Store Key ও Webhook Secret ব্যবহার করুন (প্রোডাকশন কী কখনোই টেস্টে দেবেন না)।
                </span>
              </div>
            )}

            {pvNotice && (
              <div
                role="status"
                className={`rounded-xl px-4 py-3 text-sm border ${
                  pvNotice.ok
                    ? 'bg-[#EEF6F4] border-[#BBDAD3] text-[#0E6B5C]'
                    : 'bg-[#FDF2F2] border-[#F5C6C6] text-[#9B1C1C]'
                }`}
              >
                {pvNotice.text}
              </div>
            )}

            {testResult && (
              <div
                role="status"
                data-testid="payverify-test-result"
                className={`rounded-xl px-4 py-3 text-sm border flex items-start gap-2.5 ${
                  testResult.ok
                    ? 'bg-[#EEF8F2] border-[#B6E2C8] text-[#146C3C]'
                    : 'bg-[#FDF2F2] border-[#F5C6C6] text-[#9B1C1C]'
                }`}
              >
                {testResult.ok ? (
                  <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
                ) : (
                  <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                )}
                <span>{testResult.text}</span>
              </div>
            )}

            {loading ? (
              <div className="space-y-3 animate-pulse">
                <div className="h-11 bg-[#ECE5DA] rounded-xl" />
                <div className="h-11 bg-[#ECE5DA] rounded-xl" />
                <div className="h-11 bg-[#ECE5DA] rounded-xl" />
              </div>
            ) : !editingPv ? (
              <div className="space-y-4">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div className="space-y-1.5 min-w-0">
                    <div className="flex flex-wrap items-center justify-between gap-1.5">
                      <span className="text-xs font-medium text-[#5A6A65]">PayVerify Base URL</span>
                      {config.baseUrl ? (
                        <span className="inline-flex items-center gap-1 text-xs font-semibold text-[#0E6B5C] whitespace-nowrap">
                          <Lock className="w-3 h-3 shrink-0" />
                          সংরক্ষিত
                        </span>
                      ) : (
                        <span className="text-xs font-medium text-[#A66E0A] whitespace-nowrap">
                          সংরক্ষিত নয়
                        </span>
                      )}
                    </div>
                    <div className="flex items-stretch gap-2 min-w-0">
                      <input
                        type="text"
                        readOnly
                        disabled
                        aria-label="সংরক্ষিত PayVerify Base URL"
                        value={config.baseUrl || 'সেট করা হয়নি'}
                        className="min-w-0 flex-1 min-h-[44px] px-3.5 py-2 rounded-xl bg-[#FAF6F0] border border-[#E2DBD0] font-mono text-sm text-[#2A3A35] cursor-not-allowed truncate"
                      />
                      {config.baseUrl && (
                        <AdminActionButton
                          variant="secondary"
                          icon={copiedBaseUrl ? <Check /> : <Copy />}
                          onClick={handleCopyBaseUrl}
                          aria-label="PayVerify Base URL কপি করুন"
                        >
                          {copiedBaseUrl ? 'কপি হয়েছে' : 'কপি'}
                        </AdminActionButton>
                      )}
                    </div>
                    {!config.baseUrl && (
                      <div className="text-[11px] text-[#5C6B66] font-mono break-all">
                        উদাহরণ: {DEFAULT_PAYVERIFY_BASE_URL_HINT}
                      </div>
                    )}
                  </div>

                  <div className="space-y-1.5 min-w-0">
                    <div className="flex flex-wrap items-center justify-between gap-1.5">
                      <span className="text-xs font-medium text-[#5A6A65]">Store ID</span>
                      {storeIdSavedDisplay ? (
                        <span
                          data-testid="payverify-store-id-saved-badge"
                          className="inline-flex items-center gap-1 text-xs font-semibold text-[#0E6B5C] whitespace-nowrap"
                        >
                          <Lock className="w-3 h-3 shrink-0" />
                          সংরক্ষিত
                        </span>
                      ) : (
                        <span className="text-xs font-medium text-[#A66E0A] whitespace-nowrap">
                          সংরক্ষিত নয়
                        </span>
                      )}
                    </div>
                    <input
                      type="text"
                      readOnly
                      disabled
                      data-testid="payverify-saved-store-id"
                      aria-label="সংরক্ষিত Store ID"
                      value={storeIdSavedDisplay || '—'}
                      className="w-full min-w-0 min-h-[44px] px-3.5 py-2 rounded-xl bg-[#FAF6F0] border border-[#E2DBD0] font-mono text-sm text-[#2A3A35] cursor-not-allowed truncate"
                    />
                    {config.storeIdSavedAt && (
                      <div className="text-[11px] text-[#5C6B66] tabular-nums break-words">
                        সংরক্ষণের তারিখ: {formatIsoDate(config.storeIdSavedAt)}
                      </div>
                    )}
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div className="space-y-1.5 min-w-0">
                    <div className="flex flex-wrap items-center justify-between gap-1.5">
                      <span className="text-xs font-medium text-[#5A6A65]">
                        Store API Key (<span className="font-mono">x-store-key</span>)
                      </span>
                      {storeKeySavedDisplay ? (
                        <span className="inline-flex items-center gap-1 text-xs font-semibold text-[#0E6B5C] whitespace-nowrap">
                          <Lock className="w-3 h-3 shrink-0" />
                          সংরক্ষিত
                        </span>
                      ) : (
                        <span className="text-xs font-medium text-[#A66E0A] whitespace-nowrap">
                          সংরক্ষিত নয়
                        </span>
                      )}
                    </div>
                    <input
                      type="text"
                      readOnly
                      disabled
                      aria-label="সংরক্ষিত Store API Key"
                      value={storeKeySavedDisplay || '—'}
                      className="w-full min-w-0 min-h-[44px] px-3.5 py-2 rounded-xl bg-[#FAF6F0] border border-[#E2DBD0] font-mono text-sm text-[#2A3A35] cursor-not-allowed truncate"
                    />
                    {config.storeKeySavedAt && (
                      <div className="text-[11px] text-[#5C6B66] tabular-nums break-words">
                        সংরক্ষণের তারিখ: {formatIsoDate(config.storeKeySavedAt)}
                      </div>
                    )}
                  </div>

                  <div className="space-y-1.5 min-w-0">
                    <div className="flex flex-wrap items-center justify-between gap-1.5">
                      <span className="text-xs font-medium text-[#5A6A65]">Webhook Secret</span>
                      {webhookSecretSavedDisplay ? (
                        <span className="inline-flex items-center gap-1 text-xs font-semibold text-[#0E6B5C] whitespace-nowrap">
                          <Lock className="w-3 h-3 shrink-0" />
                          সংরক্ষিত
                        </span>
                      ) : (
                        <span className="text-xs font-medium text-[#A66E0A] whitespace-nowrap">
                          সংরক্ষিত নয়
                        </span>
                      )}
                    </div>
                    <input
                      type="text"
                      readOnly
                      disabled
                      aria-label="সংরক্ষিত Webhook Secret"
                      value={webhookSecretSavedDisplay || '—'}
                      className="w-full min-w-0 min-h-[44px] px-3.5 py-2 rounded-xl bg-[#FAF6F0] border border-[#E2DBD0] font-mono text-sm text-[#2A3A35] cursor-not-allowed truncate"
                    />
                    {config.webhookSecretSavedAt && (
                      <div className="text-[11px] text-[#5C6B66] tabular-nums break-words">
                        সংরক্ষণের তারিখ: {formatIsoDate(config.webhookSecretSavedAt)}
                      </div>
                    )}
                  </div>
                </div>
              </div>
            ) : (
              <form onSubmit={handleSavePv} className="space-y-4">
                <div className="rounded-xl bg-[#FAF6F0] border border-[#E6DFD3] px-3.5 py-2.5 text-xs text-[#4E5E59]">
                  সংরক্ষিত কোনো মান মুছে যাবে না — যে ফিল্ড পরিবর্তন করতে চান শুধু সেটি লিখুন, বাকিগুলো খালি রাখলে আগের সংরক্ষিত মানই বজায় থাকবে।
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div className="space-y-1.5 min-w-0">
                    <label htmlFor="pv-base-url" className="block text-sm font-medium text-[#2A3A35]">
                      PayVerify Base URL
                    </label>
                    <input
                      id="pv-base-url"
                      type="url"
                      value={pvBaseUrl}
                      onChange={(e) => setPvBaseUrl(e.target.value)}
                      placeholder={DEFAULT_PAYVERIFY_BASE_URL_HINT}
                      maxLength={300}
                      className="w-full min-w-0 min-h-[44px] px-3.5 py-2 rounded-xl border border-[#D8D1C5] font-mono text-sm focus:outline-none focus:border-[#0E6B5C]"
                    />
                    <div className="text-[11px] text-[#5C6B66] font-mono break-all">
                      ডিফল্ট হিন্ট: {DEFAULT_PAYVERIFY_BASE_URL_HINT}
                    </div>
                  </div>

                  <div className="space-y-1.5 min-w-0">
                    <div className="flex flex-wrap items-center justify-between gap-1.5">
                      <label htmlFor="pv-store-id" className="block text-sm font-medium text-[#2A3A35]">
                        Store ID
                      </label>
                      {storeIdSavedDisplay && (
                        <span className="inline-flex items-center gap-1 text-[11px] font-mono font-semibold text-[#0E6B5C] max-w-full truncate">
                          <Lock className="w-3 h-3 shrink-0" />
                          {storeIdSavedDisplay}
                        </span>
                      )}
                    </div>
                    <input
                      id="pv-store-id"
                      data-testid="payverify-edit-store-id-input"
                      type="text"
                      autoComplete="off"
                      value={pvStoreId}
                      onChange={(e) => setPvStoreId(e.target.value)}
                      placeholder={
                        storeIdSavedDisplay
                          ? 'সংরক্ষিত আছে — পরিবর্তন করতে নতুন Store ID লিখুন'
                          : 'PayVerify Store ID লিখুন'
                      }
                      maxLength={160}
                      className="w-full min-w-0 min-h-[44px] px-3.5 py-2 rounded-xl border border-[#D8D1C5] font-mono text-sm focus:outline-none focus:border-[#0E6B5C]"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div className="space-y-1.5 min-w-0">
                    <div className="flex flex-wrap items-center justify-between gap-1.5">
                      <label htmlFor="pv-store-key" className="block text-sm font-medium text-[#2A3A35]">
                        Store API Key (<span className="font-mono text-xs">x-store-key</span>)
                      </label>
                      {config.storeKeyMasked && (
                        <span className="inline-flex items-center gap-1 text-[11px] font-mono font-semibold text-[#0E6B5C] max-w-full truncate">
                          <Lock className="w-3 h-3 shrink-0" />
                          {config.storeKeyMasked}
                        </span>
                      )}
                    </div>
                    <input
                      id="pv-store-key"
                      type="password"
                      autoComplete="new-password"
                      value={pvStoreKey}
                      onChange={(e) => setPvStoreKey(e.target.value)}
                      placeholder={
                        config.storeKeyMasked
                          ? 'সংরক্ষিত আছে — অপরিবর্তিত রাখতে খালি রাখুন'
                          : 'PayVerify Store API Key লিখুন'
                      }
                      maxLength={200}
                      className="w-full min-w-0 min-h-[44px] px-3.5 py-2 rounded-xl border border-[#D8D1C5] font-mono text-sm focus:outline-none focus:border-[#0E6B5C]"
                    />
                  </div>

                  <div className="space-y-1.5 min-w-0">
                    <div className="flex flex-wrap items-center justify-between gap-1.5">
                      <label
                        htmlFor="pv-webhook-secret"
                        className="block text-sm font-medium text-[#2A3A35]"
                      >
                        Webhook Secret
                      </label>
                      {config.webhookSecretMasked && (
                        <span className="inline-flex items-center gap-1 text-[11px] font-mono font-semibold text-[#0E6B5C] max-w-full truncate">
                          <Lock className="w-3 h-3 shrink-0" />
                          {config.webhookSecretMasked}
                        </span>
                      )}
                    </div>
                    <input
                      id="pv-webhook-secret"
                      type="password"
                      autoComplete="new-password"
                      value={pvWebhookSecret}
                      onChange={(e) => setPvWebhookSecret(e.target.value)}
                      placeholder={
                        config.webhookSecretMasked
                          ? 'সংরক্ষিত আছে — অপরিবর্তিত রাখতে খালি রাখুন'
                          : 'PayVerify Webhook Secret লিখুন'
                      }
                      maxLength={200}
                      className="w-full min-w-0 min-h-[44px] px-3.5 py-2 rounded-xl border border-[#D8D1C5] font-mono text-sm focus:outline-none focus:border-[#0E6B5C]"
                    />
                  </div>
                </div>

                <div className="flex flex-wrap justify-end gap-2.5 pt-3 border-t border-[#ECE5DA]">
                  <AdminActionButton
                    variant="quiet"
                    disabled={savingPv}
                    onClick={handleCancelEditPv}
                  >
                    বাতিল
                  </AdminActionButton>
                  <AdminActionButton
                    type="submit"
                    variant="primary"
                    loading={savingPv}
                    loadingLabel="সংরক্ষণ হচ্ছে..."
                  >
                    সংরক্ষণ করুন
                  </AdminActionButton>
                </div>
              </form>
            )}

            {/* Webhook Endpoint Copy Box */}
            <div className="pt-4 border-t border-[#F0EAE1] space-y-1.5 min-w-0">
              <div className="text-xs font-semibold text-[#4E5E59]">
                PayVerify ড্যাশবোর্ডে বসানোর Webhook URL
              </div>
              <div className="flex flex-col sm:flex-row gap-2 min-w-0">
                <input
                  type="text"
                  readOnly
                  aria-label="PayVerify Webhook URL"
                  data-testid="payverify-webhook-url"
                  value={effectiveWebhookUrl}
                  className="min-w-0 flex-1 min-h-[42px] px-3.5 py-2 rounded-xl bg-[#FAF6F0] border border-[#E2DBD0] font-mono text-xs text-[#2A3A35] select-all truncate"
                />
                <AdminActionButton
                  variant="secondary"
                  icon={copiedWebhook ? <Check /> : <Copy />}
                  onClick={handleCopyWebhookUrl}
                >
                  {copiedWebhook ? 'কপি হয়েছে' : 'কপি করুন'}
                </AdminActionButton>
              </div>
            </div>

            {/* Admin-Only Last Return URL Diagnostic Log */}
            <div
              data-testid="admin-return-url-diagnostic"
              className="pt-4 border-t border-[#F0EAE1] space-y-2 min-w-0"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="text-xs font-bold text-[#122622]">
                  সর্বশেষ PayVerify সেশন রিটার্ন URL (Admin Diagnosis)
                </div>
                {lastReturnDiagnostic && (
                  <span
                    className={`px-2 py-0.5 rounded-full text-[11px] font-bold ${
                      isForbiddenCheckoutReturnHost(
                        lastReturnDiagnostic.returnUrl,
                        config.baseUrl
                      )
                        ? 'bg-[#FDF2F2] text-[#9B1C1C]'
                        : 'bg-[#EEF6F4] text-[#0E6B5C]'
                    }`}
                  >
                    {isForbiddenCheckoutReturnHost(
                      lastReturnDiagnostic.returnUrl,
                      config.baseUrl
                    )
                      ? 'সতর্কতা: অবৈধ রিটার্ন ডোমেইন'
                      : 'শপ ফ্রন্টএন্ড URL OK'}
                  </span>
                )}
              </div>
              {lastReturnDiagnostic ? (
                <div className="rounded-xl bg-[#FAF6F0] border border-[#E2DBD0] p-3.5 space-y-1.5 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-[#4E5E59]">
                    <span>
                      Ref: <strong className="font-mono text-[#122622]">{lastReturnDiagnostic.reference}</strong> ·{' '}
                      উৎস: <strong className="font-mono">{lastReturnDiagnostic.purchaseType}</strong> ({lastReturnDiagnostic.source})
                    </span>
                    <span>{formatIsoDate(lastReturnDiagnostic.recordedAtIso)}</span>
                  </div>
                  <div className="font-mono text-[11px] text-[#2A3A35] break-all">
                    <span className="font-semibold text-[#0E6B5C]">successUrl:</span>{' '}
                    {lastReturnDiagnostic.successUrl}
                  </div>
                  <div className="font-mono text-[11px] text-[#2A3A35] break-all">
                    <span className="font-semibold text-[#9B1C1C]">failUrl:</span>{' '}
                    {lastReturnDiagnostic.failUrl}
                  </div>
                  <div className="font-mono text-[11px] text-[#2A3A35] break-all">
                    <span className="font-semibold text-[#8A5600]">cancelUrl:</span>{' '}
                    {lastReturnDiagnostic.cancelUrl}
                  </div>
                  <div className="font-mono text-[11px] text-[#2A3A35] break-all">
                    <span className="font-semibold text-[#4E5E59]">returnUrl:</span>{' '}
                    {lastReturnDiagnostic.returnUrl}
                  </div>
                </div>
              ) : (
                <p className="text-xs text-[#5A6A65]">
                  এখনো কোনো PayVerify সেশনের রিটার্ন URL লগ হয়নি — প্রথম পেমেন্ট সেশন তৈরি হলে এখানে exact URL দেখা যাবে।
                </p>
              )}
            </div>
            </div>
          </div>

          {/* Top-up Rate & Minimum SMS Card (Locked until Edit) */}
          <div className="card-surface border border-[#ECE5DA] overflow-hidden">
            <div className="card-header-marigold px-5 sm:px-6 py-4 flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <h2 className="text-lg font-bold text-[#122622]">কাস্টম টপ-আপ রেট</h2>
                {!editingRate && (
                  <span className="inline-flex items-center gap-1 text-xs font-semibold text-[#0E6B5C]">
                    <Lock className="w-3.5 h-3.5" />
                    লক করা
                  </span>
                )}
              </div>

              {!editingRate && (
                <AdminActionButton
                  variant="secondary"
                  icon={<Edit3 />}
                  disabled={loading}
                  onClick={handleStartEditRate}
                >
                  সম্পাদনা করুন
                </AdminActionButton>
              )}
            </div>
            <div className="p-5 sm:p-6 space-y-5">

            {rateNotice && (
              <div
                role="status"
                className={`rounded-xl px-4 py-3 text-sm border ${
                  rateNotice.ok
                    ? 'bg-[#EEF6F4] border-[#BBDAD3] text-[#0E6B5C]'
                    : 'bg-[#FDF2F2] border-[#F5C6C6] text-[#9B1C1C]'
                }`}
              >
                {rateNotice.text}
              </div>
            )}

            <form onSubmit={handleSaveRate} className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="space-y-1.5">
                  <label htmlFor="topup-rate-input" className="block text-sm font-medium text-[#2A3A35]">
                    প্রতি SMS মূল্য (৳)
                  </label>
                  <input
                    id="topup-rate-input"
                    data-testid="saved-topup-rate"
                    type="number"
                    step="0.01"
                    min="0.01"
                    max="1000"
                    required
                    disabled={!editingRate || savingRate}
                    value={editingRate ? rateInput : String(config.topUpRateBdt)}
                    onChange={(e) => setRateInput(e.target.value)}
                    className="w-full min-h-[44px] px-3.5 py-2 rounded-xl border font-mono text-sm font-semibold tabular-nums disabled:bg-[#FAF6F0] disabled:border-[#E2DBD0] disabled:text-[#0E6B5C] disabled:cursor-not-allowed bg-white border-[#0E6B5C] focus:outline-none"
                  />
                </div>
                <div className="space-y-1.5">
                  <label htmlFor="min-topup-input" className="block text-sm font-medium text-[#2A3A35]">
                    সর্বনিম্ন টপ-আপ SMS
                  </label>
                  <input
                    id="min-topup-input"
                    data-testid="saved-min-topup"
                    type="number"
                    step="1"
                    min="1"
                    max="1000000"
                    required
                    disabled={!editingRate || savingRate}
                    value={editingRate ? minSmsInput : String(config.minTopUpSms)}
                    onChange={(e) => setMinSmsInput(e.target.value)}
                    className="w-full min-h-[44px] px-3.5 py-2 rounded-xl border font-mono text-sm font-semibold tabular-nums disabled:bg-[#FAF6F0] disabled:border-[#E2DBD0] disabled:text-[#122622] disabled:cursor-not-allowed bg-white border-[#0E6B5C] focus:outline-none"
                  />
                </div>
              </div>

              {editingRate && (
                <div className="flex flex-wrap justify-end gap-2.5 pt-3 border-t border-[#ECE5DA]">
                  <AdminActionButton
                    variant="quiet"
                    disabled={savingRate}
                    onClick={handleCancelEditRate}
                  >
                    বাতিল
                  </AdminActionButton>
                  <AdminActionButton
                    type="submit"
                    variant="primary"
                    loading={savingRate}
                    loadingLabel="সংরক্ষণ হচ্ছে..."
                  >
                    সংরক্ষণ করুন
                  </AdminActionButton>
                </div>
              )}
            </form>
            </div>
          </div>
        </div>
      )}

      {subTab === 'purchases' && (
        <div className="space-y-5">
          {manualSuccess && (
            <div
              role="status"
              className="rounded-[16px] bg-[#EEF6F4] border border-[#BBDAD3] p-4 text-sm text-[#0E6B5C] flex items-center gap-2.5"
            >
              <CheckCircle2 className="w-5 h-5 shrink-0" />
              <span>{manualSuccess}</span>
            </div>
          )}

          {/* Summary KPI strip */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 sm:gap-4">
            <div className="card-surface p-4 border border-[#ECE5DA]">
              <div className="text-xs text-[#5A6A65]">পরিশোধিত</div>
              <div className="text-2xl font-bold text-[#0E6B5C] tabular-nums">{formatNumber(paidCount)}</div>
            </div>
            <div className="card-surface p-4 border border-[#ECE5DA]">
              <div className="text-xs text-[#5A6A65]">পেমেন্ট বাকি</div>
              <div className="text-2xl font-bold text-[#A66E0A] tabular-nums">{formatNumber(pendingCount)}</div>
            </div>
            <div className="card-surface p-4 border border-[#ECE5DA]">
              <div className="text-xs text-[#5A6A65]">পরিমাণ মেলেনি</div>
              <div className="text-2xl font-bold text-[#9B1C1C] tabular-nums">{formatNumber(mismatchCount)}</div>
            </div>
          </div>

          {/* Filter Row */}
          <AdminSegmentedControl<StatusFilter>
            ariaLabel="অর্ডারের অবস্থা ফিল্টার"
            value={statusFilter}
            onChange={setStatusFilter}
            options={[
              { value: 'all', label: 'সব' },
              { value: 'payment_pending', label: 'পেমেন্ট বাকি' },
              { value: 'paid', label: 'পরিশোধিত' },
              { value: 'failed', label: 'সেশন ব্যর্থ' },
              { value: 'amount_mismatch', label: 'পরিমাণ মেলেনি' },
              { value: 'expired', label: 'মেয়াদ শেষ' },
            ]}
          />

          {filteredPurchases.length === 0 ? (
            <div className="card-surface p-8 border border-[#ECE5DA] text-center space-y-1.5">
              <p className="text-base font-semibold text-[#122622]">কোনো পেমেন্ট অর্ডার পাওয়া যায়নি</p>
              <p className="text-sm text-[#5A6A65]">
                গ্রাহকরা প্ল্যান বা টপ-আপ অর্ডার করলে তা এখানে তালিকাভুক্ত হবে।
              </p>
            </div>
          ) : (
            <div className="card-surface border border-[#ECE5DA] overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <thead>
                    <tr>
                      <th className="px-4 py-3 font-semibold">রেফারেন্স</th>
                      <th className="px-4 py-3 font-semibold">গ্রাহক</th>
                      <th className="px-4 py-3 font-semibold">বিবরণ</th>
                      <th className="px-4 py-3 font-semibold text-right">SMS / টাকা</th>
                      <th className="px-4 py-3 font-semibold">অবস্থা</th>
                      <th className="px-4 py-3 font-semibold">অ্যাকশন</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#F0EAE1]">
                    {filteredPurchases.map((p) => {
                      const statusPillClass =
                        p.status === 'paid'
                          ? 'status-pill-success'
                          : p.status === 'amount_mismatch' || p.status === 'failed' || p.status === 'refunded'
                            ? 'status-pill-danger'
                            : p.status === 'expired'
                              ? 'status-pill-neutral'
                              : 'status-pill-warning';
                      return (
                        <tr key={p.id} className="align-top">
                          <td className="px-4 py-3 whitespace-nowrap">
                            <div className="font-mono text-xs font-bold text-[#122622]">
                              {p.reference}
                            </div>
                            <div className="text-[11px] text-[#6B7A75] tabular-nums mt-0.5">
                              {formatDateTime(p.createdAt)}
                            </div>
                          </td>
                          <td className="px-4 py-3">
                            <div className="font-semibold text-[#122622]" data-no-translate="true">
                              {p.userName}
                            </div>
                            <div className="text-xs text-[#5A6A65]" data-no-translate="true">
                              {p.userEmail}
                            </div>
                          </td>
                          <td className="px-4 py-3">
                            <div
                              className="font-medium text-[#122622]"
                              data-no-translate={p.type === 'plan' && p.planName ? 'true' : undefined}
                            >
                              {p.type === 'plan'
                                ? p.planName || 'প্ল্যান'
                                : p.type === 'package'
                                  ? p.packageName || 'রিচার্জ প্যাকেজ'
                                  : 'কাস্টম টপ-আপ'}
                            </div>
                            {p.websiteName && (
                              <div className="text-xs text-[#0E6B5C]">
                                রিচার্জ লিংক: <span data-no-translate="true">{p.websiteName}</span>
                              </div>
                            )}
                            {p.transactionId && (
                              <div className="font-mono text-[11px] text-[#5A6A65]">
                                TrxID: {p.transactionId}
                              </div>
                            )}
                            {p.failureReasonBn && (
                              <div className="text-xs text-[#9B1C1C] mt-0.5">
                                ব্যর্থতার কারণ: {p.failureReasonBn}
                              </div>
                            )}
                            {p.manualMarkReason && (
                              <div className="text-xs text-[#8A5A00] mt-0.5">
                                ম্যানুয়াল: <span data-no-translate="true">{p.manualMarkReason}</span>
                              </div>
                            )}
                          </td>
                          <td className="px-4 py-3 text-right whitespace-nowrap tabular-nums">
                            <div className="font-bold text-[#122622]">{formatNumber(p.smsCount)} SMS</div>
                            <div className="text-xs text-[#0E6B5C] font-semibold">
                              ৳{formatBdtAmount(p.amountBdt)}
                            </div>
                            {p.status === 'amount_mismatch' && p.paidAmountBdt !== null && (
                              <div className="text-[11px] text-[#9B1C1C]">
                                প্রাপ্ত: ৳{formatBdtAmount(p.paidAmountBdt)}
                              </div>
                            )}
                          </td>
                          <td className="px-4 py-3 whitespace-nowrap">
                            <span className={statusPillClass}>
                              {p.status === 'payment_pending' && <Clock className="w-3.5 h-3.5" />}
                              {p.status === 'paid' && <CheckCircle2 className="w-3.5 h-3.5" />}
                              {(p.status === 'amount_mismatch' || p.status === 'failed') && (
                                <AlertTriangle className="w-3.5 h-3.5" />
                              )}
                              {getPurchaseStatusLabelBn(p.status)}
                            </span>
                          </td>
                          <td className="px-4 py-3 whitespace-nowrap">
                            {p.status !== 'paid' ? (
                              canMarkManualPaid ? (
                                <AdminActionButton
                                  variant="secondary"
                                  icon={<CheckCircle2 />}
                                  onClick={() => {
                                    setManualTarget(p);
                                    setManualReason('');
                                    setManualError(null);
                                    setManualSuccess(null);
                                  }}
                                >
                                  পরিশোধিত চিহ্নিত করুন
                                </AdminActionButton>
                              ) : (
                                <span className="text-xs text-[#6B7A75]">শুধু দেখার অনুমতি</span>
                              )
                            ) : (
                              <span className="text-xs text-[#6B7A75]">সম্পন্ন</span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      )}

      {subTab === 'audits' && (
        <div className="space-y-6">
          {/* Manual Mark-as-Paid Audit Log */}
          <div className="space-y-3">
            <div className="flex items-center gap-2">
              <ShieldCheck className="w-5 h-5 text-[#0E6B5C]" />
              <h2 className="text-lg font-bold text-[#122622]">ম্যানুয়াল পেমেন্ট অডিট লগ</h2>
            </div>

            {audits.length === 0 ? (
              <div className="card-surface p-6 border border-[#ECE5DA] text-center text-sm text-[#5A6A65]">
                এখনও কোনো ম্যানুয়াল পেমেন্ট নিশ্চিত করা হয়নি।
              </div>
            ) : (
              <div className="card-surface border border-[#ECE5DA] overflow-hidden">
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-sm">
                    <thead>
                      <tr>
                        <th className="px-4 py-3 font-semibold">তারিখ</th>
                        <th className="px-4 py-3 font-semibold">রেফারেন্স / গ্রাহক</th>
                        <th className="px-4 py-3 font-semibold text-right">SMS / টাকা</th>
                        <th className="px-4 py-3 font-semibold">কারণ</th>
                        <th className="px-4 py-3 font-semibold">অ্যাডমিন</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#F0EAE1]">
                      {audits.map((a) => (
                        <tr key={a.id}>
                          <td className="px-4 py-3 text-xs text-[#5A6A65] tabular-nums whitespace-nowrap">
                            {formatDateTime(a.createdAt)}
                          </td>
                          <td className="px-4 py-3">
                            <div className="font-mono text-xs font-bold text-[#122622]">{a.reference}</div>
                            <div className="text-xs text-[#5A6A65]" data-no-translate="true">
                              {a.userName}
                            </div>
                          </td>
                          <td className="px-4 py-3 text-right tabular-nums whitespace-nowrap">
                            <div className="font-bold text-[#0E6B5C]">+{formatNumber(a.smsCount)} SMS</div>
                            <div className="text-xs text-[#5A6A65]">৳{formatBdtAmount(a.amountBdt)}</div>
                          </td>
                          <td className="px-4 py-3 text-sm text-[#1A2421]" data-no-translate="true">
                            {a.reason}
                          </td>
                          <td className="px-4 py-3 text-xs text-[#5A6A65]" data-no-translate="true">
                            {a.adminName}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </div>

          {/* Rejected Webhook Attempts */}
          <div className="space-y-3">
            <div className="flex items-center gap-2">
              <ShieldAlert className="w-5 h-5 text-[#A66E0A]" />
              <h2 className="text-lg font-bold text-[#122622]">প্রত্যাখ্যাত Webhook লগ</h2>
            </div>

            {rejections.length === 0 ? (
              <div className="card-surface p-6 border border-[#ECE5DA] text-center text-sm text-[#5A6A65]">
                কোনো অযাচাইকৃত Webhook প্রচেষ্টা রেকর্ড হয়নি।
              </div>
            ) : (
              <div className="card-surface border border-[#ECE5DA] overflow-hidden">
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-sm">
                    <thead>
                      <tr>
                        <th className="px-4 py-3 font-semibold">সময়</th>
                        <th className="px-4 py-3 font-semibold">রেফারেন্স</th>
                        <th className="px-4 py-3 font-semibold">প্রত্যাখ্যানের কারণ</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#F0EAE1]">
                      {rejections.map((r) => (
                        <tr key={r.id}>
                          <td className="px-4 py-3 text-xs text-[#5A6A65] tabular-nums whitespace-nowrap">
                            {formatDateTime(r.createdAt)}
                          </td>
                          <td className="px-4 py-3 font-mono text-xs text-[#122622]">
                            {r.referenceHint || '—'}
                          </td>
                          <td className="px-4 py-3 text-sm text-[#9B1C1C]">{r.reason}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Manual Mark-as-Paid Modal */}
      <Modal
        open={Boolean(manualTarget)}
        title="ম্যানুয়াল পেমেন্ট নিশ্চিত করুন"
        onClose={() => !manualBusy && setManualTarget(null)}
      >
        {manualTarget && (
          <form onSubmit={handleConfirmManualPaid} className="space-y-4">
            <div className="rounded-xl bg-[#FFF8EB] border border-[#F3D79B] p-4 space-y-1 text-sm text-[#7A4F00]">
              <div className="font-bold">
                রেফারেন্স: <span className="font-mono">{manualTarget.reference}</span>
              </div>
              <p className="tabular-nums">
                গ্রাহক <strong>{manualTarget.userName}</strong>-এর ওয়ালেটে{' '}
                <strong>{formatNumber(manualTarget.smsCount)} SMS</strong> (মূল্য ৳
                {formatBdtAmount(manualTarget.amountBdt)}) সাথে সাথে যোগ হবে এবং অডিট লগে সংরক্ষিত হবে।
              </p>
            </div>

            <div className="space-y-1.5">
              <label htmlFor="manual-paid-reason" className="block text-sm font-medium text-[#2A3A35]">
                নিশ্চিত করার কারণ (বাধ্যতামূলক)
              </label>
              <input
                id="manual-paid-reason"
                type="text"
                required
                maxLength={240}
                value={manualReason}
                onChange={(e) => setManualReason(e.target.value)}
                placeholder="যেমন: bKash TrxID 9AB12CD যাচাই করে নিশ্চিত করা হলো"
                className="w-full min-h-[44px] px-3.5 py-2 rounded-xl border border-[#D8D1C5] text-sm focus:outline-none focus:border-[#0E6B5C]"
              />
            </div>

            {manualError && (
              <div role="alert" className="rounded-xl bg-[#FDF2F2] border border-[#F5C6C6] px-3.5 py-2.5 text-sm text-[#9B1C1C]">
                {manualError}
              </div>
            )}

            <div className="flex flex-wrap justify-end gap-2.5 pt-3 border-t border-[#ECE5DA]">
              <AdminActionButton
                variant="quiet"
                disabled={manualBusy}
                onClick={() => setManualTarget(null)}
              >
                বাতিল
              </AdminActionButton>
              <AdminActionButton
                type="submit"
                variant="primary"
                loading={manualBusy}
                loadingLabel="প্রসেস হচ্ছে..."
              >
                পরিশোধিত নিশ্চিত করুন
              </AdminActionButton>
            </div>
          </form>
        )}
      </Modal>
    </div>
  );
}
