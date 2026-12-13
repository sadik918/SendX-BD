import React, { useEffect, useRef, useState } from 'react';
import { ArrowLeft, CheckCircle2, Eye, EyeOff, Info, KeyRound } from 'lucide-react';
import {
  loginGoogleOnly,
  loginOnlyCredentials,
  registerAccount,
  sendPortalPasswordResetEmail,
} from '../services/firestoreService';
import {
  botCheckApi,
  loginPrecheckApi,
  recordLoginFailureApi,
} from '../services/prompt11Service';
import { useBrand } from './BrandContext';
import { BrandWordmark } from './BrandWordmark';
import { OfflineBanner } from './OfflineContext';
import { QuickThemeLangControls } from './PreferenceControls';

interface MerchantAuthPageProps {
  initialMode: 'login' | 'register' | 'reset';
  externalError?: string | null;
  registrationBlockedReason?: string | null;
  onClearExternalError?: () => void;
  onNavigateHome: () => void;
  onSyncModeUrl: (mode: 'login' | 'register' | 'reset') => void;
}

export function mapPortalAuthError(error: unknown): string {
  const code = (error as { code?: string })?.code ?? '';
  const msg = error instanceof Error ? error.message : '';

  if (code === 'auth/email-already-in-use') {
    return 'এই ইমেইল দিয়ে আগেই একটি অ্যাকাউন্ট খোলা আছে। অনুগ্রহ করে লগইন করুন।';
  }
  if (
    code === 'auth/invalid-credential' ||
    code === 'auth/wrong-password' ||
    code === 'auth/user-not-found'
  ) {
    return 'ইমেইল বা পাসওয়ার্ড সঠিক নয়।';
  }
  if (code === 'auth/user-disabled') {
    return 'আপনার অ্যাকাউন্টটি নিষ্ক্রিয় করা হয়েছে। পুনরায় চালু করতে সাপোর্টে যোগাযোগ করুন।';
  }
  if (code === 'auth/invalid-email') {
    return 'সঠিক ইমেইল ঠিকানা লিখুন।';
  }
  if (code === 'auth/weak-password') {
    return 'পাসওয়ার্ড কমপক্ষে ৬ অক্ষরের হতে হবে।';
  }
  if (code === 'auth/too-many-requests') {
    return 'অনেকবার চেষ্টা করা হয়েছে। কিছুক্ষণ পর আবার চেষ্টা করুন।';
  }
  if (code === 'auth/popup-closed-by-user') {
    return 'Google লগইন সম্পূর্ণ হয়নি। অনুগ্রহ করে আবার চেষ্টা করুন।';
  }
  if (code === 'auth/operation-not-allowed') {
    return 'Firebase Authentication-এ এই লগইন পদ্ধতি চালু করা হয়নি।';
  }
  if (msg && !msg.includes('Firebase:')) {
    return msg;
  }
  return 'লগইন সম্পন্ন হয়নি। অনুগ্রহ করে আবার চেষ্টা করুন।';
}

export function MerchantAuthPage({
  initialMode,
  externalError = null,
  registrationBlockedReason = null,
  onClearExternalError,
  onNavigateHome,
  onSyncModeUrl,
}: MerchantAuthPageProps) {
  const { edition } = useBrand();
  const isSingleUser = edition.mode === 'single_user';
  const registrationDisabled = isSingleUser || Boolean(registrationBlockedReason);

  const normalizedInitial =
    registrationDisabled && initialMode === 'register' ? 'login' : initialMode;
  const [mode, setMode] = useState<'login' | 'register' | 'reset'>(normalizedInitial);
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [honeypot, setHoneypot] = useState('');
  const formLoadedAtRef = useRef<number>(Date.now());
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(externalError);
  const [resetSentNotice, setResetSentNotice] = useState<string | null>(null);

  useEffect(() => {
    setMode(registrationDisabled && initialMode === 'register' ? 'login' : initialMode);
  }, [initialMode, registrationDisabled]);

  useEffect(() => {
    if (externalError) {
      setError(externalError);
    }
  }, [externalError]);

  const effectiveMode: 'login' | 'register' | 'reset' =
    registrationDisabled && mode === 'register' ? 'login' : mode;

  const switchMode = (next: 'login' | 'register' | 'reset') => {
    const safeNext = registrationDisabled && next === 'register' ? 'login' : next;
    setMode(safeNext);
    setError(null);
    setResetSentNotice(null);
    formLoadedAtRef.current = Date.now();
    onClearExternalError?.();
    onSyncModeUrl(safeNext);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setResetSentNotice(null);
    onClearExternalError?.();
    setSubmitting(true);

    try {
      if (effectiveMode === 'reset') {
        await botCheckApi({
          website: honeypot,
          formLoadedAtMs: formLoadedAtRef.current,
        });
        await sendPortalPasswordResetEmail(email, 'merchant');
        setResetSentNotice(
          'এই ইমেইলে অ্যাকাউন্ট থাকলে পাসওয়ার্ড রিসেট লিংক পাঠানো হয়েছে। রিসেটের পর /login পেজে ফিরে আসুন।'
        );
      } else if (effectiveMode === 'register') {
        await botCheckApi({
          website: honeypot,
          formLoadedAtMs: formLoadedAtRef.current,
        });
        await registerAccount(name, email, password);
      } else {
        await loginPrecheckApi({
          email: email.trim(),
          website: honeypot,
          formLoadedAtMs: formLoadedAtRef.current,
        });
        try {
          await loginOnlyCredentials(email, password);
        } catch (loginErr) {
          const rec = await recordLoginFailureApi({
            email: email.trim(),
            portal: 'merchant',
          });
          if (rec.locked && rec.message) {
            setError(rec.message);
            return;
          }
          throw loginErr;
        }
      }
    } catch (err) {
      setError(mapPortalAuthError(err));
    } finally {
      setSubmitting(false);
    }
  };

  const handleGoogleLogin = async () => {
    setError(null);
    setResetSentNotice(null);
    onClearExternalError?.();
    setSubmitting(true);
    try {
      await loginGoogleOnly();
    } catch (err) {
      setError(mapPortalAuthError(err));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="min-h-screen bg-[#FAF6F0] flex flex-col justify-between px-4 py-6 sm:py-10"
      data-testid="merchant-auth-page"
    >
      <div className="max-w-md w-full mx-auto flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={onNavigateHome}
          className="inline-flex items-center gap-1.5 text-sm font-medium text-[#4A5A55] hover:text-[#1A2421] min-h-[44px] px-2 -ml-2 rounded-lg transition-colors cursor-pointer"
        >
          <ArrowLeft className="w-4 h-4" />
          হোম পেজে ফিরুন
        </button>
        <QuickThemeLangControls compact />
      </div>

      <main className="max-w-md w-full mx-auto my-auto py-4 space-y-4">
        <OfflineBanner />
        <div className="card-surface p-6 sm:p-8 space-y-6">
          <div className="text-center space-y-3">
            <div className="flex justify-center">
              <BrandWordmark size="lg" />
            </div>
            <div className="space-y-1.5">
              <h1 className="heading-bn text-2xl sm:text-[28px] font-bold text-[#1A2421]">
                {effectiveMode === 'register'
                  ? 'নতুন মার্চেন্ট অ্যাকাউন্ট'
                  : effectiveMode === 'reset'
                    ? 'পাসওয়ার্ড রিসেট'
                    : 'মার্চেন্ট লগইন'}
              </h1>
              <p className="text-xs sm:text-sm text-[#5A6A65] leading-relaxed">
                {effectiveMode === 'reset'
                  ? 'আপনার অ্যাকাউন্টের ইমেইল লিখুন — রিসেট লিংক পাঠানো হবে।'
                  : isSingleUser
                    ? 'শুধুমাত্র অনুমোদিত অ্যাকাউন্টের জন্য SMS ও API ড্যাশবোর্ড লগইন।'
                    : 'মার্চেন্ট ও কাস্টমার অ্যাকাউন্টে লগইন করে SMS, API ও ডেলিভারি রিপোর্ট পরিচালনা করুন।'}
              </p>
            </div>
          </div>

          {(isSingleUser || registrationBlockedReason) && effectiveMode !== 'reset' && (
            <div
              role="status"
              data-testid="single-user-registration-off-notice"
              className="rounded-xl bg-[#FFF8EB] border border-[#F3D79B] px-3.5 py-3 flex items-start gap-2.5 text-xs text-[#7A4F00]"
            >
              <Info className="w-4 h-4 shrink-0 mt-0.5" />
              <p className="leading-relaxed">
                {isSingleUser
                  ? 'Single-User মোড সক্রিয় রয়েছে — নতুন পাবলিক রেজিস্ট্রেশন বন্ধ আছে এবং শুধুমাত্র মালিক লগইন করতে পারবেন।'
                  : registrationBlockedReason}
              </p>
            </div>
          )}

          {!registrationDisabled && effectiveMode !== 'reset' && (
            <div className="grid grid-cols-2 gap-1 p-1 rounded-xl bg-[#FAF6F0] border border-[#E8E2D9]">
              <button
                type="button"
                onClick={() => switchMode('login')}
                className={`min-h-[42px] rounded-lg text-sm font-semibold transition-colors cursor-pointer ${
                  effectiveMode === 'login'
                    ? 'bg-white brand-text shadow-xs'
                    : 'text-[#5A6A65] hover:text-[#1A2421]'
                }`}
              >
                লগইন
              </button>
              <button
                type="button"
                onClick={() => switchMode('register')}
                className={`min-h-[42px] rounded-lg text-sm font-semibold transition-colors cursor-pointer ${
                  effectiveMode === 'register'
                    ? 'bg-white brand-text shadow-xs'
                    : 'text-[#5A6A65] hover:text-[#1A2421]'
                }`}
              >
                রেজিস্ট্রেশন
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
                  আপনার নাম
                </label>
                <input
                  id="merchant-name"
                  type="text"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="যেমন: রাফি আহমেদ"
                  maxLength={100}
                  required
                  className="w-full min-h-[44px] px-3.5 py-2.5 rounded-xl bg-white border border-[#D8D1C5] text-[15px] text-[#1A2421] focus:outline-none focus:border-[var(--brand-primary)]"
                />
              </div>
            )}

            <div className="space-y-1.5">
              <label htmlFor="merchant-email" className="block text-sm font-medium text-[#2A3A35]">
                ইমেইল
              </label>
              <input
                id="merchant-email"
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="merchant@example.com"
                maxLength={160}
                required
                autoComplete="email"
                className="w-full min-h-[44px] px-3.5 py-2.5 rounded-xl bg-white border border-[#D8D1C5] text-[15px] text-[#1A2421] focus:outline-none focus:border-[var(--brand-primary)]"
              />
            </div>

            {effectiveMode !== 'reset' && (
              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <label
                    htmlFor="merchant-password"
                    className="block text-sm font-medium text-[#2A3A35]"
                  >
                    পাসওয়ার্ড
                  </label>
                  {effectiveMode === 'login' && (
                    <button
                      type="button"
                      onClick={() => switchMode('reset')}
                      className="text-xs font-medium brand-text hover:underline cursor-pointer"
                    >
                      পাসওয়ার্ড ভুলে গেছেন?
                    </button>
                  )}
                </div>
                <div className="relative">
                  <input
                    id="merchant-password"
                    type={showPassword ? 'text' : 'password'}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="কমপক্ষে ৬ অক্ষর"
                    minLength={6}
                    required
                    autoComplete={effectiveMode === 'login' ? 'current-password' : 'new-password'}
                    className="w-full min-h-[44px] pl-3.5 pr-11 py-2.5 rounded-xl bg-white border border-[#D8D1C5] text-[15px] text-[#1A2421] focus:outline-none focus:border-[var(--brand-primary)]"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((v) => !v)}
                    aria-label={showPassword ? 'পাসওয়ার্ড লুকান' : 'পাসওয়ার্ড দেখুন'}
                    className="absolute right-1.5 top-1/2 -translate-y-1/2 min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg text-[#5A6A65] hover:text-[#1A2421] cursor-pointer"
                  >
                    {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>
            )}

            {error && (
              <div
                role="alert"
                data-testid="merchant-auth-error"
                className="rounded-xl bg-[#FDF2F2] border border-[#F5C6C6] px-3.5 py-3 text-sm text-[#9B1C1C] leading-relaxed"
              >
                {error}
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
              disabled={submitting}
              data-testid="merchant-auth-submit"
              className="w-full min-h-[46px] px-4 py-2.5 rounded-xl brand-bg text-white font-semibold text-[15px] disabled:opacity-60 transition-colors cursor-pointer"
            >
              {submitting
                ? 'অপেক্ষা করুন...'
                : effectiveMode === 'reset'
                  ? 'রিসেট লিংক পাঠান'
                  : effectiveMode === 'register'
                    ? 'অ্যাকাউন্ট তৈরি করুন'
                    : 'লগইন'}
            </button>

            {effectiveMode === 'reset' ? (
              <button
                type="button"
                onClick={() => switchMode('login')}
                className="w-full min-h-[42px] px-4 py-2 rounded-xl bg-[#FAF6F0] border border-[#D8D1C5] text-sm font-semibold text-[#1A2421] hover:bg-[#F2ECE2] inline-flex items-center justify-center gap-2 cursor-pointer"
              >
                <KeyRound className="w-4 h-4" />
                লগইন পেজে ফিরে যান
              </button>
            ) : (
              <>
                {effectiveMode === 'register' && !isSingleUser && (
                  <p className="text-xs text-[#5A6A65] text-center leading-relaxed">
                    নতুন মার্চেন্ট অ্যাকাউন্ট ০ SMS ব্যালেন্স নিয়ে শুরু হবে।
                  </p>
                )}

                <div className="relative py-1">
                  <div className="absolute inset-0 flex items-center">
                    <div className="w-full border-t border-[#ECE5DA]" />
                  </div>
                  <div className="relative flex justify-center text-xs">
                    <span className="bg-white px-2.5 text-[#6B7A75]">অথবা</span>
                  </div>
                </div>

                <button
                  type="button"
                  disabled={submitting}
                  onClick={handleGoogleLogin}
                  className="w-full min-h-[44px] px-4 py-2.5 rounded-xl bg-[#FAF6F0] border border-[#D8D1C5] text-[#1A2421] font-semibold text-sm hover:bg-[#F2ECE2] disabled:opacity-60 transition-colors cursor-pointer"
                >
                  Google দিয়ে চালিয়ে যান
                </button>
              </>
            )}
          </form>
        </div>
      </main>

      <div className="h-6" />
    </div>
  );
}
