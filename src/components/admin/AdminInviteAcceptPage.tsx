import React, { useEffect, useState } from 'react';
import {
  createUserWithEmailAndPassword,
  signInWithEmailAndPassword,
  updateProfile,
} from 'firebase/auth';
import { AlertCircle, CheckCircle2, Eye, EyeOff, ShieldCheck } from 'lucide-react';
import { auth } from '../../lib/firebase';
import { BrandWordmark } from '../BrandWordmark';
import { QuickThemeLangControls } from '../PreferenceControls';
import {
  acceptStaffInviteApi,
  lookupStaffInviteApi,
  type StaffInviteLookupResult,
} from '../../services/firestoreService';
import { STAFF_ROLE_LABELS_BN } from '../../utils/prompt09Rules';

interface AdminInviteAcceptPageProps {
  token: string;
  onAccepted: () => void;
  onGoToAdminLogin: () => void;
}

export const AdminInviteAcceptPage: React.FC<AdminInviteAcceptPageProps> = ({
  token,
  onAccepted,
  onGoToAdminLogin,
}) => {
  const [lookup, setLookup] = useState<StaffInviteLookupResult | null>(null);
  const [loading, setLoading] = useState(true);
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [existingAccountMode, setExistingAccountMode] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setErrorMsg(null);
    lookupStaffInviteApi(token)
      .then((res) => {
        if (!active) return;
        setLookup(res);
      })
      .catch(() => {
        if (!active) return;
        setLookup({
          ok: false,
          message: 'আমন্ত্রণ লিংক যাচাই করা যায়নি।',
        });
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [token]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!lookup?.ok || !lookup.email || !lookup.name) return;
    setErrorMsg(null);

    if (password.length < 6) {
      setErrorMsg('পাসওয়ার্ড কমপক্ষে ৬ অক্ষরের হতে হবে।');
      return;
    }

    if (!existingAccountMode && password !== confirmPassword) {
      setErrorMsg('পাসওয়ার্ড দুটি মেলেনি।');
      return;
    }

    setSubmitting(true);
    try {
      const cleanEmail = lookup.email.trim().toLowerCase();

      if (existingAccountMode) {
        await signInWithEmailAndPassword(auth, cleanEmail, password);
      } else {
        try {
          const cred = await createUserWithEmailAndPassword(auth, cleanEmail, password);
          await updateProfile(cred.user, { displayName: lookup.name });
        } catch (err: unknown) {
          const code = (err as { code?: string })?.code ?? '';
          if (code === 'auth/email-already-in-use') {
            try {
              await signInWithEmailAndPassword(auth, cleanEmail, password);
            } catch {
              setExistingAccountMode(true);
              setErrorMsg(
                'এই ইমেইলে ইতিমধ্যেই একটি অ্যাকাউন্ট রয়েছে। অনুগ্রহ করে সেই অ্যাকাউন্টের বর্তমান পাসওয়ার্ড দিয়ে নিশ্চিত করুন।'
              );
              setSubmitting(false);
              return;
            }
          } else {
            throw err;
          }
        }
      }

      const acceptRes = await acceptStaffInviteApi(token);
      setSuccessMsg(acceptRes.message);
      setTimeout(() => {
        onAccepted();
      }, 900);
    } catch (err: unknown) {
      const code = (err as { code?: string })?.code ?? '';
      if (code === 'auth/wrong-password' || code === 'auth/invalid-credential') {
        setErrorMsg('পাসওয়ার্ড সঠিক নয়। অনুগ্রহ করে আবার চেষ্টা করুন।');
      } else if (code === 'auth/weak-password') {
        setErrorMsg('আরেকটু শক্তিশালী পাসওয়ার্ড দিন (কমপক্ষে ৬ অক্ষর)।');
      } else {
        setErrorMsg(
          err instanceof Error ? err.message : 'অ্যাকাউন্ট সক্রিয় করা সম্ভব হয়নি।'
        );
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#FAF6F0] flex flex-col items-center justify-center px-4 py-10">
      <div className="w-full max-w-md space-y-6">
        <div className="flex justify-end">
          <QuickThemeLangControls compact />
        </div>
        <div className="flex flex-col items-center gap-3 text-center">
          <BrandWordmark size="lg" />
          <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-[#E6F4F1] text-[#0E6B5C] text-xs font-semibold">
            <ShieldCheck className="w-3.5 h-3.5" />
            অ্যাডমিন স্টাফ আমন্ত্রণ
          </div>
        </div>

        <div className="bg-white border border-[#E6DFD3] rounded-2xl p-6 shadow-sm space-y-5">
          {loading ? (
            <div className="py-8 text-center text-sm text-[#5A6D68]">
              আমন্ত্রণ লিংক যাচাই করা হচ্ছে...
            </div>
          ) : !lookup?.ok ? (
            <div className="space-y-4 text-center py-4">
              <div className="w-12 h-12 rounded-2xl bg-[#FDECEA] text-[#B42318] flex items-center justify-center mx-auto">
                <AlertCircle className="w-6 h-6" />
              </div>
              <h1 className="font-serif-bn text-xl font-bold text-[#122622]">
                আমন্ত্রণ লিংক কার্যকর নয়
              </h1>
              <p className="text-sm text-[#4A5D58]">
                {lookup?.message || 'এই আমন্ত্রণ লিংকটির মেয়াদ শেষ হয়ে গেছে বা ইতিমধ্যেই ব্যবহৃত হয়েছে।'}
              </p>
              <button
                type="button"
                onClick={onGoToAdminLogin}
                className="w-full py-2.5 rounded-xl bg-[#0E6B5C] hover:bg-[#0A5448] text-white text-sm font-semibold cursor-pointer"
              >
                অ্যাডমিন লগইনে যান
              </button>
            </div>
          ) : successMsg ? (
            <div className="space-y-4 text-center py-4">
              <div className="w-12 h-12 rounded-2xl bg-[#E6F4F1] text-[#0E6B5C] flex items-center justify-center mx-auto">
                <CheckCircle2 className="w-6 h-6" />
              </div>
              <h1 className="font-serif-bn text-xl font-bold text-[#122622]">
                অ্যাকাউন্ট সক্রিয় হয়েছে
              </h1>
              <p className="text-sm text-[#4A5D58]">{successMsg}</p>
            </div>
          ) : (
            <form onSubmit={handleSubmit} className="space-y-4">
              <div>
                <h1 className="font-serif-bn text-xl font-bold text-[#122622]">
                  স্টাফ অ্যাকাউন্ট সক্রিয় করুন
                </h1>
              </div>

              <div className="bg-[#FAF6F0] border border-[#E6DFD3] rounded-xl p-3.5 space-y-1 text-sm">
                <div className="flex justify-between gap-2">
                  <span className="text-[#5A6D68]">নাম</span>
                  <span data-no-translate="true" className="font-semibold text-[#122622]">{lookup.name}</span>
                </div>
                <div className="flex justify-between gap-2">
                  <span className="text-[#5A6D68]">ইমেইল</span>
                  <span data-no-translate="true" className="font-mono text-xs text-[#122622]">{lookup.email}</span>
                </div>
                <div className="flex justify-between gap-2">
                  <span className="text-[#5A6D68]">ভূমিকা</span>
                  <span className="font-semibold text-[#0E6B5C]">
                    {lookup.rolePreset ? STAFF_ROLE_LABELS_BN[lookup.rolePreset] : 'স্টাফ'}
                  </span>
                </div>
              </div>

              {errorMsg && (
                <div className="bg-[#FDECEA] border border-[#F5C2BC] text-[#B42318] rounded-xl p-3 text-xs font-medium">
                  {errorMsg}
                </div>
              )}

              <div>
                <label className="block text-xs font-semibold text-[#122622] mb-1.5">
                  {existingAccountMode ? 'বর্তমান অ্যাকাউন্টের পাসওয়ার্ড' : 'নতুন পাসওয়ার্ড'}
                </label>
                <div className="relative">
                  <input
                    type={showPassword ? 'text' : 'password'}
                    required
                    minLength={6}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="কমপক্ষে ৬ অক্ষর"
                    className="w-full px-3.5 py-2.5 pr-10 rounded-xl border border-[#DDD5C7] text-sm focus:outline-none focus:border-[#0E6B5C]"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((v) => !v)}
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-[#5A6D68] cursor-pointer"
                  >
                    {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>

              {!existingAccountMode && (
                <div>
                  <label className="block text-xs font-semibold text-[#122622] mb-1.5">
                    পাসওয়ার্ড নিশ্চিত করুন
                  </label>
                  <input
                    type={showPassword ? 'text' : 'password'}
                    required
                    minLength={6}
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    placeholder="একই পাসওয়ার্ড আবার লিখুন"
                    className="w-full px-3.5 py-2.5 rounded-xl border border-[#DDD5C7] text-sm focus:outline-none focus:border-[#0E6B5C]"
                  />
                </div>
              )}

              <button
                type="submit"
                disabled={submitting}
                className="w-full py-3 rounded-xl bg-[#0E6B5C] hover:bg-[#0A5448] text-white text-sm font-semibold transition-colors cursor-pointer disabled:opacity-50"
              >
                {submitting ? 'সক্রিয় হচ্ছে...' : 'আমন্ত্রণ গ্রহণ ও লগইন করুন'}
              </button>

              <button
                type="button"
                onClick={() => {
                  setExistingAccountMode((v) => !v);
                  setErrorMsg(null);
                }}
                className="w-full text-xs font-semibold text-[#0E6B5C] hover:underline cursor-pointer"
              >
                {existingAccountMode
                  ? 'নতুন পাসওয়ার্ড সেট করতে চান?'
                  : 'এই ইমেইলে আগে থেকেই অ্যাকাউন্ট আছে? বর্তমান পাসওয়ার্ড দিয়ে যুক্ত হন'}
              </button>
            </form>
          )}
        </div>
      </div>
    </div>
  );
};
