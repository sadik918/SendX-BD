import React, { useEffect, useRef, useState } from 'react';
import { CheckCircle2, Eye, EyeOff, KeyRound, ShieldAlert, ShieldCheck } from 'lucide-react';
import {
  logAdminPortalAuthAttempt,
  loginGoogleOnly,
  loginOnlyCredentials,
  sendPortalPasswordResetEmail,
} from '../../services/firestoreService';
import {
  botCheckApi,
  loginPrecheckApi,
  recordLoginFailureApi,
} from '../../services/prompt11Service';
import { BrandWordmark } from '../BrandWordmark';
import { mapPortalAuthError } from '../MerchantAuthPage';
import { OfflineBanner } from '../OfflineContext';
import { QuickThemeLangControls } from '../PreferenceControls';

interface AdminAuthPageProps {
  initialMode: 'login' | 'reset';
  externalError?: string | null;
  onClearExternalError?: () => void;
  onSyncModeUrl: (mode: 'login' | 'reset') => void;
}

export function AdminAuthPage({
  initialMode,
  externalError = null,
  onClearExternalError,
  onSyncModeUrl,
}: AdminAuthPageProps) {
  const [mode, setMode] = useState<'login' | 'reset'>(initialMode);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [honeypot, setHoneypot] = useState('');
  const formLoadedAtRef = useRef<number>(Date.now());
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(externalError);
  const [resetSentNotice, setResetSentNotice] = useState<string | null>(null);

  useEffect(() => {
    setMode(initialMode);
  }, [initialMode]);

  useEffect(() => {
    if (externalError) {
      setError(externalError);
    }
  }, [externalError]);

  const switchMode = (next: 'login' | 'reset') => {
    setMode(next);
    setError(null);
    setResetSentNotice(null);
    formLoadedAtRef.current = Date.now();
    onClearExternalError?.();
    onSyncModeUrl(next);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setResetSentNotice(null);
    onClearExternalError?.();
    setSubmitting(true);

    try {
      if (mode === 'reset') {
        await botCheckApi({
          website: honeypot,
          formLoadedAtMs: formLoadedAtRef.current,
        });
        await sendPortalPasswordResetEmail(email, 'admin');
        setResetSentNotice(
          'এই ইমেইলে অ্যাডমিন অ্যাকাউন্ট থাকলে পাসওয়ার্ড রিসেট লিংক পাঠানো হয়েছে। রিসেটের পর /admin পেজে ফিরে আসুন।'
        );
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
            portal: 'admin',
          });
          const msg = rec.locked && rec.message ? rec.message : mapPortalAuthError(loginErr);
          setError(msg);
          void logAdminPortalAuthAttempt({
            outcome: 'failed',
            email: email.trim(),
            reasonBn: msg,
          });
          return;
        }
      }
    } catch (err) {
      const msg = mapPortalAuthError(err);
      setError(msg);
      if (mode === 'login') {
        void logAdminPortalAuthAttempt({
          outcome: 'failed',
          email: email.trim(),
          reasonBn: msg,
        });
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleGoogleAdminLogin = async () => {
    setError(null);
    setResetSentNotice(null);
    onClearExternalError?.();
    setSubmitting(true);

    try {
      await loginGoogleOnly();
    } catch (err) {
      const msg = mapPortalAuthError(err);
      setError(msg);
      void logAdminPortalAuthAttempt({
        outcome: 'failed',
        email: email.trim() || undefined,
        reasonBn: msg,
      });
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="min-h-screen flex flex-col justify-center px-4 py-8 sm:py-12"
      style={{
        background: 'linear-gradient(155deg, var(--brand-hover, #094D42) 0%, var(--brand-primary, #0E6B5C) 100%)',
      }}
      data-testid="admin-auth-page"
    >
      <div className="max-w-md w-full mx-auto mb-4 flex justify-end">
        <QuickThemeLangControls variant="inverted" />
      </div>
      <main className="max-w-md w-full mx-auto space-y-4">
        <OfflineBanner />
        <div className="card-surface p-6 sm:p-8 space-y-6 shadow-2xl">
          <div className="text-center space-y-3">
            <div className="flex justify-center">
              <span className="inline-flex items-center gap-1.5 rounded-xl bg-[#EAF4F2] text-[#0E6B5C] border border-[#CBE5DF] px-3 py-1 text-xs font-bold">
                <ShieldCheck className="w-3.5 h-3.5" />
                অ্যাডমিন পোর্টাল
              </span>
            </div>

            <div className="flex justify-center">
              <BrandWordmark size="md" />
            </div>

            <div className="space-y-1">
              <h1 className="heading-bn text-2xl sm:text-[28px] font-bold text-[#1A2421]">
                {mode === 'reset' ? 'অ্যাডমিন পাসওয়ার্ড রিসেট' : 'অ্যাডমিন পোর্টাল লগইন'}
              </h1>
              <p className="text-xs sm:text-sm text-[#5A6A65] leading-relaxed">
                {mode === 'reset'
                  ? 'অ্যাডমিন বা আমন্ত্রিত স্টাফ ইমেইল লিখুন — রিসেট লিংক পাঠানো হবে।'
                  : 'মালিক ও আমন্ত্রিত অ্যাডমিন স্টাফদের নির্ধারিত পোর্টাল।'}
              </p>
            </div>
          </div>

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
                অ্যাডমিন ইমেইল
              </label>
              <input
                id="admin-email"
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="admin@domain.com"
                maxLength={160}
                required
                autoComplete="email"
                className="w-full min-h-[44px] px-3.5 py-2.5 rounded-xl bg-white border border-[#D8D1C5] text-[15px] text-[#1A2421] focus:outline-none focus:border-[var(--brand-primary)]"
              />
            </div>

            {mode === 'login' && (
              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <label
                    htmlFor="admin-password"
                    className="block text-sm font-medium text-[#2A3A35]"
                  >
                    পাসওয়ার্ড
                  </label>
                  <button
                    type="button"
                    onClick={() => switchMode('reset')}
                    className="text-xs font-medium brand-text hover:underline cursor-pointer"
                  >
                    পাসওয়ার্ড ভুলে গেছেন?
                  </button>
                </div>
                <div className="relative">
                  <input
                    id="admin-password"
                    type={showPassword ? 'text' : 'password'}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="পাসওয়ার্ড লিখুন"
                    minLength={6}
                    required
                    autoComplete="current-password"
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
              disabled={submitting}
              data-testid="admin-auth-submit"
              className="w-full min-h-[46px] px-4 py-2.5 rounded-xl brand-bg text-white font-semibold text-[15px] disabled:opacity-60 transition-colors cursor-pointer"
            >
              {submitting
                ? 'অপেক্ষা করুন...'
                : mode === 'reset'
                  ? 'রিসেট লিংক পাঠান'
                  : 'অ্যাডমিন লগইন'}
            </button>

            {mode === 'reset' ? (
              <button
                type="button"
                onClick={() => switchMode('login')}
                className="w-full min-h-[42px] px-4 py-2 rounded-xl bg-[#FAF6F0] border border-[#D8D1C5] text-sm font-semibold text-[#1A2421] hover:bg-[#F2ECE2] inline-flex items-center justify-center gap-2 cursor-pointer"
              >
                <KeyRound className="w-4 h-4" />
                অ্যাডমিন লগইনে ফিরুন
              </button>
            ) : (
              <>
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
                  onClick={handleGoogleAdminLogin}
                  className="w-full min-h-[44px] px-4 py-2.5 rounded-xl bg-[#FAF6F0] border border-[#D8D1C5] text-[#1A2421] font-semibold text-sm hover:bg-[#F2ECE2] disabled:opacity-60 transition-colors cursor-pointer"
                >
                  Google দিয়ে অ্যাডমিন লগইন
                </button>
              </>
            )}
          </form>
        </div>
      </main>
    </div>
  );
}

interface AdminRejectedScreenProps {
  reasonBn?: string | null;
  onGoToMerchantLogin: () => void;
}

export function AdminRejectedScreen({
  reasonBn,
  onGoToMerchantLogin,
}: AdminRejectedScreenProps) {
  return (
    <div
      className="min-h-screen flex items-center justify-center px-4 py-10"
      style={{
        background: 'linear-gradient(155deg, var(--brand-hover, #094D42) 0%, var(--brand-primary, #0E6B5C) 100%)',
      }}
      data-testid="admin-rejected-screen"
    >
      <div className="card-surface max-w-md w-full p-7 sm:p-8 text-center space-y-5 shadow-2xl">
        <div className="mx-auto w-14 h-14 rounded-2xl bg-[#FDF2F2] border border-[#F5C6C6] flex items-center justify-center text-[#B42318]">
          <ShieldAlert className="w-7 h-7" />
        </div>

        <div className="space-y-2">
          <h1 className="heading-bn text-xl sm:text-2xl font-bold text-[#1A2421]">
            এই অ্যাকাউন্টের অ্যাডমিন অনুমতি নেই
          </h1>
          {reasonBn && reasonBn !== 'এই অ্যাকাউন্টের অ্যাডমিন অনুমতি নেই' && (
            <p className="text-sm text-[#5A6A65] leading-relaxed">{reasonBn}</p>
          )}
        </div>

        <button
          type="button"
          onClick={onGoToMerchantLogin}
          data-testid="rejected-go-merchant-login"
          className="w-full min-h-[46px] px-4 py-2.5 rounded-xl brand-bg text-white font-semibold text-sm transition-colors cursor-pointer"
        >
          মার্চেন্ট লগইনে যান
        </button>
      </div>
    </div>
  );
}
