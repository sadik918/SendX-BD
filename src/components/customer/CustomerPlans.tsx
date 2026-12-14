import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Clock,
  ExternalLink,
  Info,
  Loader2,
  RefreshCw,
  Wallet,
  X,
} from 'lucide-react';
import {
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
import {
  calculateTopUpAmountBdt,
  formatBdtAmount,
  formatExpiryCountdown,
  getPurchaseStatusLabelBn,
  getPurchaseStatusLabelEn,
  isPurchaseExpired,
} from '../../utils/paymentClientUtils';
import { formatDateTime, formatNumber } from '../../utils/smsUtils';
import { Modal } from '../Modal';
import { useOffline } from '../OfflineContext';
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
}

type CheckoutRetryTarget =
  | { type: 'plan'; plan: PlanRecord }
  | { type: 'topup'; smsCount: number };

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
}: CustomerPlansProps) {
  const { isOnline, getBlockedMessage } = useOffline();
  const { language, tr } = usePreferences();
  const [submittingPlanId, setSubmittingPlanId] = useState<string | null>(null);
  const [topUpSmsInput, setTopUpSmsInput] = useState(String(paymentSettings.minTopUpSms));
  const [submittingTopUp, setSubmittingTopUp] = useState(false);

  const [checkoutModal, setCheckoutModal] = useState<CheckoutCreateResult | null>(null);
  const [bannerError, setBannerError] = useState<{
    message: string;
    retryTarget: CheckoutRetryTarget | null;
  } | null>(null);

  // Payment return status check
  const [returnStatus, setReturnStatus] = useState<PublicPurchaseStatus | null>(null);
  const [checkingReturn, setCheckingReturn] = useState(false);

  // Live 1s clock for active pending purchase expiry countdown
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    setTopUpSmsInput((prev) => {
      const n = Number(prev);
      if (!Number.isFinite(n) || n < paymentSettings.minTopUpSms) {
        return String(paymentSettings.minTopUpSms);
      }
      return prev;
    });
  }, [paymentSettings.minTopUpSms]);

  // Auto-dismiss error/warning banner after 6 seconds (also dismissible on tap)
  useEffect(() => {
    if (!bannerError) return;
    const timer = setTimeout(() => {
      setBannerError(null);
    }, 6000);
    return () => clearTimeout(timer);
  }, [bannerError]);

  const activePendingPurchases = useMemo(() => {
    return purchases.filter((p) => {
      if (p.status !== 'payment_pending') return false;
      const expMs =
        p.expiresAt && typeof p.expiresAt.toMillis === 'function' ? p.expiresAt.toMillis() : 0;
      if (expMs > 0 && isPurchaseExpired(expMs, nowMs)) return false;
      return true;
    });
  }, [purchases, nowMs]);

  useEffect(() => {
    if (activePendingPurchases.length === 0) return;
    const interval = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(interval);
  }, [activePendingPurchases.length]);

  const refreshReturnStatus = async (ref: string) => {
    setCheckingReturn(true);
    try {
      const status = await fetchPublicPurchaseStatus(ref);
      setReturnStatus(status);
    } catch {
      // Ignore transient lookup error
    } finally {
      setCheckingReturn(false);
    }
  };

  useEffect(() => {
    if (returnReference) {
      void refreshReturnStatus(returnReference);
    }
  }, [returnReference]);

  const parsedTopUpSms = Math.floor(Number(topUpSmsInput) || 0);
  const topUpAmountBdt = calculateTopUpAmountBdt(parsedTopUpSms, paymentSettings.topUpRateBdt);
  const topUpBelowMin = parsedTopUpSms < paymentSettings.minTopUpSms;

  const executePlanCheckout = useCallback(
    async (plan: PlanRecord) => {
      setBannerError(null);
      if (!isOnline) {
        setBannerError({
          message: getBlockedMessage(),
          retryTarget: { type: 'plan', plan },
        });
        return;
      }
      setSubmittingPlanId(plan.id);
      try {
        const res = await createCustomerCheckout({ type: 'plan', planId: plan.id });
        if (res.checkoutUrl) {
          setCheckoutModal(res);
          openCheckoutUrlCleanly(res.checkoutUrl);
        } else {
          setBannerError({
            message:
              res.warningBn ||
              tr(
                'অনলাইন পেমেন্ট লিংক তৈরি করা যায়নি। আপনার অর্ডার সংরক্ষিত আছে — অনুগ্রহ করে আবার চেষ্টা করুন।',
                'Could not create online payment link. Your order is saved — please try again.'
              ),
            retryTarget: { type: 'plan', plan },
          });
        }
      } catch (err) {
        setBannerError({
          message:
            err instanceof Error
              ? err.message
              : tr('পেমেন্ট অর্ডার তৈরি করা যায়নি।', 'Could not create payment order.'),
          retryTarget: { type: 'plan', plan },
        });
      } finally {
        setSubmittingPlanId(null);
      }
    },
    [isOnline, getBlockedMessage, tr]
  );

  const executeTopUpCheckout = useCallback(
    async (smsCount: number) => {
      setBannerError(null);
      if (!isOnline) {
        setBannerError({
          message: getBlockedMessage(),
          retryTarget: { type: 'topup', smsCount },
        });
        return;
      }
      if (smsCount < paymentSettings.minTopUpSms) {
        setBannerError({
          message: tr(
            `সর্বনিম্ন ${formatNumber(paymentSettings.minTopUpSms)} SMS টপ-আপ করতে হবে।`,
            `Minimum top-up is ${formatNumber(paymentSettings.minTopUpSms)} SMS.`
          ),
          retryTarget: null,
        });
        return;
      }
      setSubmittingTopUp(true);
      try {
        const res = await createCustomerCheckout({ type: 'topup', smsCount });
        if (res.checkoutUrl) {
          setCheckoutModal(res);
          openCheckoutUrlCleanly(res.checkoutUrl);
        } else {
          setBannerError({
            message:
              res.warningBn ||
              tr(
                'অনলাইন পেমেন্ট লিংক তৈরি করা যায়নি। আপনার অর্ডার সংরক্ষিত আছে — অনুগ্রহ করে আবার চেষ্টা করুন।',
                'Could not create online payment link. Your order is saved — please try again.'
              ),
            retryTarget: { type: 'topup', smsCount },
          });
        }
      } catch (err) {
        setBannerError({
          message:
            err instanceof Error
              ? err.message
              : tr('টপ-আপ অর্ডার তৈরি করা যায়নি।', 'Could not create top-up order.'),
          retryTarget: { type: 'topup', smsCount },
        });
      } finally {
        setSubmittingTopUp(false);
      }
    },
    [isOnline, getBlockedMessage, paymentSettings.minTopUpSms, tr]
  );

  const autoTriggeredPlanRef = useRef<string | null>(null);
  useEffect(() => {
    if (!preselectedPlanId || plansLoading) return;
    if (autoTriggeredPlanRef.current === preselectedPlanId) return;
    autoTriggeredPlanRef.current = preselectedPlanId;
    const matchedPlan = plans.find((p) => p.id === preselectedPlanId && p.isActive !== false);
    onClearPreselectedPlan?.();
    if (!matchedPlan) {
      setBannerError({
        message: tr(
          'নির্বাচিত প্ল্যানটি পাওয়া যায়নি বা বর্তমানে সক্রিয় নয়।',
          'The selected plan was not found or is currently inactive.'
        ),
        retryTarget: null,
      });
      return;
    }
    if (!user.isActive) {
      setBannerError({
        message: tr(
          'আপনার অ্যাকাউন্টটি নিষ্ক্রিয় অবস্থায় আছে। পেমেন্টের জন্য সাপোর্টে যোগাযোগ করুন।',
          'Your account is currently inactive. Please contact support before purchasing.'
        ),
        retryTarget: null,
      });
      return;
    }
    void executePlanCheckout(matchedPlan);
  }, [
    preselectedPlanId,
    plans,
    plansLoading,
    user.isActive,
    onClearPreselectedPlan,
    executePlanCheckout,
    tr,
  ]);

  const handleBuyTopUp = async (e: React.FormEvent) => {
    e.preventDefault();
    await executeTopUpCheckout(parsedTopUpSms);
  };

  const handleRetryLast = (e: React.MouseEvent) => {
    e.stopPropagation();
    const target = bannerError?.retryTarget;
    if (!target) return;
    if (target.type === 'plan') {
      void executePlanCheckout(target.plan);
    } else {
      void executeTopUpCheckout(target.smsCount);
    }
  };

  const statusLabel = (
    st: 'payment_pending' | 'paid' | 'paid_unclaimed' | 'expired' | 'amount_mismatch' | 'refunded'
  ) => (language === 'en' ? getPurchaseStatusLabelEn(st) : getPurchaseStatusLabelBn(st));

  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="space-y-1.5">
          <h1 className="text-2xl sm:text-3xl font-bold text-[#122622]">
            {tr('প্ল্যান ও রিচার্জ', 'Plans & Recharge')}
          </h1>
          <PaymentMethodBadges methods={paymentSettings.paymentMethods} compact />
        </div>
        <div className="text-sm text-[#4E5E59] tabular-nums">
          {tr('বর্তমান প্ল্যান:', 'Current plan:')}{' '}
          <strong className="text-[#122622]" data-no-translate={user.planName ? 'true' : undefined}>
            {user.planName ?? tr('কোনো প্ল্যান নেই', 'No active plan')}
          </strong>
        </div>
      </div>

      {/* Payment Return Status Banner */}
      {returnReference && (
        <div
          role="status"
          data-testid="payment-return-banner"
          className={`card-surface p-5 border-2 space-y-3 ${
            returnStatus?.status === 'paid'
              ? 'border-[#0E6B5C] bg-[#EEF6F4]/60'
              : returnStatus?.status === 'amount_mismatch'
                ? 'border-[#D9534F] bg-[#FDF2F2]'
                : 'border-[#E9A426] bg-[#FFFDF8]'
          }`}
        >
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="space-y-1">
              <div className="text-sm font-bold text-[#122622]">
                {tr('পেমেন্ট অবস্থা', 'Payment Status')} —{' '}
                <span className="font-mono">{returnReference}</span>
              </div>
              {returnStatus ? (
                <p className="text-sm text-[#3B4B46] leading-relaxed tabular-nums">
                  {tr('অবস্থা:', 'Status:')}{' '}
                  <strong>{statusLabel(returnStatus.status)}</strong> ·{' '}
                  {formatNumber(returnStatus.smsCount)} SMS · ৳
                  {formatBdtAmount(returnStatus.amountBdt)}
                  {returnStatus.status === 'payment_pending'
                    ? tr(
                        ' — পেমেন্ট যাচাই নিশ্চিত হলেই আপনার ওয়ালেটে SMS যোগ হবে।',
                        ' — SMS credits will be added as soon as payment is verified.'
                      )
                    : returnStatus.status === 'paid'
                      ? tr(
                          ' — আপনার ওয়ালেটে SMS সফলভাবে যোগ হয়েছে।',
                          ' — SMS credits have been added to your wallet.'
                        )
                      : ''}
                </p>
              ) : (
                <p className="text-sm text-[#5A6A65]">
                  {tr('অর্ডারের অবস্থা যাচাই করা হচ্ছে...', 'Checking order status...')}
                </p>
              )}
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={checkingReturn}
                onClick={() => void refreshReturnStatus(returnReference)}
                className="min-h-[38px] px-3 py-1.5 rounded-lg border border-[#D8D1C5] bg-white text-xs font-semibold text-[#122622] inline-flex items-center gap-1.5 cursor-pointer"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${checkingReturn ? 'animate-spin' : ''}`} />
                {tr('রিফ্রেশ', 'Refresh')}
              </button>
              {onClearReturnRef && (
                <button
                  type="button"
                  onClick={onClearReturnRef}
                  className="min-h-[38px] px-3 py-1.5 rounded-lg text-xs font-semibold text-[#5A6A65] hover:text-[#122622] cursor-pointer"
                >
                  {tr('বন্ধ করুন', 'Dismiss')}
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Auto-dismiss (6s) + Tap-to-dismiss Payment Error/Warning Banner with Retry */}
      {bannerError && (
        <div
          role="alert"
          data-testid="payment-error-banner"
          onClick={() => setBannerError(null)}
          className="rounded-[16px] bg-[#FDF2F2] border border-[#F5C6C6] p-4 text-sm text-[#9B1C1C] flex flex-wrap items-center justify-between gap-3 cursor-pointer"
          title={tr('বন্ধ করতে ট্যাপ করুন', 'Tap to dismiss')}
        >
          <div className="flex items-start gap-2.5 min-w-0 flex-1">
            <AlertTriangle className="w-5 h-5 shrink-0 mt-0.5 text-[#B42318]" />
            <p className="leading-relaxed font-medium">{bannerError.message}</p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {bannerError.retryTarget && (
              <button
                type="button"
                data-testid="payment-retry-btn"
                disabled={Boolean(submittingPlanId) || submittingTopUp}
                onClick={handleRetryLast}
                className="min-h-[38px] px-3.5 py-1.5 rounded-xl bg-[#9B1C1C] text-white text-xs font-semibold hover:bg-[#7F1D1D] disabled:opacity-60 inline-flex items-center gap-1.5 cursor-pointer"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                {tr('আবার চেষ্টা করুন', 'Try Again')}
              </button>
            )}
            <button
              type="button"
              aria-label={tr('বন্ধ করুন', 'Dismiss')}
              onClick={(e) => {
                e.stopPropagation();
                setBannerError(null);
              }}
              className="min-h-[36px] min-w-[36px] rounded-lg hover:bg-[#F9DADA] flex items-center justify-center text-[#9B1C1C] cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>
      )}

      {/* Active Pending Purchases Card(s) with Live Expiry Countdown */}
      {activePendingPurchases.length > 0 && (
        <section
          data-testid="pending-purchases-section"
          className="space-y-3"
          aria-label={tr('অপেক্ষমাণ পেমেন্ট', 'Pending Payments')}
        >
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-base sm:text-lg font-bold text-[#122622] flex items-center gap-2">
              <Clock className="w-4 h-4 text-[#E9A426]" />
              {tr('অপেক্ষমাণ পেমেন্ট', 'Pending Payments')}
            </h2>
            <span className="text-xs font-semibold text-[#8A5A00] tabular-nums">
              {formatNumber(activePendingPurchases.length)} {tr('টি অর্ডার', 'pending')}
            </span>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {activePendingPurchases.map((p) => {
              const expMs =
                p.expiresAt && typeof p.expiresAt.toMillis === 'function'
                  ? p.expiresAt.toMillis()
                  : 0;
              const countdown = expMs > 0 ? formatExpiryCountdown(expMs, nowMs) : null;
              return (
                <div
                  key={p.id}
                  data-testid="pending-purchase-card"
                  className="card-surface p-4 sm:p-5 border-2 border-[#E9A426]/60 bg-[#FFFDF8] flex flex-col justify-between gap-3"
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="space-y-1 min-w-0">
                      <div
                        className="text-sm font-bold text-[#122622] truncate"
                        data-no-translate={p.type === 'plan' && p.planName ? 'true' : undefined}
                      >
                        {p.type === 'plan'
                          ? p.planName || tr('প্ল্যান', 'Plan')
                          : tr('কাস্টম SMS টপ-আপ', 'Custom SMS Top-Up')}
                      </div>
                      <div className="text-xs font-mono text-[#5A6A65] break-all">
                        {tr('রেফারেন্স:', 'Ref:')} <strong className="text-[#122622]">{p.reference}</strong>
                      </div>
                    </div>
                    {countdown && !countdown.expired && (
                      <div
                        data-testid="pending-expiry-countdown"
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[#FFF3D6] border border-[#E9A426]/50 text-xs font-bold text-[#7A4F00] tabular-nums shrink-0"
                      >
                        <Clock className="w-3.5 h-3.5" />
                        <span>
                          {tr('বাকি:', 'Expires:')} {countdown.label}
                        </span>
                      </div>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-[#F3E6CC]">
                    <div className="text-sm font-bold text-[#0E6B5C] tabular-nums">
                      ৳{formatBdtAmount(p.amountBdt)}{' '}
                      <span className="text-xs font-semibold text-[#5A6A65]">
                        · {formatNumber(p.smsCount)} SMS
                      </span>
                    </div>

                    {p.checkoutUrl ? (
                      <a
                        href={p.checkoutUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        data-testid="pending-go-to-payment-link"
                        className="min-h-[40px] px-4 py-2 rounded-xl bg-[#0E6B5C] text-white text-xs sm:text-sm font-semibold inline-flex items-center gap-1.5 hover:bg-[#0B564A]"
                      >
                        {tr('পেমেন্ট পেজে যান', 'Go to Payment Page')}
                        <ExternalLink className="w-3.5 h-3.5" />
                      </a>
                    ) : (
                      <span className="text-xs font-semibold text-[#8A5A00]">
                        {tr('পেমেন্ট লিংক অপেক্ষমাণ', 'Payment link pending')}
                      </span>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      )}

      {/* 3 Paid Plans */}
      {plansLoading ? (
        <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
          {[1, 2, 3].map((n) => (
            <div key={n} className="card-surface p-6 h-60 animate-pulse space-y-4">
              <div className="h-5 w-24 bg-[#ECE5DA] rounded" />
              <div className="h-10 w-32 bg-[#ECE5DA] rounded" />
              <div className="h-11 w-full bg-[#ECE5DA] rounded-xl mt-6" />
            </div>
          ))}
        </div>
      ) : plans.filter((p) => p.isActive !== false).length === 0 ? (
        <div className="card-surface p-8 text-center text-sm text-[#5A6A65]">
          {tr('এখনও কোনো প্ল্যান যুক্ত করা হয়নি।', 'No plans have been added yet.')}
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-3 gap-5 items-stretch">
          {plans.filter((p) => p.isActive !== false).map((plan) => {
            const perSms = (plan.priceBdt / Math.max(1, plan.smsCount)).toFixed(2);
            const busy = submittingPlanId === plan.id;
            return (
              <div
                key={plan.id}
                className={`card-surface overflow-hidden flex flex-col justify-between ${
                  plan.isPopular ? 'ring-2 ring-[#E9A426]' : ''
                }`}
              >
                <div className="flex-1 flex flex-col">
                  <div
                    className={`px-6 py-4 flex items-center justify-between gap-2 ${
                      plan.isPopular ? 'card-header-marigold' : 'card-header-ivory'
                    }`}
                  >
                    <h2 className="text-xl font-bold text-[#1A2E2A]" data-no-translate="true">
                      {plan.name}
                    </h2>
                    {plan.isPopular && (
                      <span className="marigold-badge px-2.5 py-0.5 rounded-lg text-xs font-bold">
                        {tr('জনপ্রিয়', 'Popular')}
                      </span>
                    )}
                  </div>

                  <div className="p-6 space-y-4 flex-1">
                    <div className="space-y-1">
                      <div className="text-3xl font-bold text-[#0E6B5C] tabular-nums">
                        ৳{formatNumber(plan.priceBdt)}
                      </div>
                      <div className="text-sm text-[#5C6B66] tabular-nums">
                        {formatNumber(plan.smsCount)} SMS · {tr('প্রতি SMS', 'Per SMS')} ৳{perSms}
                      </div>
                    </div>

                    <ul className="space-y-2.5 pt-3 border-t border-[#EFE7DB] text-sm text-[#2A3F3A]">
                      <li className="flex items-center gap-2.5">
                        <span className="w-5 h-5 rounded-md icon-tile-teal flex items-center justify-center shrink-0">
                          <Check className="w-3.5 h-3.5" />
                        </span>
                        <span className="tabular-nums">
                          {formatNumber(plan.smsCount)} {tr('SMS ব্যালেন্স', 'SMS credits')}
                        </span>
                      </li>
                      <li className="flex items-center gap-2.5">
                        <span className="w-5 h-5 rounded-md icon-tile-teal flex items-center justify-center shrink-0">
                          <Check className="w-3.5 h-3.5" />
                        </span>
                        <span>{tr('বাংলা ও ইংরেজি SMS', 'Bangla & English SMS')}</span>
                      </li>
                      <li className="flex items-center gap-2.5">
                        <span className="w-5 h-5 rounded-md icon-tile-teal flex items-center justify-center shrink-0">
                          <Check className="w-3.5 h-3.5" />
                        </span>
                        <span>
                          {tr(
                            'অনলাইন পেমেন্ট যাচাইয়ের পর সাথে সাথে ক্রেডিট',
                            'Instant wallet credit after payment verification'
                          )}
                        </span>
                      </li>
                    </ul>
                  </div>
                </div>

                <div className="px-6 pb-6 space-y-2.5">
                  <button
                    type="button"
                    data-testid={`plan-pay-btn-${plan.id}`}
                    disabled={busy || !user.isActive || !isOnline}
                    onClick={() => void executePlanCheckout(plan)}
                    className={`w-full min-h-[46px] px-4 py-2.5 rounded-xl font-semibold text-sm transition-colors disabled:opacity-60 inline-flex items-center justify-center gap-2 cursor-pointer ${
                      plan.isPopular
                        ? 'bg-[#0E6B5C] text-white hover:bg-[#0B564A]'
                        : 'btn-secondary-teal'
                    }`}
                  >
                    {busy && <Loader2 className="w-4 h-4 animate-spin" />}
                    <span>
                      {busy
                        ? tr('পেমেন্ট তৈরি হচ্ছে...', 'Creating payment...')
                        : tr('পেমেন্ট করুন', 'Pay Now')}
                    </span>
                  </button>
                  <div className="flex justify-center">
                    <PaymentMethodBadges methods={paymentSettings.paymentMethods} compact />
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Custom SMS Top-Up Card */}
      <div className="card-surface overflow-hidden">
        <div className="card-header-teal px-5 sm:px-6 py-4 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <span className="w-8 h-8 rounded-lg icon-tile-teal flex items-center justify-center shrink-0">
              <Wallet className="w-4 h-4" />
            </span>
            <h2 className="text-xl font-bold text-[#1A2E2A]">
              {tr('কাস্টম SMS টপ-আপ', 'Custom SMS Top-Up')}
            </h2>
          </div>
          <span className="text-xs font-semibold text-[#5C6B66] tabular-nums">
            {tr('প্রতি SMS', 'Per SMS')} ৳{formatBdtAmount(paymentSettings.topUpRateBdt)} ·{' '}
            {tr('সর্বনিম্ন', 'Min')} {formatNumber(paymentSettings.minTopUpSms)} SMS
          </span>
        </div>

        <div className="p-5 sm:p-6 space-y-5">
        <form onSubmit={handleBuyTopUp} className="grid grid-cols-1 sm:grid-cols-3 gap-4 items-end">
          <div className="space-y-1.5">
            <label htmlFor="custom-topup-sms" className="block text-sm font-medium text-[#2A3A35]">
              {tr('SMS সংখ্যা লিখুন', 'Enter SMS quantity')}
            </label>
            <input
              id="custom-topup-sms"
              type="number"
              min={paymentSettings.minTopUpSms}
              max={1000000}
              step={1}
              required
              value={topUpSmsInput}
              onChange={(e) => setTopUpSmsInput(e.target.value)}
              className="w-full min-h-[46px] px-3.5 py-2.5 rounded-xl bg-[#FAF6F0]/60 border border-[#D8D1C5] text-[15px] font-semibold tabular-nums focus:outline-none focus:bg-white focus:border-[#0E6B5C]"
            />
          </div>

          <div className="rounded-xl bg-[#FAF6F0] border border-[#ECE5DA] px-4 py-2.5 min-h-[46px] flex flex-col justify-center">
            <div className="text-[11px] text-[#5A6A65]">{tr('মোট মূল্য', 'Total Price')}</div>
            <div
              data-testid="custom-topup-total"
              className="text-xl font-bold text-[#0E6B5C] tabular-nums"
            >
              ৳{formatBdtAmount(topUpAmountBdt)}
            </div>
          </div>

          <button
            type="submit"
            data-testid="custom-topup-pay-btn"
            disabled={submittingTopUp || !user.isActive || topUpBelowMin || !isOnline}
            className="min-h-[46px] px-5 py-2.5 rounded-xl bg-[#0E6B5C] text-white font-semibold text-sm hover:bg-[#0B564A] disabled:opacity-60 transition-colors inline-flex items-center justify-center gap-2 cursor-pointer"
          >
            {submittingTopUp && <Loader2 className="w-4 h-4 animate-spin" />}
            <span>
              {submittingTopUp
                ? tr('পেমেন্ট তৈরি হচ্ছে...', 'Creating payment...')
                : tr('পেমেন্ট করুন', 'Pay Now')}
            </span>
          </button>
        </form>

        <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[#F0EAE1]">
          <span className="text-xs text-[#5C6B66]">
            {tr('সমর্থিত পেমেন্ট মাধ্যম:', 'Supported payment methods:')}
          </span>
          <PaymentMethodBadges methods={paymentSettings.paymentMethods} compact />
        </div>
        </div>
      </div>

      {/* Unified Purchases History */}
      <div className="space-y-4">
        <h2 className="text-xl font-bold text-[#1A2E2A]">
          {tr('পেমেন্ট ইতিহাস', 'Payment History')}
        </h2>

        {purchases.length === 0 ? (
          <div className="card-surface p-6 text-center text-sm text-[#5C6B66]">
            {tr('এখনও কোনো পেমেন্ট অর্ডার তৈরি হয়নি।', 'No payment orders created yet.')}
          </div>
        ) : (
          <div className="card-surface overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead>
                  <tr>
                    <th className="px-4 py-3 font-semibold">{tr('রেফারেন্স', 'Reference')}</th>
                    <th className="px-4 py-3 font-semibold">{tr('বিবরণ', 'Description')}</th>
                    <th className="px-4 py-3 font-semibold text-right">SMS</th>
                    <th className="px-4 py-3 font-semibold text-right">{tr('মূল্য', 'Amount')}</th>
                    <th className="px-4 py-3 font-semibold">{tr('অবস্থা', 'Status')}</th>
                    <th className="px-4 py-3 font-semibold">{tr('তারিখ', 'Date')}</th>
                  </tr>
                </thead>
                <tbody>
                  {purchases.map((p) => {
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
                        : effectiveStatus === 'amount_mismatch'
                          ? 'status-pill-danger'
                          : effectiveStatus === 'expired'
                            ? 'status-pill-neutral'
                            : 'status-pill-warning';

                    return (
                      <tr key={p.id}>
                        <td className="px-4 py-3.5 font-mono text-xs font-bold text-[#1A2E2A] whitespace-nowrap">
                          {p.reference}
                        </td>
                        <td className="px-4 py-3.5">
                          <div
                            className="font-semibold text-[#1A2E2A]"
                            data-no-translate={p.type === 'plan' && p.planName ? 'true' : undefined}
                          >
                            {p.type === 'plan'
                              ? p.planName || tr('প্ল্যান', 'Plan')
                              : tr('কাস্টম টপ-আপ', 'Custom Top-Up')}
                          </div>
                          {p.websiteName && (
                            <div className="text-xs text-[#5C6B66]" data-no-translate="true">
                              {p.websiteName}
                            </div>
                          )}
                        </td>
                        <td className="px-4 py-3.5 text-right tabular-nums">
                          {formatNumber(p.smsCount)}
                        </td>
                        <td className="px-4 py-3.5 text-right tabular-nums font-semibold">
                          ৳{formatBdtAmount(p.amountBdt)}
                        </td>
                        <td className="px-4 py-3.5 whitespace-nowrap">
                          <div className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-bold ${statusPillClass}`}>
                            {effectiveStatus === 'payment_pending' && <Clock className="w-3.5 h-3.5" />}
                            {effectiveStatus === 'paid' && <CheckCircle2 className="w-3.5 h-3.5" />}
                            {effectiveStatus === 'amount_mismatch' && (
                              <AlertTriangle className="w-3.5 h-3.5" />
                            )}
                            {statusLabel(effectiveStatus)}
                          </div>
                          {effectiveStatus === 'payment_pending' && p.checkoutUrl && (
                            <div className="mt-1">
                              <a
                                href={p.checkoutUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center gap-1 text-xs font-semibold text-[#0E6B5C] underline underline-offset-2"
                              >
                                {tr('পেমেন্ট পেজে যান', 'Go to Payment Page')}
                                <ExternalLink className="w-3 h-3" />
                              </a>
                            </div>
                          )}
                        </td>
                        <td className="px-4 py-3.5 text-xs text-[#5C6B66] tabular-nums whitespace-nowrap">
                          {formatDateTime(p.createdAt)}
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

      {/* Legacy Prompt 01 Requests (shown only if customer already has historical records) */}
      {legacyRequests.length > 0 && (
        <div className="space-y-3">
          <h2 className="text-base font-bold text-[#4E5E59]">
            {tr('পূর্ববর্তী ক্রয়ের অনুরোধ', 'Previous Purchase Requests')}
          </h2>
          <div className="card-surface border border-[#ECE5DA] overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead>
                  <tr>
                    <th className="px-4 py-3 font-semibold">{tr('প্ল্যান', 'Plan')}</th>
                    <th className="px-4 py-3 font-semibold text-right">SMS</th>
                    <th className="px-4 py-3 font-semibold text-right">{tr('মূল্য', 'Amount')}</th>
                    <th className="px-4 py-3 font-semibold">{tr('অবস্থা', 'Status')}</th>
                    <th className="px-4 py-3 font-semibold">{tr('তারিখ', 'Date')}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#F0EAE1]">
                  {legacyRequests.map((req) => (
                    <tr key={req.id}>
                      <td className="px-4 py-3 font-semibold text-[#122622]" data-no-translate="true">
                        {req.planName}
                      </td>
                      <td className="px-4 py-3 text-right tabular-nums">{formatNumber(req.smsCount)}</td>
                      <td className="px-4 py-3 text-right tabular-nums">৳{formatNumber(req.priceBdt)}</td>
                      <td className="px-4 py-3 text-xs font-semibold text-[#A66E0A]">
                        {req.status === 'payment_pending'
                          ? tr('পেমেন্ট বাকি', 'Payment Pending')
                          : req.status === 'approved'
                            ? tr('অনুমোদিত', 'Approved')
                            : tr('বাতিল', 'Cancelled')}
                      </td>
                      <td className="px-4 py-3 text-xs text-[#5A6A65] tabular-nums">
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

      {/* Checkout Created Modal */}
      <Modal
        open={Boolean(checkoutModal)}
        title={tr('পেমেন্ট অর্ডার তৈরি হয়েছে', 'Payment Order Created')}
        onClose={() => setCheckoutModal(null)}
      >
        {checkoutModal && (
          <div className="space-y-4">
            <div className="rounded-xl bg-[#FAF6F0] border border-[#E5DED3] p-4 space-y-1.5 text-sm tabular-nums">
              <div className="flex justify-between">
                <span className="text-[#5A6A65]">{tr('রেফারেন্স', 'Reference')}</span>
                <span className="font-mono font-bold text-[#122622]">{checkoutModal.reference}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-[#5A6A65]">{tr('প্যাকেজ', 'Package')}</span>
                <span
                  className="font-semibold text-[#122622]"
                  data-no-translate={checkoutModal.type === 'plan' ? 'true' : undefined}
                >
                  {checkoutModal.type === 'plan'
                    ? checkoutModal.planName
                    : tr('কাস্টম SMS টপ-আপ', 'Custom SMS Top-Up')}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-[#5A6A65]">{tr('SMS পরিমাণ', 'SMS Quantity')}</span>
                <span className="font-bold text-[#0E6B5C]">
                  {formatNumber(checkoutModal.smsCount)} SMS
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-[#5A6A65]">{tr('মোট মূল্য', 'Total Amount')}</span>
                <span className="font-bold text-[#122622]">
                  ৳{formatBdtAmount(checkoutModal.amountBdt)}
                </span>
              </div>
            </div>

            <div className="flex justify-center">
              <PaymentMethodBadges methods={paymentSettings.paymentMethods} />
            </div>

            <div className="rounded-xl bg-[#EEF6F4] border border-[#C6E0DA] p-4 flex items-start gap-2.5 text-sm text-[#122622]">
              <Info className="w-5 h-5 text-[#0E6B5C] shrink-0 mt-0.5" />
              <p className="leading-relaxed">
                {tr(
                  'নিচের বাটনে ক্লিক করে ৩০ মিনিটের মধ্যে অনলাইন পেমেন্ট সম্পন্ন করুন। পেমেন্ট যাচাই হলেই আপনার ওয়ালেটে SMS যোগ হয়ে যাবে।',
                  'Click below to complete online payment within 30 minutes. SMS credits will be added immediately after verification.'
                )}
              </p>
            </div>

            <div className="flex flex-wrap justify-end gap-2.5 pt-1">
              <button
                type="button"
                onClick={() => setCheckoutModal(null)}
                className="btn-secondary-teal min-h-[44px] px-4 py-2 rounded-xl text-sm font-semibold cursor-pointer"
              >
                {tr('বন্ধ করুন', 'Close')}
              </button>
              {checkoutModal.checkoutUrl && (
                <a
                  href={checkoutModal.checkoutUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="min-h-[44px] px-5 py-2 rounded-xl bg-[#0E6B5C] text-white text-sm font-semibold inline-flex items-center gap-2 hover:bg-[#0B564A]"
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
