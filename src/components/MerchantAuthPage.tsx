import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { FirebaseError } from 'firebase/app';
import {
  GoogleAuthProvider,
  linkWithCredential,
  signInWithEmailAndPassword,
  type AuthCredential,
} from 'firebase/auth';
import { ArrowLeft, CheckCircle2, Eye, EyeOff, Info, KeyRound, Link2, ReceiptText } from 'lucide-react';
import {
  ApiUnavailableError,
  getActiveUiLanguage,
  getFriendlyApiErrorMessage,
  isLikelyRawParseOrNetworkError,
  isTestStaticHostingWithoutApi,
} from '../config/apiConfig';
import { merchantAuth } from '../lib/firebase';
import { syncAccountProvidersApi } from '../services/featureService';
import {
  loginGoogleOnly,
  loginOnlyCredentials,
  registerAccount,
  sendPortalPasswordResetEmail,
} from '../services/firestoreService';
import {
  botCheckApi,
  LoginLockoutError,
  loginPrecheckApi,
  recordLoginFailureApi,
  setStoredSessionId,
} from '../services/prompt11Service';
import type { PublicSiteContent } from '../types/models';
import {
  AUTH_FLOW_TIMEOUT_MS,
  AuthTimeoutError,
  evaluatePasswordStrength,
  validateMerchantAuthForm,
  validateOptionalBdPhone,
  withAuthTimeout,
} from '../utils/authFormRules';
import { DEFAULT_PUBLIC_SITE_CONTENT } from '../utils/prompt05Rules';
import { useBrand } from './BrandContext';
import { BrandWordmark } from './BrandWordmark';
import { Modal } from './Modal';
import { OfflineBanner } from './OfflineContext';
import { QuickThemeLangControls } from './PreferenceControls';
import { usePreferences } from './PreferencesContext';

interface MerchantAuthPageProps {
  initialMode: 'login' | 'register' | 'reset';
  initialEmail?: string;
  externalError?: string | null;
  registrationBlockedReason?: string | null;
  publicSiteContent?: PublicSiteContent;
  pendingPlanId?: string | null;
  onClearExternalError?: () => void;
  onRememberEmail?: (email: string) => void;
  onNotifyToast?: (kind: 'success' | 'error', message: string) => void;
  onBeginAuthIntent?: (intent: 'login' | 'register' | 'google') => void;
  onNavigateHome: () => void;
  onNavigateClaim?: () => void;
  onSyncModeUrl: (mode: 'login' | 'register' | 'reset') => void;
}

const DEFAULT_AUTH_LEGAL_EN: Record<'terms' | 'privacy', string> = {
  terms:
    '1. This platform may only be used for legitimate business notifications, order updates, OTP verification, and consented promotional messages.\n\n2. Accounts sending fraudulent, spam, or unlawful messages under Bangladeshi law may be suspended.\n\n3. All SMS messages are sent from standard SIM numbers on connected gateway phones; no brand masking or unrealistic delivery guarantees are implied.\n\n4. Customers are responsible for keeping their API Key, Webhook Secret, and account password secure.',
  privacy:
    '1. We store only the information needed to operate the service (name, email, optional phone, recipient numbers, message logs, and transaction records).\n\n2. API Keys, Webhook Secrets, and device keys are stored hashed or server-encrypted and are never displayed again in plaintext.\n\n3. Your contacts and SMS history stay strictly isolated to your account and are never sold or shared with other customers.\n\n4. You can export your contacts, SMS history, and ledger records from the panel at any time.',
};

export function mapPortalAuthError(error: unknown, language?: 'bn' | 'en'): string {
  const lang = language ?? getActiveUiLanguage();
  const isEn = lang === 'en';

  if (error instanceof AuthTimeoutError) {
    return error.getLocalizedMessage(lang);
  }

  if (error instanceof ApiUnavailableError) {
    return getFriendlyApiErrorMessage(lang);
  }

  if (error instanceof LoginLockoutError) {
    return error.getLocalizedMessage(lang);
  }

  const errObj = error as {
    code?: string;
    errorCode?: string;
    messageBn?: string;
    messageEn?: string;
  } | null;
  const code = String(errObj?.code ?? errObj?.errorCode ?? '');
  const msg = error instanceof Error ? error.message : '';
  const lowerMsg = msg.toLowerCase();

  if (code === 'AUTH_TIMEOUT') {
    return new AuthTimeoutError(lang).getLocalizedMessage(lang);
  }

  if (isEn && typeof errObj?.messageEn === 'string' && errObj.messageEn.trim()) {
    return errObj.messageEn.trim();
  }
  if (!isEn && typeof errObj?.messageBn === 'string' && errObj.messageBn.trim()) {
    return errObj.messageBn.trim();
  }

  if (code === 'auth/email-already-in-use') {
    return isEn
      ? 'An account already exists with this email. Please log in instead.'
      : 'এই ইমেইল দিয়ে আগেই একটি অ্যাকাউন্ট খোলা আছে। অনুগ্রহ করে লগইন করুন।';
  }
  if (
    code === 'auth/account-exists-with-different-credential' ||
    code === 'auth/credential-already-in-use'
  ) {
    return isEn
      ? 'This email is already linked to another sign-in method. Sign in with your existing method first, then link Google or Password from Security settings.'
      : 'এই ইমেইলটি অন্য লগইন পদ্ধতিতে যুক্ত আছে। আগে সেই পদ্ধতিতে লগইন করে নিরাপত্তা সেটিংস থেকে Google বা পাসওয়ার্ড লিংক করুন।';
  }
  if (
    code === 'auth/invalid-credential' ||
    code === 'auth/wrong-password' ||
    code === 'auth/user-not-found' ||
    code === 'auth/invalid-login-credentials'
  ) {
    return isEn ? 'Incorrect email or password.' : 'ইমেইল বা পাসওয়ার্ড সঠিক নয়।';
  }
  if (code === 'auth/missing-password') {
    return isEn ? 'Please enter your password.' : 'পাসওয়ার্ড লিখুন।';
  }
  if (code === 'auth/missing-email') {
    return isEn ? 'Please enter your email address.' : 'ইমেইল ঠিকানা লিখুন।';
  }
  if (code === 'auth/user-disabled') {
    return isEn
      ? 'Your account has been disabled. Please contact support to reactivate it.'
      : 'আপনার অ্যাকাউন্টটি নিষ্ক্রিয় করা হয়েছে। পুনরায় চালু করতে সাপোর্টে যোগাযোগ করুন।';
  }
  if (code === 'auth/invalid-email') {
    return isEn ? 'Please enter a valid email address.' : 'সঠিক ইমেইল ঠিকানা লিখুন।';
  }
  if (code === 'auth/weak-password') {
    return isEn
      ? 'Password must be at least 6 characters.'
      : 'পাসওয়ার্ড কমপক্ষে ৬ অক্ষরের হতে হবে।';
  }
  if (code === 'auth/too-many-requests' || code === 'auth/quota-exceeded') {
    return isEn
      ? 'Too many attempts. Please wait a moment and try again.'
      : 'অনেকবার চেষ্টা করা হয়েছে। কিছুক্ষণ পর আবার চেষ্টা করুন।';
  }
  if (code === 'auth/popup-closed-by-user') {
    return isEn
      ? 'Google sign-in was cancelled. Please try again.'
      : 'Google লগইন সম্পূর্ণ হয়নি। অনুগ্রহ করে আবার চেষ্টা করুন।';
  }
  if (code === 'auth/popup-blocked') {
    return isEn
      ? 'Browser blocked the Google sign-in popup. Please allow popups and try again.'
      : 'ব্রাউজার Google লগইন পপ-আপ ব্লক করেছে। পপ-আপ অনুমতি দিয়ে আবার চেষ্টা করুন।';
  }
  if (code === 'auth/cancelled-popup-request') {
    return isEn
      ? 'Previous Google sign-in request was cancelled. Please try again.'
      : 'আগের Google লগইন অনুরোধটি বাতিল হয়েছে। অনুগ্রহ করে আবার চেষ্টা করুন।';
  }
  if (
    code === 'auth/invalid-api-key' ||
    code === 'auth/app-not-authorized' ||
    code === 'auth/app-deleted' ||
    code === 'auth/configuration-not-found'
  ) {
    return isEn
      ? 'Firebase authentication configuration is invalid or not authorized for this project.'
      : 'Firebase কনফিগারেশন সঠিক নয় অথবা এই প্রোজেক্টের জন্য অনুমোদিত নয়। অনুগ্রহ করে অ্যাডমিনের সাথে যোগাযোগ করুন।';
  }
  if (code === 'auth/unauthorized-domain') {
    return isEn
      ? 'This domain is not authorized for Firebase sign-in.'
      : 'এই ডোমেইনটি Firebase লগইনের জন্য অনুমোদিত নয়।';
  }
  if (code === 'auth/internal-error') {
    return isEn
      ? 'Authentication service encountered an internal error. Please try again.'
      : 'লগইন যাচাইকরণে অভ্যন্তরীণ ত্রুটি হয়েছে। অনুগ্রহ করে আবার চেষ্টা করুন।';
  }
  if (code === 'auth/network-request-failed' || code === 'unavailable') {
    return getFriendlyApiErrorMessage(lang);
  }
  if (code === 'auth/operation-not-allowed') {
    return isEn
      ? 'This sign-in method is not enabled in Firebase Authentication.'
      : 'Firebase Authentication-এ এই লগইন পদ্ধতি চালু করা হয়নি।';
  }
  if (
    code === 'permission-denied' ||
    code === 'PERMISSION_DENIED' ||
    lowerMsg.includes('missing or insufficient permissions') ||
    lowerMsg.includes('permission_denied')
  ) {
    return isEn
      ? 'Permission error while saving your account profile. Please try again shortly or contact support.'
      : 'অ্যাকাউন্টের প্রোফাইল সংরক্ষণে অনুমতি সমস্যা হয়েছে। অনুগ্রহ করে কিছুক্ষণ পর আবার চেষ্টা করুন অথবা সাপোর্টে যোগাযোগ করুন।';
  }
  if (isLikelyRawParseOrNetworkError(msg)) {
    return getFriendlyApiErrorMessage(lang);
  }
  if (msg && !msg.includes('Firebase:') && !msg.startsWith('{')) {
    return msg;
  }
  return isEn
    ? 'Could not complete sign-in. Please try again.'
    : 'লগইন সম্পন্ন হয়নি। অনুগ্রহ করে আবার চেষ্টা করুন।';
}

export function MerchantAuthPage({
  initialMode,
  initialEmail = '',
  externalError = null,
  registrationBlockedReason = null,
  publicSiteContent,
  pendingPlanId = null,
  onClearExternalError,
  onRememberEmail,
  onNotifyToast,
  onBeginAuthIntent,
  onNavigateHome,
  onNavigateClaim,
  onSyncModeUrl,
}: MerchantAuthPageProps) {
  const { edition } = useBrand();
  const { language, tr } = usePreferences();
  const isSingleUser = edition.mode === 'single_user';
  const registrationDisabled = isSingleUser || Boolean(registrationBlockedReason);

  const normalizedInitial =
    registrationDisabled && initialMode === 'register' ? 'login' : initialMode;
  const [mode, setMode] = useState<'login' | 'register' | 'reset'>(normalizedInitial);
  const [name, setName] = useState('');
  const [email, setEmail] = useState(initialEmail);
  const [phone, setPhone] = useState('');
  const [password, setPassword] = useState('');
  const [acceptedTerms, setAcceptedTerms] = useState(false);
  const [honeypot, setHoneypot] = useState('');
  const formLoadedAtRef = useRef<number>(Date.now());
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(externalError);
  const [offerLoginOnExists, setOfferLoginOnExists] = useState(false);
  const [resetSentNotice, setResetSentNotice] = useState<string | null>(null);
  const [pendingGoogleLink, setPendingGoogleLink] = useState<{
    email: string;
    credential: AuthCredential;
  } | null>(null);
  const [pendingLinkPassword, setPendingLinkPassword] = useState('');
  const [attemptedSubmit, setAttemptedSubmit] = useState(false);
  const [touched, setTouched] = useState<{
    name: boolean;
    email: boolean;
    phone: boolean;
    password: boolean;
    terms: boolean;
  }>({
    name: false,
    email: false,
    phone: false,
    password: false,
    terms: false,
  });
  const [legalViewerDoc, setLegalViewerDoc] = useState<'terms' | 'privacy' | null>(null);

  useEffect(() => {
    setMode(registrationDisabled && initialMode === 'register' ? 'login' : initialMode);
  }, [initialMode, registrationDisabled]);

  useEffect(() => {
    if (initialEmail) {
      setEmail(initialEmail);
    }
  }, [initialEmail]);

  useEffect(() => {
    if (externalError) {
      setError(externalError);
      setPassword('');
    }
  }, [externalError]);

  const effectiveMode: 'login' | 'register' | 'reset' =
    registrationDisabled && mode === 'register' ? 'login' : mode;

  const formValidation = useMemo(
    () =>
      validateMerchantAuthForm({
        mode: effectiveMode,
        name,
        email,
        password,
        phone,
        acceptedTerms,
        language,
      }),
    [effectiveMode, name, email, password, phone, acceptedTerms, language]
  );

  const passwordStrength = useMemo(() => evaluatePasswordStrength(password), [password]);

  const switchMode = (next: 'login' | 'register' | 'reset') => {
    const safeNext = registrationDisabled && next === 'register' ? 'login' : next;
    setMode(safeNext);
    setError(null);
    setOfferLoginOnExists(false);
    setResetSentNotice(null);
    setPassword('');
    setAttemptedSubmit(false);
    setTouched({ name: false, email: false, phone: false, password: false, terms: false });
    formLoadedAtRef.current = Date.now();
    onClearExternalError?.();
    onSyncModeUrl(safeNext);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setAttemptedSubmit(true);
    setError(null);
    setOfferLoginOnExists(false);
    setResetSentNotice(null);
    onClearExternalError?.();

    const trimmedEmail = email.trim();
    if (trimmedEmail) {
      onRememberEmail?.(trimmedEmail);
    }

    if (!formValidation.valid) {
      return;
    }

    setSubmitting(true);

    const skipApiPrecheck = isTestStaticHostingWithoutApi();

    try {
      if (effectiveMode === 'reset') {
        await withAuthTimeout(
          (async () => {
            if (!skipApiPrecheck) {
              await botCheckApi({
                website: honeypot,
                formLoadedAtMs: formLoadedAtRef.current,
                language,
              });
            }
            await sendPortalPasswordResetEmail(trimmedEmail, 'merchant');
          })(),
          AUTH_FLOW_TIMEOUT_MS,
          language
        );
        const noticeMsg = tr(
          'এই ইমেইলে অ্যাকাউন্ট থাকলে পাসওয়ার্ড রিসেট লিংক পাঠানো হয়েছে। রিসেটের পর /login পেজে ফিরে আসুন।',
          'If an account exists for this email, a password reset link has been sent. Return to /login after resetting.'
        );
        setResetSentNotice(noticeMsg);
        onNotifyToast?.('success', noticeMsg);
      } else if (effectiveMode === 'register') {
        setStoredSessionId('', 'merchant');
        onBeginAuthIntent?.('register');
        await withAuthTimeout(
          (async () => {
            if (!skipApiPrecheck) {
              await botCheckApi({
                website: honeypot,
                formLoadedAtMs: formLoadedAtRef.current,
                language,
              });
            }
            const phoneCheck = validateOptionalBdPhone(phone);
            await registerAccount(name, trimmedEmail, password, phoneCheck.normalized);
          })(),
          AUTH_FLOW_TIMEOUT_MS,
          language
        );
      } else {
        setStoredSessionId('', 'merchant');
        onBeginAuthIntent?.('login');
        await withAuthTimeout(
          (async () => {
            if (!skipApiPrecheck) {
              await loginPrecheckApi({
                email: trimmedEmail,
                website: honeypot,
                formLoadedAtMs: formLoadedAtRef.current,
                language,
              });
            }
            try {
              await loginOnlyCredentials(trimmedEmail, password, 'merchant');
            } catch (loginErr) {
              if (!skipApiPrecheck) {
                const rec = await recordLoginFailureApi({
                  email: trimmedEmail,
                  portal: 'merchant',
                });
                if (rec.locked && (rec.message || rec.messageEn)) {
                  const lockedMsg =
                    language === 'en'
                      ? rec.messageEn || rec.message || mapPortalAuthError(loginErr, language)
                      : rec.message || rec.messageEn || mapPortalAuthError(loginErr, language);
                  throw new Error(lockedMsg);
                }
              }
              throw loginErr;
            }
          })(),
          AUTH_FLOW_TIMEOUT_MS,
          language
        );
      }
    } catch (err) {
      const code = String((err as { code?: unknown })?.code ?? '');
      const mapped = mapPortalAuthError(err, language);
      setError(mapped);
      setPassword('');
      if (effectiveMode === 'register' && code === 'auth/email-already-in-use') {
        setOfferLoginOnExists(true);
      }
      onNotifyToast?.('error', mapped);
    } finally {
      setSubmitting(false);
    }
  };

  const handleGoogleLogin = async () => {
    setError(null);
    setOfferLoginOnExists(false);
    setResetSentNotice(null);
    setPendingGoogleLink(null);
    setPendingLinkPassword('');
    onClearExternalError?.();
    setStoredSessionId('', 'merchant');
    onBeginAuthIntent?.('google');
    setSubmitting(true);
    try {
      await withAuthTimeout(loginGoogleOnly('merchant'), AUTH_FLOW_TIMEOUT_MS, language);
    } catch (err) {
      const code = String((err as { code?: unknown })?.code ?? '');
      if (code === 'auth/account-exists-with-different-credential') {
        const pendingCred = GoogleAuthProvider.credentialFromError(err as FirebaseError);
        const existingEmail = String(
          (err as { customData?: { email?: string } })?.customData?.email || email.trim()
        )
          .trim()
          .toLowerCase();
        if (pendingCred && existingEmail) {
          setPendingGoogleLink({ email: existingEmail, credential: pendingCred });
          setEmail(existingEmail);
          onRememberEmail?.(existingEmail);
          setError(null);
          return;
        }
      }
      const mapped = mapPortalAuthError(err, language);
      setError(mapped);
      onNotifyToast?.('error', mapped);
    } finally {
      setSubmitting(false);
    }
  };

  const handleConfirmPendingGoogleLink = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!pendingGoogleLink || submitting) return;
    if (pendingLinkPassword.length < 6) {
      setError(tr('আপনার বর্তমান পাসওয়ার্ড লিখুন।', 'Enter your existing account password.'));
      return;
    }
    setError(null);
    setSubmitting(true);
    setStoredSessionId('', 'merchant');
    onBeginAuthIntent?.('google');
    try {
      await withAuthTimeout(
        (async () => {
          const signedIn = await signInWithEmailAndPassword(
            merchantAuth,
            pendingGoogleLink.email,
            pendingLinkPassword
          );
          await linkWithCredential(signedIn.user, pendingGoogleLink.credential);
          await syncAccountProvidersApi('merchant').catch(() => null);
        })(),
        AUTH_FLOW_TIMEOUT_MS,
        language
      );
      setPendingGoogleLink(null);
      setPendingLinkPassword('');
      onNotifyToast?.(
        'success',
        tr(
          'Google অ্যাকাউন্ট একই অ্যাকাউন্টে যুক্ত হয়েছে — এখন থেকে পাসওয়ার্ড বা Google দুটিতেই লগইন করতে পারবেন।',
          'Google linked to your existing account — you can now sign in with either method.'
        )
      );
    } catch (err) {
      const mapped = mapPortalAuthError(err, language);
      setError(mapped);
      setPendingLinkPassword('');
      onNotifyToast?.('error', mapped);
    } finally {
      setSubmitting(false);
    }
  };

  const resolveLegalText = (docType: 'terms' | 'privacy'): string => {
    const raw =
      docType === 'terms'
        ? publicSiteContent?.termsText || DEFAULT_PUBLIC_SITE_CONTENT.termsText
        : publicSiteContent?.privacyText || DEFAULT_PUBLIC_SITE_CONTENT.privacyText;
    if (language === 'en') {
      const defRaw =
        docType === 'terms'
          ? DEFAULT_PUBLIC_SITE_CONTENT.termsText
          : DEFAULT_PUBLIC_SITE_CONTENT.privacyText;
      if (raw.trim() === defRaw.trim()) {
        return DEFAULT_AUTH_LEGAL_EN[docType];
      }
    }
    return raw;
  };

  const showNameError = (touched.name || attemptedSubmit) && formValidation.errors.name;
  const showEmailError = (touched.email || attemptedSubmit) && formValidation.errors.email;
  const showPhoneError = (touched.phone || attemptedSubmit) && formValidation.errors.phone;
  const showPasswordError = (touched.password || attemptedSubmit) && formValidation.errors.password;
  const showTermsError = (touched.terms || attemptedSubmit) && formValidation.errors.terms;

  const strengthColorClass =
    passwordStrength.level === 'strong'
      ? 'bg-[#0E6B5C]'
      : passwordStrength.level === 'medium'
        ? 'bg-[#E9A426]'
        : 'bg-[#C0392B]';

  const strengthTextClass =
    passwordStrength.level === 'strong'
      ? 'text-[#0E6B5C]'
      : passwordStrength.level === 'medium'
        ? 'text-[#A66E0A]'
        : 'text-[#B42318]';

  return (
    <div
      className="min-h-screen page-canvas-warm bg-[#FAF6F0] flex flex-col justify-between px-4 py-6 sm:py-10"
      data-testid="merchant-auth-page"
    >
      <div className="max-w-md w-full mx-auto flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={onNavigateHome}
          className="inline-flex items-center gap-1.5 text-sm font-semibold text-[#5C6B66] hover:text-[#1A2E2A] min-h-[44px] px-2.5 -ml-2 rounded-xl hover:bg-white/70 transition-colors cursor-pointer"
        >
          <ArrowLeft className="w-4 h-4" />
          {tr('হোম পেজে ফিরুন', 'Back to Home')}
        </button>
        <QuickThemeLangControls compact />
      </div>

      <main className="max-w-md w-full mx-auto my-auto py-4 space-y-4">
        <OfflineBanner />
        <div className="card-surface overflow-hidden">
          <div className="card-header-teal px-6 sm:px-8 pt-6 pb-5 text-center space-y-3">
            <div className="flex justify-center">
              <BrandWordmark size="lg" />
            </div>
            <div className="space-y-1.5">
              <h1 className="heading-bn text-2xl sm:text-[26px] font-bold text-[#1A2E2A]">
                {effectiveMode === 'register'
                  ? tr('নতুন মার্চেন্ট অ্যাকাউন্ট', 'Create Merchant Account')
                  : effectiveMode === 'reset'
                    ? tr('পাসওয়ার্ড রিসেট', 'Reset Password')
                    : tr('মার্চেন্ট লগইন', 'Merchant Login')}
              </h1>
              <p className="text-xs sm:text-sm text-[#5C6B66] leading-relaxed">
                {effectiveMode === 'reset'
                  ? tr(
                      'আপনার অ্যাকাউন্টের ইমেইল লিখুন — রিসেট লিংক পাঠানো হবে।',
                      'Enter your account email and we will send a password reset link.'
                    )
                  : isSingleUser
                    ? tr(
                        'শুধুমাত্র অনুমোদিত অ্যাকাউন্টের জন্য SMS ও API ড্যাশবোর্ড লগইন।',
                        'SMS & API dashboard login for authorized accounts only.'
                      )
                    : tr(
                        'মার্চেন্ট ও কাস্টমার অ্যাকাউন্টে লগইন করে SMS, API ও ডেলিভারি রিপোর্ট পরিচালনা করুন।',
                        'Sign in to manage SMS sending, API keys, and delivery reports.'
                      )}
              </p>
            </div>
          </div>

          <div className="p-6 sm:p-8 space-y-5">
            {pendingPlanId && (
              <div
                role="status"
                data-testid="merchant-auth-plan-notice"
                className="rounded-xl bg-[#EAF4F2] border border-[#BBDAD3] px-3.5 py-3 flex items-start gap-2.5 text-xs text-[#0E564A]"
              >
                <Info className="w-4 h-4 shrink-0 mt-0.5 text-[#0E6B5C]" />
                <p className="leading-relaxed font-medium">
                  {tr(
                    'প্ল্যানটি কিনতে লগইন অথবা নতুন অ্যাকাউন্ট তৈরি করুন — লগইন সম্পন্ন হলেই সরাসরি PayVerify পেমেন্ট পেজে নিয়ে যাওয়া হবে।',
                    'Sign in or create an account to buy this plan — you will continue straight to PayVerify payment afterwards.'
                  )}
                </p>
              </div>
            )}

            {(isSingleUser || registrationBlockedReason) && effectiveMode !== 'reset' && (
              <div
                role="status"
                data-testid="single-user-registration-off-notice"
                className="rounded-xl bg-[#FFF8EB] border border-[#F3D79B] px-3.5 py-3 flex items-start gap-2.5 text-xs text-[#7A4F00]"
              >
                <Info className="w-4 h-4 shrink-0 mt-0.5" />
                <p className="leading-relaxed">
                  {isSingleUser
                    ? tr(
                        'Single-User মোড সক্রিয় রয়েছে — নতুন পাবলিক রেজিস্ট্রেশন বন্ধ আছে এবং শুধুমাত্র মালিক লগইন করতে পারবেন।',
                        'Single-User mode is active — public registration is disabled and only the owner can sign in.'
                      )
                    : registrationBlockedReason}
                </p>
              </div>
            )}

            {!registrationDisabled && effectiveMode !== 'reset' && (
              <div className="grid grid-cols-2 gap-1 p-1 rounded-xl bg-[#F5EFE5] dark:!bg-[#0B1F1C] border border-[#E6DDD0]">
                <button
                  type="button"
                  onClick={() => switchMode('login')}
                  className={`min-h-[42px] rounded-lg text-sm font-semibold transition-all cursor-pointer ${
                    effectiveMode === 'login'
                      ? 'bg-white dark:!bg-[#1A3B35] brand-text shadow-xs border border-[#E6DDD0]/80 dark:border-[#2FBF9B]/45'
                      : 'text-[#5C6B66] hover:text-[#1A2E2A]'
                  }`}
                >
                  {tr('লগইন', 'Login')}
                </button>
                <button
                  type="button"
                  onClick={() => switchMode('register')}
                  className={`min-h-[42px] rounded-lg text-sm font-semibold transition-all cursor-pointer ${
                    effectiveMode === 'register'
                      ? 'bg-white dark:!bg-[#1A3B35] brand-text shadow-xs border border-[#E6DDD0]/80 dark:border-[#2FBF9B]/45'
                      : 'text-[#5C6B66] hover:text-[#1A2E2A]'
                  }`}
                >
                  {tr('রেজিস্ট্রেশন', 'Register')}
                </button>
              </div>
            )}

          <form onSubmit={handleSubmit} className="space-y-4" noValidate>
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

            {effectiveMode === 'register' && (
              <div className="space-y-1.5">
                <label htmlFor="merchant-name" className="block text-sm font-medium text-[#2A3A35]">
                  {tr('আপনার নাম', 'Your Name')} <span className="text-[#B42318]">*</span>
                </label>
                <input
                  id="merchant-name"
                  type="text"
                  value={name}
                  onChange={(e) => {
                    setName(e.target.value);
                    if (error) setError(null);
                    if (offerLoginOnExists) setOfferLoginOnExists(false);
                    onClearExternalError?.();
                    if (!touched.name) setTouched((t) => ({ ...t, name: true }));
                  }}
                  onBlur={() => setTouched((t) => ({ ...t, name: true }))}
                  placeholder={tr('যেমন: রাফি আহমেদ', 'e.g. Rafi Ahmed')}
                  maxLength={100}
                  required
                  aria-invalid={Boolean(showNameError)}
                  className={`w-full min-h-[44px] px-3.5 py-2.5 rounded-xl bg-white border text-[15px] text-[#1A2421] focus:outline-none ${
                    showNameError
                      ? 'border-[#C0392B] focus:border-[#C0392B]'
                      : 'border-[#D8D1C5] focus:border-[var(--brand-primary)]'
                  }`}
                />
                {showNameError && (
                  <p className="text-xs text-[#B42318]" data-testid="merchant-name-error">
                    {showNameError}
                  </p>
                )}
              </div>
            )}

            <div className="space-y-1.5">
              <label htmlFor="merchant-email" className="block text-sm font-medium text-[#2A3A35]">
                {tr('ইমেইল', 'Email')} <span className="text-[#B42318]">*</span>
              </label>
              <input
                id="merchant-email"
                type="email"
                value={email}
                onChange={(e) => {
                  setEmail(e.target.value);
                  if (error) setError(null);
                  if (offerLoginOnExists) setOfferLoginOnExists(false);
                  if (resetSentNotice) setResetSentNotice(null);
                  onClearExternalError?.();
                  if (!touched.email) setTouched((t) => ({ ...t, email: true }));
                }}
                onBlur={() => setTouched((t) => ({ ...t, email: true }))}
                placeholder="merchant@example.com"
                maxLength={160}
                required
                autoComplete="email"
                aria-invalid={Boolean(showEmailError)}
                className={`w-full min-h-[44px] px-3.5 py-2.5 rounded-xl bg-white border text-[15px] text-[#1A2421] focus:outline-none ${
                  showEmailError
                    ? 'border-[#C0392B] focus:border-[#C0392B]'
                    : 'border-[#D8D1C5] focus:border-[var(--brand-primary)]'
                }`}
              />
              {showEmailError && (
                <p className="text-xs text-[#B42318]" data-testid="merchant-email-error">
                  {showEmailError}
                </p>
              )}
            </div>

            {effectiveMode === 'register' && (
              <div className="space-y-1.5">
                <label htmlFor="merchant-phone" className="block text-sm font-medium text-[#2A3A35]">
                  {tr('মোবাইল নম্বর', 'Mobile Number')}{' '}
                  <span className="text-xs font-normal text-[#6B7A75]">
                    ({tr('ঐচ্ছিক', 'Optional')})
                  </span>
                </label>
                <input
                  id="merchant-phone"
                  type="tel"
                  value={phone}
                  onChange={(e) => {
                    setPhone(e.target.value);
                    if (error) setError(null);
                    onClearExternalError?.();
                    if (!touched.phone) setTouched((t) => ({ ...t, phone: true }));
                  }}
                  onBlur={() => setTouched((t) => ({ ...t, phone: true }))}
                  placeholder="01712345678"
                  maxLength={20}
                  autoComplete="tel"
                  aria-invalid={Boolean(showPhoneError)}
                  className={`w-full min-h-[44px] px-3.5 py-2.5 rounded-xl bg-white border text-[15px] text-[#1A2421] tabular-nums focus:outline-none ${
                    showPhoneError
                      ? 'border-[#C0392B] focus:border-[#C0392B]'
                      : 'border-[#D8D1C5] focus:border-[var(--brand-primary)]'
                  }`}
                />
                {showPhoneError && (
                  <p className="text-xs text-[#B42318]" data-testid="merchant-phone-error">
                    {showPhoneError}
                  </p>
                )}
              </div>
            )}

            {effectiveMode !== 'reset' && (
              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <label
                    htmlFor="merchant-password"
                    className="block text-sm font-medium text-[#2A3A35]"
                  >
                    {tr('পাসওয়ার্ড', 'Password')} <span className="text-[#B42318]">*</span>
                  </label>
                  {effectiveMode === 'login' && (
                    <button
                      type="button"
                      onClick={() => switchMode('reset')}
                      className="text-xs font-medium brand-text hover:underline cursor-pointer"
                    >
                      {tr('পাসওয়ার্ড ভুলে গেছেন?', 'Forgot password?')}
                    </button>
                  )}
                </div>
                <div className="relative">
                  <input
                    id="merchant-password"
                    type={showPassword ? 'text' : 'password'}
                    value={password}
                    onChange={(e) => {
                      setPassword(e.target.value);
                      if (error) setError(null);
                      if (offerLoginOnExists) setOfferLoginOnExists(false);
                      onClearExternalError?.();
                      if (!touched.password) setTouched((t) => ({ ...t, password: true }));
                    }}
                    onBlur={() => setTouched((t) => ({ ...t, password: true }))}
                    placeholder={tr('কমপক্ষে ৬ অক্ষর', 'At least 6 characters')}
                    minLength={6}
                    required
                    autoComplete={effectiveMode === 'login' ? 'current-password' : 'new-password'}
                    aria-invalid={Boolean(showPasswordError)}
                    className={`w-full min-h-[44px] pl-3.5 pr-11 py-2.5 rounded-xl bg-white border text-[15px] text-[#1A2421] focus:outline-none ${
                      showPasswordError
                        ? 'border-[#C0392B] focus:border-[#C0392B]'
                        : 'border-[#D8D1C5] focus:border-[var(--brand-primary)]'
                    }`}
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((v) => !v)}
                    aria-label={
                      showPassword
                        ? tr('পাসওয়ার্ড লুকান', 'Hide password')
                        : tr('পাসওয়ার্ড দেখুন', 'Show password')
                    }
                    data-testid="merchant-password-toggle"
                    className="absolute right-1.5 top-1/2 -translate-y-1/2 min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg text-[#5A6A65] hover:text-[#1A2421] cursor-pointer"
                  >
                    {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>

                {showPasswordError && (
                  <p className="text-xs text-[#B42318]" data-testid="merchant-password-error">
                    {showPasswordError}
                  </p>
                )}

                {effectiveMode === 'register' && password.length > 0 && (
                  <div className="space-y-1 pt-0.5" data-testid="password-strength-indicator">
                    <div className="grid grid-cols-3 gap-1.5">
                      <div className={`h-1.5 rounded-full ${strengthColorClass}`} />
                      <div
                        className={`h-1.5 rounded-full ${
                          passwordStrength.level === 'medium' || passwordStrength.level === 'strong'
                            ? strengthColorClass
                            : 'bg-[#E6EFEA]'
                        }`}
                      />
                      <div
                        className={`h-1.5 rounded-full ${
                          passwordStrength.level === 'strong' ? strengthColorClass : 'bg-[#E6EFEA]'
                        }`}
                      />
                    </div>
                    <p className="text-[11px] text-[#5A6A65]">
                      {tr('পাসওয়ার্ডের শক্তি:', 'Password strength:')}{' '}
                      <span className={`font-semibold ${strengthTextClass}`}>
                        {language === 'en' ? passwordStrength.labelEn : passwordStrength.labelBn}
                      </span>
                    </p>
                  </div>
                )}
              </div>
            )}

            {effectiveMode === 'register' && (
              <div className="space-y-1.5">
                <label className="flex items-start gap-2.5 text-xs text-[#3B4B46] leading-relaxed cursor-pointer">
                  <input
                    type="checkbox"
                    checked={acceptedTerms}
                    onChange={(e) => {
                      setAcceptedTerms(e.target.checked);
                      if (error) setError(null);
                      onClearExternalError?.();
                      setTouched((t) => ({ ...t, terms: true }));
                    }}
                    data-testid="merchant-terms-checkbox"
                    className="mt-0.5 w-4 h-4 rounded accent-[var(--brand-primary)] shrink-0 cursor-pointer"
                  />
                  <span>
                    {language === 'en' ? (
                      <>
                        I agree to the{' '}
                        <button
                          type="button"
                          onClick={() => setLegalViewerDoc('terms')}
                          className="font-semibold brand-text hover:underline cursor-pointer"
                        >
                          Terms of Service
                        </button>{' '}
                        and{' '}
                        <button
                          type="button"
                          onClick={() => setLegalViewerDoc('privacy')}
                          className="font-semibold brand-text hover:underline cursor-pointer"
                        >
                          Privacy Policy
                        </button>
                        .
                      </>
                    ) : (
                      <>
                        আমি{' '}
                        <button
                          type="button"
                          onClick={() => setLegalViewerDoc('terms')}
                          className="font-semibold brand-text hover:underline cursor-pointer"
                        >
                          ব্যবহারের শর্তাবলী
                        </button>{' '}
                        এবং{' '}
                        <button
                          type="button"
                          onClick={() => setLegalViewerDoc('privacy')}
                          className="font-semibold brand-text hover:underline cursor-pointer"
                        >
                          গোপনীয়তা নীতি
                        </button>{' '}
                        মেনে নিচ্ছি।
                      </>
                    )}
                  </span>
                </label>
                {showTermsError && (
                  <p className="text-xs text-[#B42318]" data-testid="merchant-terms-error">
                    {showTermsError}
                  </p>
                )}
              </div>
            )}

            {error && (
              <div
                role="alert"
                data-testid="merchant-auth-error"
                className="rounded-xl bg-[#FDF2F2] border border-[#F5C6C6] px-3.5 py-3 text-sm text-[#9B1C1C] leading-relaxed space-y-2"
              >
                <p>{error}</p>
                {offerLoginOnExists && effectiveMode === 'register' && (
                  <button
                    type="button"
                    onClick={() => switchMode('login')}
                    data-testid="merchant-switch-to-login-btn"
                    className="inline-flex items-center justify-center min-h-[36px] px-3.5 py-1.5 rounded-lg bg-[#0E6B5C] text-white text-xs font-semibold hover:bg-[#0B564A] transition-colors cursor-pointer"
                  >
                    {tr('এই ইমেইল দিয়ে লগইন করুন', 'Log in with this email')}
                  </button>
                )}
              </div>
            )}

            {resetSentNotice && (
              <div
                role="status"
                data-testid="merchant-reset-sent"
                className="rounded-xl bg-[#ECF7F4] border border-[#B8E2D7] px-3.5 py-3 flex items-start gap-2 text-sm text-[#0A5247] leading-relaxed"
              >
                <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{resetSentNotice}</span>
              </div>
            )}

            <button
              type="submit"
              disabled={submitting || !formValidation.valid}
              data-testid="merchant-auth-submit"
              className="w-full min-h-[46px] px-4 py-2.5 rounded-xl brand-bg text-white font-semibold text-[15px] disabled:opacity-50 disabled:cursor-not-allowed transition-colors cursor-pointer"
            >
              {submitting
                ? tr('অপেক্ষা করুন...', 'Please wait...')
                : effectiveMode === 'reset'
                  ? tr('রিসেট লিংক পাঠান', 'Send Reset Link')
                  : effectiveMode === 'register'
                    ? tr('অ্যাকাউন্ট তৈরি করুন', 'Create Account')
                    : tr('লগইন', 'Login')}
            </button>

            {effectiveMode === 'reset' ? (
              <button
                type="button"
                onClick={() => switchMode('login')}
                className="btn-secondary-teal w-full min-h-[44px] px-4 py-2 rounded-xl text-sm font-semibold inline-flex items-center justify-center gap-2 cursor-pointer"
              >
                <KeyRound className="w-4 h-4" />
                {tr('লগইন পেজে ফিরে যান', 'Back to Login')}
              </button>
            ) : (
              <>
                {effectiveMode === 'register' && !isSingleUser && (
                  <p className="text-xs text-[#5C6B66] text-center leading-relaxed">
                    {tr(
                      'নতুন মার্চেন্ট অ্যাকাউন্ট ০ SMS ব্যালেন্স নিয়ে শুরু হবে।',
                      'New merchant accounts start with 0 SMS balance.'
                    )}
                  </p>
                )}

                <div className="relative py-1">
                  <div className="absolute inset-0 flex items-center">
                    <div className="w-full border-t border-[#ECE5DA]" />
                  </div>
                  <div className="relative flex justify-center text-xs">
                    <span className="bg-white px-2.5 text-[#5C6B66]">
                      {tr('অথবা', 'or')}
                    </span>
                  </div>
                </div>

                <button
                  type="button"
                  disabled={submitting}
                  onClick={handleGoogleLogin}
                  className="btn-secondary-teal w-full min-h-[44px] px-4 py-2.5 rounded-xl font-semibold text-sm disabled:opacity-60 transition-colors cursor-pointer"
                >
                  {tr('Google দিয়ে চালিয়ে যান', 'Continue with Google')}
                </button>

                {onNavigateClaim && (
                  <div className="pt-1 text-center">
                    <button
                      type="button"
                      onClick={onNavigateClaim}
                      data-testid="merchant-auth-claim-link"
                      className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#0E6B5C] hover:underline cursor-pointer"
                    >
                      <ReceiptText className="w-3.5 h-3.5" />
                      {tr(
                        'পেমেন্ট করেছি, অ্যাকাউন্ট পাইনি? এখানে ক্লেইম করুন',
                        'Paid already but no account? Claim here'
                      )}
                    </button>
                  </div>
                )}
              </>
            )}
          </form>

          {pendingGoogleLink && (
            <form
              onSubmit={handleConfirmPendingGoogleLink}
              data-testid="pending-google-link-box"
              className="rounded-2xl bg-[#FFFDF8] border-2 border-[#E9A426] p-4 space-y-3"
            >
              <div className="flex items-start gap-2 text-[#122622]">
                <Link2 className="w-4 h-4 text-[#0E6B5C] shrink-0 mt-0.5" />
                <div className="space-y-1 text-xs leading-relaxed">
                  <p className="font-bold text-sm text-[#122622]">
                    {tr(
                      'একই ইমেইলে অ্যাকাউন্ট পাওয়া গেছে — Google যুক্ত করুন',
                      'Existing Account Found — Link Google Once'
                    )}
                  </p>
                  <p className="text-[#4E5E59]">
                    {tr(
                      `${pendingGoogleLink.email} ইমেইলে আগে থেকেই পাসওয়ার্ড অ্যাকাউন্ট আছে। নিরাপত্তার জন্য একবার পাসওয়ার্ড নিশ্চিত করুন — Google স্বয়ংক্রিয়ভাবে এই একই অ্যাকাউন্টে (ওয়ালেট, প্ল্যান ও API key সহ) যুক্ত হয়ে যাবে।`,
                      `${pendingGoogleLink.email} already has a password account. Confirm your password once to automatically link Google to the exact same account.`
                    )}
                  </p>
                </div>
              </div>
              <input
                type="password"
                value={pendingLinkPassword}
                onChange={(e) => setPendingLinkPassword(e.target.value)}
                placeholder={tr('আপনার বর্তমান পাসওয়ার্ড লিখুন', 'Enter your existing password')}
                minLength={6}
                required
                data-testid="pending-google-link-password"
                className="w-full min-h-[42px] px-3.5 py-2 rounded-xl bg-white border border-[#D8D1C5] text-sm text-[#122622]"
              />
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="submit"
                  disabled={submitting}
                  data-testid="pending-google-link-submit"
                  className="min-h-[40px] px-4 py-2 rounded-xl bg-[#0E6B5C] hover:bg-[#0B564A] text-white text-xs font-semibold cursor-pointer disabled:opacity-60"
                >
                  {submitting
                    ? tr('লিংক করা হচ্ছে...', 'Linking...')
                    : tr('পাসওয়ার্ড নিশ্চিত করে Google যুক্ত করুন', 'Confirm Password & Link Google')}
                </button>
                <button
                  type="button"
                  disabled={submitting}
                  onClick={() => {
                    setPendingGoogleLink(null);
                    setPendingLinkPassword('');
                  }}
                  className="min-h-[40px] px-3 py-2 rounded-xl border border-[#D8D1C5] bg-white text-xs font-semibold text-[#5A6A65] cursor-pointer"
                >
                  {tr('বাতিল', 'Cancel')}
                </button>
              </div>
            </form>
          )}
          </div>
        </div>
      </main>

      <div className="h-6" />

      <Modal
        open={Boolean(legalViewerDoc)}
        title={
          legalViewerDoc === 'terms'
            ? tr('ব্যবহারের শর্তাবলী', 'Terms of Service')
            : tr('গোপনীয়তা নীতি', 'Privacy Policy')
        }
        onClose={() => setLegalViewerDoc(null)}
        maxWidthClass="max-w-xl"
      >
        {legalViewerDoc && (
          <div className="space-y-4">
            <div className="whitespace-pre-line text-sm text-[#2A3A35] leading-relaxed max-h-[60vh] overflow-y-auto pr-1">
              {resolveLegalText(legalViewerDoc)}
            </div>
            <div className="flex justify-end pt-2">
              <button
                type="button"
                onClick={() => setLegalViewerDoc(null)}
                className="min-h-[42px] px-5 py-2 rounded-xl border border-[#D8D1C5] text-sm font-semibold text-[#122622] hover:bg-[#FAF6F0] cursor-pointer"
              >
                {tr('বন্ধ করুন', 'Close')}
              </button>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}
