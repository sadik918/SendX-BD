import React, { useState } from 'react';
import {
  ArrowLeft,
  CheckCircle2,
  KeyRound,
  Lock,
  ReceiptText,
  Search,
  ShieldCheck,
} from 'lucide-react';
import {
  claimPublicPlanCheckoutApi,
  verifyUnclaimedPaymentApi,
  type VerifiedClaimPayload,
} from '../services/featureService';
import {
  loginAccount,
  loginWithGoogle,
  registerAccount,
} from '../services/firestoreService';
import { formatBdtAmount } from '../utils/paymentClientUtils';
import { formatNumber } from '../utils/smsUtils';
import { BrandWordmark } from './BrandWordmark';
import { mapPortalAuthError } from './MerchantAuthPage';
import { QuickThemeLangControls } from './PreferenceControls';
import { usePreferences } from './PreferencesContext';
import { GUEST_CHECKOUT_SESSION_KEY } from './PublicPlanCheckoutPage';

interface PublicClaimPaymentPageProps {
  onNavigateHome: () => void;
  onOpenLogin: () => void;
  onClaimCompleteToDashboard: (toastMessage: string) => void;
}

function findSavedClaimToken(reference: string): string {
  try {
    const raw = sessionStorage.getItem(GUEST_CHECKOUT_SESSION_KEY);
    if (!raw) return '';
    const parsed = JSON.parse(raw) as { reference?: string; claimToken?: string };
    if (parsed.reference === reference && typeof parsed.claimToken === 'string') {
      return parsed.claimToken;
    }
  } catch {
    // ignore
  }
  return '';
}

export function PublicClaimPaymentPage({
  onNavigateHome,
  onOpenLogin,
  onClaimCompleteToDashboard,
}: PublicClaimPaymentPageProps) {
  const { language, tr } = usePreferences();

  // Step 1: Lookup by mobile/email + reference or TrxID
  const [contact, setContact] = useState('');
  const [referenceOrTrx, setReferenceOrTrx] = useState('');
  const [verifying, setVerifying] = useState(false);

  // Step 2: Verified payment -> Create account or Login to claim
  const [verified, setVerified] = useState<VerifiedClaimPayload | null>(null);
  const [accountMode, setAccountMode] = useState<'register' | 'login'>('register');
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [claiming, setClaiming] = useState(false);

  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const handleVerify = async (e: React.FormEvent) => {
    e.preventDefault();
    if (verifying) return;
    setErrorMsg(null);

    if (!contact.trim() || referenceOrTrx.trim().length < 4) {
      setErrorMsg('সঠিক মোবাইল নম্বর বা ইমেইল এবং অর্ডার রেফারেন্স বা TrxID লিখুন।');
      return;
    }

    setVerifying(true);
    try {
      const res = await verifyUnclaimedPaymentApi({
        contact: contact.trim(),
        referenceOrTrx: referenceOrTrx.trim(),
      });
      setVerified(res);
      setAccountMode(res.existingAccount ? 'login' : 'register');
      setFullName(res.summary.buyerName || '');
      setEmail(res.summary.buyerEmail || '');
      setPhone(res.summary.buyerPhone || '');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'পেমেন্ট যাচাই করা যায়নি।');
    } finally {
      setVerifying(false);
    }
  };

  const resolveTokenForClaim = (payload: VerifiedClaimPayload): string => {
    return payload.claimToken || findSavedClaimToken(payload.summary.reference);
  };

  const handleClaimWithPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!verified || claiming) return;
    setErrorMsg(null);

    const trimmedEmail = email.trim().toLowerCase();
    if (!trimmedEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmedEmail)) {
      setErrorMsg('সঠিক ইমেইল ঠিকানা দিন।');
      return;
    }
    if (password.length < 6) {
      setErrorMsg('কমপক্ষে ৬ অক্ষরের পাসওয়ার্ড দিন।');
      return;
    }
    if (accountMode === 'register' && password !== confirmPassword) {
      setErrorMsg('দুটি পাসওয়ার্ড মেলেনি।');
      return;
    }

    setClaiming(true);
    try {
      if (accountMode === 'register') {
        await registerAccount(
          fullName.trim() || trimmedEmail.split('@')[0],
          trimmedEmail,
          password,
          phone.trim() || undefined
        );
      } else {
        await loginAccount(trimmedEmail, password, 'merchant');
      }

      const result = await claimPublicPlanCheckoutApi(
        {
          reference: verified.summary.reference,
          claimToken: resolveTokenForClaim(verified),
        },
        'merchant'
      );
      try {
        sessionStorage.removeItem(GUEST_CHECKOUT_SESSION_KEY);
      } catch {
        // ignore
      }
      onClaimCompleteToDashboard(result.message);
    } catch (err) {
      const code =
        typeof err === 'object' && err && 'code' in err ? String((err as { code?: unknown }).code) : '';
      if (code === 'auth/email-already-in-use') {
        setAccountMode('login');
        setErrorMsg(
          'এই ইমেইলে ইতিমধ্যে একটি অ্যাকাউন্ট রয়েছে। পাসওয়ার্ড দিয়ে লগইন করুন — প্ল্যানটি সেই অ্যাকাউন্টেই যুক্ত হবে।'
        );
      } else {
        setErrorMsg(err instanceof Error && !code ? err.message : mapPortalAuthError(err, language));
      }
    } finally {
      setClaiming(false);
    }
  };

  const handleClaimWithGoogle = async () => {
    if (!verified || claiming) return;
    setErrorMsg(null);
    setClaiming(true);
    try {
      await loginWithGoogle('merchant');
      const result = await claimPublicPlanCheckoutApi(
        {
          reference: verified.summary.reference,
          claimToken: resolveTokenForClaim(verified),
        },
        'merchant'
      );
      try {
        sessionStorage.removeItem(GUEST_CHECKOUT_SESSION_KEY);
      } catch {
        // ignore
      }
      onClaimCompleteToDashboard(result.message);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : mapPortalAuthError(err, language));
    } finally {
      setClaiming(false);
    }
  };

  const emailLocked = Boolean(verified?.summary.buyerEmail);
  const phoneLocked = Boolean(verified?.summary.buyerPhone);

  return (
    <div className="min-h-screen page-canvas-warm bg-[#FAF6F0] text-[#1A2E2A] dark:!bg-[#0B1F1C] dark:!text-[#F4F7F5] flex flex-col">
      <header className="sticky top-0 z-20 topbar-warm bg-white/95 dark:!bg-[#0B1F1C]/95 backdrop-blur-md border-b border-[#E6DDD0] dark:!border-[#24544B]">
        <div className="max-w-3xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-3">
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
              {tr('লগইন', 'Login')}
            </button>
          </div>
        </div>
      </header>

      <main className="flex-1 max-w-xl w-full mx-auto px-4 sm:px-6 py-8 sm:py-12 space-y-6">
        <div className="text-center space-y-2">
          <div className="w-12 h-12 rounded-2xl bg-[#EAF6F3] dark:!bg-[#153D31] border border-[#C6E2DC] dark:!border-[#2A7861] text-[#0E6B5C] dark:!text-[#2FBF9B] flex items-center justify-center mx-auto">
            <ReceiptText className="w-6 h-6" />
          </div>
          <h1 className="text-2xl sm:text-3xl font-bold text-[#1A2E2A] dark:!text-[#F4F7F5]">
            পেমেন্ট করেছেন কিন্তু অ্যাকাউন্ট খোলা হয়নি?
          </h1>
        </div>

        {errorMsg && (
          <div
            role="alert"
            data-testid="claim-error-banner"
            className="rounded-xl bg-[#FDF2F2] dark:!bg-[#3D1F1F] border border-[#F2BDBD] dark:!border-[#863838] px-4 py-3 text-sm text-[#9B1C1C] dark:!text-[#FCA5A5] font-medium"
          >
            {errorMsg}
          </div>
        )}

        {!verified ? (
          <form
            onSubmit={handleVerify}
            data-testid="claim-verify-form"
            className="card-surface overflow-hidden"
          >
            <div className="card-header-teal px-6 py-4">
              <h2 className="text-base font-bold text-[#1A2E2A] dark:!text-[#F4F7F5]">
                পেমেন্ট খুঁজে বের করুন
              </h2>
            </div>
            <div className="p-6 space-y-4">
              <div>
                <label
                  htmlFor="claim-contact"
                  className="block text-xs sm:text-sm font-semibold text-[#1A2E2A] dark:!text-[#F4F7F5] mb-1.5"
                >
                  মোবাইল অথবা ইমেইল <span className="text-[#B42318]">*</span>
                </label>
                <input
                  id="claim-contact"
                  type="text"
                  required
                  value={contact}
                  onChange={(e) => setContact(e.target.value)}
                  placeholder="01XXXXXXXXX অথবা you@example.com"
                  className="w-full min-h-[44px] px-3.5 py-2.5 rounded-xl border text-sm dark:!bg-[#0E2723] dark:!border-[#24544B] dark:!text-[#F4F7F5]"
                />
              </div>

              <div>
                <label
                  htmlFor="claim-trx"
                  className="block text-xs sm:text-sm font-semibold text-[#1A2E2A] dark:!text-[#F4F7F5] mb-1.5"
                >
                  অর্ডার রেফারেন্স অথবা TrxID <span className="text-[#B42318]">*</span>
                </label>
                <input
                  id="claim-trx"
                  type="text"
                  required
                  value={referenceOrTrx}
                  onChange={(e) => setReferenceOrTrx(e.target.value)}
                  placeholder="যেমন: SXG-... অথবা TrxID"
                  className="w-full min-h-[44px] px-3.5 py-2.5 rounded-xl border text-sm font-mono uppercase dark:!bg-[#0E2723] dark:!border-[#24544B] dark:!text-[#F4F7F5]"
                />
              </div>

              <button
                type="submit"
                disabled={verifying}
                data-testid="claim-verify-submit-btn"
                className="w-full min-h-[48px] px-5 py-3 rounded-xl brand-bg text-white font-semibold text-sm inline-flex items-center justify-center gap-2 disabled:opacity-60 cursor-pointer"
              >
                <Search className="w-4 h-4" />
                {verifying ? 'যাচাই হচ্ছে...' : 'পেমেন্ট যাচাই করুন'}
              </button>

              <div className="rounded-xl bg-[#FAF6F0] dark:!bg-[#0E2723] border border-[#E6DDD0] dark:!border-[#24544B] p-3.5 flex items-start gap-2.5 text-xs text-[#5C6B66] dark:!text-[#B9CFC8]">
                <ShieldCheck className="w-4 h-4 text-[#0E6B5C] dark:!text-[#2FBF9B] shrink-0 mt-0.5" />
                <span>
                  যাচাইকৃত পেমেন্ট ও আপনার মোবাইল/ইমেইল মিললেই প্ল্যানটি নতুন বা বিদ্যমান অ্যাকাউন্টে যুক্ত হবে।
                </span>
              </div>
            </div>
          </form>
        ) : (
          <div className="card-surface overflow-hidden" data-testid="claim-activate-step">
            <div className="card-header-teal px-6 py-4 space-y-1">
              <div className="flex items-center gap-2 text-sm font-bold text-[#0E6B5C] dark:!text-[#2FBF9B]">
                <CheckCircle2 className="w-5 h-5 shrink-0" />
                <span>যাচাইকৃত পেমেন্ট পাওয়া গেছে</span>
              </div>
              <div className="text-sm font-bold text-[#1A2E2A] dark:!text-[#F4F7F5]">
                {verified.summary.planName} · {formatNumber(verified.summary.smsCount)} SMS · ৳
                {formatBdtAmount(verified.summary.amountBdt)}
              </div>
              <div className="text-xs font-mono text-[#4E5E59] dark:!text-[#B9CFC8]">
                রেফারেন্স: {verified.summary.reference}
                {verified.summary.transactionId ? ` · TrxID: ${verified.summary.transactionId}` : ''}
              </div>
            </div>

            <div className="p-6 space-y-5">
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

              <form onSubmit={handleClaimWithPassword} className="space-y-3.5">
                {accountMode === 'register' && (
                  <div>
                    <label className="block text-xs font-semibold text-[#1A2E2A] dark:!text-[#F4F7F5] mb-1">
                      নাম
                    </label>
                    <input
                      type="text"
                      required
                      value={fullName}
                      onChange={(e) => setFullName(e.target.value)}
                      className="w-full min-h-[44px] px-3.5 py-2 rounded-xl border text-sm dark:!bg-[#0E2723] dark:!border-[#24544B] dark:!text-[#F4F7F5]"
                    />
                  </div>
                )}

                <div>
                  <label className="flex items-center gap-1.5 text-xs font-semibold text-[#1A2E2A] dark:!text-[#F4F7F5] mb-1">
                    {emailLocked && <Lock className="w-3.5 h-3.5 text-[#0E6B5C] dark:!text-[#2FBF9B]" />}
                    ইমেইল
                  </label>
                  <input
                    type="email"
                    required
                    readOnly={emailLocked}
                    aria-readonly={emailLocked}
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    className={`w-full min-h-[44px] px-3.5 py-2 rounded-xl border text-sm ${
                      emailLocked
                        ? 'bg-[#F3EFE7] dark:!bg-[#0E2723] border-[#DDD2C1] dark:!border-[#24544B] opacity-90 cursor-not-allowed'
                        : 'dark:!bg-[#0E2723] dark:!border-[#24544B]'
                    } dark:!text-[#F4F7F5]`}
                  />
                </div>

                {phone && (
                  <div>
                    <label className="flex items-center gap-1.5 text-xs font-semibold text-[#1A2E2A] dark:!text-[#F4F7F5] mb-1">
                      {phoneLocked && <Lock className="w-3.5 h-3.5 text-[#0E6B5C] dark:!text-[#2FBF9B]" />}
                      মোবাইল
                    </label>
                    <input
                      type="tel"
                      readOnly={phoneLocked}
                      aria-readonly={phoneLocked}
                      value={phone}
                      onChange={(e) => setPhone(e.target.value)}
                      className={`w-full min-h-[44px] px-3.5 py-2 rounded-xl border text-sm font-mono ${
                        phoneLocked
                          ? 'bg-[#F3EFE7] dark:!bg-[#0E2723] border-[#DDD2C1] dark:!border-[#24544B] opacity-90 cursor-not-allowed'
                          : 'dark:!bg-[#0E2723] dark:!border-[#24544B]'
                      } dark:!text-[#F4F7F5]`}
                    />
                  </div>
                )}

                <div>
                  <label className="block text-xs font-semibold text-[#1A2E2A] dark:!text-[#F4F7F5] mb-1">
                    {accountMode === 'register' ? 'পাসওয়ার্ড সেট করুন' : 'পাসওয়ার্ড'}
                  </label>
                  <input
                    type="password"
                    required
                    minLength={6}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="কমপক্ষে ৬ অক্ষর"
                    className="w-full min-h-[44px] px-3.5 py-2 rounded-xl border text-sm dark:!bg-[#0E2723] dark:!border-[#24544B] dark:!text-[#F4F7F5]"
                  />
                </div>

                {accountMode === 'register' && (
                  <div>
                    <label className="block text-xs font-semibold text-[#1A2E2A] dark:!text-[#F4F7F5] mb-1">
                      পাসওয়ার্ড নিশ্চিত করুন
                    </label>
                    <input
                      type="password"
                      required
                      minLength={6}
                      value={confirmPassword}
                      onChange={(e) => setConfirmPassword(e.target.value)}
                      placeholder="আবার পাসওয়ার্ড দিন"
                      className="w-full min-h-[44px] px-3.5 py-2 rounded-xl border text-sm dark:!bg-[#0E2723] dark:!border-[#24544B] dark:!text-[#F4F7F5]"
                    />
                  </div>
                )}

                <button
                  type="submit"
                  disabled={claiming}
                  className="w-full min-h-[46px] px-5 py-2.5 rounded-xl brand-bg text-white font-semibold text-sm inline-flex items-center justify-center gap-2 disabled:opacity-60 cursor-pointer"
                >
                  <KeyRound className="w-4 h-4" />
                  {claiming
                    ? 'প্ল্যান সক্রিয় হচ্ছে...'
                    : accountMode === 'register'
                      ? 'অ্যাকাউন্ট খুলুন ও প্ল্যান সক্রিয় করুন'
                      : 'লগইন করে প্ল্যান যুক্ত করুন'}
                </button>
              </form>

              <div className="pt-2 border-t border-[#EFE7DB] dark:!border-[#24544B] space-y-2">
                <button
                  type="button"
                  disabled={claiming}
                  onClick={() => void handleClaimWithGoogle()}
                  className="btn-secondary-teal w-full min-h-[44px] px-4 py-2 rounded-xl text-sm font-semibold cursor-pointer disabled:opacity-60"
                >
                  Google দিয়ে চালিয়ে যান ও প্ল্যান সক্রিয় করুন
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setVerified(null);
                    setErrorMsg(null);
                  }}
                  className="w-full text-xs font-semibold text-[#5C6B66] dark:!text-[#B9CFC8] hover:underline cursor-pointer py-1"
                >
                  অন্য অর্ডার বা TrxID যাচাই করুন
                </button>
              </div>
            </div>
          </div>
        )}
      </main>
    </div>
  );
}
