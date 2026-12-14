import React, { useState } from 'react';
import {
  ArrowLeft,
  CheckCircle2,
  KeyRound,
  ReceiptText,
  Search,
  ShieldCheck,
} from 'lucide-react';
import {
  claimVerifiedPaymentApi,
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

interface PublicClaimPaymentPageProps {
  onNavigateHome: () => void;
  onOpenLogin: () => void;
  onClaimCompleteToDashboard: (toastMessage: string) => void;
}

export function PublicClaimPaymentPage({
  onNavigateHome,
  onOpenLogin,
  onClaimCompleteToDashboard,
}: PublicClaimPaymentPageProps) {
  const { language, tr } = usePreferences();

  // Step 1: Verify mobile/email + TrxID
  const [contact, setContact] = useState('');
  const [trxId, setTrxId] = useState('');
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

    if (!contact.trim() || trxId.trim().length < 6) {
      setErrorMsg('সঠিক মোবাইল নম্বর বা ইমেইল এবং TrxID লিখুন।');
      return;
    }

    setVerifying(true);
    try {
      const res = await verifyUnclaimedPaymentApi({
        contact: contact.trim(),
        trxId: trxId.trim(),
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

      const result = await claimVerifiedPaymentApi(verified.claimToken, 'merchant');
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
        setErrorMsg(mapPortalAuthError(err, language));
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
      const result = await claimVerifiedPaymentApi(verified.claimToken, 'merchant');
      onClaimCompleteToDashboard(result.message);
    } catch (err) {
      setErrorMsg(mapPortalAuthError(err, language));
    } finally {
      setClaiming(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#FAF6F0] text-[#1A2421] flex flex-col">
      <header className="sticky top-0 z-20 bg-[#FAF6F0]/95 backdrop-blur-md border-b border-[#E8E2D9]">
        <div className="max-w-3xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-3">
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

      <main className="flex-1 max-w-xl w-full mx-auto px-4 sm:px-6 py-10 sm:py-14 space-y-6">
        <div className="text-center space-y-2">
          <div className="w-12 h-12 rounded-2xl bg-[#EAF4F2] border border-[#C6E2DC] text-[#0E6B5C] flex items-center justify-center mx-auto">
            <ReceiptText className="w-6 h-6" />
          </div>
          <h1 className="text-2xl sm:text-3xl font-bold text-[#122622]">
            পেমেন্ট করেছি, অ্যাকাউন্ট পাইনি
          </h1>
          <p className="text-sm text-[#5A6A65] max-w-md mx-auto">
            অনলাইন পেমেন্ট সম্পন্ন করার পর অ্যাকাউন্ট তৈরি করতে না পারলে আপনার মোবাইল/ইমেইল এবং TrxID দিয়ে প্ল্যানটি পুনরুদ্ধার করুন।
          </p>
        </div>

        {errorMsg && (
          <div
            role="alert"
            data-testid="claim-error-banner"
            className="rounded-xl bg-[#FDF2F2] border border-[#F5C6C6] px-4 py-3 text-sm text-[#9B1C1C] font-medium"
          >
            {errorMsg}
          </div>
        )}

        {!verified ? (
          <form
            onSubmit={handleVerify}
            data-testid="claim-verify-form"
            className="card-surface p-6 sm:p-7 border border-[#ECE5DA] space-y-4"
          >
            <div>
              <label htmlFor="claim-contact" className="block text-xs sm:text-sm font-semibold text-[#122622] mb-1.5">
                মোবাইল নম্বর অথবা ইমেইল <span className="text-[#9B1C1C]">*</span>
              </label>
              <input
                id="claim-contact"
                type="text"
                required
                value={contact}
                onChange={(e) => setContact(e.target.value)}
                placeholder="01XXXXXXXXX অথবা you@example.com"
                className="w-full min-h-[44px] px-3.5 py-2.5 rounded-xl border border-[#D8D1C5] bg-white text-sm"
              />
            </div>

            <div>
              <label htmlFor="claim-trx" className="block text-xs sm:text-sm font-semibold text-[#122622] mb-1.5">
                Transaction ID (TrxID) <span className="text-[#9B1C1C]">*</span>
              </label>
              <input
                id="claim-trx"
                type="text"
                required
                value={trxId}
                onChange={(e) => setTrxId(e.target.value)}
                placeholder="যেমন: BKA9X2M4P1"
                className="w-full min-h-[44px] px-3.5 py-2.5 rounded-xl border border-[#D8D1C5] bg-white text-sm font-mono uppercase"
              />
            </div>

            <button
              type="submit"
              disabled={verifying}
              data-testid="claim-verify-submit-btn"
              className="w-full min-h-[48px] px-5 py-3 rounded-xl brand-bg text-white font-semibold text-sm inline-flex items-center justify-center gap-2 disabled:opacity-60 cursor-pointer"
            >
              <Search className="w-4 h-4" />
              {verifying ? 'পেমেন্ট যাচাই হচ্ছে...' : 'পেমেন্ট যাচাই করুন'}
            </button>

            <div className="rounded-xl bg-[#FAF6F0] border border-[#ECE5DA] p-3.5 flex items-start gap-2.5 text-xs text-[#5A6A65]">
              <ShieldCheck className="w-4 h-4 text-[#0E6B5C] shrink-0 mt-0.5" />
              <span>
                নিরাপত্তার জন্য যাচাইকৃত পেমেন্ট রেকর্ড ও সঠিক মোবাইল/ইমেইল মিললেই প্ল্যান পুনরুদ্ধার করা যাবে। পেমেন্টের ৩০ দিনের মধ্যে নিজে ক্লেইম করতে পারবেন।
              </span>
            </div>
          </form>
        ) : (
          <div className="card-surface p-6 sm:p-7 border border-[#ECE5DA] space-y-5" data-testid="claim-activate-step">
            <div className="rounded-xl bg-[#EAF4F2] border border-[#B8E2D7] p-4 space-y-1.5">
              <div className="flex items-center gap-2 text-sm font-bold text-[#0E6B5C]">
                <CheckCircle2 className="w-5 h-5 shrink-0" />
                <span>যাচাইকৃত পেমেন্ট পাওয়া গেছে!</span>
              </div>
              <div className="text-sm font-bold text-[#122622]">
                {verified.summary.planName} · {formatNumber(verified.summary.smsCount)} SMS · ৳
                {formatBdtAmount(verified.summary.amountBdt)}
              </div>
              <div className="text-xs font-mono text-[#4E5E59]">
                রেফারেন্স: {verified.summary.reference} · TrxID: {verified.summary.transactionId}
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

            <form onSubmit={handleClaimWithPassword} className="space-y-3.5">
              {accountMode === 'register' && (
                <div>
                  <label className="block text-xs font-semibold text-[#122622] mb-1">নাম</label>
                  <input
                    type="text"
                    required
                    value={fullName}
                    onChange={(e) => setFullName(e.target.value)}
                    className="w-full min-h-[44px] px-3.5 py-2 rounded-xl border border-[#D8D1C5] bg-white text-sm"
                  />
                </div>
              )}

              <div>
                <label className="block text-xs font-semibold text-[#122622] mb-1">ইমেইল</label>
                <input
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  className="w-full min-h-[44px] px-3.5 py-2 rounded-xl border border-[#D8D1C5] bg-white text-sm"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-[#122622] mb-1">
                  {accountMode === 'register' ? 'নতুন পাসওয়ার্ড সেট করুন' : 'পাসওয়ার্ড'}
                </label>
                <input
                  type="password"
                  required
                  minLength={6}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="কমপক্ষে ৬ অক্ষর"
                  className="w-full min-h-[44px] px-3.5 py-2 rounded-xl border border-[#D8D1C5] bg-white text-sm"
                />
              </div>

              {accountMode === 'register' && (
                <div>
                  <label className="block text-xs font-semibold text-[#122622] mb-1">
                    পাসওয়ার্ড নিশ্চিত করুন
                  </label>
                  <input
                    type="password"
                    required
                    minLength={6}
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    placeholder="আবার পাসওয়ার্ড দিন"
                    className="w-full min-h-[44px] px-3.5 py-2 rounded-xl border border-[#D8D1C5] bg-white text-sm"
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

            <div className="pt-2 border-t border-[#F0EAE1] space-y-2">
              <button
                type="button"
                disabled={claiming}
                onClick={() => void handleClaimWithGoogle()}
                className="w-full min-h-[44px] px-4 py-2 rounded-xl border border-[#D8D1C5] bg-white hover:bg-[#FAF6F0] text-sm font-semibold text-[#122622] cursor-pointer disabled:opacity-60"
              >
                Google দিয়ে চালিয়ে যান ও প্ল্যান ক্লেইম করুন
              </button>
              <button
                type="button"
                onClick={() => {
                  setVerified(null);
                  setErrorMsg(null);
                }}
                className="w-full text-xs font-semibold text-[#5A6A65] hover:text-[#122622] cursor-pointer py-1"
              >
                অন্য TrxID যাচাই করুন
              </button>
            </div>
          </div>
        )}
      </main>
    </div>
  );
}
