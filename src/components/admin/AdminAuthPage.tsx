import React, { useEffect, useMemo, useRef, useState } from 'react';
import { CheckCircle2, Clock, Eye, EyeOff, KeyRound, ShieldAlert, ShieldCheck } from 'lucide-react';
import { isTestStaticHostingWithoutApi } from '../../config/apiConfig';
import {
  logAdminPortalAuthAttempt,
  loginGoogleOnly,
  loginOnlyCredentials,
  sendPortalPasswordResetEmail,
} from '../../services/firestoreService';
import {
  botCheckApi,
  LoginLockoutError,
  loginPrecheckApi,
  recordLoginFailureApi,
  setStoredSessionId,
} from '../../services/prompt11Service';
import { validateAdminAuthForm } from '../../utils/authFormRules';
import { BrandWordmark } from '../BrandWordmark';
import { mapPortalAuthError } from '../MerchantAuthPage';
import { OfflineBanner } from '../OfflineContext';
import { QuickThemeLangControls } from '../PreferenceControls';
import { usePreferences } from '../PreferencesContext';

interface AdminAuthPageProps {
  initialMode: 'login' | 'reset';
  externalError?: string | null;
  onClearExternalError?: () => void;
  onSyncModeUrl: (mode: 'login' | 'reset') => void;
}

interface LockoutNoticeState {
  messageBn: string;
  messageEn: string;
  remainingSec: number;
}

function formatRemainingWait(remainingSec: number, language: 'bn' | 'en'): string {
  const safeSec = Math.max(0, Math.ceil(remainingSec));
  if (safeSec <= 0) return '';
  if (safeSec >= 60) {
    const mins = Math.floor(safeSec / 60);
    const secs = safeSec % 60;
    if (language === 'en') {
      return secs > 0 ? `${mins}m ${secs}s remaining` : `${mins} minute(s) remaining`;
    }
    return secs > 0 ? `আনুমানিক ${mins} মিনিট ${secs} সেকেন্ড বাকি` : `আনুমানিক ${mins} মিনিট বাকি`;
  }
  return language === 'en' ? `${safeSec}s remaining` : `আনুমানিক ${safeSec} সেকেন্ড বাকি`;
}

export function AdminAuthPage({
  initialMode,
  externalError = null,
  onClearExternalError,
  onSyncModeUrl,
}: AdminAuthPageProps) {
  const { language, tr } = usePreferences();
  const [mode, setMode] = useState<'login' | 'reset'>(initialMode);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [honeypot, setHoneypot] = useState('');
  const formLoadedAtRef = useRef<number>(Date.now());
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(externalError);
  const [lockoutNotice, setLockoutNotice] = useState<LockoutNoticeState | null>(null);
  const [resetSentNotice, setResetSentNotice] = useState<string | null>(null);
  const [attemptedSubmit, setAttemptedSubmit] = useState(false);
  const [touched, setTouched] = useState<{ email: boolean; password: boolean }>({
    email: false,
    password: false,
  });

  useEffect(() => {
    setMode(initialMode);
  }, [initialMode]);

  useEffect(() => {
    if (externalError) {
      setError(externalError);
    }
  }, [externalError]);

  useEffect(() => {
    if (!lockoutNotice || lockoutNotice.remainingSec <= 0) return;
    const timer = window.setInterval(() => {
      setLockoutNotice((prev) => {
        if (!prev) return null;
        if (prev.remainingSec <= 1) return null;
        return { ...prev, remainingSec: prev.remainingSec - 1 };
      });
    }, 1000);
    return () => window.clearInterval(timer);
  }, [lockoutNotice !== null && lockoutNotice.remainingSec > 0]);

  const formValidation = useMemo(
    () =>
      validateAdminAuthForm({
        mode,
        email,
        password,
        language,
      }),
    [mode, email, password, language]
  );

  const isLockedActive = Boolean(lockoutNotice && lockoutNotice.remainingSec > 0);
  const showEmailError = (touched.email || attemptedSubmit) && formValidation.errors.email;
  const showPasswordError = (touched.password || attemptedSubmit) && formValidation.errors.password;

  const switchMode = (next: 'login' | 'reset') => {
    setMode(next);
    setError(null);
    setLockoutNotice(null);
    setResetSentNotice(null);
    setAttemptedSubmit(false);
    setTouched({ email: false, password: false });
    formLoadedAtRef.current = Date.now();
    onClearExternalError?.();
    onSyncModeUrl(next);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setAttemptedSubmit(true);
    setError(null);
    setResetSentNotice(null);
    onClearExternalError?.();

    if (!formValidation.valid || isLockedActive) {
      return;
    }

    setSubmitting(true);

    try {
      const skipApiPrecheck = isTestStaticHostingWithoutApi();
      if (mode === 'reset') {
        if (!skipApiPrecheck) {
          await botCheckApi({
            website: honeypot,
            formLoadedAtMs: formLoadedAtRef.current,
            language,
          });
        }
        await sendPortalPasswordResetEmail(email, 'admin');
        setResetSentNotice(
          tr(
            'এই ইমেইলে অ্যাডমিন অ্যাকাউন্ট থাকলে পাসওয়ার্ড রিসেট লিংক পাঠানো হয়েছে। রিসেটের পর /admin পেজে ফিরে আসুন।',
            'If an admin account exists for this email, a password reset link has been sent. Return to /admin after resetting.'
          )
        );
      } else {
        if (!skipApiPrecheck) {
          await loginPrecheckApi({
            email: email.trim(),
            website: honeypot,
            formLoadedAtMs: formLoadedAtRef.current,
            language,
          });
        }
        setStoredSessionId('', 'admin');
        setLockoutNotice(null);
        try {
          await loginOnlyCredentials(email, password, 'admin');
        } catch (loginErr) {
          if (!skipApiPrecheck) {
            const rec = await recordLoginFailureApi({
              email: email.trim(),
              portal: 'admin',
            });
            if (rec.locked && (rec.message || rec.messageEn)) {
              const msgBn =
                rec.message ||
                'একাধিকবার ব্যর্থ লগইন চেষ্টার কারণে সাময়িকভাবে বিরতি দেওয়া হয়েছে। কিছুক্ষণ পর আবার চেষ্টা করুন।';
              const msgEn =
                rec.messageEn ||
                'Too many failed sign-in attempts. Please wait a moment and try again.';
              setLockoutNotice({
                messageBn: msgBn,
                messageEn: msgEn,
                remainingSec: Math.max(0, Number(rec.retryAfterSec || 0)),
              });
              setError(null);
              void logAdminPortalAuthAttempt({
                outcome: 'failed',
                email: email.trim(),
                reasonBn: msgBn,
              });
              return;
            }
          }
          const msg = mapPortalAuthError(loginErr, language);
          setError(msg);
          void logAdminPortalAuthAttempt({
            outcome: 'failed',
            email: email.trim(),
            reasonBn: mapPortalAuthError(loginErr, 'bn'),
          });
          return;
        }
      }
    } catch (err) {
      if (err instanceof LoginLockoutError) {
        setLockoutNotice({
          messageBn: err.messageBn,
          messageEn: err.messageEn,
          remainingSec: err.retryAfterSec,
        });
        setError(null);
        if (mode === 'login') {
          void logAdminPortalAuthAttempt({
            outcome: 'failed',
            email: email.trim(),
            reasonBn: err.messageBn,
          });
        }
      } else {
        const msg = mapPortalAuthError(err, language);
        setError(msg);
        if (mode === 'login') {
          void logAdminPortalAuthAttempt({
            outcome: 'failed',
            email: email.trim(),
            reasonBn: mapPortalAuthError(err, 'bn'),
          });
        }
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleGoogleAdminLogin = async () => {
    setError(null);
    setResetSentNotice(null);
    onClearExternalError?.();
    if (isLockedActive) return;
    setStoredSessionId('', 'admin');
    setSubmitting(true);

    try {
      await loginGoogleOnly('admin');
    } catch (err) {
      const msg = mapPortalAuthError(err, language);
      setError(msg);
      void logAdminPortalAuthAttempt({
        outcome: 'failed',
        email: email.trim() || undefined,
        reasonBn: mapPortalAuthError(err, 'bn'),
      });
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="min-h-screen flex flex-col justify-center px-4 py-8 sm:py-12 bg-gradient-to-br from-[#094D42] to-[#0E6B5C] dark:from-[#061311] dark:via-[#0B1F1C] dark:to-[#0E2F29]"
      data-testid="admin-auth-page"
    >
      <div className="max-w-md w-full mx-auto mb-4 flex justify-end">
        <QuickThemeLangControls variant="inverted" />
      </div>
      <main className="max-w-md w-full mx-auto space-y-4">
        <OfflineBanner />
        <div className="card-surface overflow-hidden shadow-2xl">
          <div className="card-header-marigold px-6 sm:px-8 pt-6 pb-5 text-center space-y-3">
            <div className="flex justify-center">
              <span className="marigold-badge inline-flex items-center gap-1.5 rounded-xl px-3 py-1 text-xs font-bold">
                <ShieldCheck className="w-3.5 h-3.5" />
                {tr('অ্যাডমিন পোর্টাল', 'Admin Portal')}
              </span>
            </div>

            <div className="flex justify-center">
              <BrandWordmark size="md" />
            </div>

            <div className="space-y-1">
              <h1 className="heading-bn text-2xl sm:text-[26px] font-bold text-[#1A2E2A]">
                {mode === 'reset'
                  ? tr('অ্যাডমিন পাসওয়ার্ড রিসেট', 'Admin Password Reset')
                  : tr('অ্যাডমিন পোর্টাল লগইন', 'Admin Portal Login')}
              </h1>
              <p className="text-xs sm:text-sm text-[#5C6B66] leading-relaxed">
                {mode === 'reset'
                  ? tr(
                      'অ্যাডমিন বা আমন্ত্রিত স্টাফ ইমেইল লিখুন — রিসেট লিংক পাঠানো হবে।',
                      'Enter your admin or invited staff email to receive a reset link.'
                    )
                  : tr(
                      'মালিক ও আমন্ত্রিত অ্যাডমিন স্টাফদের নির্ধারিত পোর্টাল।',
                      'Dedicated portal for the owner and authorized admin staff.'
                    )}
              </p>
            </div>
          </div>

          <div className="p-6 sm:p-8">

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
            <div className="space-y-1.5">
              <label htmlFor="admin-email" className="block text-sm font-medium text-[#2A3A35]">
                {tr('অ্যাডমিন ইমেইল', 'Admin Email')} <span className="text-[#B42318]">*</span>
              </label>
              <input
                id="admin-email"
                type="email"
                value={email}
                onChange={(e) => {
                  setEmail(e.target.value);
                  if (!touched.email) setTouched((t) => ({ ...t, email: true }));
                }}
                onBlur={() => setTouched((t) => ({ ...t, email: true }))}
                placeholder="admin@domain.com"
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
                <p className="text-xs text-[#B42318]" data-testid="admin-email-error">
                  {showEmailError}
                </p>
              )}
            </div>

            {mode === 'login' && (
              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <label
                    htmlFor="admin-password"
                    className="block text-sm font-medium text-[#2A3A35]"
                  >
                    {tr('পাসওয়ার্ড', 'Password')} <span className="text-[#B42318]">*</span>
                  </label>
                  <button
                    type="button"
                    onClick={() => switchMode('reset')}
                    className="text-xs font-medium brand-text hover:underline cursor-pointer"
                  >
                    {tr('পাসওয়ার্ড ভুলে গেছেন?', 'Forgot password?')}
                  </button>
                </div>
                <div className="relative">
                  <input
                    id="admin-password"
                    type={showPassword ? 'text' : 'password'}
                    value={password}
                    onChange={(e) => {
                      setPassword(e.target.value);
                      if (!touched.password) setTouched((t) => ({ ...t, password: true }));
                    }}
                    onBlur={() => setTouched((t) => ({ ...t, password: true }))}
                    placeholder={tr('পাসওয়ার্ড লিখুন', 'Enter password')}
                    minLength={6}
                    required
                    autoComplete="current-password"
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
                    data-testid="admin-password-toggle"
                    className="absolute right-1.5 top-1/2 -translate-y-1/2 min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg text-[#5A6A65] hover:text-[#1A2421] cursor-pointer"
                  >
                    {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
                {showPasswordError && (
                  <p className="text-xs text-[#B42318]" data-testid="admin-password-error">
                    {showPasswordError}
                  </p>
                )}
              </div>
            )}

            {lockoutNotice && (
              <div
                role="alert"
                data-testid="admin-lockout-alert"
                className="rounded-xl bg-[#FFF8EB] border border-[#F3D79B] px-3.5 py-3 flex items-start gap-2.5 text-sm text-[#7A4F00] leading-relaxed"
              >
                <Clock className="w-4 h-4 shrink-0 mt-0.5 text-[#A66E0A]" />
                <div className="space-y-1">
                  <p className="font-semibold">
                    {tr('সাময়িক নিরাপত্তা বিরতি', 'Temporary Security Cooldown')}
                  </p>
                  <p className="text-xs sm:text-sm">
                    {language === 'en' ? lockoutNotice.messageEn : lockoutNotice.messageBn}
                  </p>
                  {lockoutNotice.remainingSec > 0 && (
                    <p className="text-xs font-semibold tabular-nums text-[#A66E0A]">
                      {formatRemainingWait(lockoutNotice.remainingSec, language)}
                    </p>
                  )}
                </div>
              </div>
            )}

            {error && !lockoutNotice && (
              <div
                role="alert"
                data-testid="admin-auth-error"
                className="rounded-xl bg-[#FDF2F2] border border-[#F5C6C6] px-3.5 py-3 text-sm text-[#9B1C1C] leading-relaxed"
              >
                {error}
              </div>
            )}

            {resetSentNotice && (
              <div
                role="status"
                data-testid="admin-reset-sent"
                className="rounded-xl bg-[#ECF7F4] border border-[#B8E2D7] px-3.5 py-3 flex items-start gap-2 text-sm text-[#0A5247] leading-relaxed"
              >
                <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{resetSentNotice}</span>
              </div>
            )}

            <button
              type="submit"
              disabled={submitting || !formValidation.valid || isLockedActive}
              data-testid="admin-auth-submit"
              className="w-full min-h-[46px] px-4 py-2.5 rounded-xl brand-bg text-white font-semibold text-[15px] disabled:opacity-50 disabled:cursor-not-allowed transition-colors cursor-pointer"
            >
              {submitting
                ? tr('অপেক্ষা করুন...', 'Please wait...')
                : mode === 'reset'
                  ? tr('রিসেট লিংক পাঠান', 'Send Reset Link')
                  : tr('অ্যাডমিন লগইন', 'Admin Login')}
            </button>

            {mode === 'reset' ? (
              <button
                type="button"
                onClick={() => switchMode('login')}
                className="btn-secondary-teal w-full min-h-[44px] px-4 py-2 rounded-xl text-sm font-semibold inline-flex items-center justify-center gap-2 cursor-pointer"
              >
                <KeyRound className="w-4 h-4" />
                {tr('অ্যাডমিন লগইনে ফিরুন', 'Back to Admin Login')}
              </button>
            ) : (
              <>
                <div className="relative py-1">
                  <div className="absolute inset-0 flex items-center">
                    <div className="w-full border-t border-[#ECE5DA]" />
                  </div>
                  <div className="relative flex justify-center text-xs">
                    <span className="bg-white px-2.5 text-[#5C6B66]">{tr('অথবা', 'or')}</span>
                  </div>
                </div>

                <button
                  type="button"
                  disabled={submitting || isLockedActive}
                  onClick={handleGoogleAdminLogin}
                  className="btn-secondary-teal w-full min-h-[44px] px-4 py-2.5 rounded-xl font-semibold text-sm disabled:opacity-60 disabled:cursor-not-allowed transition-colors cursor-pointer"
                >
                  {tr('Google দিয়ে অ্যাডমিন লগইন', 'Admin Login with Google')}
                </button>
              </>
            )}
          </form>
          </div>
        </div>
      </main>
    </div>
  );
}

interface AdminRejectedScreenProps {
  reasonBn?: string | null;
  reasonEn?: string | null;
  onGoToMerchantLogin: () => void;
  onBackToAdminLogin?: () => void;
}

export function AdminRejectedScreen({
  reasonBn,
  reasonEn,
  onGoToMerchantLogin,
  onBackToAdminLogin,
}: AdminRejectedScreenProps) {
  const { language, tr } = usePreferences();
  const defaultBn = 'এই অ্যাকাউন্টের অ্যাডমিন অনুমতি নেই';
  const defaultEn = 'This account does not have admin permission.';
  const activeReason = language === 'en' ? reasonEn || defaultEn : reasonBn || defaultBn;
  const showDetail =
    activeReason && activeReason !== defaultBn && activeReason !== defaultEn;

  return (
    <div
      className="min-h-screen flex flex-col justify-center px-4 py-10 bg-gradient-to-br from-[#094D42] to-[#0E6B5C] dark:from-[#061311] dark:via-[#0B1F1C] dark:to-[#0E2F29]"
      data-testid="admin-rejected-screen"
    >
      <div className="max-w-md w-full mx-auto mb-4 flex justify-end">
        <QuickThemeLangControls variant="inverted" />
      </div>
      <div className="card-surface max-w-md w-full mx-auto p-7 sm:p-8 text-center space-y-5 shadow-2xl">
        <div className="mx-auto w-14 h-14 rounded-2xl bg-[#FDF2F2] border border-[#F5C6C6] flex items-center justify-center text-[#B42318]">
          <ShieldAlert className="w-7 h-7" />
        </div>

        <div className="space-y-2">
          <h1 className="heading-bn text-xl sm:text-2xl font-bold text-[#1A2421]">
            {tr(defaultBn, defaultEn)}
          </h1>
          <p className="text-sm text-[#5A6A65] leading-relaxed">
            {showDetail
              ? activeReason
              : tr(
                  'মার্চেন্ট বা সাধারণ অ্যাকাউন্ট দিয়ে অ্যাডমিন পোর্টালে প্রবেশ করা যায় না। কোনো অ্যাডমিন ডেটা লোড করা হয়নি এবং সেশন লগআউট করা হয়েছে।',
                  'Merchant or standard accounts cannot access the admin portal. No admin data was loaded and this session has been signed out.'
                )}
          </p>
        </div>

        <div className="space-y-2.5">
          <button
            type="button"
            onClick={onGoToMerchantLogin}
            data-testid="rejected-go-merchant-login"
            className="w-full min-h-[46px] px-4 py-2.5 rounded-xl brand-bg text-white font-semibold text-sm transition-colors cursor-pointer"
          >
            {tr('মার্চেন্ট লগইনে যান', 'Go to Merchant Login')}
          </button>

          {onBackToAdminLogin && (
            <button
              type="button"
              onClick={onBackToAdminLogin}
              data-testid="rejected-back-admin-login"
              className="btn-secondary-teal w-full min-h-[44px] px-4 py-2 rounded-xl text-sm font-semibold transition-colors cursor-pointer"
            >
              {tr('অন্য অ্যাকাউন্ট দিয়ে অ্যাডমিন লগইন', 'Try Another Admin Account')}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
