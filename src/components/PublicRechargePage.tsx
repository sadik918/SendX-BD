import React, { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  ExternalLink,
  Globe,
  Info,
  Loader2,
  RefreshCw,
  Wallet,
} from 'lucide-react';
import {
  CheckoutRequestError,
  createPublicRechargeCheckout,
  fetchPublicPurchaseStatus,
  fetchPublicRechargeInfo,
  type CheckoutCreateResult,
  type PublicPurchaseStatus,
  type PublicRechargeInfo,
} from '../services/firestoreService';
import { botCheckApi } from '../services/prompt11Service';
import type { MaintenanceSettings } from '../types/models';
import {
  calculateTopUpAmountBdt,
  formatBdtAmount,
  getPurchaseStatusLabelBn,
} from '../utils/paymentClientUtils';
import { formatNumber } from '../utils/smsUtils';
import { applyBrandCssVariables, useBrand } from './BrandContext';
import { BrandWordmark } from './BrandWordmark';
import { Modal } from './Modal';
import { OfflineBanner, useOffline } from './OfflineContext';
import { PaymentLoadingCard } from './PaymentLoadingCard';
import { PaymentMethodBadges } from './PaymentMethodBadges';
import { QuickThemeLangControls } from './PreferenceControls';
import { usePreferences } from './PreferencesContext';

interface PublicRechargePageProps {
  token: string;
  maintenance?: MaintenanceSettings | null;
  onNotifyToast?: (kind: 'success' | 'error', message: string) => void;
}

export function PublicRechargePage({
  token,
  maintenance = null,
  onNotifyToast,
}: PublicRechargePageProps) {
  const { branding: contextBranding } = useBrand();
  const { effectiveTheme, language } = usePreferences();
  const { isOnline, getBlockedMessage } = useOffline();
  const [info, setInfo] = useState<PublicRechargeInfo | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [submittingPlanId, setSubmittingPlanId] = useState<string | null>(null);
  const [topUpSmsInput, setTopUpSmsInput] = useState('100');
  const [submittingTopUp, setSubmittingTopUp] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [checkoutModal, setCheckoutModal] = useState<CheckoutCreateResult | null>(null);
  const [honeypot, setHoneypot] = useState('');
  const formLoadedAtRef = useRef<number>(Date.now());

  const [returnRef] = useState<string | null>(() => {
    const params = new URLSearchParams(window.location.search);
    return params.get('payment') === 'return' ? params.get('ref') : null;
  });
  const [returnStatus, setReturnStatus] = useState<PublicPurchaseStatus | null>(null);
  const [checkingReturn, setCheckingReturn] = useState(false);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setLoadError(null);
    fetchPublicRechargeInfo(token)
      .then((res) => {
        if (!active) return;
        setInfo(res);
        setTopUpSmsInput(String(res.minTopUpSms));
        if (res.branding) {
          applyBrandCssVariables(res.branding, effectiveTheme);
        }
      })
      .catch((err) => {
        if (!active) return;
        setLoadError(
          err instanceof Error ? err.message : 'এই রিচার্জ লিংকটি সঠিক নয় বা মেয়াদোত্তীর্ণ।'
        );
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [token, effectiveTheme]);

  const activeBrandName = info?.branding?.brandName || contextBranding.brandName;
  const wordmarkOverride = info?.branding
    ? {
        brandName: info.branding.brandName,
        logoUrl: info.branding.logoUrl,
        accentColor: info.branding.accentColor,
      }
    : undefined;

  const refreshReturn = async (ref: string) => {
    setCheckingReturn(true);
    try {
      const s = await fetchPublicPurchaseStatus(ref);
      setReturnStatus(s);
    } catch {
      // Non-fatal
    } finally {
      setCheckingReturn(false);
    }
  };

  useEffect(() => {
    if (returnRef) {
      void refreshReturn(returnRef);
    }
  }, [returnRef]);

  const inFlightRef = useRef(false);
  const retrySessionRef = useRef<{
    intentKey: string;
    idempotencyKey: string;
    retryReference?: string;
  } | null>(null);
  const [failedRetryTarget, setFailedRetryTarget] = useState<string | null>(null);

  const handleBuyPlan = async (planId: string) => {
    if (inFlightRef.current) return;
    setActionError(null);
    if (!isOnline) {
      const msg = getBlockedMessage();
      setFailedRetryTarget(`plan:${planId}`);
      setActionError(msg);
      onNotifyToast?.('error', msg);
      return;
    }
    if (maintenance?.enabled) {
      const msg = language === 'en' ? maintenance.messageEn : maintenance.messageBn;
      setActionError(msg);
      onNotifyToast?.('error', msg);
      return;
    }

    const intentKey = `plan:${planId}`;
    if (!retrySessionRef.current || retrySessionRef.current.intentKey !== intentKey) {
      retrySessionRef.current = {
        intentKey,
        idempotencyKey: `pub_plan_${planId}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
      };
    }
    const attemptSession = retrySessionRef.current;

    inFlightRef.current = true;
    setSubmittingPlanId(planId);
    try {
      await botCheckApi({
        website: honeypot,
        formLoadedAtMs: formLoadedAtRef.current,
      });
      const res = await createPublicRechargeCheckout(token, {
        type: 'plan',
        planId,
        idempotencyKey: attemptSession.idempotencyKey,
        retryReference: attemptSession.retryReference,
      });
      retrySessionRef.current = null;
      setFailedRetryTarget(null);
      setCheckoutModal(res);
      if (res.checkoutUrl && /^https?:\/\//i.test(res.checkoutUrl.trim())) {
        try {
          window.location.assign(res.checkoutUrl.trim());
        } catch {
          // Modal retains direct clickable link
        }
      }
    } catch (err) {
      if (err instanceof CheckoutRequestError && err.reference && retrySessionRef.current) {
        retrySessionRef.current.retryReference = err.reference;
      }
      const msg = err instanceof Error && err.message.trim() ? err.message : 'অর্ডার তৈরি করা যায়নি।';
      setFailedRetryTarget(intentKey);
      setActionError(msg);
      onNotifyToast?.('error', msg);
    } finally {
      inFlightRef.current = false;
      setSubmittingPlanId(null);
    }
  };

  const handleBuyTopUp = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!info || inFlightRef.current) return;
    setActionError(null);
    if (!isOnline) {
      const msg = getBlockedMessage();
      setFailedRetryTarget(`topup:${Math.floor(Number(topUpSmsInput) || 0)}`);
      setActionError(msg);
      onNotifyToast?.('error', msg);
      return;
    }
    if (maintenance?.enabled) {
      const msg = language === 'en' ? maintenance.messageEn : maintenance.messageBn;
      setActionError(msg);
      onNotifyToast?.('error', msg);
      return;
    }
    const count = Math.floor(Number(topUpSmsInput) || 0);
    if (count < info.minTopUpSms) {
      const msg = `সর্বনিম্ন ${formatNumber(info.minTopUpSms)} SMS টপ-আপ করতে হবে।`;
      setActionError(msg);
      onNotifyToast?.('error', msg);
      return;
    }

    const intentKey = `topup:${count}`;
    if (!retrySessionRef.current || retrySessionRef.current.intentKey !== intentKey) {
      retrySessionRef.current = {
        intentKey,
        idempotencyKey: `pub_topup_${count}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
      };
    }
    const attemptSession = retrySessionRef.current;

    inFlightRef.current = true;
    setSubmittingTopUp(true);
    try {
      await botCheckApi({
        website: honeypot,
        formLoadedAtMs: formLoadedAtRef.current,
      });
      const res = await createPublicRechargeCheckout(token, {
        type: 'topup',
        smsCount: count,
        idempotencyKey: attemptSession.idempotencyKey,
        retryReference: attemptSession.retryReference,
      });
      retrySessionRef.current = null;
      setFailedRetryTarget(null);
      setCheckoutModal(res);
      if (res.checkoutUrl && /^https?:\/\//i.test(res.checkoutUrl.trim())) {
        try {
          window.location.assign(res.checkoutUrl.trim());
        } catch {
          // Modal retains direct clickable link
        }
      }
    } catch (err) {
      if (err instanceof CheckoutRequestError && err.reference && retrySessionRef.current) {
        retrySessionRef.current.retryReference = err.reference;
      }
      const msg = err instanceof Error && err.message.trim() ? err.message : 'টপ-আপ শুরু করা যায়নি।';
      setFailedRetryTarget(intentKey);
      setActionError(msg);
      onNotifyToast?.('error', msg);
    } finally {
      inFlightRef.current = false;
      setSubmittingTopUp(false);
    }
  };

  const parsedSms = Math.floor(Number(topUpSmsInput) || 0);
  const topUpAmountBdt = info ? calculateTopUpAmountBdt(parsedSms, info.topUpRateBdt) : 0;

  return (
    <div className="min-h-screen bg-[#FAF6F0] text-[#1A2421] flex flex-col">
      <header className="sticky top-0 z-20 h-16 bg-white/95 backdrop-blur-md border-b border-[#E8E2D9]">
        <div className="max-w-5xl mx-auto h-full px-4 sm:px-6 flex items-center justify-between gap-2">
          <a href="/" aria-label={`${activeBrandName} হোম`}>
            <BrandWordmark size="md" override={wordmarkOverride} />
          </a>
          <div className="flex items-center gap-2.5">
            <span className="hidden sm:inline text-xs font-semibold brand-text">SMS রিচার্জ পোর্টাল</span>
            <QuickThemeLangControls compact />
          </div>
        </div>
      </header>

      <main className="flex-1 max-w-5xl w-full mx-auto px-4 sm:px-6 py-8 sm:py-10 space-y-8">
        <OfflineBanner />
        {maintenance?.enabled && (
          <div
            role="status"
            data-testid="public-recharge-maintenance-banner"
            className="rounded-[16px] bg-[#FFF8EB] border border-[#E9A426] p-4 flex items-start gap-3 text-sm text-[#7A4F00]"
          >
            <AlertTriangle className="w-5 h-5 shrink-0 mt-0.5 text-[#C27803]" />
            <div className="space-y-1">
              <p className="font-bold">সিস্টেম রক্ষণাবেক্ষণ চলছে</p>
              <p>{language === 'en' ? maintenance.messageEn : maintenance.messageBn}</p>
            </div>
          </div>
        )}
        <input
          type="text"
          name="website"
          tabIndex={-1}
          autoComplete="off"
          aria-hidden="true"
          value={honeypot}
          onChange={(e) => setHoneypot(e.target.value)}
          className="sr-only"
        />
        {loading ? (
          <div className="card-surface p-8 border border-[#ECE5DA] text-center space-y-3 animate-pulse">
            <div className="h-6 w-48 bg-[#ECE5DA] rounded mx-auto" />
            <div className="h-4 w-64 bg-[#ECE5DA] rounded mx-auto" />
          </div>
        ) : loadError || !info ? (
          <div
            role="alert"
            data-testid="invalid-recharge-link"
            className="card-surface p-8 border border-[#F5C6C6] bg-white max-w-lg mx-auto text-center space-y-4"
          >
            <div className="w-12 h-12 rounded-2xl bg-[#FDF2F2] text-[#9B1C1C] mx-auto flex items-center justify-center">
              <AlertTriangle className="w-6 h-6" />
            </div>
            <h1 className="text-xl font-bold text-[#122622]">রিচার্জ লিংকটি কার্যকর নয়</h1>
            <p className="text-sm text-[#5A6A65] leading-relaxed">
              {loadError || 'এই লিংকটি বাতিল করা হয়েছে অথবা সঠিক নয়।'}
            </p>
            <a
              href="/"
              className="inline-flex items-center justify-center min-h-[44px] px-5 py-2 rounded-xl brand-bg text-white text-sm font-semibold"
            >
              হোম পেজে যান
            </a>
          </div>
        ) : (
          <>
            {/* Linked Website Header (ZERO Customer PII) */}
            <div className="card-surface p-5 sm:p-6 border border-[#ECE5DA] flex flex-wrap items-center justify-between gap-4">
              <div className="flex items-center gap-3.5 min-w-0">
                <div className="w-12 h-12 rounded-2xl brand-soft-bg brand-text flex items-center justify-center shrink-0">
                  <Globe className="w-6 h-6" />
                </div>
                <div className="min-w-0">
                  <h1 data-no-translate="true" className="text-xl sm:text-2xl font-bold text-[#122622] truncate">
                    {info.website.name}
                  </h1>
                  <div data-no-translate="true" className="font-mono text-sm brand-text truncate">
                    {info.website.domain}
                  </div>
                </div>
              </div>
              <div className="space-y-1.5 text-left sm:text-right">
                <PaymentMethodBadges compact />
                <div className="text-xs text-[#5A6A65]">
                  অনলাইন পেমেন্ট যাচাইয়ের পর SMS স্বয়ংক্রিয়ভাবে যুক্ত হবে
                </div>
              </div>
            </div>

            {returnRef && (
              <div
                role="status"
                className={`card-surface p-5 border-2 space-y-2 ${
                  returnStatus?.status === 'paid'
                    ? 'border-[var(--brand-primary)] brand-soft-bg'
                    : 'border-[#E9A426] bg-[#FFFDF8]'
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="text-sm font-bold text-[#122622] flex items-center gap-2">
                    {returnStatus?.status === 'paid' && (
                      <CheckCircle2 className="w-4 h-4 brand-text" />
                    )}
                    <span>
                      অর্ডার <span className="font-mono">{returnRef}</span>
                    </span>
                  </div>
                  <button
                    type="button"
                    disabled={checkingReturn}
                    onClick={() => void refreshReturn(returnRef)}
                    className="min-h-[36px] px-3 py-1 rounded-lg border border-[#D8D1C5] bg-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${checkingReturn ? 'animate-spin' : ''}`} />
                    অবস্থা দেখুন
                  </button>
                </div>
                {returnStatus && (
                  <p className="text-sm text-[#3B4B46] tabular-nums">
                    অবস্থা: <strong>{getPurchaseStatusLabelBn(returnStatus.status)}</strong> ·{' '}
                    {formatNumber(returnStatus.smsCount)} SMS · ৳
                    {formatBdtAmount(returnStatus.amountBdt)}
                  </p>
                )}
              </div>
            )}

            {actionError && (
              <div
                role="alert"
                className="rounded-[16px] bg-[#FDF2F2] border border-[#F5C6C6] p-4 text-sm text-[#9B1C1C]"
              >
                {actionError}
              </div>
            )}

            {/* 3 Paid Plans */}
            <section className="space-y-4">
              <h2 className="text-xl sm:text-2xl font-bold text-[#122622]">SMS প্ল্যানসমূহ</h2>
              <div className="grid grid-cols-1 md:grid-cols-3 gap-5 items-stretch">
                {info.plans.map((plan) => {
                  const perSms = (plan.priceBdt / Math.max(1, plan.smsCount)).toFixed(2);
                  const busy = submittingPlanId === plan.id;
                  const anyBusy = Boolean(submittingPlanId) || submittingTopUp;
                  const retryActive = failedRetryTarget === `plan:${plan.id}`;
                  return (
                    <div
                      key={plan.id}
                      className={`card-surface p-6 flex flex-col justify-between ${
                        plan.isPopular ? 'ring-2 ring-[#E9A426]' : 'border border-[#ECE5DA]'
                      }`}
                    >
                      {busy ? (
                        <PaymentLoadingCard compact testId={`public-plan-loading-${plan.id}`} />
                      ) : (
                        <div className="space-y-4">
                          <div className="flex items-center justify-between gap-2">
                            <h3 data-no-translate="true" className="text-xl font-bold text-[#122622]">{plan.name}</h3>
                            {plan.isPopular && (
                              <span className="text-xs font-bold text-[#A66E0A]">জনপ্রিয়</span>
                            )}
                          </div>
                          <div className="space-y-1">
                            <div className="text-3xl font-bold brand-text tabular-nums">
                              ৳{formatNumber(plan.priceBdt)}
                            </div>
                            <div className="text-sm text-[#4E5E59] tabular-nums">
                              {formatNumber(plan.smsCount)} SMS · প্রতি SMS ৳{perSms}
                            </div>
                          </div>
                          <ul className="space-y-2 pt-3 border-t border-[#F0EAE1] text-sm text-[#3B4B46]">
                            <li className="flex items-center gap-2">
                              <Check className="w-4 h-4 brand-text shrink-0" />
                              <span>{formatNumber(plan.smsCount)} SMS ক্রেডিট</span>
                            </li>
                            <li className="flex items-center gap-2">
                              <Check className="w-4 h-4 brand-text shrink-0" />
                              <span>বাংলা ও ইংরেজি SMS</span>
                            </li>
                          </ul>
                        </div>
                      )}

                      <button
                        type="button"
                        disabled={anyBusy}
                        onClick={() => void handleBuyPlan(plan.id)}
                        className={`mt-6 w-full min-h-[46px] px-4 py-2.5 rounded-xl font-semibold text-sm transition-colors disabled:opacity-60 inline-flex items-center justify-center gap-2 cursor-pointer ${
                          plan.isPopular
                            ? 'brand-bg text-white'
                            : 'bg-[#FAF6F0] brand-text border border-[var(--brand-primary)]/25 hover:bg-[var(--brand-soft)]'
                        }`}
                      >
                        {busy && <Loader2 className="w-4 h-4 animate-spin" />}
                        {!busy && retryActive && <RefreshCw className="w-4 h-4" />}
                        <span>
                          {busy
                            ? 'পেমেন্ট পেজ তৈরি হচ্ছে…'
                            : retryActive
                              ? 'আবার চেষ্টা করুন'
                              : 'পেমেন্ট করুন'}
                        </span>
                      </button>
                    </div>
                  );
                })}
              </div>
            </section>

            {/* Custom Top-Up Section */}
            <section className="card-surface p-5 sm:p-6 border border-[#ECE5DA] space-y-5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Wallet className="w-5 h-5 brand-text" />
                  <h2 className="text-xl font-bold text-[#122622]">কাস্টম SMS টপ-আপ</h2>
                </div>
                <span className="text-xs font-semibold text-[#5A6A65] tabular-nums">
                  প্রতি SMS ৳{formatBdtAmount(info.topUpRateBdt)} · সর্বনিম্ন{' '}
                  {formatNumber(info.minTopUpSms)} SMS
                </span>
              </div>

              <form onSubmit={handleBuyTopUp} className="space-y-4">
                {submittingTopUp ? (
                  <PaymentLoadingCard testId="public-topup-loading-card" />
                ) : (
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 items-end">
                    <div className="space-y-1.5">
                      <label htmlFor="public-topup-sms" className="block text-sm font-medium text-[#2A3A35]">
                        SMS সংখ্যা
                      </label>
                      <input
                        id="public-topup-sms"
                        type="number"
                        min={info.minTopUpSms}
                        max={1000000}
                        step={1}
                        required
                        disabled={Boolean(submittingPlanId)}
                        value={topUpSmsInput}
                        onChange={(e) => {
                          setTopUpSmsInput(e.target.value);
                          setFailedRetryTarget(null);
                        }}
                        className="w-full min-h-[46px] px-3.5 py-2.5 rounded-xl bg-[#FAF6F0]/60 border border-[#D8D1C5] text-[15px] font-semibold tabular-nums focus:outline-none focus:bg-white focus:border-[var(--brand-primary)] disabled:opacity-60"
                      />
                    </div>

                    <div className="rounded-xl bg-[#FAF6F0] border border-[#ECE5DA] px-4 py-2.5 min-h-[46px] flex flex-col justify-center">
                      <div className="text-[11px] text-[#5A6A65]">মোট মূল্য</div>
                      <div className="text-xl font-bold brand-text tabular-nums">
                        ৳{formatBdtAmount(topUpAmountBdt)}
                      </div>
                    </div>

                    <button
                      type="submit"
                      disabled={Boolean(submittingPlanId) || submittingTopUp || parsedSms < info.minTopUpSms}
                      className="min-h-[46px] px-5 py-2.5 rounded-xl brand-bg text-white font-semibold text-sm disabled:opacity-60 inline-flex items-center justify-center gap-2 cursor-pointer"
                    >
                      {failedRetryTarget === `topup:${parsedSms}` && <RefreshCw className="w-4 h-4" />}
                      <span>
                        {failedRetryTarget === `topup:${parsedSms}` ? 'আবার চেষ্টা করুন' : 'টপ-আপ করুন'}
                      </span>
                    </button>
                  </div>
                )}

                {submittingTopUp && (
                  <div className="flex justify-end">
                    <button
                      type="submit"
                      disabled
                      className="w-full sm:w-auto min-h-[46px] px-5 py-2.5 rounded-xl brand-bg text-white font-semibold text-sm disabled:opacity-60 inline-flex items-center justify-center gap-2"
                    >
                      <Loader2 className="w-4 h-4 animate-spin" />
                      <span>পেমেন্ট পেজ তৈরি হচ্ছে…</span>
                    </button>
                  </div>
                )}
              </form>
            </section>
          </>
        )}
      </main>

      <footer className="border-t border-[#E8E2D9] bg-white py-5 px-4 text-center text-xs text-[#5A6A65]">
        <span data-no-translate="true">{activeBrandName}</span> · SMS গেটওয়ে ফোনের সাধারণ SIM নম্বর থেকে পাঠানো হয় — কোনো ব্র্যান্ড-নেম মাস্কিং নেই।
      </footer>

      <Modal
        open={Boolean(checkoutModal)}
        title="রিচার্জ অর্ডার তৈরি হয়েছে"
        onClose={() => setCheckoutModal(null)}
      >
        {checkoutModal && (
          <div className="space-y-4">
            <div className="rounded-xl bg-[#FAF6F0] border border-[#E5DED3] p-4 space-y-1.5 text-sm tabular-nums">
              <div className="flex justify-between">
                <span className="text-[#5A6A65]">রেফারেন্স</span>
                <span className="font-mono font-bold text-[#122622]">{checkoutModal.reference}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-[#5A6A65]">SMS পরিমাণ</span>
                <span className="font-bold brand-text">
                  {formatNumber(checkoutModal.smsCount)} SMS
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-[#5A6A65]">মোট মূল্য</span>
                <span className="font-bold text-[#122622]">
                  ৳{formatBdtAmount(checkoutModal.amountBdt)}
                </span>
              </div>
            </div>

            {checkoutModal.warningBn ? (
              <div className="rounded-xl bg-[#FFF8EB] border border-[#F3D79B] p-4 flex items-start gap-2.5 text-sm text-[#7A4F00]">
                <Info className="w-5 h-5 shrink-0 mt-0.5" />
                <p className="leading-relaxed">{checkoutModal.warningBn}</p>
              </div>
            ) : (
              <div className="rounded-xl brand-soft-bg border border-[var(--brand-primary)]/20 p-4 flex items-start gap-2.5 text-sm text-[#122622]">
                <Info className="w-5 h-5 brand-text shrink-0 mt-0.5" />
                <p className="leading-relaxed">
                  নিচের বাটনে ক্লিক করে ৩০ মিনিটের মধ্যে অনলাইন পেমেন্ট সম্পন্ন করুন।
                </p>
              </div>
            )}

            <div className="flex flex-wrap justify-end gap-2.5">
              <button
                type="button"
                onClick={() => setCheckoutModal(null)}
                className="min-h-[44px] px-4 py-2 rounded-xl border border-[#D8D1C5] text-sm font-semibold text-[#4E5E59] cursor-pointer"
              >
                বন্ধ করুন
              </button>
              {checkoutModal.checkoutUrl && (
                <a
                  href={checkoutModal.checkoutUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="min-h-[44px] px-5 py-2 rounded-xl brand-bg text-white text-sm font-semibold inline-flex items-center gap-2"
                >
                  পেমেন্ট পেজে যান
                  <ExternalLink className="w-4 h-4" />
                </a>
              )}
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}
