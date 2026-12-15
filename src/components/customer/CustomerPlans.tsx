import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowDownRight,
  ArrowUpRight,
  Check,
  CheckCircle2,
  Clock,
  ExternalLink,
  Info,
  Loader2,
  RefreshCw,
  RotateCw,
  X,
  XCircle,
} from 'lucide-react';
import {
  CheckoutRequestError,
  createCustomerCheckout,
  fetchPublicPurchaseStatus,
  type CheckoutCreateResult,
  type PublicPurchaseStatus,
} from '../../services/firestoreService';
import type {
  PaymentPublicSettings,
  PlanRecord,
  PurchaseRecord,
  PurchaseRequest,
  UserProfile,
} from '../../types/models';
import { hasRealPendingCheckoutSession } from '../../utils/checkoutSessionRules';
import {
  formatBdtAmount,
  formatExpiryCountdown,
  getPurchaseStatusLabelBn,
  getPurchaseStatusLabelEn,
  isPurchaseExpired,
  type PurchaseStatusV3,
} from '../../utils/paymentClientUtils';
import {
  buildPlanHistoryRows,
  getPlanActionMeta,
  resolveMerchantPlanDateMs,
  resolvePaymentReturnBannerState,
  type PlanActionMeta,
} from '../../utils/planRechargeRules';
import { formatDateOnly, formatDateTime, formatNumber } from '../../utils/smsUtils';
import { Modal } from '../Modal';
import { useOffline } from '../OfflineContext';
import { PaymentLoadingCard } from '../PaymentLoadingCard';
import { PaymentMethodBadges } from '../PaymentMethodBadges';
import { usePreferences } from '../PreferencesContext';

interface CustomerPlansProps {
  user: UserProfile;
  plans: PlanRecord[];
  plansLoading: boolean;
  paymentSettings: PaymentPublicSettings;
  purchases: PurchaseRecord[];
  legacyRequests: PurchaseRequest[];
  returnReference?: string | null;
  onClearReturnRef?: () => void;
  preselectedPlanId?: string | null;
  onClearPreselectedPlan?: () => void;
  onNotifyToast?: (kind: 'success' | 'error', message: string) => void;
}

function openCheckoutUrlCleanly(url: string): void {
  if (!/^https?:\/\//i.test(url.trim())) return;
  try {
    window.location.assign(url);
  } catch {
    // Modal & Pending Purchase Card always retain the direct clickable link
  }
}

export function CustomerPlans({
  user,
  plans,
  plansLoading,
  paymentSettings,
  purchases,
  legacyRequests,
  returnReference,
  onClearReturnRef,
  preselectedPlanId = null,
  onClearPreselectedPlan,
  onNotifyToast,
}: CustomerPlansProps) {
  const { isOnline, getBlockedMessage } = useOffline();
  const { language, tr } = usePreferences();

  const [confirmTarget, setConfirmTarget] = useState<{
    plan: PlanRecord;
    meta: PlanActionMeta;
  } | null>(null);
  const [submittingPlanId, setSubmittingPlanId] = useState<string | null>(null);
  const [failedPlanId, setFailedPlanId] = useState<string | null>(null);
  const [checkoutModal, setCheckoutModal] = useState<CheckoutCreateResult | null>(null);
  const [bannerError, setBannerError] = useState<{
    message: string;
    retryPlan: PlanRecord | null;
  } | null>(null);

  // Payment return status polling
  const [returnStatus, setReturnStatus] = useState<PublicPurchaseStatus | null>(null);
  const [checkingReturn, setCheckingReturn] = useState(false);

  // Live 1s clock for active pending purchase expiry countdown
  const [nowMs, setNowMs] = useState(() => Date.now());

  const activePlans = useMemo(
    () =>
      plans
        .filter((p) => p.isActive !== false)
        .slice()
        .sort((a, b) => (a.priceBdt || 0) - (b.priceBdt || 0) || (a.sortOrder || 0) - (b.sortOrder || 0)),
    [plans]
  );

  const currentPlan = useMemo(
    () => (user.planId ? activePlans.find((p) => p.id === user.planId) ?? null : null),
    [activePlans, user.planId]
  );

  const planDateMs = useMemo(
    () => resolveMerchantPlanDateMs(user, purchases),
    [user, purchases]
  );

  const planHistoryRows = useMemo(
    () => buildPlanHistoryRows(purchases, plans),
    [purchases, plans]
  );

  const activePendingPlanPurchases = useMemo(() => {
    return purchases.filter((p) => {
      if (p.type !== 'plan') return false;
      const expMs =
        p.expiresAt && typeof p.expiresAt.toMillis === 'function' ? p.expiresAt.toMillis() : 0;
      return hasRealPendingCheckoutSession(
        { status: p.status, checkoutUrl: p.checkoutUrl, expiresAtMs: expMs },
        nowMs
      );
    });
  }, [purchases, nowMs]);

  useEffect(() => {
    if (activePendingPlanPurchases.length === 0) return;
    const interval = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(interval);
  }, [activePendingPlanPurchases.length]);

  // Also sync returnStatus from Firestore purchase snapshot in real-time
  const matchedReturnPurchase = useMemo(
    () => (returnReference ? purchases.find((p) => p.reference === returnReference) ?? null : null),
    [purchases, returnReference]
  );

  const refreshReturnStatus = useCallback(async (ref: string) => {
    setCheckingReturn(true);
    try {
      const status = await fetchPublicPurchaseStatus(ref);
      setReturnStatus(status);
    } catch {
      // Keep polling/snapshot state intact on transient lookup failure
    } finally {
      setCheckingReturn(false);
    }
  }, []);

  useEffect(() => {
    if (!returnReference) {
      setReturnStatus(null);
      return;
    }
    void refreshReturnStatus(returnReference);
  }, [returnReference, refreshReturnStatus]);

  const effectiveReturnState = useMemo(() => {
    const rawStatus =
      matchedReturnPurchase && matchedReturnPurchase.status !== 'payment_pending'
        ? matchedReturnPurchase.status
        : returnStatus?.status ?? matchedReturnPurchase?.status ?? 'payment_pending';
    return {
      status: rawStatus,
      smsCount: returnStatus?.smsCount ?? matchedReturnPurchase?.smsCount ?? 0,
      amountBdt: returnStatus?.amountBdt ?? matchedReturnPurchase?.amountBdt ?? 0,
      planName: matchedReturnPurchase?.planName ?? null,
      meta: resolvePaymentReturnBannerState(rawStatus, language),
    };
  }, [matchedReturnPurchase, returnStatus, language]);

  // Poll every 3 seconds while payment return is still verifying
  useEffect(() => {
    if (!returnReference || effectiveReturnState.meta.isTerminal) return;
    let attempts = 0;
    const interval = window.setInterval(() => {
      attempts += 1;
      if (attempts > 20) {
        window.clearInterval(interval);
        return;
      }
      void refreshReturnStatus(returnReference);
    }, 3000);
    return () => window.clearInterval(interval);
  }, [returnReference, effectiveReturnState.meta.isTerminal, refreshReturnStatus]);

  const inFlightRef = useRef(false);
  const retrySessionRef = useRef<{
    planId: string;
    idempotencyKey: string;
    retryReference?: string;
  } | null>(null);

  const executePlanCheckout = useCallback(
    async (plan: PlanRecord) => {
      if (inFlightRef.current) return;
      setBannerError(null);
      if (!isOnline) {
        const offlineMsg = getBlockedMessage();
        setFailedPlanId(plan.id);
        setBannerError({
          message: offlineMsg,
          retryPlan: plan,
        });
        onNotifyToast?.('error', offlineMsg);
        return;
      }

      // Reuse the exact same idempotencyKey + retryReference when retrying the same plan
      if (!retrySessionRef.current || retrySessionRef.current.planId !== plan.id) {
        retrySessionRef.current = {
          planId: plan.id,
          idempotencyKey: `plan_${plan.id}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
        };
      }
      const attemptSession = retrySessionRef.current;

      inFlightRef.current = true;
      setSubmittingPlanId(plan.id);
      try {
        const res = await createCustomerCheckout({
          type: 'plan',
          planId: plan.id,
          idempotencyKey: attemptSession.idempotencyKey,
          retryReference: attemptSession.retryReference,
        });
        retrySessionRef.current = null;
        setFailedPlanId(null);
        setConfirmTarget(null);
        if (res.checkoutUrl) {
          setCheckoutModal(res);
          openCheckoutUrlCleanly(res.checkoutUrl);
        } else {
          const msg =
            res.warningBn ||
            tr(
              'PayVerify পেমেন্ট লিংক তৈরি হয়নি। পেমেন্ট সেটিংস যাচাই করে আবার চেষ্টা করুন।',
              'Could not create PayVerify payment link. Please verify payment settings and try again.'
            );
          setFailedPlanId(plan.id);
          setBannerError({
            message: msg,
            retryPlan: plan,
          });
          onNotifyToast?.('error', msg);
        }
      } catch (err) {
        if (err instanceof CheckoutRequestError && err.reference && retrySessionRef.current) {
          retrySessionRef.current.retryReference = err.reference;
        }
        const msg =
          err instanceof Error && err.message.trim()
            ? err.message
            : tr('পেমেন্ট সেশন তৈরি করা যায়নি।', 'Could not create payment session.');
        setFailedPlanId(plan.id);
        setBannerError({
          message: msg,
          retryPlan: plan,
        });
        onNotifyToast?.('error', msg);
      } finally {
        inFlightRef.current = false;
        setSubmittingPlanId(null);
      }
    },
    [isOnline, getBlockedMessage, onNotifyToast, tr]
  );

  // Open confirm summary if navigated with preselectedPlanId
  const autoSelectedRef = useRef<string | null>(null);
  useEffect(() => {
    if (!preselectedPlanId || plansLoading) return;
    if (autoSelectedRef.current === preselectedPlanId) return;
    autoSelectedRef.current = preselectedPlanId;
    const matchedPlan = activePlans.find((p) => p.id === preselectedPlanId);
    onClearPreselectedPlan?.();
    if (!matchedPlan) {
      setBannerError({
        message: tr(
          'নির্বাচিত প্ল্যানটি পাওয়া যায়নি বা বর্তমানে সক্রিয় নয়।',
          'The selected plan was not found or is currently inactive.'
        ),
        retryPlan: null,
      });
      return;
    }
    const meta = getPlanActionMeta(matchedPlan, currentPlan, user.planId);
    setConfirmTarget({ plan: matchedPlan, meta });
  }, [
    preselectedPlanId,
    plansLoading,
    activePlans,
    currentPlan,
    user.planId,
    onClearPreselectedPlan,
    tr,
  ]);

  const statusLabel = (st: PurchaseStatusV3) =>
    language === 'en' ? getPurchaseStatusLabelEn(st) : getPurchaseStatusLabelBn(st);

  return (
    <div className="space-y-7" data-testid="merchant-plans-tab">
      {/* Top Current Plan Hero Card (Label + Value Only, No Subtitle Clutter) */}
      <div className="hero-teal-surface rounded-[16px] p-5 sm:p-6">
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 sm:gap-6">
          <div className="space-y-1">
            <div className="text-xs font-semibold text-white/80">
              {tr('বর্তমান প্ল্যান', 'Current Plan')}
            </div>
            <div
              className="text-xl sm:text-2xl font-bold text-white"
              data-no-translate={user.planName ? 'true' : undefined}
              data-testid="current-plan-name"
            >
              {user.planName ?? tr('কোনো প্ল্যান নেই', 'No active plan')}
            </div>
          </div>

          <div className="space-y-1 sm:border-l sm:border-white/15 sm:pl-6">
            <div className="text-xs font-semibold text-white/80">
              {tr('SMS ব্যালেন্স', 'SMS Balance')}
            </div>
            <div
              className="text-xl sm:text-2xl font-bold text-[#FFE4A8] tabular-nums"
              data-testid="plans-sms-balance"
            >
              {formatNumber(user.smsBalance)} SMS
            </div>
          </div>

          <div className="space-y-1 sm:border-l sm:border-white/15 sm:pl-6">
            <div className="text-xs font-semibold text-white/80">
              {tr('শুরু / রিনিউ তারিখ', 'Start / Renewal Date')}
            </div>
            <div className="text-xl sm:text-2xl font-bold text-white tabular-nums">
              {planDateMs ? formatDateOnly(new Date(planDateMs)) : '—'}
            </div>
          </div>
        </div>
      </div>

      {/* Payment Return Status Banner (Honest Polling; Plan & Balance Update Only After Verified Webhook) */}
      {returnReference && (
        <div
          role="status"
          data-testid="payment-return-banner"
          className={`card-surface p-5 border-2 space-y-3 ${
            effectiveReturnState.meta.kind === 'paid'
              ? 'border-[#0E6B5C] bg-[#EEF6F4] dark:!bg-[#133830] dark:border-[#2FBF9B]'
              : effectiveReturnState.meta.kind === 'amount_mismatch' ||
                  effectiveReturnState.meta.kind === 'failed'
                ? 'border-[#D9534F] bg-[#FDF2F2] dark:!bg-[#331B1B] dark:border-[#9B2C2C]'
                : effectiveReturnState.meta.kind === 'expired'
                  ? 'border-[#9CA3AF] bg-[#F5EFE5] dark:!bg-[#1A3B35] dark:border-[#3A635A]'
                  : 'border-[#E9A426] bg-[#FFFDF8] dark:!bg-[#2C2616] dark:border-[#A87518]'
          }`}
        >
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="space-y-1.5 min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                {effectiveReturnState.meta.kind === 'paid' ? (
                  <CheckCircle2 className="w-5 h-5 text-[#0E6B5C] dark:text-[#5EE6B4] shrink-0" />
                ) : effectiveReturnState.meta.kind === 'verifying' ? (
                  <Loader2 className="w-5 h-5 text-[#9A5E06] dark:text-[#FCD34D] animate-spin shrink-0" />
                ) : (
                  <XCircle className="w-5 h-5 text-[#9B1C1C] dark:text-[#FCA5A5] shrink-0" />
                )}
                <span className="text-sm font-bold text-[#1A2E2A] dark:text-[#F4F7F5]">
                  {language === 'en'
                    ? effectiveReturnState.meta.badgeEn
                    : effectiveReturnState.meta.badgeBn}
                </span>
                <span className="font-mono text-xs font-semibold text-[#5C6B66] dark:text-[#B9CFC8]">
                  {returnReference}
                </span>
              </div>

              <p className="text-sm text-[#2A3F3A] dark:text-[#D9ECE6] leading-relaxed">
                {language === 'en'
                  ? effectiveReturnState.meta.detailEn
                  : effectiveReturnState.meta.detailBn}
              </p>

              {effectiveReturnState.meta.kind === 'paid' && (
                <div className="flex flex-wrap items-center gap-4 pt-1 text-xs font-bold text-[#0E6B5C] dark:text-[#5EE6B4] tabular-nums">
                  {effectiveReturnState.planName && (
                    <span>
                      {tr('প্ল্যান:', 'Plan:')} {effectiveReturnState.planName}
                    </span>
                  )}
                  <span>
                    {tr('যোগ হয়েছে:', 'Added:')} +{formatNumber(effectiveReturnState.smsCount)} SMS
                  </span>
                  <span>
                    {tr('নতুন ব্যালেন্স:', 'New Balance:')} {formatNumber(user.smsBalance)} SMS
                  </span>
                </div>
              )}
            </div>

            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                disabled={checkingReturn}
                onClick={() => void refreshReturnStatus(returnReference)}
                className="btn-secondary-teal min-h-[38px] px-3 py-1.5 rounded-xl text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${checkingReturn ? 'animate-spin' : ''}`} />
                {tr('অবস্থা দেখুন', 'Check Status')}
              </button>
              {onClearReturnRef && (
                <button
                  type="button"
                  onClick={onClearReturnRef}
                  className="min-h-[38px] px-3 py-1.5 rounded-xl text-xs font-semibold text-[#5C6B66] dark:text-[#B9CFC8] hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer"
                >
                  {tr('বন্ধ করুন', 'Dismiss')}
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Checkout Error / Warning Banner */}
      {bannerError && (
        <div
          role="alert"
          data-testid="payment-error-banner"
          className="card-surface bg-[#FDF2F2] dark:!bg-[#331B1B] border border-[#F5C6C6] dark:border-[#863838] p-4 text-sm text-[#9B1C1C] dark:text-[#FECACA] flex flex-wrap items-center justify-between gap-3"
        >
          <div className="flex items-start gap-2.5 min-w-0 flex-1">
            <AlertTriangle className="w-5 h-5 shrink-0 mt-0.5" />
            <p className="leading-relaxed font-semibold">{bannerError.message}</p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {bannerError.retryPlan && (
              <button
                type="button"
                data-testid="payment-retry-btn"
                disabled={Boolean(submittingPlanId)}
                onClick={() => bannerError.retryPlan && void executePlanCheckout(bannerError.retryPlan)}
                className="min-h-[38px] px-3.5 py-1.5 rounded-xl bg-[#9B1C1C] text-white text-xs font-semibold hover:bg-[#7F1D1D] disabled:opacity-60 inline-flex items-center gap-1.5 cursor-pointer"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                {tr('আবার চেষ্টা করুন', 'Try Again')}
              </button>
            )}
            <button
              type="button"
              aria-label={tr('বন্ধ করুন', 'Dismiss')}
              onClick={() => {
                setBannerError(null);
                setFailedPlanId(null);
              }}
              className="min-h-[36px] min-w-[36px] rounded-lg hover:bg-black/5 dark:hover:bg-white/10 flex items-center justify-center cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>
      )}

      {/* Active Pending Plan Orders */}
      {activePendingPlanPurchases.length > 0 && (
        <section
          data-testid="pending-purchases-section"
          className="space-y-3"
          aria-label={tr('অপেক্ষমাণ প্ল্যান পেমেন্ট', 'Pending Plan Payments')}
        >
          <h2 className="text-base font-bold text-[#1A2E2A] dark:text-[#F4F7F5] flex items-center gap-2">
            <Clock className="w-4 h-4 text-[#E9A426]" />
            {tr('অপেক্ষমাণ প্ল্যান পেমেন্ট', 'Pending Plan Payments')}
          </h2>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {activePendingPlanPurchases.map((p) => {
              const expMs =
                p.expiresAt && typeof p.expiresAt.toMillis === 'function'
                  ? p.expiresAt.toMillis()
                  : 0;
              const countdown = expMs > 0 ? formatExpiryCountdown(expMs, nowMs) : null;
              return (
                <div
                  key={p.id}
                  data-testid="pending-purchase-card"
                  className="card-surface p-4 border-2 border-[#E9A426]/60 bg-[#FFFDF8] dark:!bg-[#1A3B35] flex flex-col justify-between gap-3"
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="space-y-1 min-w-0">
                      <div className="text-sm font-bold text-[#1A2E2A] dark:text-[#F4F7F5] truncate">
                        {p.planName || tr('প্ল্যান', 'Plan')}
                      </div>
                      <div className="text-xs font-mono text-[#5C6B66] dark:text-[#B9CFC8]">
                        {p.reference}
                      </div>
                    </div>
                    {countdown && !countdown.expired && (
                      <div className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[#FFF3D6] dark:bg-[#362B14] border border-[#E9A426]/50 text-xs font-bold text-[#7A4F00] dark:text-[#FCD34D] tabular-nums shrink-0">
                        <Clock className="w-3.5 h-3.5" />
                        <span>{countdown.label}</span>
                      </div>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-[#F0EAE1] dark:border-[#24544B]">
                    <div className="text-sm font-bold text-[#0E6B5C] dark:text-[#2FBF9B] tabular-nums">
                      ৳{formatBdtAmount(p.amountBdt)} · {formatNumber(p.smsCount)} SMS
                    </div>
                    {p.checkoutUrl && (
                      <a
                        href={p.checkoutUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="min-h-[38px] px-4 py-1.5 rounded-xl bg-[#0E6B5C] dark:bg-[#2FBF9B] text-white dark:text-[#0B1F1C] text-xs font-bold inline-flex items-center gap-1.5"
                      >
                        {tr('পেমেন্ট পেজে যান', 'Go to Payment Page')}
                        <ExternalLink className="w-3.5 h-3.5" />
                      </a>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      )}

      {/* Plans Cards Grid */}
      <section className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-lg sm:text-xl font-bold text-[#1A2E2A] dark:text-[#F4F7F5]">
            {tr('সকল প্ল্যান', 'Available Plans')}
          </h2>
          <PaymentMethodBadges methods={paymentSettings.paymentMethods} compact />
        </div>

        {plansLoading ? (
          <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
            {[1, 2, 3].map((n) => (
              <div key={n} className="card-surface p-6 h-60 animate-pulse space-y-4">
                <div className="h-5 w-24 bg-[#ECE5DA] dark:bg-[#1A3B35] rounded" />
                <div className="h-10 w-32 bg-[#ECE5DA] dark:bg-[#1A3B35] rounded" />
                <div className="h-11 w-full bg-[#ECE5DA] dark:bg-[#1A3B35] rounded-xl mt-6" />
              </div>
            ))}
          </div>
        ) : activePlans.length === 0 ? (
          <div className="card-surface p-8 text-center text-sm text-[#5C6B66] dark:text-[#B9CFC8]">
            {tr('এখনো কোনো প্ল্যান যুক্ত করা হয়নি।', 'No active plans available yet.')}
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-3 gap-5 items-stretch">
            {activePlans.map((plan) => {
              const meta = getPlanActionMeta(plan, currentPlan, user.planId);
              const perSms = (plan.priceBdt / Math.max(1, plan.smsCount)).toFixed(2);
              const busy = submittingPlanId === plan.id;

              return (
                <div
                  key={plan.id}
                  data-testid={`plan-card-${plan.id}`}
                  className={`card-surface overflow-hidden flex flex-col justify-between ${
                    meta.isCurrent
                      ? 'ring-2 ring-[#0E6B5C] dark:ring-[#2FBF9B]'
                      : plan.isPopular
                        ? 'ring-2 ring-[#E9A426]'
                        : ''
                  }`}
                >
                  <div className="flex-1 flex flex-col">
                    <div
                      className={`px-5 py-4 flex items-center justify-between gap-2 ${
                        meta.isCurrent
                          ? 'card-header-teal'
                          : plan.isPopular
                            ? 'card-header-marigold'
                            : 'card-header-ivory'
                      }`}
                    >
                      <h3
                        className="text-lg font-bold text-[#1A2E2A] dark:text-[#F4F7F5]"
                        data-no-translate="true"
                      >
                        {plan.name}
                      </h3>

                      <div className="flex items-center gap-1.5 shrink-0">
                        {meta.isCurrent && (
                          <span className="status-pill-success">
                            {tr('বর্তমান প্ল্যান', 'Current Plan')}
                          </span>
                        )}
                        {plan.isPopular && (
                          <span className="marigold-badge px-2.5 py-0.5 rounded-lg text-xs font-bold">
                            {tr('জনপ্রিয়', 'Popular')}
                          </span>
                        )}
                      </div>
                    </div>

                    <div className="p-5 sm:p-6 space-y-4 flex-1">
                      <div className="space-y-1">
                        <div className="text-3xl font-bold text-[#0E6B5C] dark:text-[#2FBF9B] tabular-nums">
                          ৳{formatNumber(plan.priceBdt)}
                        </div>
                        <div className="text-sm font-semibold text-[#1A2E2A] dark:text-[#D9ECE6] tabular-nums">
                          {formatNumber(plan.smsCount)} SMS · {tr('প্রতি SMS', 'Per SMS')} ৳{perSms}
                        </div>
                      </div>

                      <div className="rounded-xl bg-[#FAF6F0] dark:bg-[#0F2723] border border-[#EDE5D8] dark:border-[#24544B] px-3.5 py-2.5 flex items-center justify-between text-xs font-bold tabular-nums">
                        <span className="text-[#5C6B66] dark:text-[#9BB5AE]">
                          {tr('ব্যালেন্সে যোগ হবে', 'SMS Added')}
                        </span>
                        <span className="text-[#0E6B5C] dark:text-[#5EE6B4]">
                          +{formatNumber(meta.smsToAdd)} SMS
                        </span>
                      </div>

                      <ul className="space-y-2 pt-1 text-xs sm:text-sm text-[#2A3F3A] dark:text-[#D9ECE6]">
                        <li className="flex items-center gap-2">
                          <Check className="w-4 h-4 text-[#0E6B5C] dark:text-[#2FBF9B] shrink-0" />
                          <span>{tr('বাংলা ও ইংরেজি SMS', 'Bangla & English SMS')}</span>
                        </li>
                        <li className="flex items-center gap-2">
                          <Check className="w-4 h-4 text-[#0E6B5C] dark:text-[#2FBF9B] shrink-0" />
                          <span>
                            {tr(
                              'যাচাইয়ের সাথে সাথে SMS যোগ',
                              'Credited immediately after verification'
                            )}
                          </span>
                        </li>
                      </ul>
                    </div>
                  </div>

                  <div className="px-5 sm:px-6 pb-5 sm:pb-6">
                    <button
                      type="button"
                      data-testid={`plan-action-btn-${plan.id}`}
                      disabled={Boolean(submittingPlanId) || !user.isActive || !isOnline}
                      onClick={() => {
                        if (failedPlanId === plan.id && bannerError?.retryPlan?.id === plan.id) {
                          void executePlanCheckout(plan);
                        } else {
                          setConfirmTarget({ plan, meta });
                        }
                      }}
                      className={`w-full min-h-[46px] px-4 py-2.5 rounded-xl font-bold text-sm transition-colors disabled:opacity-60 inline-flex items-center justify-center gap-2 cursor-pointer ${
                        meta.action === 'renew' || meta.action === 'upgrade' || plan.isPopular
                          ? 'bg-[#0E6B5C] hover:bg-[#0B564A] dark:bg-[#2FBF9B] dark:hover:bg-[#4AD4B2] text-white dark:text-[#0B1F1C]'
                          : 'btn-secondary-teal'
                      }`}
                    >
                      {busy ? (
                        <Loader2 className="w-4 h-4 animate-spin" />
                      ) : failedPlanId === plan.id && bannerError?.retryPlan?.id === plan.id ? (
                        <RefreshCw className="w-4 h-4" />
                      ) : meta.action === 'renew' ? (
                        <RotateCw className="w-4 h-4" />
                      ) : meta.action === 'upgrade' ? (
                        <ArrowUpRight className="w-4 h-4" />
                      ) : meta.action === 'downgrade' ? (
                        <ArrowDownRight className="w-4 h-4" />
                      ) : null}
                      <span>
                        {busy
                          ? tr('পেমেন্ট পেজ তৈরি হচ্ছে…', 'Creating payment page…')
                          : failedPlanId === plan.id && bannerError?.retryPlan?.id === plan.id
                            ? tr('আবার চেষ্টা করুন', 'Try Again')
                            : language === 'en'
                              ? meta.buttonLabelEn
                              : meta.buttonLabelBn}
                      </span>
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Plan Payment History ONLY (Strictly Never Includes Recharge/Top-Up Purchases) */}
      <section className="space-y-4" data-testid="plan-history-section">
        <h2 className="text-lg sm:text-xl font-bold text-[#1A2E2A] dark:text-[#F4F7F5]">
          {tr('প্ল্যান পেমেন্ট ইতিহাস', 'Plan Payment History')}
        </h2>

        {planHistoryRows.length === 0 ? (
          <div className="card-surface p-6 text-center text-sm font-medium text-[#5C6B66] dark:text-[#B9CFC8]">
            {tr('এখনো কোনো প্ল্যান পেমেন্ট নেই।', 'No plan payments recorded yet.')}
          </div>
        ) : (
          <>
            {/* Mobile Cards */}
            <div className="md:hidden space-y-3">
              {planHistoryRows.map(({ purchase: p, changeLabelBn, changeLabelEn }) => {
                const expMs =
                  p.expiresAt && typeof p.expiresAt.toMillis === 'function'
                    ? p.expiresAt.toMillis()
                    : 0;
                const effectiveStatus =
                  p.status === 'payment_pending' && expMs > 0 && isPurchaseExpired(expMs, nowMs)
                    ? 'expired'
                    : p.status;
                const statusPillClass =
                  effectiveStatus === 'paid'
                    ? 'status-pill-success'
                    : effectiveStatus === 'amount_mismatch' ||
                        effectiveStatus === 'refunded' ||
                        effectiveStatus === 'failed'
                      ? 'status-pill-danger'
                      : effectiveStatus === 'expired'
                        ? 'status-pill-neutral'
                        : 'status-pill-warning';

                return (
                  <div key={p.id} className="card-surface p-4 space-y-3">
                    <div className="flex items-center justify-between gap-2">
                      <div className="font-bold text-[#1A2E2A] dark:text-[#F4F7F5]">
                        {p.planName || tr('প্ল্যান', 'Plan')}
                      </div>
                      <span className={statusPillClass}>{statusLabel(effectiveStatus)}</span>
                    </div>

                    <dl className="grid grid-cols-2 gap-2.5 text-xs">
                      <div>
                        <dt className="text-[#5C6B66] dark:text-[#9BB5AE]">{tr('ধরন', 'Type')}</dt>
                        <dd className="font-bold text-[#1A2E2A] dark:text-[#F4F7F5]">
                          {language === 'en' ? changeLabelEn : changeLabelBn}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-[#5C6B66] dark:text-[#9BB5AE]">
                          {tr('পরিমাণ', 'Amount')}
                        </dt>
                        <dd className="font-bold text-[#0E6B5C] dark:text-[#2FBF9B] tabular-nums">
                          ৳{formatBdtAmount(p.paidAmountBdt ?? p.amountBdt)}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-[#5C6B66] dark:text-[#9BB5AE]">TrxID</dt>
                        <dd className="font-mono font-semibold text-[#1A2E2A] dark:text-[#D9ECE6] break-all">
                          {p.transactionId || p.submittedTrxId || '—'}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-[#5C6B66] dark:text-[#9BB5AE]">{tr('তারিখ', 'Date')}</dt>
                        <dd className="font-medium text-[#1A2E2A] dark:text-[#D9ECE6] tabular-nums">
                          {formatDateTime(p.paidAt || p.createdAt)}
                        </dd>
                      </div>
                    </dl>
                  </div>
                );
              })}
            </div>

            {/* Desktop Table */}
            <div className="hidden md:block card-surface overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <thead>
                    <tr className="border-b border-[#EDE5D8] dark:border-[#24544B] text-xs font-bold text-[#5C6B66] dark:text-[#9BB5AE]">
                      <th className="px-4 py-3">{tr('তারিখ', 'Date')}</th>
                      <th className="px-4 py-3">{tr('প্ল্যান', 'Plan')}</th>
                      <th className="px-4 py-3">{tr('ধরন', 'Action')}</th>
                      <th className="px-4 py-3 text-right">{tr('পরিমাণ', 'Amount')}</th>
                      <th className="px-4 py-3">TrxID</th>
                      <th className="px-4 py-3">{tr('অবস্থা', 'Status')}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#F0EAE1] dark:divide-[#20453E]">
                    {planHistoryRows.map(({ purchase: p, changeLabelBn, changeLabelEn }) => {
                      const expMs =
                        p.expiresAt && typeof p.expiresAt.toMillis === 'function'
                          ? p.expiresAt.toMillis()
                          : 0;
                      const effectiveStatus =
                        p.status === 'payment_pending' && expMs > 0 && isPurchaseExpired(expMs, nowMs)
                          ? 'expired'
                          : p.status;
                      const statusPillClass =
                        effectiveStatus === 'paid'
                          ? 'status-pill-success'
                          : effectiveStatus === 'amount_mismatch' ||
                              effectiveStatus === 'refunded' ||
                              effectiveStatus === 'failed'
                            ? 'status-pill-danger'
                            : effectiveStatus === 'expired'
                              ? 'status-pill-neutral'
                              : 'status-pill-warning';

                      return (
                        <tr key={p.id}>
                          <td className="px-4 py-3.5 text-xs text-[#5C6B66] dark:text-[#B9CFC8] tabular-nums whitespace-nowrap">
                            {formatDateTime(p.paidAt || p.createdAt)}
                          </td>
                          <td
                            className="px-4 py-3.5 font-bold text-[#1A2E2A] dark:text-[#F4F7F5]"
                            data-no-translate={p.planName ? 'true' : undefined}
                          >
                            {p.planName || tr('প্ল্যান', 'Plan')}
                          </td>
                          <td className="px-4 py-3.5 text-xs font-bold text-[#1A2E2A] dark:text-[#D9ECE6]">
                            {language === 'en' ? changeLabelEn : changeLabelBn}
                          </td>
                          <td className="px-4 py-3.5 text-right font-bold text-[#0E6B5C] dark:text-[#2FBF9B] tabular-nums whitespace-nowrap">
                            ৳{formatBdtAmount(p.paidAmountBdt ?? p.amountBdt)}
                          </td>
                          <td className="px-4 py-3.5 font-mono text-xs text-[#1A2E2A] dark:text-[#D9ECE6] whitespace-nowrap">
                            {p.transactionId || p.submittedTrxId || '—'}
                          </td>
                          <td className="px-4 py-3.5 whitespace-nowrap">
                            <span className={statusPillClass}>{statusLabel(effectiveStatus)}</span>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          </>
        )}
      </section>

      {/* Legacy Prompt 01 Requests (only if present) */}
      {legacyRequests.length > 0 && (
        <div className="space-y-3">
          <h3 className="text-base font-bold text-[#4E5E59] dark:text-[#B9CFC8]">
            {tr('পূর্ববর্তী ক্রয়ের অনুরোধ', 'Previous Purchase Requests')}
          </h3>
          <div className="card-surface overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead>
                  <tr className="border-b border-[#EDE5D8] dark:border-[#24544B] text-xs font-bold text-[#5C6B66] dark:text-[#9BB5AE]">
                    <th className="px-4 py-3">{tr('প্ল্যান', 'Plan')}</th>
                    <th className="px-4 py-3 text-right">SMS</th>
                    <th className="px-4 py-3 text-right">{tr('মূল্য', 'Amount')}</th>
                    <th className="px-4 py-3">{tr('অবস্থা', 'Status')}</th>
                    <th className="px-4 py-3">{tr('তারিখ', 'Date')}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#F0EAE1] dark:divide-[#20453E]">
                  {legacyRequests.map((req) => (
                    <tr key={req.id}>
                      <td className="px-4 py-3 font-semibold text-[#1A2E2A] dark:text-[#F4F7F5]">
                        {req.planName}
                      </td>
                      <td className="px-4 py-3 text-right tabular-nums">
                        {formatNumber(req.smsCount)}
                      </td>
                      <td className="px-4 py-3 text-right tabular-nums">
                        ৳{formatNumber(req.priceBdt)}
                      </td>
                      <td className="px-4 py-3 text-xs font-semibold text-[#9A5E06] dark:text-[#FCD34D]">
                        {req.status === 'payment_pending'
                          ? tr('পেমেন্ট বাকি', 'Payment Pending')
                          : req.status === 'approved'
                            ? tr('অনুমোদিত', 'Approved')
                            : tr('বাতিল', 'Cancelled')}
                      </td>
                      <td className="px-4 py-3 text-xs text-[#5C6B66] dark:text-[#B9CFC8] tabular-nums">
                        {formatDateTime(req.createdAt)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* Plan Confirm Summary Modal */}
      <Modal
        open={Boolean(confirmTarget)}
        title={tr('প্ল্যান পেমেন্ট নিশ্চিত করুন', 'Confirm Plan Payment')}
        onClose={() => !submittingPlanId && setConfirmTarget(null)}
      >
        {confirmTarget && (
          <div className="space-y-4">
            {Boolean(submittingPlanId) ? (
              <PaymentLoadingCard testId="plan-checkout-loading-card" />
            ) : (
              <>
                {failedPlanId === confirmTarget.plan.id && bannerError && (
                  <div
                    role="alert"
                    data-testid="plan-modal-error"
                    className="rounded-xl bg-[#FDF2F2] dark:bg-[#331B1B] border border-[#F5C6C6] dark:border-[#863838] px-4 py-3 text-sm text-[#9B1C1C] dark:text-[#FECACA] flex items-start gap-2"
                  >
                    <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                    <span className="font-semibold leading-snug">{bannerError.message}</span>
                  </div>
                )}

                <div className="rounded-xl bg-[#FAF6F0] dark:bg-[#0F2723] border border-[#E6DDD0] dark:border-[#24544B] p-4 space-y-2.5 text-sm tabular-nums">
                  <div className="flex justify-between gap-2">
                    <span className="text-[#5C6B66] dark:text-[#9BB5AE]">{tr('প্ল্যান', 'Plan')}</span>
                    <span className="font-bold text-[#1A2E2A] dark:text-[#F4F7F5]" data-no-translate="true">
                      {confirmTarget.plan.name}
                    </span>
                  </div>
                  <div className="flex justify-between gap-2">
                    <span className="text-[#5C6B66] dark:text-[#9BB5AE]">{tr('ধরন', 'Action')}</span>
                    <span className="font-bold text-[#1A2E2A] dark:text-[#F4F7F5]">
                      {language === 'en'
                        ? confirmTarget.meta.changeTypeLabelEn
                        : confirmTarget.meta.changeTypeLabelBn}
                    </span>
                  </div>
                  <div className="flex justify-between gap-2">
                    <span className="text-[#5C6B66] dark:text-[#9BB5AE]">
                      {tr('SMS যোগ হবে', 'SMS to Add')}
                    </span>
                    <span className="font-bold text-[#0E6B5C] dark:text-[#5EE6B4]">
                      +{formatNumber(confirmTarget.meta.smsToAdd)} SMS
                    </span>
                  </div>
                  <div className="flex justify-between gap-2 pt-2 border-t border-[#E6DDD0] dark:border-[#24544B]">
                    <span className="font-semibold text-[#1A2E2A] dark:text-[#F4F7F5]">
                      {tr('মোট মূল্য', 'Total')}
                    </span>
                    <span className="text-lg font-bold text-[#0E6B5C] dark:text-[#2FBF9B]">
                      ৳{formatBdtAmount(confirmTarget.plan.priceBdt)}
                    </span>
                  </div>
                </div>
              </>
            )}

            <div className="flex justify-end gap-2.5">
              {!submittingPlanId && (
                <button
                  type="button"
                  onClick={() => setConfirmTarget(null)}
                  className="btn-secondary-teal min-h-[42px] px-4 py-2 rounded-xl text-sm font-semibold cursor-pointer"
                >
                  {tr('বাতিল', 'Cancel')}
                </button>
              )}
              <button
                type="button"
                data-testid="confirm-plan-checkout-btn"
                disabled={Boolean(submittingPlanId)}
                onClick={() => void executePlanCheckout(confirmTarget.plan)}
                className="min-h-[42px] px-5 py-2 rounded-xl bg-[#0E6B5C] hover:bg-[#0B564A] dark:bg-[#2FBF9B] dark:hover:bg-[#4AD4B2] text-white dark:text-[#0B1F1C] text-sm font-bold inline-flex items-center justify-center gap-2 disabled:opacity-60 cursor-pointer"
              >
                {submittingPlanId ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : failedPlanId === confirmTarget.plan.id && bannerError ? (
                  <RefreshCw className="w-4 h-4" />
                ) : null}
                <span>
                  {submittingPlanId
                    ? tr('পেমেন্ট পেজ তৈরি হচ্ছে…', 'Creating payment page…')
                    : failedPlanId === confirmTarget.plan.id && bannerError
                      ? tr('আবার চেষ্টা করুন', 'Try Again')
                      : tr('PayVerify পেমেন্ট করুন', 'Pay with PayVerify')}
                </span>
              </button>
            </div>
          </div>
        )}
      </Modal>

      {/* Checkout Created Fallback Modal */}
      <Modal
        open={Boolean(checkoutModal)}
        title={tr('পেমেন্ট অর্ডার তৈরি হয়েছে', 'Payment Order Created')}
        onClose={() => setCheckoutModal(null)}
      >
        {checkoutModal && (
          <div className="space-y-4">
            <div className="rounded-xl bg-[#FAF6F0] dark:bg-[#0F2723] border border-[#E5DED3] dark:border-[#24544B] p-4 space-y-2 text-sm tabular-nums">
              <div className="flex justify-between">
                <span className="text-[#5C6B66] dark:text-[#9BB5AE]">
                  {tr('রেফারেন্স', 'Reference')}
                </span>
                <span className="font-mono font-bold text-[#1A2E2A] dark:text-[#F4F7F5]">
                  {checkoutModal.reference}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-[#5C6B66] dark:text-[#9BB5AE]">{tr('প্ল্যান', 'Plan')}</span>
                <span className="font-bold text-[#1A2E2A] dark:text-[#F4F7F5]" data-no-translate="true">
                  {checkoutModal.planName}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-[#5C6B66] dark:text-[#9BB5AE]">
                  {tr('SMS যোগ হবে', 'SMS Added')}
                </span>
                <span className="font-bold text-[#0E6B5C] dark:text-[#5EE6B4]">
                  +{formatNumber(checkoutModal.smsCount)} SMS
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-[#5C6B66] dark:text-[#9BB5AE]">
                  {tr('মোট মূল্য', 'Total Amount')}
                </span>
                <span className="font-bold text-[#1A2E2A] dark:text-[#F4F7F5]">
                  ৳{formatBdtAmount(checkoutModal.amountBdt)}
                </span>
              </div>
            </div>

            <div className="rounded-xl bg-[#EEF6F4] dark:bg-[#133830] border border-[#C6E0DA] dark:border-[#2A7861] p-4 flex items-start gap-2.5 text-sm text-[#1A2E2A] dark:text-[#D9ECE6]">
              <Info className="w-5 h-5 text-[#0E6B5C] dark:text-[#5EE6B4] shrink-0 mt-0.5" />
              <p className="leading-relaxed">
                {tr(
                  'পেমেন্ট যাচাই সম্পন্ন হলেই আপনার প্ল্যান ও SMS ব্যালেন্স স্বয়ংক্রিয়ভাবে আপডেট হবে।',
                  'Your plan and SMS balance will update automatically once payment verification completes.'
                )}
              </p>
            </div>

            <div className="flex flex-wrap justify-end gap-2.5">
              <button
                type="button"
                onClick={() => setCheckoutModal(null)}
                className="btn-secondary-teal min-h-[42px] px-4 py-2 rounded-xl text-sm font-semibold cursor-pointer"
              >
                {tr('বন্ধ করুন', 'Close')}
              </button>
              {checkoutModal.checkoutUrl && (
                <a
                  href={checkoutModal.checkoutUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="min-h-[42px] px-5 py-2 rounded-xl bg-[#0E6B5C] dark:bg-[#2FBF9B] text-white dark:text-[#0B1F1C] text-sm font-bold inline-flex items-center gap-2"
                >
                  {tr('পেমেন্ট পেজে যান', 'Go to Payment Page')}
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
