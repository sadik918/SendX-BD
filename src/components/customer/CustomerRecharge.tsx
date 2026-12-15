import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  ExternalLink,
  Info,
  Loader2,
  Package,
  RefreshCw,
  ShoppingBag,
  Wallet,
  X,
  XCircle,
  Zap,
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
  PurchaseRecord,
  RechargePackageRecord,
  UserProfile,
} from '../../types/models';
import { hasRealPendingCheckoutSession } from '../../utils/checkoutSessionRules';
import {
  calculateTopUpAmountBdt,
  formatBdtAmount,
  formatExpiryCountdown,
  getPurchaseStatusLabelBn,
  getPurchaseStatusLabelEn,
  isPurchaseExpired,
  type PurchaseStatusV3,
} from '../../utils/paymentClientUtils';
import {
  filterRechargePurchases,
  getRechargeKindLabelBn,
  resolvePaymentReturnBannerState,
} from '../../utils/planRechargeRules';
import { formatDateTime, formatNumber } from '../../utils/smsUtils';
import { Modal } from '../Modal';
import { useOffline } from '../OfflineContext';
import { PaymentLoadingCard } from '../PaymentLoadingCard';
import { PaymentMethodBadges } from '../PaymentMethodBadges';
import { usePreferences } from '../PreferencesContext';

interface CustomerRechargeProps {
  user: UserProfile;
  paymentSettings: PaymentPublicSettings;
  packages: RechargePackageRecord[];
  purchases: PurchaseRecord[];
  returnReference?: string | null;
  onClearReturnRef?: () => void;
  onNotifyToast?: (kind: 'success' | 'error', message: string) => void;
}

type RechargeRetryTarget =
  | { type: 'topup'; smsCount: number }
  | { type: 'package'; pkg: RechargePackageRecord };

function openCheckoutUrlCleanly(url: string): void {
  if (!/^https?:\/\//i.test(url.trim())) return;
  try {
    window.location.assign(url);
  } catch {
    // Modal & Pending Purchase Card retain direct clickable link
  }
}

export function CustomerRecharge({
  user,
  paymentSettings,
  packages,
  purchases,
  returnReference,
  onClearReturnRef,
  onNotifyToast,
}: CustomerRechargeProps) {
  const { isOnline, getBlockedMessage } = useOffline();
  const { language, tr } = usePreferences();

  const [topUpSmsInput, setTopUpSmsInput] = useState(String(paymentSettings.minTopUpSms));
  const [submittingTopUp, setSubmittingTopUp] = useState(false);
  const [submittingPackageId, setSubmittingPackageId] = useState<string | null>(null);
  const [checkoutModal, setCheckoutModal] = useState<CheckoutCreateResult | null>(null);
  const [bannerError, setBannerError] = useState<{
    message: string;
    retryTarget: RechargeRetryTarget | null;
  } | null>(null);

  const [returnStatus, setReturnStatus] = useState<PublicPurchaseStatus | null>(null);
  const [checkingReturn, setCheckingReturn] = useState(false);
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

  const rechargeHistory = useMemo(
    () => filterRechargePurchases(purchases),
    [purchases]
  );

  const activePendingRechargePurchases = useMemo(() => {
    return rechargeHistory.filter((p) => {
      const expMs =
        p.expiresAt && typeof p.expiresAt.toMillis === 'function' ? p.expiresAt.toMillis() : 0;
      return hasRealPendingCheckoutSession(
        { status: p.status, checkoutUrl: p.checkoutUrl, expiresAtMs: expMs },
        nowMs
      );
    });
  }, [rechargeHistory, nowMs]);

  useEffect(() => {
    if (activePendingRechargePurchases.length === 0) return;
    const interval = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(interval);
  }, [activePendingRechargePurchases.length]);

  const matchedReturnPurchase = useMemo(
    () => (returnReference ? rechargeHistory.find((p) => p.reference === returnReference) ?? null : null),
    [rechargeHistory, returnReference]
  );

  const refreshReturnStatus = useCallback(async (ref: string) => {
    setCheckingReturn(true);
    try {
      const status = await fetchPublicPurchaseStatus(ref);
      setReturnStatus(status);
    } catch {
      // Keep polling/snapshot state intact on transient error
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
      meta: resolvePaymentReturnBannerState(rawStatus, language),
    };
  }, [matchedReturnPurchase, returnStatus, language]);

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

  const parsedTopUpSms = Math.floor(Number(topUpSmsInput) || 0);
  const topUpAmountBdt = calculateTopUpAmountBdt(parsedTopUpSms, paymentSettings.topUpRateBdt);
  const topUpBelowMin = parsedTopUpSms < paymentSettings.minTopUpSms;

  const quickPresets = useMemo(() => {
    const base = [paymentSettings.minTopUpSms, 500, 1000, 2500, 5000].filter(
      (n) => n >= paymentSettings.minTopUpSms
    );
    return Array.from(new Set(base)).slice(0, 5);
  }, [paymentSettings.minTopUpSms]);

  const inFlightRef = useRef(false);
  const retrySessionRef = useRef<{
    intentKey: string;
    idempotencyKey: string;
    retryReference?: string;
  } | null>(null);

  const executeTopUpCheckout = useCallback(
    async (smsCount: number) => {
      if (inFlightRef.current) return;
      setBannerError(null);
      if (!isOnline) {
        const msg = getBlockedMessage();
        setBannerError({
          message: msg,
          retryTarget: { type: 'topup', smsCount },
        });
        onNotifyToast?.('error', msg);
        return;
      }
      if (smsCount < paymentSettings.minTopUpSms) {
        const msg = tr(
          `সর্বনিম্ন ${formatNumber(paymentSettings.minTopUpSms)} SMS রিচার্জ করতে হবে।`,
          `Minimum recharge is ${formatNumber(paymentSettings.minTopUpSms)} SMS.`
        );
        setBannerError({
          message: msg,
          retryTarget: null,
        });
        onNotifyToast?.('error', msg);
        return;
      }

      const intentKey = `topup:${smsCount}`;
      if (!retrySessionRef.current || retrySessionRef.current.intentKey !== intentKey) {
        retrySessionRef.current = {
          intentKey,
          idempotencyKey: `topup_${smsCount}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
        };
      }
      const attemptSession = retrySessionRef.current;

      inFlightRef.current = true;
      setSubmittingTopUp(true);
      try {
        const res = await createCustomerCheckout({
          type: 'topup',
          smsCount,
          idempotencyKey: attemptSession.idempotencyKey,
          retryReference: attemptSession.retryReference,
        });
        retrySessionRef.current = null;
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
          setBannerError({
            message: msg,
            retryTarget: { type: 'topup', smsCount },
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
            : tr('রিচার্জ সেশন তৈরি করা যায়নি।', 'Could not create recharge session.');
        setBannerError({
          message: msg,
          retryTarget: { type: 'topup', smsCount },
        });
        onNotifyToast?.('error', msg);
      } finally {
        inFlightRef.current = false;
        setSubmittingTopUp(false);
      }
    },
    [isOnline, getBlockedMessage, onNotifyToast, paymentSettings.minTopUpSms, tr]
  );

  const executePackageCheckout = useCallback(
    async (pkg: RechargePackageRecord) => {
      if (inFlightRef.current) return;
      setBannerError(null);
      if (!isOnline) {
        const msg = getBlockedMessage();
        setBannerError({
          message: msg,
          retryTarget: { type: 'package', pkg },
        });
        onNotifyToast?.('error', msg);
        return;
      }

      const intentKey = `package:${pkg.id}`;
      if (!retrySessionRef.current || retrySessionRef.current.intentKey !== intentKey) {
        retrySessionRef.current = {
          intentKey,
          idempotencyKey: `pkg_${pkg.id}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
        };
      }
      const attemptSession = retrySessionRef.current;

      inFlightRef.current = true;
      setSubmittingPackageId(pkg.id);
      try {
        const res = await createCustomerCheckout({
          type: 'package',
          packageId: pkg.id,
          idempotencyKey: attemptSession.idempotencyKey,
          retryReference: attemptSession.retryReference,
        });
        retrySessionRef.current = null;
        if (res.checkoutUrl) {
          setCheckoutModal(res);
          openCheckoutUrlCleanly(res.checkoutUrl);
        } else {
          const msg =
            res.warningBn ||
            tr(
              'PayVerify পেমেন্ট লিংক তৈরি হয়নি। অনুগ্রহ করে আবার চেষ্টা করুন।',
              'Could not create PayVerify payment link. Please try again.'
            );
          setBannerError({
            message: msg,
            retryTarget: { type: 'package', pkg },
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
            : tr('প্যাকেজ পেমেন্ট সেশন তৈরি করা যায়নি।', 'Could not create package payment session.');
        setBannerError({
          message: msg,
          retryTarget: { type: 'package', pkg },
        });
        onNotifyToast?.('error', msg);
      } finally {
        inFlightRef.current = false;
        setSubmittingPackageId(null);
      }
    },
    [isOnline, getBlockedMessage, onNotifyToast, tr]
  );

  const handleBuyTopUp = async (e: React.FormEvent) => {
    e.preventDefault();
    await executeTopUpCheckout(parsedTopUpSms);
  };

  const statusLabel = (st: PurchaseStatusV3) =>
    language === 'en' ? getPurchaseStatusLabelEn(st) : getPurchaseStatusLabelBn(st);

  return (
    <div className="space-y-7" data-testid="merchant-recharge-tab">
      {/* Top Rate & Balance Strip (Distinct Light/Dark Surface, Label + Value Only) */}
      <div className="card-surface p-5 grid grid-cols-1 sm:grid-cols-3 gap-4 sm:gap-6">
        <div className="space-y-1">
          <div className="text-xs font-semibold text-[#5C6B66] dark:text-[#9BB5AE]">
            {tr('বর্তমান SMS ব্যালেন্স', 'Current SMS Balance')}
          </div>
          <div
            className="text-2xl font-bold text-[#0E6B5C] dark:text-[#2FBF9B] tabular-nums"
            data-testid="recharge-sms-balance"
          >
            {formatNumber(user.smsBalance)} SMS
          </div>
        </div>

        <div className="space-y-1 sm:border-l sm:border-[#EDE5D8] dark:sm:border-[#24544B] sm:pl-6">
          <div className="text-xs font-semibold text-[#5C6B66] dark:text-[#9BB5AE]">
            {tr('টপ-আপ রেট', 'Top-Up Rate')}
          </div>
          <div className="text-2xl font-bold text-[#1A2E2A] dark:text-[#F4F7F5] tabular-nums">
            ৳{formatBdtAmount(paymentSettings.topUpRateBdt)} / SMS
          </div>
        </div>

        <div className="space-y-1 sm:border-l sm:border-[#EDE5D8] dark:sm:border-[#24544B] sm:pl-6">
          <div className="text-xs font-semibold text-[#5C6B66] dark:text-[#9BB5AE]">
            {tr('সর্বনিম্ন টপ-আপ', 'Minimum Top-Up')}
          </div>
          <div className="text-2xl font-bold text-[#1A2E2A] dark:text-[#F4F7F5] tabular-nums">
            {formatNumber(paymentSettings.minTopUpSms)} SMS
          </div>
        </div>
      </div>

      {/* Payment Return Status Banner */}
      {returnReference && (
        <div
          role="status"
          data-testid="recharge-return-banner"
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
          data-testid="recharge-error-banner"
          className="card-surface bg-[#FDF2F2] dark:!bg-[#331B1B] border border-[#F5C6C6] dark:border-[#863838] p-4 text-sm text-[#9B1C1C] dark:text-[#FECACA] flex flex-wrap items-center justify-between gap-3"
        >
          <div className="flex items-start gap-2.5 min-w-0 flex-1">
            <AlertTriangle className="w-5 h-5 shrink-0 mt-0.5" />
            <p className="leading-relaxed font-semibold">{bannerError.message}</p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {bannerError.retryTarget && (
              <button
                type="button"
                disabled={submittingTopUp || Boolean(submittingPackageId)}
                onClick={() => {
                  if (!bannerError.retryTarget) return;
                  if (bannerError.retryTarget.type === 'topup') {
                    void executeTopUpCheckout(bannerError.retryTarget.smsCount);
                  } else {
                    void executePackageCheckout(bannerError.retryTarget.pkg);
                  }
                }}
                className="min-h-[38px] px-3.5 py-1.5 rounded-xl bg-[#9B1C1C] text-white text-xs font-semibold hover:bg-[#7F1D1D] disabled:opacity-60 inline-flex items-center gap-1.5 cursor-pointer"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                {tr('আবার চেষ্টা করুন', 'Try Again')}
              </button>
            )}
            <button
              type="button"
              aria-label={tr('বন্ধ করুন', 'Dismiss')}
              onClick={() => setBannerError(null)}
              className="min-h-[36px] min-w-[36px] rounded-lg hover:bg-black/5 dark:hover:bg-white/10 flex items-center justify-center cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>
      )}

      {/* Active Pending Recharge Orders */}
      {activePendingRechargePurchases.length > 0 && (
        <section className="space-y-3" aria-label={tr('অপেক্ষমাণ রিচার্জ', 'Pending Recharges')}>
          <h2 className="text-base font-bold text-[#1A2E2A] dark:text-[#F4F7F5] flex items-center gap-2">
            <Clock className="w-4 h-4 text-[#E9A426]" />
            {tr('অপেক্ষমাণ রিচার্জ অর্ডার', 'Pending Recharge Orders')}
          </h2>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {activePendingRechargePurchases.map((p) => {
              const expMs =
                p.expiresAt && typeof p.expiresAt.toMillis === 'function'
                  ? p.expiresAt.toMillis()
                  : 0;
              const countdown = expMs > 0 ? formatExpiryCountdown(expMs, nowMs) : null;
              return (
                <div
                  key={p.id}
                  className="card-surface p-4 border-2 border-[#E9A426]/60 bg-[#FFFDF8] dark:!bg-[#1A3B35] flex flex-col justify-between gap-3"
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="space-y-1 min-w-0">
                      <div className="text-sm font-bold text-[#1A2E2A] dark:text-[#F4F7F5] truncate">
                        {p.type === 'package'
                          ? `${tr('প্যাকেজ', 'Package')} · ${getRechargeKindLabelBn(p, language)}`
                          : getRechargeKindLabelBn(p, language)}{' '}
                        · {formatNumber(p.smsCount)} SMS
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
                      ৳{formatBdtAmount(p.amountBdt)}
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

      {/* Custom Top-Up Interactive Workbench */}
      <div className="card-surface overflow-hidden">
        <div className="card-header-teal px-5 sm:px-6 py-4 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <span className="w-8 h-8 rounded-lg icon-tile-teal flex items-center justify-center shrink-0">
              <Zap className="w-4 h-4" />
            </span>
            <h2 className="text-lg sm:text-xl font-bold text-[#1A2E2A] dark:text-[#F4F7F5]">
              {tr('কাস্টম SMS টপ-আপ', 'Custom SMS Top-Up')}
            </h2>
          </div>
          <PaymentMethodBadges methods={paymentSettings.paymentMethods} compact />
        </div>

        <form onSubmit={handleBuyTopUp} className="p-5 sm:p-6">
          {submittingTopUp ? (
            <div className="space-y-4">
              <PaymentLoadingCard testId="topup-checkout-loading-card" />
              <div className="flex justify-end">
                <button
                  type="submit"
                  data-testid="custom-topup-pay-btn"
                  disabled
                  className="w-full sm:w-auto min-w-[220px] min-h-[48px] px-5 py-2.5 rounded-xl bg-[#0E6B5C] dark:bg-[#2FBF9B] text-white dark:text-[#0B1F1C] font-bold text-sm disabled:opacity-60 inline-flex items-center justify-center gap-2"
                >
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>{tr('পেমেন্ট পেজ তৈরি হচ্ছে…', 'Creating payment page…')}</span>
                </button>
              </div>
            </div>
          ) : (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
              <div className="lg:col-span-7 space-y-4">
                <div className="space-y-2">
                  <label
                    htmlFor="custom-topup-sms"
                    className="block text-sm font-bold text-[#1A2E2A] dark:text-[#F4F7F5]"
                  >
                    {tr('কতগুলো SMS কিনতে চান?', 'SMS Quantity')}
                  </label>
                  <input
                    id="custom-topup-sms"
                    type="number"
                    min={paymentSettings.minTopUpSms}
                    max={1000000}
                    step={1}
                    required
                    disabled={Boolean(submittingPackageId)}
                    value={topUpSmsInput}
                    onChange={(e) => {
                      const nextVal = e.target.value;
                      setTopUpSmsInput(nextVal);
                      const nextParsed = Math.floor(Number(nextVal) || 0);
                      if (
                        bannerError?.retryTarget?.type === 'topup' &&
                        bannerError.retryTarget.smsCount !== nextParsed
                      ) {
                        setBannerError(null);
                      }
                    }}
                    className="w-full min-h-[48px] px-4 py-2.5 rounded-xl bg-[#FAF6F0] dark:bg-[#0F2723] border border-[#DFD7C8] dark:border-[#24544B] text-lg font-bold text-[#1A2E2A] dark:text-[#F4F7F5] tabular-nums focus:outline-none focus:border-[#0E6B5C] disabled:opacity-60"
                  />
                  {topUpBelowMin && (
                    <p className="text-xs font-semibold text-[#9B1C1C] dark:text-[#FCA5A5]">
                      {tr(
                        `সর্বনিম্ন ${formatNumber(paymentSettings.minTopUpSms)} SMS লিখুন।`,
                        `Enter at least ${formatNumber(paymentSettings.minTopUpSms)} SMS.`
                      )}
                    </p>
                  )}
                </div>

                <div className="space-y-1.5">
                  <div className="text-xs font-semibold text-[#5C6B66] dark:text-[#9BB5AE]">
                    {tr('দ্রুত নির্বাচন', 'Quick Select')}
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {quickPresets.map((preset) => {
                      const selected = parsedTopUpSms === preset;
                      return (
                        <button
                          key={preset}
                          type="button"
                          disabled={Boolean(submittingPackageId)}
                          onClick={() => {
                            setTopUpSmsInput(String(preset));
                            if (
                              bannerError?.retryTarget?.type === 'topup' &&
                              bannerError.retryTarget.smsCount !== preset
                            ) {
                              setBannerError(null);
                            }
                          }}
                          className={`min-h-[38px] px-3.5 py-1.5 rounded-xl text-xs font-bold tabular-nums transition-colors cursor-pointer disabled:opacity-60 ${
                            selected
                              ? 'bg-[#0E6B5C] dark:bg-[#2FBF9B] text-white dark:text-[#0B1F1C]'
                              : 'bg-[#FAF6F0] dark:bg-[#1A3B35] border border-[#E6DDD0] dark:border-[#24544B] text-[#1A2E2A] dark:text-[#D9ECE6] hover:bg-[#EFE8DC] dark:hover:bg-[#214B43]'
                          }`}
                        >
                          {formatNumber(preset)} SMS
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>

              <div className="lg:col-span-5 rounded-2xl bg-[#FAF6F0] dark:bg-[#0F2723] border border-[#E6DDD0] dark:border-[#24544B] p-5 flex flex-col justify-between gap-4">
                <dl className="space-y-2.5 text-sm tabular-nums">
                  <div className="flex items-center justify-between">
                    <dt className="text-[#5C6B66] dark:text-[#9BB5AE]">
                      {tr('SMS সংখ্যা', 'SMS Count')}
                    </dt>
                    <dd className="font-bold text-[#1A2E2A] dark:text-[#F4F7F5]">
                      {formatNumber(Math.max(0, parsedTopUpSms))} SMS
                    </dd>
                  </div>
                  <div className="flex items-center justify-between">
                    <dt className="text-[#5C6B66] dark:text-[#9BB5AE]">
                      {tr('প্রতি SMS রেট', 'Rate per SMS')}
                    </dt>
                    <dd className="font-semibold text-[#1A2E2A] dark:text-[#D9ECE6]">
                      ৳{formatBdtAmount(paymentSettings.topUpRateBdt)}
                    </dd>
                  </div>
                  <div className="flex items-center justify-between pt-2.5 border-t border-[#E6DDD0] dark:border-[#24544B]">
                    <dt className="font-bold text-[#1A2E2A] dark:text-[#F4F7F5]">
                      {tr('মোট মূল্য', 'Total Payable')}
                    </dt>
                    <dd
                      data-testid="custom-topup-total"
                      className="text-2xl font-bold text-[#0E6B5C] dark:text-[#2FBF9B]"
                    >
                      ৳{formatBdtAmount(topUpAmountBdt)}
                    </dd>
                  </div>
                </dl>

                {bannerError?.retryTarget?.type === 'topup' &&
                  bannerError.retryTarget.smsCount === parsedTopUpSms && (
                    <div
                      role="alert"
                      data-testid="topup-inline-error"
                      className="rounded-xl bg-[#FDF2F2] dark:bg-[#331B1B] border border-[#F5C6C6] dark:border-[#863838] px-3 py-2 text-xs font-semibold text-[#9B1C1C] dark:text-[#FECACA] flex items-start gap-2"
                    >
                      <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                      <span className="leading-snug">{bannerError.message}</span>
                    </div>
                  )}

                <button
                  type="submit"
                  data-testid="custom-topup-pay-btn"
                  disabled={
                    submittingTopUp ||
                    Boolean(submittingPackageId) ||
                    !user.isActive ||
                    topUpBelowMin ||
                    !isOnline
                  }
                  className="w-full min-h-[48px] px-5 py-2.5 rounded-xl bg-[#0E6B5C] hover:bg-[#0B564A] dark:bg-[#2FBF9B] dark:hover:bg-[#4AD4B2] text-white dark:text-[#0B1F1C] font-bold text-sm disabled:opacity-60 transition-colors inline-flex items-center justify-center gap-2 cursor-pointer"
                >
                  {bannerError?.retryTarget?.type === 'topup' &&
                  bannerError.retryTarget.smsCount === parsedTopUpSms ? (
                    <>
                      <RefreshCw className="w-4 h-4" />
                      <span>{tr('আবার চেষ্টা করুন', 'Try Again')}</span>
                    </>
                  ) : (
                    <>
                      <Wallet className="w-4 h-4" />
                      <span>{tr('পেমেন্ট করুন', 'Pay Now')}</span>
                    </>
                  )}
                </button>
              </div>
            </div>
          )}
        </form>
      </div>

      {/* Admin-Launched Recharge Packages Section */}
      <section className="space-y-4" data-testid="recharge-packages-section">
        <div className="flex items-center gap-2.5">
          <span className="w-8 h-8 rounded-lg icon-tile-marigold flex items-center justify-center shrink-0">
            <Package className="w-4 h-4" />
          </span>
          <h2 className="text-lg sm:text-xl font-bold text-[#1A2E2A] dark:text-[#F4F7F5]">
            {tr('বিশেষ রিচার্জ প্যাকেজ', 'SMS Recharge Packages')}
          </h2>
        </div>

        {packages.length === 0 ? (
          <div className="card-surface p-6 text-center text-sm font-medium text-[#5C6B66] dark:text-[#B9CFC8]">
            {tr(
              'এখনো কোনো বিশেষ রিচার্জ প্যাকেজ যোগ করা হয়নি।',
              'No special recharge packages have been added yet.'
            )}
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
            {packages.map((pkg) => {
              const busy = submittingPackageId === pkg.id;
              const anyBusy = submittingTopUp || Boolean(submittingPackageId);
              const pkgFailedRetry =
                bannerError?.retryTarget?.type === 'package' &&
                bannerError.retryTarget.pkg.id === pkg.id;

              return (
                <div
                  key={pkg.id}
                  data-testid={`recharge-package-card-${pkg.id}`}
                  className="card-surface overflow-hidden flex flex-col justify-between"
                >
                  <div className="card-header-marigold px-5 py-3.5 flex items-center justify-between gap-2">
                    <h3
                      className="text-base font-bold text-[#1A2E2A] dark:text-[#F4F7F5] truncate"
                      data-no-translate="true"
                    >
                      {pkg.name || `${formatNumber(pkg.smsCount)} SMS`}
                    </h3>
                    {pkg.offerLabel && (
                      <span className="marigold-badge px-2.5 py-0.5 rounded-lg text-xs font-bold shrink-0">
                        {pkg.offerLabel}
                      </span>
                    )}
                  </div>

                  <div className="p-5 space-y-4 flex-1 flex flex-col justify-between">
                    {busy ? (
                      <PaymentLoadingCard
                        compact
                        testId={`package-loading-card-${pkg.id}`}
                      />
                    ) : (
                      <div className="space-y-3">
                        <dl className="space-y-2 text-sm tabular-nums">
                          <div className="flex items-baseline justify-between gap-2">
                            <dt className="text-xs font-semibold text-[#5C6B66] dark:text-[#9BB5AE]">
                              {tr('SMS পরিমাণ', 'SMS Credits')}
                            </dt>
                            <dd className="text-lg font-bold text-[#1A2E2A] dark:text-[#F4F7F5]">
                              {formatNumber(pkg.smsCount)} SMS
                            </dd>
                          </div>
                          <div className="flex items-baseline justify-between gap-2">
                            <dt className="text-xs font-semibold text-[#5C6B66] dark:text-[#9BB5AE]">
                              {tr('মূল্য', 'Price')}
                            </dt>
                            <dd className="text-2xl font-bold text-[#0E6B5C] dark:text-[#2FBF9B]">
                              ৳{formatBdtAmount(pkg.priceBdt)}
                            </dd>
                          </div>
                          {pkg.validityLabel && (
                            <div className="flex items-baseline justify-between gap-2">
                              <dt className="text-xs font-semibold text-[#5C6B66] dark:text-[#9BB5AE]">
                                {tr('মেয়াদ', 'Validity')}
                              </dt>
                              <dd className="text-xs font-bold text-[#1A2E2A] dark:text-[#D9ECE6]">
                                {pkg.validityLabel}
                              </dd>
                            </div>
                          )}
                        </dl>

                        {pkgFailedRetry && bannerError && (
                          <div
                            role="alert"
                            data-testid={`package-inline-error-${pkg.id}`}
                            className="rounded-xl bg-[#FDF2F2] dark:bg-[#331B1B] border border-[#F5C6C6] dark:border-[#863838] px-3 py-2 text-xs font-semibold text-[#9B1C1C] dark:text-[#FECACA] flex items-start gap-2"
                          >
                            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                            <span className="leading-snug">{bannerError.message}</span>
                          </div>
                        )}
                      </div>
                    )}

                    <button
                      type="button"
                      data-testid={`buy-package-btn-${pkg.id}`}
                      aria-label={tr(
                        `${pkg.name || 'প্যাকেজ'} — ${formatNumber(pkg.smsCount)} SMS ৳${formatBdtAmount(pkg.priceBdt)} কিনুন`,
                        `Buy ${pkg.name || 'package'} — ${formatNumber(pkg.smsCount)} SMS for ৳${formatBdtAmount(pkg.priceBdt)}`
                      )}
                      disabled={anyBusy || !user.isActive || !isOnline}
                      onClick={() => void executePackageCheckout(pkg)}
                      className="w-full min-h-[44px] px-4 py-2 rounded-xl bg-[#E9A426] hover:bg-[#D9951B] text-[#1A2E2A] font-bold text-sm inline-flex items-center justify-center gap-2 disabled:opacity-60 transition-colors cursor-pointer whitespace-nowrap shrink-0"
                    >
                      {busy ? (
                        <Loader2 className="w-4 h-4 animate-spin" />
                      ) : pkgFailedRetry ? (
                        <RefreshCw className="w-4 h-4" />
                      ) : (
                        <ShoppingBag className="w-4 h-4" />
                      )}
                      <span>
                        {busy
                          ? tr('পেমেন্ট পেজ তৈরি হচ্ছে…', 'Creating payment page…')
                          : pkgFailedRetry
                            ? tr('আবার চেষ্টা করুন', 'Try Again')
                            : tr('কিনুন', 'Buy')}
                      </span>
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Recharge History ONLY (Strictly Never Includes Plan Purchases) */}
      <section className="space-y-4" data-testid="recharge-history-section">
        <h2 className="text-lg sm:text-xl font-bold text-[#1A2E2A] dark:text-[#F4F7F5]">
          {tr('রিচার্জ ইতিহাস', 'Recharge History')}
        </h2>

        {rechargeHistory.length === 0 ? (
          <div className="card-surface p-6 text-center text-sm font-medium text-[#5C6B66] dark:text-[#B9CFC8]">
            {tr('এখনো কোনো রিচার্জ পেমেন্ট নেই।', 'No recharge payments recorded yet.')}
          </div>
        ) : (
          <>
            {/* Mobile Cards */}
            <div className="md:hidden space-y-3">
              {rechargeHistory.map((p) => {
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
                        {p.type === 'package' ? (
                          <span className="inline-flex flex-wrap items-center gap-1.5">
                            <span className="px-2 py-0.5 rounded-md bg-[#FFF3D6] dark:bg-[#362B14] border border-[#E9A426]/40 text-[11px] font-bold text-[#7A4F00] dark:text-[#FCD34D]">
                              {tr('প্যাকেজ', 'Package')}
                            </span>
                            <span>{getRechargeKindLabelBn(p, language)}</span>
                          </span>
                        ) : (
                          getRechargeKindLabelBn(p, language)
                        )}
                      </div>
                      <span className={statusPillClass}>{statusLabel(effectiveStatus)}</span>
                    </div>

                    <dl className="grid grid-cols-2 gap-2.5 text-xs">
                      <div>
                        <dt className="text-[#5C6B66] dark:text-[#9BB5AE]">
                          {tr('যোগকৃত SMS', 'SMS Added')}
                        </dt>
                        <dd className="font-bold text-[#1A2E2A] dark:text-[#F4F7F5] tabular-nums">
                          +{formatNumber(p.smsCount)} SMS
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
                      <th className="px-4 py-3">{tr('ধরন', 'Type')}</th>
                      <th className="px-4 py-3 text-right">{tr('যোগকৃত SMS', 'SMS Added')}</th>
                      <th className="px-4 py-3 text-right">{tr('পরিমাণ', 'Amount')}</th>
                      <th className="px-4 py-3">TrxID</th>
                      <th className="px-4 py-3">{tr('অবস্থা', 'Status')}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#F0EAE1] dark:divide-[#20453E]">
                    {rechargeHistory.map((p) => {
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
                          <td className="px-4 py-3.5 font-bold text-[#1A2E2A] dark:text-[#F4F7F5]">
                            {p.type === 'package' ? (
                              <span className="inline-flex flex-wrap items-center gap-1.5">
                                <span className="px-2 py-0.5 rounded-md bg-[#FFF3D6] dark:bg-[#362B14] border border-[#E9A426]/40 text-[11px] font-bold text-[#7A4F00] dark:text-[#FCD34D]">
                                  {tr('প্যাকেজ', 'Package')}
                                </span>
                                <span>{getRechargeKindLabelBn(p, language)}</span>
                              </span>
                            ) : (
                              getRechargeKindLabelBn(p, language)
                            )}
                          </td>
                          <td className="px-4 py-3.5 text-right font-bold text-[#1A2E2A] dark:text-[#F4F7F5] tabular-nums whitespace-nowrap">
                            +{formatNumber(p.smsCount)}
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
                <span className="text-[#5C6B66] dark:text-[#9BB5AE]">{tr('বিবরণ', 'Item')}</span>
                <span className="font-bold text-[#1A2E2A] dark:text-[#F4F7F5]">
                  {checkoutModal.type === 'package'
                    ? checkoutModal.packageName ||
                      checkoutModal.planName ||
                      tr('রিচার্জ প্যাকেজ', 'Recharge Package')
                    : tr('কাস্টম SMS টপ-আপ', 'Custom SMS Top-Up')}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-[#5C6B66] dark:text-[#9BB5AE]">
                  {tr('SMS পরিমাণ', 'SMS Quantity')}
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
                  'পেমেন্ট যাচাই নিশ্চিত হলেই আপনার ওয়ালেটে SMS যোগ হবে।',
                  'SMS credits will be added to your wallet once payment verification completes.'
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
