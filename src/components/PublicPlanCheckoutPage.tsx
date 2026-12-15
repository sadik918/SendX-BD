import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Check,
  CheckCircle2,
  Clock,
  ExternalLink,
  Headphones,
  Loader2,
  Lock,
  RefreshCw,
  ShieldCheck,
  ShoppingBag,
  XCircle,
} from 'lucide-react';
import {
  claimPublicPlanCheckoutApi,
  createPublicPlanCheckoutApi,
  fetchPublicPlanCheckoutStatusApi,
  type PublicPlanCheckoutStatusResponse,
} from '../services/featureService';
import { loginAccount, registerAccount } from '../services/firestoreService';
import type { PlanRecord } from '../types/models';
import { validateGuestCheckoutInput } from '../utils/checkoutRecoveryRules';
import { formatBdtAmount } from '../utils/paymentClientUtils';
import { isValidPublicContactValue } from '../utils/portalRules';
import { formatNumber } from '../utils/smsUtils';
import { BrandWordmark } from './BrandWordmark';
import { mapPortalAuthError } from './MerchantAuthPage';
import { PaymentLoadingCard } from './PaymentLoadingCard';
import { PaymentMethodBadges } from './PaymentMethodBadges';
import { QuickThemeLangControls } from './PreferenceControls';
import { usePreferences } from './PreferencesContext';

export interface PublicPlanCheckoutPageProps {
  planId: string | null;
  plans: PlanRecord[];
  plansLoading: boolean;
  initialReturnRef?: string | null;
  initialReturnStatus?: 'success' | 'fail' | 'cancelled' | null;
  currentUserEmail?: string | null;
  currentUserName?: string | null;
  currentUserPhone?: string | null;
  isMerchantSignedIn?: boolean;
  supportPhone?: string | null;
  supportEmail?: string | null;
  onNavigateHome: () => void;
  onNavigatePlans?: () => void;
  onNavigateMerchantPlans?: () => void;
  onNavigateMerchantRecharge?: () => void;
  onNavigateClaim: () => void;
  onOpenLogin: () => void;
  onNotifyToast?: (kind: 'success' | 'error', message: string) => void;
  onCompleteToDashboard: (toastMessage?: string) => void;
}

export const GUEST_CHECKOUT_SESSION_KEY = 'sendx_guest_plan_checkout_v1';
const POLL_INTERVAL_MS = 5_000;
const POLL_MAX_DURATION_MS = 90 * 1_000;
const POLL_MAX_SECONDS = 90;

interface StoredGuestCheckoutSession {
  reference: string;
  claimToken: string;
  planId: string;
  buyerName: string;
  buyerPhone: string;
  buyerEmail: string;
  amountBdt: number;
  smsCount: number;
  planName: string;
  checkoutUrl?: string;
  existingAccount?: boolean;
}

function readStoredCheckoutSession(): StoredGuestCheckoutSession | null {
  try {
    const raw = sessionStorage.getItem(GUEST_CHECKOUT_SESSION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<StoredGuestCheckoutSession>;
    if (!parsed || typeof parsed.reference !== 'string' || !parsed.reference.trim()) {
      return null;
    }
    return {
      reference: parsed.reference.trim(),
      claimToken: typeof parsed.claimToken === 'string' ? parsed.claimToken : '',
      planId: typeof parsed.planId === 'string' ? parsed.planId : '',
      buyerName: typeof parsed.buyerName === 'string' ? parsed.buyerName : '',
      buyerPhone: typeof parsed.buyerPhone === 'string' ? parsed.buyerPhone : '',
      buyerEmail: typeof parsed.buyerEmail === 'string' ? parsed.buyerEmail : '',
      amountBdt: Number(parsed.amountBdt || 0),
      smsCount: Number(parsed.smsCount || 0),
      planName: typeof parsed.planName === 'string' ? parsed.planName : '',
      checkoutUrl: typeof parsed.checkoutUrl === 'string' ? parsed.checkoutUrl : undefined,
      existingAccount: Boolean(parsed.existingAccount),
    };
  } catch {
    return null;
  }
}

function writeStoredCheckoutSession(session: StoredGuestCheckoutSession): void {
  try {
    sessionStorage.setItem(GUEST_CHECKOUT_SESSION_KEY, JSON.stringify(session));
  } catch {
    // ignore sessionStorage write failures
  }
}

function clearStoredCheckoutSession(): void {
  try {
    sessionStorage.removeItem(GUEST_CHECKOUT_SESSION_KEY);
  } catch {
    // ignore
  }
}

type CheckoutViewMode = 'form' | 'redirecting' | 'return_poll';

export function PublicPlanCheckoutPage({
  planId,
  plans,
  plansLoading,
  initialReturnRef = null,
  initialReturnStatus = null,
  currentUserEmail = null,
  currentUserName = null,
  currentUserPhone = null,
  isMerchantSignedIn = false,
  supportPhone = null,
  supportEmail = null,
  onNavigateHome,
  onNavigatePlans,
  onNavigateMerchantPlans,
  onNavigateMerchantRecharge,
  onNavigateClaim,
  onOpenLogin,
  onNotifyToast,
  onCompleteToDashboard,
}: PublicPlanCheckoutPageProps) {
  const { language, tr } = usePreferences();

  const initialSession = useMemo(() => readStoredCheckoutSession(), []);
  const isReturnRoute =
    Boolean(initialReturnRef) ||
    Boolean(initialReturnStatus) ||
    planId === null ||
    planId.toLowerCase() === 'return';
  const isCancelledReturnHint =
    initialReturnStatus === 'fail' || initialReturnStatus === 'cancelled';

  const effectivePlanId = useMemo(() => {
    if (planId && planId.toLowerCase() !== 'return') return planId;
    if (initialSession?.planId) return initialSession.planId;
    return null;
  }, [planId, initialSession]);

  const selectedPlan = useMemo(
    () =>
      effectivePlanId
        ? plans.find((p) => p.id === effectivePlanId && p.isActive !== false) ?? null
        : null,
    [plans, effectivePlanId]
  );

  // Active order & view state
  const [activeOrder, setActiveOrder] = useState<StoredGuestCheckoutSession | null>(() => {
    if (initialReturnRef) {
      if (initialSession && initialSession.reference === initialReturnRef) {
        return initialSession;
      }
      return {
        reference: initialReturnRef,
        claimToken: '',
        planId: effectivePlanId || '',
        buyerName: '',
        buyerPhone: '',
        buyerEmail: '',
        amountBdt: 0,
        smsCount: 0,
        planName: '',
      };
    }
    if (isReturnRoute && initialSession) {
      return initialSession;
    }
    return null;
  });

  const [viewMode, setViewMode] = useState<CheckoutViewMode>(() => {
    if (initialReturnRef || isCancelledReturnHint) return 'return_poll';
    if (isReturnRoute && initialSession) return 'return_poll';
    return 'form';
  });
  const [manualOverrideCancel, setManualOverrideCancel] = useState(false);

  // Step 1: Buyer Info form state (NO password field on checkout form)
  const [buyerName, setBuyerName] = useState(() => currentUserName || '');
  const [buyerPhone, setBuyerPhone] = useState(() => currentUserPhone || '');
  const [buyerEmail, setBuyerEmail] = useState(() => currentUserEmail || '');
  const [formBusy, setFormBusy] = useState(false);
  const [knownExistingAccount, setKnownExistingAccount] = useState(false);

  // Step 2: Return polling state
  const [statusData, setStatusData] = useState<PublicPlanCheckoutStatusResponse | null>(null);
  const [statusOrder, setStatusOrder] = useState<string>('payment_pending');
  const [statusChecking, setStatusChecking] = useState(false);
  const [pollTimedOut, setPollTimedOut] = useState(false);
  const [pollStartMs, setPollStartMs] = useState<number>(() => Date.now());
  const [pollElapsedSec, setPollElapsedSec] = useState(0);

  // Step 3: Post-payment account creation / login & claim state
  const [accountMode, setAccountMode] = useState<'register' | 'login'>('register');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [claimBusy, setClaimBusy] = useState(false);

  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const lastLoadedRef = useRef<string | null>(null);

  // Prefill from signed-in merchant profile if fields remain empty
  useEffect(() => {
    if (viewMode !== 'form') return;
    if (!buyerName && currentUserName) setBuyerName(currentUserName);
    if (!buyerPhone && currentUserPhone) setBuyerPhone(currentUserPhone);
    if (!buyerEmail && currentUserEmail) setBuyerEmail(currentUserEmail);
  }, [viewMode, buyerName, buyerPhone, buyerEmail, currentUserName, currentUserPhone, currentUserEmail]);

  // Sync URL return ref/status changes (e.g. client-side navigation back to /checkout/return?ref=...&payment=...)
  useEffect(() => {
    const syncKey = `${initialReturnRef || ''}:${initialReturnStatus || ''}`;
    if ((!initialReturnRef && !isCancelledReturnHint) || lastLoadedRef.current === syncKey) return;
    lastLoadedRef.current = syncKey;
    setManualOverrideCancel(false);
    if (initialReturnRef) {
      const saved = readStoredCheckoutSession();
      if (saved && saved.reference === initialReturnRef) {
        setActiveOrder(saved);
      } else {
        setActiveOrder({
          reference: initialReturnRef,
          claimToken: '',
          planId: effectivePlanId || '',
          buyerName: '',
          buyerPhone: '',
          buyerEmail: '',
          amountBdt: 0,
          smsCount: 0,
          planName: '',
        });
      }
    }
    setStatusOrder('payment_pending');
    setStatusData(null);
    setPollTimedOut(false);
    setPollElapsedSec(0);
    setPollStartMs(Date.now());
    setViewMode('return_poll');
  }, [initialReturnRef, initialReturnStatus, isCancelledReturnHint, effectivePlanId]);

  const resumableSavedOrder = useMemo(() => {
    if (viewMode !== 'form' || !initialSession || !effectivePlanId) return null;
    if (initialSession.planId === effectivePlanId && initialSession.reference) {
      return initialSession;
    }
    return null;
  }, [viewMode, initialSession, effectivePlanId]);

  const showExistingAccountHint = useMemo(() => {
    if (knownExistingAccount) return true;
    if (
      isMerchantSignedIn &&
      currentUserEmail &&
      buyerEmail.trim().toLowerCase() === currentUserEmail.trim().toLowerCase()
    ) {
      return true;
    }
    return false;
  }, [knownExistingAccount, isMerchantSignedIn, currentUserEmail, buyerEmail]);

  const activeReference = activeOrder?.reference || initialReturnRef || '';

  const checkCheckoutStatus = useCallback(
    async (silent = false) => {
      if (!activeReference) return;
      if (!silent) setStatusChecking(true);
      try {
        const res = await fetchPublicPlanCheckoutStatusApi({ reference: activeReference });
        setStatusData(res);
        setStatusOrder(res.status);
        setErrorMsg(null);

        if (res.existingAccount) {
          setAccountMode('login');
        } else if (res.status === 'paid_unclaimed') {
          setAccountMode('register');
        }

        const mergedOrder: StoredGuestCheckoutSession = {
          reference: res.reference || activeReference,
          claimToken: res.claimToken || activeOrder?.claimToken || '',
          planId: res.planId || activeOrder?.planId || effectivePlanId || '',
          buyerName: res.buyerName || activeOrder?.buyerName || '',
          buyerPhone: res.buyerPhone || activeOrder?.buyerPhone || '',
          buyerEmail: res.buyerEmail || activeOrder?.buyerEmail || '',
          amountBdt: res.amountBdt || activeOrder?.amountBdt || 0,
          smsCount: res.smsCount || activeOrder?.smsCount || 0,
          planName: res.planName || activeOrder?.planName || '',
          checkoutUrl: activeOrder?.checkoutUrl,
          existingAccount: Boolean(res.existingAccount || activeOrder?.existingAccount),
        };
        setActiveOrder(mergedOrder);
        writeStoredCheckoutSession(mergedOrder);
      } catch (err) {
        if (!silent) {
          setErrorMsg(err instanceof Error ? err.message : 'অর্ডার তথ্য যাচাই করা যায়নি।');
        }
      } finally {
        if (!silent) setStatusChecking(false);
      }
    },
    [activeReference, activeOrder, effectivePlanId]
  );

  const showCancelledResult =
    isCancelledReturnHint &&
    !manualOverrideCancel &&
    statusOrder !== 'paid' &&
    statusOrder !== 'paid_unclaimed' &&
    statusOrder !== 'expired' &&
    statusOrder !== 'amount_mismatch' &&
    statusOrder !== 'refunded';

  // Poll purchase status every 5s up to 90 seconds (or 1 quick verification if fail/cancelled hint is present)
  useEffect(() => {
    if (viewMode !== 'return_poll' || !activeReference) return;

    const isTerminal =
      statusOrder === 'paid_unclaimed' ||
      statusOrder === 'paid' ||
      statusOrder === 'expired' ||
      statusOrder === 'failed' ||
      statusOrder === 'cancelled' ||
      statusOrder === 'amount_mismatch' ||
      statusOrder === 'refunded';

    if (isTerminal) return;

    if (showCancelledResult) {
      // Single quiet status check in case payment was actually finalized before cancel click
      void checkCheckoutStatus(true);
      return;
    }

    const elapsedMs = Date.now() - pollStartMs;
    if (elapsedMs >= POLL_MAX_DURATION_MS) {
      setPollElapsedSec(POLL_MAX_SECONDS);
      setPollTimedOut(true);
      return;
    }

    setPollTimedOut(false);
    void checkCheckoutStatus(false);

    const pollTimer = setInterval(() => {
      const nowElapsed = Date.now() - pollStartMs;
      setPollElapsedSec(Math.min(POLL_MAX_SECONDS, Math.floor(nowElapsed / 1000)));
      if (nowElapsed >= POLL_MAX_DURATION_MS) {
        setPollElapsedSec(POLL_MAX_SECONDS);
        setPollTimedOut(true);
        clearInterval(pollTimer);
        return;
      }
      void checkCheckoutStatus(true);
    }, POLL_INTERVAL_MS);

    const tickTimer = setInterval(() => {
      const nowElapsed = Date.now() - pollStartMs;
      setPollElapsedSec(Math.min(POLL_MAX_SECONDS, Math.floor(nowElapsed / 1000)));
    }, 1_000);

    return () => {
      clearInterval(pollTimer);
      clearInterval(tickTimer);
    };
  }, [viewMode, activeReference, statusOrder, pollStartMs, showCancelledResult, checkCheckoutStatus]);

  const inFlightCheckoutRef = useRef(false);
  const [failedSessionRetry, setFailedSessionRetry] = useState(false);
  const retryGuestSessionRef = useRef<{
    intentKey: string;
    idempotencyKey: string;
    retryReference?: string;
  } | null>(null);

  const handleStartPayment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (inFlightCheckoutRef.current || formBusy || !selectedPlan) return;
    setErrorMsg(null);

    const validation = validateGuestCheckoutInput({
      buyerName,
      buyerPhone,
      buyerEmail,
      planId: selectedPlan.id,
    });
    if (!validation.valid || !validation.data) {
      const msg = validation.errorBn || 'নাম, সঠিক মোবাইল নম্বর ও ইমেইল দিন।';
      setErrorMsg(msg);
      onNotifyToast?.('error', msg);
      return;
    }

    const intentKey = `${selectedPlan.id}:${validation.data.buyerEmail.toLowerCase()}`;
    if (!retryGuestSessionRef.current || retryGuestSessionRef.current.intentKey !== intentKey) {
      retryGuestSessionRef.current = {
        intentKey,
        idempotencyKey: `guest_${selectedPlan.id}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
      };
    }
    const attemptSession = retryGuestSessionRef.current;

    inFlightCheckoutRef.current = true;
    setFormBusy(true);
    try {
      const created = await createPublicPlanCheckoutApi({
        planId: selectedPlan.id,
        buyerName: validation.data.buyerName,
        buyerPhone: validation.data.buyerPhone,
        buyerEmail: validation.data.buyerEmail,
        idempotencyKey: attemptSession.idempotencyKey,
        retryReference: attemptSession.retryReference,
      });

      if (!created.checkoutUrl || !/^https?:\/\//i.test(created.checkoutUrl.trim())) {
        const msg = 'PayVerify পেমেন্ট লিংক পাওয়া যায়নি। একটু পর আবার চেষ্টা করুন।';
        setFailedSessionRetry(true);
        setErrorMsg(msg);
        onNotifyToast?.('error', msg);
        return;
      }

      retryGuestSessionRef.current = null;
      setFailedSessionRetry(false);

      const sessionObj: StoredGuestCheckoutSession = {
        reference: created.reference,
        claimToken: created.claimToken,
        planId: created.planId || selectedPlan.id,
        buyerName: validation.data.buyerName,
        buyerPhone: validation.data.buyerPhone,
        buyerEmail: validation.data.buyerEmail,
        amountBdt: created.amountBdt || selectedPlan.priceBdt,
        smsCount: created.smsCount || selectedPlan.smsCount,
        planName: created.planName || selectedPlan.name,
        checkoutUrl: created.checkoutUrl,
        existingAccount: Boolean(created.existingAccount),
      };

      writeStoredCheckoutSession(sessionObj);
      setActiveOrder(sessionObj);
      setKnownExistingAccount(Boolean(created.existingAccount));

      setViewMode('redirecting');
      try {
        window.location.assign(created.checkoutUrl.trim());
      } catch {
        // Direct link remains visible on redirecting view
      }
    } catch (err) {
      const maybeRef =
        typeof err === 'object' && err !== null && 'reference' in err
          ? String((err as { reference?: unknown }).reference || '')
          : '';
      if (maybeRef && retryGuestSessionRef.current) {
        retryGuestSessionRef.current.retryReference = maybeRef;
      }
      const msg =
        err instanceof Error && err.message.trim()
          ? err.message
          : 'পেমেন্ট শুরু করা যায়নি। অনুগ্রহ করে আবার চেষ্টা করুন।';
      setFailedSessionRetry(true);
      setErrorMsg(msg);
      onNotifyToast?.('error', msg);
    } finally {
      inFlightCheckoutRef.current = false;
      setFormBusy(false);
    }
  };

  const resolvedPurchaseType: 'plan' | 'topup' | 'package' =
    statusData?.type === 'topup'
      ? 'topup'
      : statusData?.type === 'package'
        ? 'package'
        : 'plan';

  const handleRestartCheckout = () => {
    clearStoredCheckoutSession();
    setActiveOrder(null);
    setStatusData(null);
    setStatusOrder('payment_pending');
    setErrorMsg(null);
    setPollTimedOut(false);
    setManualOverrideCancel(false);
    setPassword('');
    setConfirmPassword('');
    setViewMode('form');
  };

  const handleBackToPlansOrCheckout = () => {
    clearStoredCheckoutSession();
    if (isMerchantSignedIn) {
      if (resolvedPurchaseType === 'topup' || resolvedPurchaseType === 'package') {
        if (onNavigateMerchantRecharge) {
          onNavigateMerchantRecharge();
          return;
        }
      } else if (onNavigateMerchantPlans) {
        onNavigateMerchantPlans();
        return;
      }
    }
    if (selectedPlan && !isReturnRoute) {
      handleRestartCheckout();
      return;
    }
    if (onNavigatePlans) {
      onNavigatePlans();
      return;
    }
    onNavigateHome();
  };

  const handleRetryPolling = () => {
    setErrorMsg(null);
    setManualOverrideCancel(true);
    setPollTimedOut(false);
    setPollElapsedSec(0);
    setPollStartMs(Date.now());
    void checkCheckoutStatus(false);
  };

  const resolvedEmail = (statusData?.buyerEmail || activeOrder?.buyerEmail || '').trim();
  const resolvedPhone = (statusData?.buyerPhone || activeOrder?.buyerPhone || '').trim();
  const resolvedName = (statusData?.buyerName || activeOrder?.buyerName || '').trim();
  const resolvedClaimToken = statusData?.claimToken || activeOrder?.claimToken || '';
  const resolvedExistingAccount = Boolean(
    statusData?.existingAccount || activeOrder?.existingAccount
  );

  const handleActivateVerifiedPurchase = async (e: React.FormEvent) => {
    e.preventDefault();
    if (claimBusy || !activeReference) return;
    setErrorMsg(null);

    if (!resolvedEmail) {
      setErrorMsg('অর্ডারের ইমেইল তথ্য পাওয়া যায়নি। অনুগ্রহ করে পেমেন্ট পুনরুদ্ধার পেজ থেকে চেষ্টা করুন।');
      return;
    }

    if (password.length < 6) {
      setErrorMsg('কমপক্ষে ৬ অক্ষরের পাসওয়ার্ড দিন।');
      return;
    }
    if (accountMode === 'register' && password !== confirmPassword) {
      setErrorMsg('দুটি পাসওয়ার্ড মেলেনি। আবার যাচাই করুন।');
      return;
    }

    setClaimBusy(true);
    try {
      if (accountMode === 'register') {
        await registerAccount(
          resolvedName || resolvedEmail.split('@')[0],
          resolvedEmail,
          password,
          resolvedPhone || undefined
        );
      } else {
        await loginAccount(resolvedEmail, password, 'merchant');
      }

      const claimed = await claimPublicPlanCheckoutApi(
        {
          reference: activeReference,
          claimToken: resolvedClaimToken,
        },
        'merchant'
      );

      clearStoredCheckoutSession();
      onCompleteToDashboard(claimed.message);
    } catch (err) {
      const code =
        typeof err === 'object' && err && 'code' in err ? String((err as { code?: unknown }).code) : '';
      if (code === 'auth/email-already-in-use') {
        setAccountMode('login');
        setErrorMsg(
          'এই ইমেইলে ইতিমধ্যে একটি অ্যাকাউন্ট রয়েছে! আপনার পাসওয়ার্ড দিয়ে লগইন করুন — প্ল্যানটি সেই অ্যাকাউন্টেই যুক্ত হবে।'
        );
      } else {
        setErrorMsg(
          err instanceof Error && !code
            ? err.message
            : mapPortalAuthError(err, language)
        );
      }
    } finally {
      setClaimBusy(false);
    }
  };

  const handleClaimWithSignedInMerchant = async () => {
    if (claimBusy || !activeReference || !isMerchantSignedIn) return;
    setErrorMsg(null);
    setClaimBusy(true);
    try {
      const claimed = await claimPublicPlanCheckoutApi(
        {
          reference: activeReference,
          claimToken: resolvedClaimToken,
        },
        'merchant'
      );
      clearStoredCheckoutSession();
      onCompleteToDashboard(claimed.message);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'প্ল্যান সক্রিয় করা যায়নি।');
    } finally {
      setClaimBusy(false);
    }
  };

  const activePlanName =
    statusData?.packageName ||
    statusData?.planName ||
    activeOrder?.planName ||
    selectedPlan?.name ||
    (resolvedPurchaseType === 'topup'
      ? 'কাস্টম SMS রিচার্জ'
      : resolvedPurchaseType === 'package'
        ? 'SMS প্যাকেজ'
        : effectivePlanId || 'SMS প্ল্যান');
  const activeSmsCount =
    statusData?.smsCount || activeOrder?.smsCount || selectedPlan?.smsCount || 0;
  const activePriceBdt =
    statusData?.amountBdt || activeOrder?.amountBdt || selectedPlan?.priceBdt || 0;

  const validSupportPhone = isValidPublicContactValue(supportPhone) ? supportPhone!.trim() : null;
  const validSupportEmail = isValidPublicContactValue(supportEmail) ? supportEmail!.trim() : null;

  return (
    <div className="min-h-screen page-canvas-warm bg-[#FAF6F0] text-[#1A2E2A] dark:!bg-[#0B1F1C] dark:!text-[#F4F7F5] flex flex-col">
      {/* Header */}
      <header className="sticky top-0 z-20 topbar-warm bg-white/95 dark:!bg-[#0B1F1C]/95 backdrop-blur-md border-b border-[#E6DDD0] dark:!border-[#24544B]">
        <div className="max-w-4xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-3">
          <button
            type="button"
            onClick={onNavigateHome}
            className="inline-flex items-center gap-2 text-sm font-semibold text-[#1A2E2A] dark:!text-[#F4F7F5] hover:text-[#0E6B5C] dark:hover:!text-[#2FBF9B] cursor-pointer"
          >
            <ArrowLeft className="w-4 h-4" />
            <BrandWordmark size="md" />
          </button>
          <div className="flex items-center gap-2">
            <QuickThemeLangControls compact />
            <button
              type="button"
              onClick={onOpenLogin}
              className="btn-secondary-teal min-h-[38px] px-3.5 py-1.5 rounded-xl text-xs sm:text-sm font-semibold cursor-pointer"
            >
              {isMerchantSignedIn ? tr('ড্যাশবোর্ড', 'Dashboard') : tr('লগইন', 'Login')}
            </button>
          </div>
        </div>
      </header>

      <main className="flex-1 max-w-4xl w-full mx-auto px-4 sm:px-6 py-7 sm:py-11 space-y-6">
        {plansLoading && !activeOrder && !selectedPlan && !isCancelledReturnHint && !initialReturnRef ? (
          <div className="card-surface p-8 text-center text-sm text-[#5C6B66] dark:!text-[#B9CFC8]">
            প্ল্যানের তথ্য লোড হচ্ছে...
          </div>
        ) : !selectedPlan && !activeOrder && !initialReturnRef && !isCancelledReturnHint ? (
          <div className="card-surface p-8 text-center space-y-4">
            <h1 className="text-xl font-bold text-[#1A2E2A] dark:!text-[#F4F7F5]">
              {isReturnRoute ? 'সক্রিয় অর্ডার পাওয়া যায়নি' : 'প্ল্যানটি পাওয়া যায়নি'}
            </h1>
            <p className="text-sm text-[#5C6B66] dark:!text-[#B9CFC8]">
              {isReturnRoute
                ? 'পেমেন্ট সম্পন্ন হয়ে থাকলে নিচের লিংক থেকে আপনার অর্ডার পুনরুদ্ধার করুন।'
                : 'অনুগ্রহ করে হোম পেজ থেকে একটি সক্রিয় SMS প্ল্যান নির্বাচন করুন।'}
            </p>
            <div className="flex flex-wrap items-center justify-center gap-3">
              <button
                type="button"
                onClick={onNavigateHome}
                className="min-h-[44px] px-5 py-2.5 rounded-xl brand-bg text-white text-sm font-semibold cursor-pointer"
              >
                প্ল্যান তালিকা দেখুন
              </button>
              <button
                type="button"
                onClick={onNavigateClaim}
                className="btn-secondary-teal min-h-[44px] px-5 py-2.5 rounded-xl text-sm font-semibold cursor-pointer"
              >
                পেমেন্ট করেছেন কিন্তু অ্যাকাউন্ট খোলা হয়নি?
              </button>
            </div>
          </div>
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
            {/* Order Summary Card — above form on mobile, beside form on desktop */}
            <aside className="order-first lg:order-last lg:col-span-5 card-surface overflow-hidden">
              <div className="card-header-marigold px-5 py-3.5 flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-sm font-bold text-[#1A2E2A] dark:!text-[#F4F7F5]">
                  <ShoppingBag className="w-4 h-4 text-[#0E6B5C] dark:!text-[#2FBF9B]" />
                  <span>অর্ডার সারাংশ</span>
                </div>
                {activeReference && (
                  <span className="font-mono text-xs font-semibold text-[#8A5600] dark:!text-[#F6C453]">
                    {activeReference}
                  </span>
                )}
              </div>

              <div className="p-5 space-y-4">
                <div className="rounded-xl bg-[#FAF6F0] dark:!bg-[#0E2723] border border-[#E6DDD0] dark:!border-[#24544B] p-4 space-y-1.5">
                  <div className="text-lg font-bold text-[#1A2E2A] dark:!text-[#F4F7F5]" data-no-translate="true">
                    {activePlanName}
                  </div>
                  <div className="text-3xl font-bold brand-text dark:!text-[#2FBF9B] tabular-nums">
                    ৳{formatBdtAmount(activePriceBdt)}
                  </div>
                  <div className="text-sm font-semibold text-[#5C6B66] dark:!text-[#B9CFC8] tabular-nums">
                    {formatNumber(activeSmsCount)} SMS ক্রেডিট
                  </div>
                </div>

                <ul className="space-y-2 text-xs sm:text-sm text-[#3B4B46] dark:!text-[#D2E2DD]">
                  <li className="flex items-center gap-2">
                    <Check className="w-4 h-4 text-[#0E6B5C] dark:!text-[#2FBF9B] shrink-0" />
                    <span>
                      {resolvedPurchaseType === 'topup' || resolvedPurchaseType === 'package'
                        ? 'নিরাপদ PayVerify অনলাইন পেমেন্ট'
                        : 'আগে অ্যাকাউন্ট খোলা ছাড়া সরাসরি পেমেন্ট'}
                    </span>
                  </li>
                  <li className="flex items-center gap-2">
                    <Check className="w-4 h-4 text-[#0E6B5C] dark:!text-[#2FBF9B] shrink-0" />
                    <span>
                      {resolvedPurchaseType === 'topup' || resolvedPurchaseType === 'package'
                        ? 'পেমেন্ট নিশ্চিত হলেই সাথে সাথে SMS ক্রেডিট যুক্ত'
                        : 'পেমেন্ট নিশ্চিত হলেই সাথে সাথে প্ল্যান সক্রিয়'}
                    </span>
                  </li>
                </ul>

                <div className="pt-3 border-t border-[#EFE7DB] dark:!border-[#24544B]">
                  <button
                    type="button"
                    onClick={onNavigateClaim}
                    data-testid="checkout-claim-link"
                    className="text-xs sm:text-sm font-semibold brand-text dark:!text-[#2FBF9B] hover:underline cursor-pointer text-left"
                  >
                    পেমেন্ট করেছেন কিন্তু অ্যাকাউন্ট খোলা হয়নি? →
                  </button>
                </div>
              </div>
            </aside>

            {/* Primary Checkout / Polling / Account Activation Column */}
            <div className="order-last lg:order-first lg:col-span-7 space-y-4">
              {errorMsg && (
                <div
                  role="alert"
                  data-testid="checkout-error-banner"
                  className="rounded-xl bg-[#FDF2F2] dark:!bg-[#3D1F1F] border border-[#F2BDBD] dark:!border-[#863838] px-4 py-3 text-sm text-[#9B1C1C] dark:!text-[#FCA5A5] font-medium"
                >
                  {errorMsg}
                </div>
              )}

              {/* VIEW 1: Guest Info Form (নাম, মোবাইল, ইমেইল — No password yet) */}
              {viewMode === 'form' && selectedPlan && (
                <div className="space-y-4">
                  {resumableSavedOrder && (
                    <div className="card-surface p-4 flex flex-wrap items-center justify-between gap-3 border-[#E9A426]/60">
                      <div className="text-xs sm:text-sm text-[#1A2E2A] dark:!text-[#F4F7F5]">
                        পূর্বের একটি অর্ডার অপেক্ষমাণ আছে:{' '}
                        <span className="font-mono font-bold">{resumableSavedOrder.reference}</span>
                      </div>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => {
                            setActiveOrder(resumableSavedOrder);
                            setPollStartMs(Date.now());
                            setViewMode('return_poll');
                          }}
                          className="min-h-[36px] px-3 py-1.5 rounded-lg brand-bg text-white text-xs font-semibold cursor-pointer"
                        >
                          স্ট্যাটাস দেখুন
                        </button>
                        <button
                          type="button"
                          onClick={handleRestartCheckout}
                          className="min-h-[36px] px-3 py-1.5 rounded-lg border border-[#DDD2C1] dark:!border-[#24544B] text-xs font-semibold text-[#5C6B66] dark:!text-[#B9CFC8] cursor-pointer"
                        >
                          বাতিল
                        </button>
                      </div>
                    </div>
                  )}

                  {showExistingAccountHint && (
                    <div
                      data-testid="existing-account-gentle-note"
                      className="rounded-2xl bg-[#FEF5E3] dark:!bg-[#362B14] border border-[#ECCB82] dark:!border-[#7C5C1E] px-4 py-3 text-xs sm:text-sm text-[#7A4B00] dark:!text-[#FCD34D] flex flex-wrap items-center justify-between gap-2"
                    >
                      <span>
                        এই ইমেইলে ইতিমধ্যে একটি অ্যাকাউন্ট আছে — চাইলে এখনই পেমেন্ট করতে পারেন, লগইনের পর প্ল্যানটি অ্যাকাউন্টে যুক্ত হবে।
                      </span>
                      <button
                        type="button"
                        onClick={onOpenLogin}
                        className="font-bold underline cursor-pointer shrink-0"
                      >
                        লগইন করুন
                      </button>
                    </div>
                  )}

                  <form
                    onSubmit={handleStartPayment}
                    data-testid="guest-checkout-step1-form"
                    className="card-surface overflow-hidden"
                  >
                    <div className="card-header-teal px-6 py-4">
                      <h1 className="text-lg sm:text-xl font-bold text-[#1A2E2A] dark:!text-[#F4F7F5]">
                        ক্রেতার তথ্য দিন
                      </h1>
                    </div>

                    <div className="p-6 space-y-4">
                      {formBusy ? (
                        <PaymentLoadingCard testId="guest-checkout-loading-card" />
                      ) : (
                        <>
                          <div>
                            <label
                              htmlFor="checkout-name"
                              className="block text-xs sm:text-sm font-semibold text-[#1A2E2A] dark:!text-[#F4F7F5] mb-1.5"
                            >
                              নাম <span className="text-[#B42318]">*</span>
                            </label>
                            <input
                              id="checkout-name"
                              type="text"
                              required
                              autoComplete="name"
                              value={buyerName}
                              onChange={(e) => setBuyerName(e.target.value)}
                              placeholder="আপনার নাম"
                              className="w-full min-h-[44px] px-3.5 py-2.5 rounded-xl border text-sm dark:!bg-[#0E2723] dark:!border-[#24544B] dark:!text-[#F4F7F5]"
                            />
                          </div>

                          <div>
                            <label
                              htmlFor="checkout-phone"
                              className="block text-xs sm:text-sm font-semibold text-[#1A2E2A] dark:!text-[#F4F7F5] mb-1.5"
                            >
                              মোবাইল <span className="text-[#B42318]">*</span>
                            </label>
                            <input
                              id="checkout-phone"
                              type="tel"
                              required
                              autoComplete="tel"
                              value={buyerPhone}
                              onChange={(e) => setBuyerPhone(e.target.value)}
                              placeholder="01XXXXXXXXX"
                              className="w-full min-h-[44px] px-3.5 py-2.5 rounded-xl border text-sm font-mono tabular-nums dark:!bg-[#0E2723] dark:!border-[#24544B] dark:!text-[#F4F7F5]"
                            />
                          </div>

                          <div>
                            <label
                              htmlFor="checkout-email"
                              className="block text-xs sm:text-sm font-semibold text-[#1A2E2A] dark:!text-[#F4F7F5] mb-1.5"
                            >
                              ইমেইল <span className="text-[#B42318]">*</span>
                            </label>
                            <input
                              id="checkout-email"
                              type="email"
                              required
                              autoComplete="email"
                              value={buyerEmail}
                              onChange={(e) => {
                                setBuyerEmail(e.target.value);
                                setKnownExistingAccount(false);
                                setFailedSessionRetry(false);
                              }}
                              placeholder="you@example.com"
                              className="w-full min-h-[44px] px-3.5 py-2.5 rounded-xl border text-sm dark:!bg-[#0E2723] dark:!border-[#24544B] dark:!text-[#F4F7F5]"
                            />
                          </div>
                        </>
                      )}

                      <button
                        type="submit"
                        disabled={formBusy}
                        data-testid="guest-checkout-continue-btn"
                        className="w-full min-h-[48px] px-5 py-3 rounded-xl brand-bg text-white font-semibold text-sm inline-flex items-center justify-center gap-2 disabled:opacity-60 cursor-pointer"
                      >
                        {formBusy ? (
                          <>
                            <Loader2 className="w-4 h-4 animate-spin" />
                            <span>পেমেন্ট পেজ তৈরি হচ্ছে…</span>
                          </>
                        ) : failedSessionRetry ? (
                          <>
                            <RefreshCw className="w-4 h-4" />
                            <span>আবার চেষ্টা করুন</span>
                          </>
                        ) : (
                          <>
                            <span>পেমেন্ট করুন</span>
                            <ArrowRight className="w-4 h-4" />
                          </>
                        )}
                      </button>

                      {!formBusy && (
                        <>
                          <div className="flex justify-center pt-1">
                            <PaymentMethodBadges compact />
                          </div>

                          <div className="pt-2 border-t border-[#EFE7DB] dark:!border-[#24544B] text-center">
                            <button
                              type="button"
                              onClick={onNavigateClaim}
                              className="text-xs font-semibold brand-text dark:!text-[#2FBF9B] hover:underline cursor-pointer"
                            >
                              পেমেন্ট করেছেন কিন্তু অ্যাকাউন্ট খোলা হয়নি?
                            </button>
                          </div>
                        </>
                      )}
                    </div>
                  </form>
                </div>
              )}

              {/* VIEW 2: Redirecting to PayVerify */}
              {viewMode === 'redirecting' && activeOrder && (
                <div className="card-surface overflow-hidden" data-testid="guest-checkout-redirecting">
                  <div className="card-header-teal px-6 py-4">
                    <h1 className="text-lg font-bold text-[#1A2E2A] dark:!text-[#F4F7F5]">
                      PayVerify পেমেন্ট পেজে নিয়ে যাওয়া হচ্ছে...
                    </h1>
                  </div>
                  <div className="p-6 space-y-4">
                    <p className="text-sm text-[#5C6B66] dark:!text-[#B9CFC8]">
                      অর্ডার রেফারেন্স:{' '}
                      <span className="font-mono font-bold text-[#1A2E2A] dark:!text-[#F4F7F5]">
                        {activeOrder.reference}
                      </span>
                    </p>
                    {activeOrder.checkoutUrl && (
                      <a
                        href={activeOrder.checkoutUrl}
                        className="w-full min-h-[48px] px-5 py-3 rounded-xl brand-bg text-white text-sm font-semibold inline-flex items-center justify-center gap-2"
                      >
                        পেমেন্ট পেজে যান
                        <ExternalLink className="w-4 h-4" />
                      </a>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        setPollStartMs(Date.now());
                        setViewMode('return_poll');
                      }}
                      className="btn-secondary-teal w-full min-h-[44px] px-4 py-2.5 rounded-xl text-sm font-semibold cursor-pointer"
                    >
                      পেমেন্ট সম্পন্ন হলে স্ট্যাটাস যাচাই করুন
                    </button>
                  </div>
                </div>
              )}

              {/* VIEW 3: PayVerify Return / Status Polling + Verified Account Creation */}
              {viewMode === 'return_poll' && (
                <div className="space-y-4" data-testid="guest-checkout-return-poll">
                  {/* State: cancelled / failed return from PayVerify */}
                  {(showCancelledResult || statusOrder === 'failed' || statusOrder === 'cancelled') && (
                    <div className="card-surface overflow-hidden" data-testid="checkout-return-cancelled">
                      <div className="px-6 py-4 bg-[#FCEAEA] dark:!bg-[#3D1F1F] border-b border-[#F2BDBD] dark:!border-[#863838] flex items-center gap-2.5">
                        <XCircle className="w-5 h-5 text-[#9B1C1C] dark:!text-[#FCA5A5] shrink-0" />
                        <h1 className="text-lg font-bold text-[#9B1C1C] dark:!text-[#FCA5A5]">
                          পেমেন্ট বাতিল হয়েছে
                        </h1>
                      </div>
                      <div className="p-6 space-y-4">
                        <p className="text-sm text-[#3B4B46] dark:!text-[#D2E2DD]">
                          PayVerify পেমেন্ট প্রক্রিয়াটি বাতিল হয়েছে বা সম্পন্ন হয়নি। আপনার অ্যাকাউন্ট থেকে কোনো চার্জ হয়ে থাকলে পুনরায় যাচাই করুন অথবা আবার চেষ্টা করুন।
                        </p>
                        {activeReference && (
                          <div className="rounded-xl bg-[#FAF6F0] dark:!bg-[#0E2723] border border-[#E6DDD0] dark:!border-[#24544B] px-4 py-2.5 text-xs text-[#5C6B66] dark:!text-[#B9CFC8] flex items-center justify-between gap-2">
                            <span>অর্ডার রেফারেন্স</span>
                            <span className="font-mono font-bold text-[#1A2E2A] dark:!text-[#F4F7F5]">
                              {activeReference}
                            </span>
                          </div>
                        )}
                        <div className="flex flex-wrap items-center gap-3">
                          <button
                            type="button"
                            onClick={handleBackToPlansOrCheckout}
                            data-testid="checkout-cancelled-retry-btn"
                            className="min-h-[44px] px-5 py-2.5 rounded-xl brand-bg text-white text-sm font-semibold inline-flex items-center gap-2 cursor-pointer"
                          >
                            <RefreshCw className="w-4 h-4" />
                            আবার চেষ্টা করুন
                          </button>
                          {activeReference && (
                            <button
                              type="button"
                              onClick={handleRetryPolling}
                              disabled={statusChecking}
                              className="btn-secondary-teal min-h-[44px] px-4 py-2.5 rounded-xl text-sm font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
                            >
                              <RefreshCw className={`w-4 h-4 ${statusChecking ? 'animate-spin' : ''}`} />
                              আবার যাচাই করুন
                            </button>
                          )}
                        </div>
                        <div className="pt-3 border-t border-[#EFE7DB] dark:!border-[#24544B] flex flex-wrap items-center justify-between gap-2 text-xs">
                          <button
                            type="button"
                            onClick={onNavigateClaim}
                            className="font-semibold brand-text dark:!text-[#2FBF9B] hover:underline cursor-pointer"
                          >
                            টাকা কেটে গেলে অর্ডার পুনরুদ্ধার করুন →
                          </button>
                          <button
                            type="button"
                            onClick={onNavigateHome}
                            className="font-semibold text-[#5C6B66] dark:!text-[#B9CFC8] hover:underline cursor-pointer"
                          >
                            হোমে ফিরুন
                          </button>
                        </div>
                      </div>
                    </div>
                  )}

                  {/* State: payment_pending */}
                  {!showCancelledResult && statusOrder === 'payment_pending' && (
                    <div className="card-surface overflow-hidden" data-testid="checkout-return-pending">
                      <div className="card-header-marigold px-6 py-4 flex items-center justify-between gap-3">
                        <div className="flex items-center gap-2.5">
                          {!pollTimedOut ? (
                            <Loader2 className="w-5 h-5 text-[#0E6B5C] dark:!text-[#2FBF9B] animate-spin shrink-0" />
                          ) : (
                            <Clock className="w-5 h-5 text-[#8A5600] dark:!text-[#F6C453] shrink-0" />
                          )}
                          <h1 className="text-lg font-bold text-[#1A2E2A] dark:!text-[#F4F7F5]">
                            {pollTimedOut ? 'পেমেন্ট এখনো যাচাই হয়নি' : 'পেমেন্ট যাচাই করা হচ্ছে…'}
                          </h1>
                        </div>
                        <span className="status-pill-warning tabular-nums">
                          <Clock className="w-3.5 h-3.5" />
                          {Math.floor(pollElapsedSec / 60)}:
                          {String(pollElapsedSec % 60).padStart(2, '0')}
                        </span>
                      </div>

                      <div className="p-6 space-y-4">
                        <p className="text-sm text-[#3B4B46] dark:!text-[#D2E2DD]">
                          {pollTimedOut
                            ? '৯০ সেকেন্ডেও PayVerify থেকে স্বয়ংক্রিয় নিশ্চিতকরণ আসেনি। পেমেন্ট সম্পন্ন হয়ে থাকলে নিচের বাটনে চাপ দিয়ে আবার যাচাই করুন অথবা সাপোর্টে যোগাযোগ করুন।'
                            : 'PayVerify থেকে পেমেন্ট নিশ্চিতকরণ অপেক্ষা করা হচ্ছে। প্রতি ৫ সেকেন্ডে স্বয়ংক্রিয়ভাবে যাচাই হচ্ছে।'}
                        </p>

                        {pollTimedOut && (
                          <div
                            data-testid="checkout-return-support-note"
                            className="rounded-xl bg-[#FEF5E3] dark:!bg-[#362B14] border border-[#ECCB82] dark:!border-[#7C5C1E] p-4 space-y-2 text-xs sm:text-sm text-[#7A4B00] dark:!text-[#FCD34D]"
                          >
                            <div className="flex items-center gap-2 font-bold">
                              <Headphones className="w-4 h-4 shrink-0" />
                              <span>সাপোর্ট নোট</span>
                            </div>
                            <p>
                              টাকা কেটে নেওয়া হয়ে থাকলে আপনার অর্ডার রেফারেন্স{' '}
                              {activeReference ? (
                                <span className="font-mono font-bold underline">{activeReference}</span>
                              ) : (
                                'সহ'
                              )}{' '}
                              সাপোর্টে যোগাযোগ করুন।
                            </p>
                            {(validSupportPhone || validSupportEmail) && (
                              <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs font-semibold pt-0.5">
                                {validSupportPhone && <span>ফোন: {validSupportPhone}</span>}
                                {validSupportEmail && <span>ইমেইল: {validSupportEmail}</span>}
                              </div>
                            )}
                          </div>
                        )}

                        <div className="flex flex-wrap items-center gap-3">
                          <button
                            type="button"
                            onClick={pollTimedOut ? handleRetryPolling : () => void checkCheckoutStatus(false)}
                            disabled={statusChecking}
                            data-testid="checkout-recheck-status-btn"
                            className="min-h-[44px] px-5 py-2.5 rounded-xl brand-bg text-white text-sm font-semibold inline-flex items-center gap-2 cursor-pointer disabled:opacity-60"
                          >
                            <RefreshCw className={`w-4 h-4 ${statusChecking ? 'animate-spin' : ''}`} />
                            {pollTimedOut
                              ? 'আবার যাচাই করুন'
                              : statusChecking
                                ? 'যাচাই হচ্ছে...'
                                : 'এখনই যাচাই করুন'}
                          </button>

                          {pollTimedOut && (
                            <button
                              type="button"
                              onClick={handleBackToPlansOrCheckout}
                              className="btn-secondary-teal min-h-[44px] px-4 py-2.5 rounded-xl text-sm font-semibold cursor-pointer"
                            >
                              আবার চেষ্টা করুন
                            </button>
                          )}

                          {activeOrder?.checkoutUrl && (
                            <a
                              href={activeOrder.checkoutUrl}
                              className="btn-secondary-teal min-h-[44px] px-4 py-2.5 rounded-xl text-sm font-semibold inline-flex items-center gap-1.5"
                            >
                              পেমেন্ট পেজ খুলুন
                              <ExternalLink className="w-4 h-4" />
                            </a>
                          )}
                        </div>

                        <div className="pt-3 border-t border-[#EFE7DB] dark:!border-[#24544B] flex flex-wrap items-center justify-between gap-2 text-xs">
                          <button
                            type="button"
                            onClick={onNavigateClaim}
                            className="font-semibold brand-text dark:!text-[#2FBF9B] hover:underline cursor-pointer"
                          >
                            পেমেন্ট করেছেন কিন্তু অ্যাকাউন্ট খোলা হয়নি?
                          </button>
                          <button
                            type="button"
                            onClick={handleBackToPlansOrCheckout}
                            className="font-semibold text-[#5C6B66] dark:!text-[#B9CFC8] hover:underline cursor-pointer"
                          >
                            নতুন অর্ডার করুন
                          </button>
                        </div>
                      </div>
                    </div>
                  )}

                  {/* State: paid_unclaimed -> Create Account / Login on Same Page */}
                  {statusOrder === 'paid_unclaimed' && (
                    <div className="card-surface overflow-hidden" data-testid="guest-checkout-create-account">
                      <div className="card-header-teal px-6 py-4 flex items-center gap-2.5">
                        <CheckCircle2 className="w-5 h-5 text-[#0E6B5C] dark:!text-[#2FBF9B] shrink-0" />
                        <h1 className="text-lg font-bold text-[#1A2E2A] dark:!text-[#F4F7F5]">
                          পেমেন্ট সফল! অ্যাকাউন্ট সক্রিয় করুন
                        </h1>
                      </div>

                      <div className="p-6 space-y-5">
                        {isMerchantSignedIn && currentUserEmail && (
                          <div className="rounded-xl bg-[#EAF6F3] dark:!bg-[#153D31] border border-[#B8E3CD] dark:!border-[#2A7861] p-4 space-y-3">
                            <div className="text-xs sm:text-sm font-semibold text-[#0B564A] dark:!text-[#5EE6B4]">
                              আপনি ইতিমধ্যে {currentUserEmail} অ্যাকাউন্টে লগইন আছেন।
                            </div>
                            <button
                              type="button"
                              disabled={claimBusy}
                              onClick={() => void handleClaimWithSignedInMerchant()}
                              className="w-full min-h-[44px] px-4 py-2.5 rounded-xl brand-bg text-white text-sm font-semibold cursor-pointer disabled:opacity-60"
                            >
                              {claimBusy ? 'সক্রিয় হচ্ছে...' : 'এই অ্যাকাউন্টেই প্ল্যান সক্রিয় করুন'}
                            </button>
                          </div>
                        )}

                        {resolvedExistingAccount && (
                          <div className="rounded-xl bg-[#FEF5E3] dark:!bg-[#362B14] border border-[#ECCB82] dark:!border-[#7C5C1E] px-4 py-3 text-xs sm:text-sm text-[#7A4B00] dark:!text-[#FCD34D]">
                            এই ইমেইলে ইতিমধ্যে একটি অ্যাকাউন্ট রয়েছে — পাসওয়ার্ড দিয়ে লগইন করলেই প্ল্যানটি সেই অ্যাকাউন্টে যুক্ত হবে।
                          </div>
                        )}

                        <div className="grid grid-cols-2 gap-2">
                          <button
                            type="button"
                            onClick={() => setAccountMode('register')}
                            className={`min-h-[40px] rounded-xl text-xs sm:text-sm font-semibold border cursor-pointer ${
                              accountMode === 'register'
                                ? 'bg-[#0E6B5C] text-white border-[#0E6B5C]'
                                : 'bg-white dark:!bg-[#1A3B35] text-[#4E5E59] dark:!text-[#B9CFC8] border-[#DDD2C1] dark:!border-[#24544B]'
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
                                : 'bg-white dark:!bg-[#1A3B35] text-[#4E5E59] dark:!text-[#B9CFC8] border-[#DDD2C1] dark:!border-[#24544B]'
                            }`}
                          >
                            বিদ্যমান অ্যাকাউন্টে লগইন
                          </button>
                        </div>

                        <form onSubmit={handleActivateVerifiedPurchase} className="space-y-4">
                          {/* Locked Email & Mobile */}
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                            <div>
                              <label
                                htmlFor="claim-locked-email"
                                className="flex items-center gap-1.5 text-xs font-semibold text-[#1A2E2A] dark:!text-[#F4F7F5] mb-1"
                              >
                                <Lock className="w-3.5 h-3.5 text-[#0E6B5C] dark:!text-[#2FBF9B]" />
                                ইমেইল
                              </label>
                              <input
                                id="claim-locked-email"
                                type="email"
                                readOnly
                                aria-readonly="true"
                                value={resolvedEmail}
                                className="w-full min-h-[44px] px-3.5 py-2 rounded-xl border bg-[#F3EFE7] dark:!bg-[#0E2723] border-[#DDD2C1] dark:!border-[#24544B] text-sm text-[#1A2E2A] dark:!text-[#F4F7F5] opacity-90 cursor-not-allowed"
                              />
                            </div>
                            <div>
                              <label
                                htmlFor="claim-locked-phone"
                                className="flex items-center gap-1.5 text-xs font-semibold text-[#1A2E2A] dark:!text-[#F4F7F5] mb-1"
                              >
                                <Lock className="w-3.5 h-3.5 text-[#0E6B5C] dark:!text-[#2FBF9B]" />
                                মোবাইল
                              </label>
                              <input
                                id="claim-locked-phone"
                                type="tel"
                                readOnly
                                aria-readonly="true"
                                value={resolvedPhone}
                                className="w-full min-h-[44px] px-3.5 py-2 rounded-xl border bg-[#F3EFE7] dark:!bg-[#0E2723] border-[#DDD2C1] dark:!border-[#24544B] text-sm font-mono text-[#1A2E2A] dark:!text-[#F4F7F5] opacity-90 cursor-not-allowed"
                              />
                            </div>
                          </div>

                          <div>
                            <label
                              htmlFor="activate-password"
                              className="block text-xs sm:text-sm font-semibold text-[#1A2E2A] dark:!text-[#F4F7F5] mb-1"
                            >
                              {accountMode === 'register' ? 'পাসওয়ার্ড সেট করুন' : 'পাসওয়ার্ড'}{' '}
                              <span className="text-[#B42318]">*</span>
                            </label>
                            <input
                              id="activate-password"
                              type="password"
                              required
                              minLength={6}
                              autoComplete={accountMode === 'register' ? 'new-password' : 'current-password'}
                              value={password}
                              onChange={(e) => setPassword(e.target.value)}
                              placeholder="কমপক্ষে ৬ অক্ষর"
                              className="w-full min-h-[44px] px-3.5 py-2.5 rounded-xl border text-sm dark:!bg-[#0E2723] dark:!border-[#24544B] dark:!text-[#F4F7F5]"
                            />
                          </div>

                          {accountMode === 'register' && (
                            <div>
                              <label
                                htmlFor="activate-confirm-password"
                                className="block text-xs sm:text-sm font-semibold text-[#1A2E2A] dark:!text-[#F4F7F5] mb-1"
                              >
                                পাসওয়ার্ড নিশ্চিত করুন <span className="text-[#B42318]">*</span>
                              </label>
                              <input
                                id="activate-confirm-password"
                                type="password"
                                required
                                minLength={6}
                                autoComplete="new-password"
                                value={confirmPassword}
                                onChange={(e) => setConfirmPassword(e.target.value)}
                                placeholder="আবার পাসওয়ার্ড দিন"
                                className="w-full min-h-[44px] px-3.5 py-2.5 rounded-xl border text-sm dark:!bg-[#0E2723] dark:!border-[#24544B] dark:!text-[#F4F7F5]"
                              />
                            </div>
                          )}

                          <button
                            type="submit"
                            disabled={claimBusy}
                            data-testid="guest-checkout-activate-btn"
                            className="w-full min-h-[48px] px-5 py-3 rounded-xl brand-bg text-white font-semibold text-sm inline-flex items-center justify-center gap-2 disabled:opacity-60 cursor-pointer"
                          >
                            <ShieldCheck className="w-4 h-4" />
                            {claimBusy
                              ? 'সক্রিয় হচ্ছে...'
                              : accountMode === 'register'
                                ? 'অ্যাকাউন্ট খুলুন ও প্ল্যান সক্রিয় করুন'
                                : 'লগইন করে প্ল্যান যুক্ত করুন'}
                          </button>
                        </form>
                      </div>
                    </div>
                  )}

                  {/* State: paid (credited & active) */}
                  {statusOrder === 'paid' && (
                    <div className="card-surface overflow-hidden" data-testid="checkout-return-paid">
                      <div className="card-header-teal px-6 py-4 flex items-center gap-2.5">
                        <CheckCircle2 className="w-5 h-5 text-[#0E6B5C] dark:!text-[#2FBF9B]" />
                        <h1 className="text-lg font-bold text-[#1A2E2A] dark:!text-[#F4F7F5]">
                          পেমেন্ট সফল
                        </h1>
                      </div>
                      <div className="p-6 space-y-4">
                        <div className="rounded-xl bg-[#EAF6F3] dark:!bg-[#153D31] border border-[#B8E3CD] dark:!border-[#2A7861] p-4 space-y-1.5">
                          <div className="text-sm font-bold text-[#0B564A] dark:!text-[#5EE6B4]">
                            {activePlanName}
                          </div>
                          {activeSmsCount > 0 && (
                            <div className="text-sm font-semibold text-[#1A2E2A] dark:!text-[#F4F7F5] tabular-nums">
                              +{formatNumber(activeSmsCount)} SMS ক্রেডিট অ্যাকাউন্টে যুক্ত হয়েছে
                            </div>
                          )}
                          {activePriceBdt > 0 && (
                            <div className="text-xs text-[#3B4B46] dark:!text-[#D2E2DD] tabular-nums">
                              পরিশোধিত পরিমাণ: ৳{formatBdtAmount(activePriceBdt)}
                            </div>
                          )}
                        </div>
                        <p className="text-sm text-[#3B4B46] dark:!text-[#D2E2DD]">
                          {resolvedPurchaseType === 'topup' || resolvedPurchaseType === 'package'
                            ? 'আপনার SMS ব্যালেন্স অ্যাকাউন্টে যুক্ত রয়েছে। ড্যাশবোর্ডে প্রবেশ করে ব্যবহার শুরু করুন।'
                            : 'আপনার প্ল্যান ও SMS ব্যালেন্স অ্যাকাউন্টে যুক্ত রয়েছে। ড্যাশবোর্ডে প্রবেশ করে ব্যবহার শুরু করুন।'}
                        </p>
                        <button
                          type="button"
                          onClick={() => {
                            clearStoredCheckoutSession();
                            onOpenLogin();
                          }}
                          data-testid="checkout-paid-dashboard-btn"
                          className="min-h-[46px] px-5 py-2.5 rounded-xl brand-bg text-white text-sm font-semibold inline-flex items-center gap-2 cursor-pointer"
                        >
                          <span>
                            {isMerchantSignedIn ? 'ড্যাশবোর্ডে যান' : 'ড্যাশবোর্ডে লগইন করুন'}
                          </span>
                          <ArrowRight className="w-4 h-4" />
                        </button>
                      </div>
                    </div>
                  )}

                  {/* State: expired / amount_mismatch / refunded */}
                  {(statusOrder === 'expired' ||
                    statusOrder === 'amount_mismatch' ||
                    statusOrder === 'refunded') && (
                    <div className="card-surface overflow-hidden" data-testid="checkout-return-expired">
                      <div className="px-6 py-4 bg-[#FCEAEA] dark:!bg-[#3D1F1F] border-b border-[#F2BDBD] dark:!border-[#863838] flex items-center gap-2.5">
                        <AlertTriangle className="w-5 h-5 text-[#9B1C1C] dark:!text-[#FCA5A5] shrink-0" />
                        <h1 className="text-lg font-bold text-[#9B1C1C] dark:!text-[#FCA5A5]">
                          {statusOrder === 'expired'
                            ? 'সময় শেষ হয়ে গেছে'
                            : statusOrder === 'amount_mismatch'
                              ? 'পেমেন্টের পরিমাণ মেলেনি'
                              : 'পেমেন্টটি রিফান্ড করা হয়েছে'}
                        </h1>
                      </div>
                      <div className="p-6 space-y-4">
                        <p className="text-sm text-[#3B4B46] dark:!text-[#D2E2DD]">
                          {statusOrder === 'expired'
                            ? 'নির্ধারিত সময়ের মধ্যে পেমেন্ট সম্পন্ন না হওয়ায় অর্ডারটি মেয়াদোত্তীর্ণ হয়েছে এবং কোনো প্ল্যান বা ব্যালেন্স চালু হয়নি।'
                            : statusOrder === 'amount_mismatch'
                              ? 'পরিশোধিত টাকার পরিমাণ নির্বাচিত প্ল্যানের মূল্যের সাথে মেলেনি — তাই কোনো প্ল্যান সক্রিয় হয়নি। সহায়তার জন্য সাপোর্টে যোগাযোগ করুন।'
                              : 'এই পেমেন্টটি রিফান্ড করা হয়েছে — এটি থেকে কোনো প্ল্যান সক্রিয় হবে না।'}
                        </p>
                        <div className="flex flex-wrap items-center gap-3">
                          <button
                            type="button"
                            onClick={handleBackToPlansOrCheckout}
                            className="min-h-[44px] px-5 py-2.5 rounded-xl brand-bg text-white text-sm font-semibold inline-flex items-center gap-2 cursor-pointer"
                          >
                            <RefreshCw className="w-4 h-4" />
                            আবার চেষ্টা করুন
                          </button>
                          <button
                            type="button"
                            onClick={onNavigateClaim}
                            className="btn-secondary-teal min-h-[44px] px-4 py-2.5 rounded-xl text-sm font-semibold cursor-pointer"
                          >
                            পেমেন্ট করেছেন কিন্তু অ্যাকাউন্ট খোলা হয়নি?
                          </button>
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        )}
      </main>
    </div>
  );
}
