import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Check,
  CheckCircle2,
  Clock,
  ExternalLink,
  Lock,
  RefreshCw,
  ShieldCheck,
  ShoppingBag,
} from 'lucide-react';
import {
  claimVerifiedPaymentApi,
  createGuestCheckoutApi,
  fetchGuestCheckoutStatusApi,
  submitGuestCheckoutTrxApi,
  type GuestCheckoutCreateResponse,
} from '../services/featureService';
import {
  loginAccount,
  registerAccount,
} from '../services/firestoreService';
import type { PlanRecord } from '../types/models';
import { validateGuestCheckoutInput } from '../utils/checkoutRecoveryRules';
import { formatBdtAmount } from '../utils/paymentClientUtils';
import { formatNumber } from '../utils/smsUtils';
import { BrandWordmark } from './BrandWordmark';
import { mapPortalAuthError } from './MerchantAuthPage';
import { PaymentMethodBadges } from './PaymentMethodBadges';
import { QuickThemeLangControls } from './PreferenceControls';
import { usePreferences } from './PreferencesContext';

interface PublicPlanCheckoutPageProps {
  planId: string;
  plans: PlanRecord[];
  plansLoading: boolean;
  initialReturnRef?: string | null;
  onNavigateHome: () => void;
  onNavigateClaim: () => void;
  onOpenLogin: () => void;
  onCompleteToDashboard: (toastMessage?: string) => void;
}

const GUEST_CHECKOUT_STORAGE_KEY = 'sendx_guest_checkout_active_v1';

interface StoredGuestSession {
  planId: string;
  reference: string;
  buyerName: string;
  buyerPhone: string;
  buyerEmail: string;
  checkoutUrl: string | null;
  warningBn: string | null;
  paymentInstructionsBn: string | null;
  amountBdt: number;
  smsCount: number;
  planName: string;
}

export function PublicPlanCheckoutPage({
  planId,
  plans,
  plansLoading,
  initialReturnRef = null,
  onNavigateHome,
  onNavigateClaim,
  onOpenLogin,
  onCompleteToDashboard,
}: PublicPlanCheckoutPageProps) {
  const { language, tr } = usePreferences();

  const selectedPlan = useMemo(
    () => plans.find((p) => p.id === planId && p.isActive !== false) ?? null,
    [plans, planId]
  );

  // Step 1: Buyer Info | Step 2: PayVerify Payment + TrxID | Step 3: Create Account / Login & Activate
  const [step, setStep] = useState<1 | 2 | 3>(1);

  // Step 1 fields
  const [buyerName, setBuyerName] = useState('');
  const [buyerPhone, setBuyerPhone] = useState('');
  const [buyerEmail, setBuyerEmail] = useState('');
  const [step1Busy, setStep1Busy] = useState(false);

  // Step 2 order & verification state
  const [order, setOrder] = useState<StoredGuestSession | null>(null);
  const [trxId, setTrxId] = useState('');
  const [trxSubmitted, setTrxSubmitted] = useState(false);
  const [trxBusy, setTrxBusy] = useState(false);
  const [statusChecking, setStatusChecking] = useState(false);
  const [orderStatus, setOrderStatus] = useState<string>('payment_pending');
  const [statusNotice, setStatusNotice] = useState<string | null>(null);

  // Step 3 activation state
  const [claimToken, setClaimToken] = useState<string | null>(null);
  const [existingAccount, setExistingAccount] = useState(false);
  const [accountMode, setAccountMode] = useState<'register' | 'login'>('register');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [activateBusy, setActivateBusy] = useState(false);

  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Restore active checkout session on PayVerify return
  useEffect(() => {
    try {
      const raw = sessionStorage.getItem(GUEST_CHECKOUT_STORAGE_KEY);
      if (!raw) return;
      const saved = JSON.parse(raw) as StoredGuestSession;
      if (saved && saved.reference && (saved.planId === planId || (initialReturnRef && saved.reference === initialReturnRef))) {
        setOrder(saved);
        setBuyerName(saved.buyerName || '');
        setBuyerPhone(saved.buyerPhone || '');
        setBuyerEmail(saved.buyerEmail || '');
        setStep(2);
      }
    } catch {
      // ignore storage errors
    }
  }, [planId, initialReturnRef]);

  const checkOrderStatus = useCallback(
    async (silent = false) => {
      if (!order) return;
      if (!silent) setStatusChecking(true);
      try {
        const res = await fetchGuestCheckoutStatusApi(order.reference, order.buyerEmail || order.buyerPhone);
        setOrderStatus(res.status);
        if (res.verified && res.claimToken) {
          setClaimToken(res.claimToken);
          setExistingAccount(res.existingAccount);
          setAccountMode(res.existingAccount ? 'login' : 'register');
          setStep(3);
          setStatusNotice(null);
          setErrorMsg(null);
        } else if (res.status === 'amount_mismatch') {
          setErrorMsg(
            'পেমেন্টের পরিমাণ প্ল্যানের মূল্যের সাথে মেলেনি। সঠিক পরিমাণ যাচাইয়ের জন্য সাপোর্টে যোগাযোগ করুন।'
          );
        } else if (res.status === 'paid') {
          setStatusNotice('এই পেমেন্টটি ইতিমধ্যে সক্রিয় হয়ে গেছে। লগইন করে ড্যাশবোর্ড দেখুন।');
        } else if (!silent) {
          setStatusNotice(
            res.submittedTrxId
              ? 'যাচাই চলছে — পেমেন্ট নিশ্চিত হলেই পরবর্তী ধাপ চালু হবে।'
              : 'এখনো পেমেন্ট নিশ্চিত হয়নি। পেমেন্ট সম্পন্ন করে একটু পর আবার যাচাই করুন।'
          );
        }
      } catch (err) {
        if (!silent) {
          setErrorMsg(err instanceof Error ? err.message : 'স্ট্যাটাস যাচাই করা যায়নি।');
        }
      } finally {
        if (!silent) setStatusChecking(false);
      }
    },
    [order]
  );

  // Auto-poll every 6 seconds while on Step 2 waiting for PayVerify webhook
  useEffect(() => {
    if (step !== 2 || !order) return;
    void checkOrderStatus(true);
    const timer = setInterval(() => {
      void checkOrderStatus(true);
    }, 6_000);
    return () => clearInterval(timer);
  }, [step, order, checkOrderStatus]);

  const handleStartCheckout = async (e: React.FormEvent) => {
    e.preventDefault();
    if (step1Busy || !selectedPlan) return;
    setErrorMsg(null);

    const check = validateGuestCheckoutInput({
      buyerName,
      buyerPhone,
      buyerEmail,
      planId: selectedPlan.id,
    });
    if (!check.valid || !check.data) {
      setErrorMsg(check.errorBn || 'সঠিক তথ্য দিন।');
      return;
    }

    setStep1Busy(true);
    try {
      const created: GuestCheckoutCreateResponse = await createGuestCheckoutApi(check.data);
      const saved: StoredGuestSession = {
        planId: created.planId,
        reference: created.reference,
        buyerName: check.data.buyerName,
        buyerPhone: check.data.buyerPhone,
        buyerEmail: check.data.buyerEmail,
        checkoutUrl: created.checkoutUrl,
        warningBn: created.warningBn,
        paymentInstructionsBn: created.paymentInstructionsBn,
        amountBdt: created.amountBdt,
        smsCount: created.smsCount,
        planName: created.planName,
      };
      setOrder(saved);
      setExistingAccount(created.existingAccount);
      setOrderStatus(created.status);
      setStep(2);
      try {
        sessionStorage.setItem(GUEST_CHECKOUT_STORAGE_KEY, JSON.stringify(saved));
      } catch {
        // ignore
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'চেকআউট শুরু করা যায়নি।');
    } finally {
      setStep1Busy(false);
    }
  };

  const handleSubmitTrx = async (e: React.FormEvent) => {
    e.preventDefault();
    if (trxBusy || !order) return;
    setErrorMsg(null);
    setStatusNotice(null);

    if (trxId.trim().length < 6) {
      setErrorMsg('সঠিক Transaction ID (TrxID) লিখুন (কমপক্ষে ৬ অক্ষর)।');
      return;
    }

    setTrxBusy(true);
    try {
      const res = await submitGuestCheckoutTrxApi({
        reference: order.reference,
        contact: order.buyerEmail || order.buyerPhone,
        trxId: trxId.trim(),
      });
      setTrxSubmitted(true);
      if (res.verified && res.claimToken) {
        setClaimToken(res.claimToken);
        setExistingAccount(Boolean(res.existingAccount));
        setAccountMode(res.existingAccount ? 'login' : 'register');
        setStep(3);
      } else {
        setStatusNotice(res.message);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'TrxID জমা দেওয়া যায়নি।');
    } finally {
      setTrxBusy(false);
    }
  };

  const handleActivateAccount = async (e: React.FormEvent) => {
    e.preventDefault();
    if (activateBusy || !order || !claimToken) return;
    setErrorMsg(null);

    if (password.length < 6) {
      setErrorMsg('কমপক্ষে ৬ অক্ষরের পাসওয়ার্ড দিন।');
      return;
    }
    if (accountMode === 'register' && password !== confirmPassword) {
      setErrorMsg('দুটি পাসওয়ার্ড মেলেনি। আবার যাচাই করুন।');
      return;
    }

    setActivateBusy(true);
    try {
      if (accountMode === 'register') {
        await registerAccount(
          order.buyerName,
          order.buyerEmail,
          password,
          order.buyerPhone
        );
      } else {
        await loginAccount(order.buyerEmail, password, 'merchant');
      }

      const claimed = await claimVerifiedPaymentApi(claimToken, 'merchant');
      try {
        sessionStorage.removeItem(GUEST_CHECKOUT_STORAGE_KEY);
      } catch {
        // ignore
      }
      onCompleteToDashboard(claimed.message);
    } catch (err) {
      const code =
        typeof err === 'object' && err && 'code' in err ? String((err as { code?: unknown }).code) : '';
      if (code === 'auth/email-already-in-use') {
        setAccountMode('login');
        setErrorMsg(
          'এই ইমেইলে ইতিমধ্যে একটি অ্যাকাউন্ট আছে! আপনার পাসওয়ার্ড দিয়ে লগইন করুন — প্ল্যানটি সেই অ্যাকাউন্টেই যুক্ত হবে।'
        );
      } else {
        setErrorMsg(mapPortalAuthError(err, language));
      }
    } finally {
      setActivateBusy(false);
    }
  };

  const activePlanName = order?.planName || selectedPlan?.name || planId;
  const activeSmsCount = order?.smsCount || selectedPlan?.smsCount || 0;
  const activePriceBdt = order?.amountBdt || selectedPlan?.priceBdt || 0;

  return (
    <div className="min-h-screen bg-[#FAF6F0] text-[#1A2421] flex flex-col">
      {/* Header */}
      <header className="sticky top-0 z-20 bg-[#FAF6F0]/95 backdrop-blur-md border-b border-[#E8E2D9]">
        <div className="max-w-4xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-3">
          <button
            type="button"
            onClick={onNavigateHome}
            className="inline-flex items-center gap-2 text-sm font-semibold text-[#3B4B46] hover:text-[#0E6B5C] cursor-pointer"
          >
            <ArrowLeft className="w-4 h-4" />
            <BrandWordmark size="md" />
          </button>
          <div className="flex items-center gap-2">
            <QuickThemeLangControls compact />
            <button
              type="button"
              onClick={onOpenLogin}
              className="min-h-[38px] px-3.5 py-1.5 rounded-xl border border-[#D8D1C5] bg-white text-xs sm:text-sm font-semibold text-[#122622] hover:bg-[#FAF6F0] cursor-pointer"
            >
              {tr('লগইন', 'Login')}
            </button>
          </div>
        </div>
      </header>

      <main className="flex-1 max-w-4xl w-full mx-auto px-4 sm:px-6 py-8 sm:py-12 space-y-6">
        {plansLoading && !order ? (
          <div className="card-surface p-8 border border-[#ECE5DA] text-center text-sm text-[#5A6A65]">
            প্ল্যানের তথ্য লোড হচ্ছে...
          </div>
        ) : !selectedPlan && !order ? (
          <div className="card-surface p-8 border border-[#ECE5DA] text-center space-y-4">
            <h1 className="text-xl font-bold text-[#122622]">প্ল্যানটি পাওয়া যায়নি</h1>
            <p className="text-sm text-[#5A6A65]">
              অনুগ্রহ করে হোম পেজ থেকে একটি সক্রিয় SMS প্ল্যান নির্বাচন করুন।
            </p>
            <button
              type="button"
              onClick={onNavigateHome}
              className="min-h-[44px] px-5 py-2.5 rounded-xl brand-bg text-white text-sm font-semibold cursor-pointer"
            >
              প্ল্যান তালিকা দেখুন
            </button>
          </div>
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
            {/* Left: Checkout Step Flow */}
            <div className="lg:col-span-7 space-y-5">
              {/* Stepper */}
              <div className="grid grid-cols-3 gap-2">
                {[
                  { n: 1 as const, label: '১. ক্রেতার তথ্য' },
                  { n: 2 as const, label: '২. অনলাইন পেমেন্ট' },
                  { n: 3 as const, label: '৩. অ্যাকাউন্ট সক্রিয়' },
                ].map((s) => {
                  const done = step > s.n;
                  const active = step === s.n;
                  return (
                    <div
                      key={s.n}
                      className={`rounded-xl px-3 py-2.5 text-xs font-bold border text-center ${
                        active
                          ? 'bg-[#0E6B5C] text-white border-[#0E6B5C]'
                          : done
                            ? 'bg-[#EAF4F2] text-[#0E6B5C] border-[#C6E2DC]'
                            : 'bg-white text-[#6B7A75] border-[#ECE5DA]'
                      }`}
                    >
                      {s.label}
                    </div>
                  );
                })}
              </div>

              {errorMsg && (
                <div
                  role="alert"
                  className="rounded-xl bg-[#FDF2F2] border border-[#F5C6C6] px-4 py-3 text-sm text-[#9B1C1C] font-medium"
                >
                  {errorMsg}
                </div>
              )}

              {/* STEP 1: Buyer Info Only (No password yet) */}
              {step === 1 && (
                <form
                  onSubmit={handleStartCheckout}
                  data-testid="guest-checkout-step1-form"
                  className="card-surface p-6 border border-[#ECE5DA] space-y-4"
                >
                  <div>
                    <h1 className="text-xl font-bold text-[#122622]">প্ল্যান অর্ডার করুন</h1>
                    <p className="text-sm text-[#5A6A65] mt-1">
                      প্রথমে আপনার নাম, মোবাইল নম্বর ও ইমেইল দিন। পেমেন্ট নিশ্চিত হলেই অ্যাকাউন্টের পাসওয়ার্ড সেট করবেন।
                    </p>
                  </div>

                  <div>
                    <label htmlFor="checkout-name" className="block text-xs sm:text-sm font-semibold text-[#122622] mb-1">
                      আপনার নাম <span className="text-[#9B1C1C]">*</span>
                    </label>
                    <input
                      id="checkout-name"
                      type="text"
                      required
                      value={buyerName}
                      onChange={(e) => setBuyerName(e.target.value)}
                      placeholder="যেমন: রাকিব হাসান / আপনার প্রতিষ্ঠানের নাম"
                      className="w-full min-h-[44px] px-3.5 py-2.5 rounded-xl border border-[#D8D1C5] bg-white text-sm"
                    />
                  </div>

                  <div>
                    <label htmlFor="checkout-phone" className="block text-xs sm:text-sm font-semibold text-[#122622] mb-1">
                      মোবাইল নম্বর <span className="text-[#9B1C1C]">*</span>
                    </label>
                    <input
                      id="checkout-phone"
                      type="tel"
                      required
                      value={buyerPhone}
                      onChange={(e) => setBuyerPhone(e.target.value)}
                      placeholder="01XXXXXXXXX"
                      className="w-full min-h-[44px] px-3.5 py-2.5 rounded-xl border border-[#D8D1C5] bg-white text-sm font-mono tabular-nums"
                    />
                  </div>

                  <div>
                    <label htmlFor="checkout-email" className="block text-xs sm:text-sm font-semibold text-[#122622] mb-1">
                      ইমেইল ঠিকানা <span className="text-[#9B1C1C]">*</span>
                    </label>
                    <input
                      id="checkout-email"
                      type="email"
                      required
                      value={buyerEmail}
                      onChange={(e) => setBuyerEmail(e.target.value)}
                      placeholder="you@example.com"
                      className="w-full min-h-[44px] px-3.5 py-2.5 rounded-xl border border-[#D8D1C5] bg-white text-sm"
                    />
                  </div>

                  <button
                    type="submit"
                    disabled={step1Busy}
                    data-testid="guest-checkout-continue-btn"
                    className="w-full min-h-[48px] px-5 py-3 rounded-xl brand-bg text-white font-semibold text-sm inline-flex items-center justify-center gap-2 disabled:opacity-60 cursor-pointer"
                  >
                    {step1Busy ? 'পেমেন্ট তৈরি হচ্ছে...' : 'পেমেন্ট করুন'}
                    <ArrowRight className="w-4 h-4" />
                  </button>
                  <div className="flex justify-center pt-1">
                    <PaymentMethodBadges compact />
                  </div>
                </form>
              )}

              {/* STEP 2: Online Payment & TrxID Verification */}
              {step === 2 && order && (
                <div className="card-surface p-6 border border-[#ECE5DA] space-y-5" data-testid="guest-checkout-step2">
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <h1 className="text-xl font-bold text-[#122622]">অনলাইন পেমেন্ট সম্পন্ন করুন</h1>
                      <p className="text-xs sm:text-sm text-[#5A6A65] mt-1">
                        অর্ডার রেফারেন্স: <span className="font-mono font-bold text-[#122622]">{order.reference}</span>
                      </p>
                    </div>
                    <span className="inline-flex items-center gap-1 text-xs font-bold text-[#A66E0A] shrink-0">
                      <Clock className="w-3.5 h-3.5" />
                      {trxSubmitted || orderStatus === 'payment_pending' ? 'যাচাই চলছে' : orderStatus}
                    </span>
                  </div>

                  {order.checkoutUrl ? (
                    <div className="rounded-xl bg-[#EAF4F2] border border-[#C6E2DC] p-4 space-y-3">
                      <p className="text-sm font-semibold text-[#0E564A]">
                        নিচের বাটনে ক্লিক করে ৳{formatBdtAmount(order.amountBdt)} পরিশোধ করুন।
                      </p>
                      <PaymentMethodBadges compact />
                      <a
                        href={order.checkoutUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="w-full min-h-[46px] px-4 py-2.5 rounded-xl bg-[#0E6B5C] text-white text-sm font-semibold hover:bg-[#0A574B] inline-flex items-center justify-center gap-2"
                      >
                        পেমেন্ট পেজে যান
                        <ExternalLink className="w-4 h-4" />
                      </a>
                    </div>
                  ) : (
                    <div className="rounded-xl bg-[#FFF8EB] border border-[#F0D399] p-4 text-xs sm:text-sm text-[#7A4F00] space-y-1.5">
                      <p className="font-semibold">
                        {order.paymentInstructionsBn ||
                          order.warningBn ||
                          'অনলাইন পেমেন্টের মাধ্যমে নির্ধারিত পরিমাণ পরিশোধ করে নিচে আপনার Transaction ID (TrxID) জমা দিন।'}
                      </p>
                    </div>
                  )}

                  {statusNotice && (
                    <div className="rounded-xl bg-[#EAF4F2] border border-[#C6E2DC] px-4 py-3 text-xs sm:text-sm text-[#0E564A] font-medium">
                      {statusNotice}
                    </div>
                  )}

                  {/* TrxID Submit Form (never activates on submit alone) */}
                  <form onSubmit={handleSubmitTrx} className="space-y-3 pt-2 border-t border-[#F0EAE1]">
                    <label htmlFor="guest-trx-input" className="block text-xs sm:text-sm font-semibold text-[#122622]">
                      পেমেন্ট সম্পন্ন হলে Transaction ID (TrxID) দিন
                    </label>
                    <div className="flex flex-col sm:flex-row gap-2">
                      <input
                        id="guest-trx-input"
                        type="text"
                        value={trxId}
                        onChange={(e) => setTrxId(e.target.value)}
                        placeholder="যেমন: BKA9X2M4P1"
                        className="flex-1 min-h-[44px] px-3.5 py-2 rounded-xl border border-[#D8D1C5] bg-white text-sm font-mono uppercase"
                      />
                      <button
                        type="submit"
                        disabled={trxBusy}
                        className="min-h-[44px] px-5 py-2 rounded-xl bg-[#0E6B5C] text-white text-sm font-semibold hover:bg-[#0A574B] disabled:opacity-60 cursor-pointer shrink-0"
                      >
                        {trxBusy ? 'জমা হচ্ছে...' : 'TrxID জমা দিন'}
                      </button>
                    </div>
                    <p className="text-xs text-[#5A6A65]">
                      নিরাপত্তার জন্য শুধুমাত্র TrxID জমা দিলেই প্ল্যান চালু হবে না — সঠিক পরিমাণ পেমেন্ট নিশ্চিত হলেই স্বয়ংক্রিয়ভাবে পরবর্তী ধাপ খুলবে।
                    </p>
                  </form>

                  <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[#F0EAE1]">
                    <button
                      type="button"
                      onClick={() => void checkOrderStatus(false)}
                      disabled={statusChecking}
                      className="min-h-[40px] px-4 py-2 rounded-xl border border-[#D8D1C5] bg-white text-xs sm:text-sm font-semibold text-[#122622] hover:bg-[#FAF6F0] inline-flex items-center gap-1.5 cursor-pointer"
                    >
                      <RefreshCw className={`w-4 h-4 ${statusChecking ? 'animate-spin' : ''}`} />
                      {statusChecking ? 'যাচাই হচ্ছে...' : 'স্ট্যাটাস যাচাই করুন'}
                    </button>

                    <button
                      type="button"
                      onClick={onNavigateClaim}
                      className="text-xs font-semibold text-[#0E6B5C] hover:underline cursor-pointer"
                    >
                      পরে ফিরলে &quot;পেমেন্ট করেছি, অ্যাকাউন্ট পাইনি&quot; থেকে ক্লেইম করুন →
                    </button>
                  </div>
                </div>
              )}

              {/* STEP 3: Payment Verified -> Create Account or Login Existing Account */}
              {step === 3 && order && claimToken && (
                <form
                  onSubmit={handleActivateAccount}
                  data-testid="guest-checkout-step3-form"
                  className="card-surface p-6 border border-[#ECE5DA] space-y-5"
                >
                  <div className="rounded-xl bg-[#EAF4F2] border border-[#B8E2D7] p-4 flex items-start gap-3">
                    <CheckCircle2 className="w-5 h-5 text-[#0E6B5C] shrink-0 mt-0.5" />
                    <div className="text-sm text-[#0A5247]">
                      <div className="font-bold">পেমেন্ট সফলভাবে যাচাই হয়েছে!</div>
                      <p className="text-xs mt-0.5">
                        {existingAccount
                          ? 'এই ইমেইলে ইতিমধ্যে অ্যাকাউন্ট আছে — পাসওয়ার্ড দিয়ে লগইন করলেই প্ল্যানটি যুক্ত হবে।'
                          : 'এখন একটি পাসওয়ার্ড সেট করে আপনার অ্যাকাউন্ট খুলুন — সাথে সাথেই প্ল্যান ও SMS ব্যালেন্স সক্রিয় হয়ে যাবে।'}
                      </p>
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => setAccountMode('register')}
                      className={`min-h-[40px] rounded-xl text-xs sm:text-sm font-semibold border cursor-pointer ${
                        accountMode === 'register'
                          ? 'bg-[#0E6B5C] text-white border-[#0E6B5C]'
                          : 'bg-white text-[#4E5E59] border-[#D8D1C5]'
                      }`}
                    >
                      নতুন অ্যাকাউন্ট খুলুন
                    </button>
                    <button
                      type="button"
                      onClick={() => setAccountMode('login')}
                      className={`min-h-[40px] rounded-xl text-xs sm:text-sm font-semibold border cursor-pointer ${
                        accountMode === 'login'
                          ? 'bg-[#0E6B5C] text-white border-[#0E6B5C]'
                          : 'bg-white text-[#4E5E59] border-[#D8D1C5]'
                      }`}
                    >
                      বিদ্যমান অ্যাকাউন্টে লগইন
                    </button>
                  </div>

                  <div className="rounded-xl bg-[#FAF6F0] border border-[#ECE5DA] p-3.5 text-xs space-y-1">
                    <div>
                      <span className="text-[#5A6A65]">ইমেইল:</span>{' '}
                      <span className="font-semibold text-[#122622]">{order.buyerEmail}</span>
                    </div>
                    <div>
                      <span className="text-[#5A6A65]">মোবাইল:</span>{' '}
                      <span className="font-mono font-semibold text-[#122622]">{order.buyerPhone}</span>
                    </div>
                  </div>

                  <div>
                    <label htmlFor="activate-password" className="block text-xs sm:text-sm font-semibold text-[#122622] mb-1">
                      {accountMode === 'register' ? 'নতুন পাসওয়ার্ড সেট করুন' : 'আপনার পাসওয়ার্ড দিন'}{' '}
                      <span className="text-[#9B1C1C]">*</span>
                    </label>
                    <input
                      id="activate-password"
                      type="password"
                      required
                      minLength={6}
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder="কমপক্ষে ৬ অক্ষর"
                      className="w-full min-h-[44px] px-3.5 py-2.5 rounded-xl border border-[#D8D1C5] bg-white text-sm"
                    />
                  </div>

                  {accountMode === 'register' && (
                    <div>
                      <label htmlFor="activate-confirm-password" className="block text-xs sm:text-sm font-semibold text-[#122622] mb-1">
                        পাসওয়ার্ড নিশ্চিত করুন <span className="text-[#9B1C1C]">*</span>
                      </label>
                      <input
                        id="activate-confirm-password"
                        type="password"
                        required
                        minLength={6}
                        value={confirmPassword}
                        onChange={(e) => setConfirmPassword(e.target.value)}
                        placeholder="আবার পাসওয়ার্ড দিন"
                        className="w-full min-h-[44px] px-3.5 py-2.5 rounded-xl border border-[#D8D1C5] bg-white text-sm"
                      />
                    </div>
                  )}

                  <button
                    type="submit"
                    disabled={activateBusy}
                    className="w-full min-h-[48px] px-5 py-3 rounded-xl brand-bg text-white font-semibold text-sm inline-flex items-center justify-center gap-2 disabled:opacity-60 cursor-pointer"
                  >
                    <Lock className="w-4 h-4" />
                    {activateBusy
                      ? 'সক্রিয় হচ্ছে...'
                      : accountMode === 'register'
                        ? 'অ্যাকাউন্ট খুলুন ও প্ল্যান সক্রিয় করুন'
                        : 'লগইন করে প্ল্যান যুক্ত করুন'}
                  </button>
                </form>
              )}
            </div>

            {/* Right: Selected Plan Summary Card */}
            <aside className="lg:col-span-5 card-surface p-6 border border-[#ECE5DA] space-y-4">
              <div className="flex items-center gap-2.5 text-sm font-bold text-[#122622]">
                <ShoppingBag className="w-4 h-4 text-[#0E6B5C]" />
                <span>নির্বাচিত প্ল্যান সারাংশ</span>
              </div>

              <div className="rounded-xl bg-[#FAF6F0] border border-[#ECE5DA] p-4 space-y-2">
                <div className="text-lg font-bold text-[#122622]">{activePlanName}</div>
                <div className="text-3xl font-bold brand-text tabular-nums">
                  ৳{formatBdtAmount(activePriceBdt)}
                </div>
                <div className="text-sm font-medium text-[#4E5E59] tabular-nums">
                  {formatNumber(activeSmsCount)} SMS ক্রেডিট
                </div>
              </div>

              <ul className="space-y-2 text-xs sm:text-sm text-[#3B4B46]">
                <li className="flex items-center gap-2">
                  <Check className="w-4 h-4 text-[#0E6B5C] shrink-0" />
                  <span>পেমেন্ট যাচাইয়ের সাথে সাথেই প্ল্যান সক্রিয়</span>
                </li>
                <li className="flex items-center gap-2">
                  <Check className="w-4 h-4 text-[#0E6B5C] shrink-0" />
                  <span>পেমেন্টের পর পেজ বন্ধ হয়ে গেলে ৩০ দিন পর্যন্ত ক্লেইম সুবিধা</span>
                </li>
                <li className="flex items-center gap-2">
                  <ShieldCheck className="w-4 h-4 text-[#0E6B5C] shrink-0" />
                  <span>একই ইমেইল বা মোবাইলে সাইনআপ করলেও অটো-যুক্ত হবে</span>
                </li>
              </ul>

              <div className="pt-3 border-t border-[#F0EAE1]">
                <button
                  type="button"
                  onClick={onNavigateClaim}
                  className="text-xs font-semibold text-[#0E6B5C] hover:underline cursor-pointer"
                >
                  আগে পেমেন্ট করেছেন কিন্তু অ্যাকাউন্ট পাননি? এখান থেকে ক্লেইম করুন →
                </button>
              </div>
            </aside>
          </div>
        )}
      </main>
    </div>
  );
}
