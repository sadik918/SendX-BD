import React, { useState } from 'react';
import { LogOut, ShieldCheck } from 'lucide-react';
import { verify2faCodeApi } from '../services/prompt11Service';
import { BrandWordmark } from './BrandWordmark';
import { QuickThemeLangControls } from './PreferenceControls';
import { usePreferences } from './PreferencesContext';

interface TotpChallengeScreenProps {
  portal: 'merchant' | 'admin';
  email: string;
  onVerified: () => void;
  onCancelSignOut: () => void;
}

export function TotpChallengeScreen({
  portal,
  email,
  onVerified,
  onCancelSignOut,
}: TotpChallengeScreenProps) {
  const { tr } = usePreferences();
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!code.trim()) {
      setError(tr('৬ সংখ্যার কোড বা রিকভারি কোড লিখুন।', 'Enter your 6-digit or recovery code.'));
      return;
    }
    setBusy(true);
    try {
      await verify2faCodeApi(code.trim(), portal);
      onVerified();
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : tr('কোডটি সঠিক নয়।', 'Invalid verification code.')
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className={`min-h-screen flex flex-col justify-center px-4 py-8 ${
        portal === 'admin' ? '' : 'bg-[#FAF6F0]'
      }`}
      style={
        portal === 'admin'
          ? {
              background:
                'linear-gradient(155deg, var(--brand-hover, #094D42) 0%, var(--brand-primary, #0E6B5C) 100%)',
            }
          : undefined
      }
      data-testid="totp-challenge-screen"
    >
      <div className="max-w-md w-full mx-auto mb-4 flex justify-end">
        <QuickThemeLangControls variant={portal === 'admin' ? 'inverted' : 'default'} compact />
      </div>

      <main className="max-w-md w-full mx-auto">
        <div className="card-surface p-6 sm:p-8 space-y-5 shadow-xl">
          <div className="text-center space-y-2.5">
            <div className="flex justify-center">
              <BrandWordmark size="md" />
            </div>
            <div className="mx-auto w-12 h-12 rounded-2xl brand-soft-bg brand-text flex items-center justify-center">
              <ShieldCheck className="w-6 h-6" />
            </div>
            <h1 className="heading-bn text-xl sm:text-2xl font-bold text-[#122622]">
              {tr('২-ধাপ যাচাই (2FA)', 'Two-Step Verification')}
            </h1>
            <p className="text-xs text-[#5A6A65] leading-relaxed">
              {tr(
                'আপনার অথেনটিকেটর অ্যাপের ৬ সংখ্যার কোড অথবা একটি এক-ব্যবহারের রিকভারি কোড দিন।',
                'Enter the 6-digit code from your authenticator app or a one-time recovery code.'
              )}
            </p>
            <div data-no-translate="true" className="text-xs font-semibold text-[#122622]">
              {email}
            </div>
          </div>

          <form onSubmit={handleSubmit} className="space-y-4">
            <div className="space-y-1.5">
              <label htmlFor="totp-code" className="block text-sm font-medium text-[#2A3A35]">
                {tr('যাচাইকরণ কোড', 'Verification Code')}
              </label>
              <input
                id="totp-code"
                type="text"
                inputMode="text"
                autoComplete="one-time-code"
                value={code}
                onChange={(e) => setCode(e.target.value)}
                placeholder="123456 অথবা XXXX-XXXX"
                maxLength={20}
                autoFocus
                data-testid="totp-challenge-input"
                className="w-full min-h-[46px] px-4 py-2.5 rounded-xl bg-white border border-[#D8D1C5] text-center font-mono text-lg tracking-widest text-[#122622] focus:outline-none focus:border-[var(--brand-primary)]"
              />
            </div>

            {error && (
              <div
                role="alert"
                data-testid="totp-challenge-error"
                className="rounded-xl bg-[#FDF2F2] border border-[#F5C6C6] px-3.5 py-2.5 text-sm text-[#9B1C1C]"
              >
                {error}
              </div>
            )}

            <button
              type="submit"
              disabled={busy}
              data-testid="totp-challenge-submit"
              className="w-full min-h-[46px] px-4 py-2.5 rounded-xl brand-bg text-white text-sm font-semibold disabled:opacity-60 cursor-pointer"
            >
              {busy ? tr('যাচাই হচ্ছে...', 'Verifying...') : tr('নিশ্চিত করুন', 'Verify')}
            </button>

            <button
              type="button"
              onClick={onCancelSignOut}
              className="w-full min-h-[42px] px-4 py-2 rounded-xl border border-[#D8D1C5] text-xs font-semibold text-[#5A6A65] hover:bg-[#FAF6F0] inline-flex items-center justify-center gap-1.5 cursor-pointer"
            >
              <LogOut className="w-3.5 h-3.5" />
              {tr('লগআউট করে ফিরে যান', 'Sign out and go back')}
            </button>
          </form>
        </div>
      </main>
    </div>
  );
}
