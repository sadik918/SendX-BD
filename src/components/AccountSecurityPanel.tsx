import React, { useEffect, useState } from 'react';
import {
  Check,
  CheckCircle2,
  Copy,
  Download,
  Eye,
  EyeOff,
  KeyRound,
  Laptop,
  Link2,
  LogOut,
  ShieldAlert,
  ShieldCheck,
  Trash2,
} from 'lucide-react';
import {
  changePasswordAndRevokeOthers,
  confirm2faSetupApi,
  disable2faApi,
  downloadMyMerchantDataApi,
  fetch2faStatusApi,
  fetchActiveSessionsApi,
  fetchMyDeletionRequestApi,
  getLinkedAuthProviders,
  linkGoogleToCurrentUser,
  linkPasswordToCurrentUser,
  revokeSessionApi,
  start2faSetupApi,
  submitMyDeletionRequestApi,
} from '../services/prompt11Service';
import type { DataDeletionRequestRecord, UserSessionRecord } from '../types/models';
import { auth } from '../lib/firebase';
import { ensureCurrentSessionIncluded } from '../utils/adminTabHelpers';
import { validateLinkPasswordForm, type LinkedProviderState } from '../utils/authFormRules';
import { formatNumber } from '../utils/smsUtils';
import { useOffline } from './OfflineContext';
import { usePreferences } from './PreferencesContext';

interface AccountSecurityPanelProps {
  portal: 'merchant' | 'admin';
  userEmail: string;
  onSendPasswordReset: () => Promise<void>;
  onLogoutAllDevices: () => Promise<void>;
  isSingleUser?: boolean;
}

export function AccountSecurityPanel({
  portal,
  userEmail,
  onSendPasswordReset,
  onLogoutAllDevices,
  isSingleUser = false,
}: AccountSecurityPanelProps) {
  const { language, tr } = usePreferences();
  const { isOnline, getBlockedMessage } = useOffline();

  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  // Linked Sign-In Methods (Email/Password + Google on the exact same Firebase UID)
  const [linkedProviders, setLinkedProviders] = useState<LinkedProviderState>(() =>
    getLinkedAuthProviders()
  );
  const [showLinkPwdForm, setShowLinkPwdForm] = useState(false);
  const [linkNewPassword, setLinkNewPassword] = useState('');
  const [linkConfirmPassword, setLinkConfirmPassword] = useState('');
  const [showLinkPasswordText, setShowLinkPasswordText] = useState(false);

  // Active Sessions
  const [sessions, setSessions] = useState<UserSessionRecord[]>([]);
  const [idleHours, setIdleHours] = useState<number>(portal === 'admin' ? 24 : 168);
  const [sessionsLoading, setSessionsLoading] = useState(true);

  // Change Password (in-app, kills other sessions)
  const [showPwdForm, setShowPwdForm] = useState(false);
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');

  // TOTP 2FA
  const [twoFaEnabled, setTwoFaEnabled] = useState(false);
  const [recoveryLeft, setRecoveryLeft] = useState(0);
  const [setupData, setSetupData] = useState<{
    manualKey: string;
    qrDataUrl: string;
  } | null>(null);
  const [totpCode, setTotpCode] = useState('');
  const [freshRecoveryCodes, setFreshRecoveryCodes] = useState<string[] | null>(null);
  const [disableCode, setDisableCode] = useState('');
  const [showDisableForm, setShowDisableForm] = useState(false);
  const [copiedCodes, setCopiedCodes] = useState(false);

  // Merchant-only Data Export & Account Deletion Request
  const [deletionReq, setDeletionReq] = useState<DataDeletionRequestRecord | null>(null);
  const [deletionReason, setDeletionReason] = useState('');
  const [showDeleteForm, setShowDeleteForm] = useState(false);

  const loadData = async () => {
    setSessionsLoading(true);
    setLinkedProviders(getLinkedAuthProviders());
    try {
      const [sRes, faRes] = await Promise.all([
        fetchActiveSessionsApi().catch(() => ({
          sessions: [],
          idleTimeoutHours: { merchant: 168, admin: 24 },
        })),
        fetch2faStatusApi().catch(() => ({
          enabled: false,
          recoveryCodesRemaining: 0,
          enrolledAtIso: null,
        })),
      ]);
      const fbUser = auth.currentUser;
      const lastSignInMs = fbUser?.metadata?.lastSignInTime
        ? Date.parse(fbUser.metadata.lastSignInTime)
        : null;
      const mergedSessions = ensureCurrentSessionIncluded({
        sessions: sRes.sessions,
        portal,
        uid: fbUser?.uid ?? null,
        userAgent: typeof navigator !== 'undefined' ? navigator.userAgent : null,
        lastSignInMs: Number.isFinite(lastSignInMs ?? NaN) ? lastSignInMs : null,
      });
      setSessions(mergedSessions);
      setIdleHours(
        portal === 'admin' ? sRes.idleTimeoutHours.admin : sRes.idleTimeoutHours.merchant
      );
      setTwoFaEnabled(faRes.enabled);
      setRecoveryLeft(faRes.recoveryCodesRemaining);

      if (portal === 'merchant' && !isSingleUser) {
        const dReq = await fetchMyDeletionRequestApi().catch(() => null);
        setDeletionReq(dReq);
      }
    } finally {
      setSessionsLoading(false);
    }
  };

  useEffect(() => {
    void loadData();
  }, [portal]);

  const handleRevokeSession = async (sessionId: string) => {
    if (!isOnline) {
      setNotice({ ok: false, text: getBlockedMessage() });
      return;
    }
    setBusy(true);
    setNotice(null);
    try {
      const msg = await revokeSessionApi(sessionId);
      setNotice({ ok: true, text: msg });
      await loadData();
    } catch (err) {
      setNotice({ ok: false, text: err instanceof Error ? err.message : 'সেশন বাতিল করা যায়নি।' });
    } finally {
      setBusy(false);
    }
  };

  const handleLinkPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isOnline) {
      setNotice({ ok: false, text: getBlockedMessage() });
      return;
    }
    const validation = validateLinkPasswordForm({
      newPassword: linkNewPassword,
      confirmPassword: linkConfirmPassword,
      language,
    });
    if (!validation.valid) {
      setNotice({ ok: false, text: validation.error || 'সঠিক পাসওয়ার্ড দিন।' });
      return;
    }
    setBusy(true);
    setNotice(null);
    try {
      const msg = await linkPasswordToCurrentUser(linkNewPassword, language);
      setLinkNewPassword('');
      setLinkConfirmPassword('');
      setShowLinkPwdForm(false);
      setLinkedProviders(getLinkedAuthProviders());
      setNotice({ ok: true, text: msg });
    } catch (err) {
      setNotice({
        ok: false,
        text: err instanceof Error ? err.message : 'পাসওয়ার্ড যুক্ত করা যায়নি।',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleLinkGoogle = async () => {
    if (!isOnline) {
      setNotice({ ok: false, text: getBlockedMessage() });
      return;
    }
    setBusy(true);
    setNotice(null);
    try {
      const msg = await linkGoogleToCurrentUser(language);
      setLinkedProviders(getLinkedAuthProviders());
      setNotice({ ok: true, text: msg });
    } catch (err) {
      setNotice({
        ok: false,
        text: err instanceof Error ? err.message : 'Google অ্যাকাউন্ট যুক্ত করা যায়নি।',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleChangePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isOnline) {
      setNotice({ ok: false, text: getBlockedMessage() });
      return;
    }
    setBusy(true);
    setNotice(null);
    try {
      const msg = await changePasswordAndRevokeOthers(currentPassword, newPassword);
      setCurrentPassword('');
      setNewPassword('');
      setShowPwdForm(false);
      setNotice({ ok: true, text: msg });
      await loadData();
    } catch (err) {
      setNotice({
        ok: false,
        text:
          err instanceof Error && !err.message.includes('Firebase:')
            ? err.message
            : 'বর্তমান পাসওয়ার্ড সঠিক নয় বা পাসওয়ার্ড পরিবর্তন করা যায়নি।',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleStart2fa = async () => {
    if (!isOnline) {
      setNotice({ ok: false, text: getBlockedMessage() });
      return;
    }
    setBusy(true);
    setNotice(null);
    try {
      const res = await start2faSetupApi();
      setSetupData({ manualKey: res.manualKey, qrDataUrl: res.qrDataUrl });
      setTotpCode('');
      setFreshRecoveryCodes(null);
    } catch (err) {
      setNotice({ ok: false, text: err instanceof Error ? err.message : '2FA সেটআপ শুরু করা যায়নি।' });
    } finally {
      setBusy(false);
    }
  };

  const handleConfirm2fa = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isOnline) {
      setNotice({ ok: false, text: getBlockedMessage() });
      return;
    }
    setBusy(true);
    setNotice(null);
    try {
      const res = await confirm2faSetupApi(totpCode);
      setSetupData(null);
      setTotpCode('');
      setTwoFaEnabled(true);
      setRecoveryLeft(res.recoveryCodes.length);
      setFreshRecoveryCodes(res.recoveryCodes);
      setNotice({ ok: true, text: res.message });
    } catch (err) {
      setNotice({ ok: false, text: err instanceof Error ? err.message : 'কোড সঠিক নয়।' });
    } finally {
      setBusy(false);
    }
  };

  const handleDisable2fa = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isOnline) {
      setNotice({ ok: false, text: getBlockedMessage() });
      return;
    }
    setBusy(true);
    setNotice(null);
    try {
      const msg = await disable2faApi(disableCode);
      setTwoFaEnabled(false);
      setRecoveryLeft(0);
      setDisableCode('');
      setShowDisableForm(false);
      setFreshRecoveryCodes(null);
      setNotice({ ok: true, text: msg });
    } catch (err) {
      setNotice({ ok: false, text: err instanceof Error ? err.message : '2FA বন্ধ করা যায়নি।' });
    } finally {
      setBusy(false);
    }
  };

  const handleCopyRecoveryCodes = async () => {
    if (!freshRecoveryCodes) return;
    try {
      await navigator.clipboard.writeText(freshRecoveryCodes.join('\n'));
      setCopiedCodes(true);
      setTimeout(() => setCopiedCodes(false), 2000);
    } catch {
      // ignore
    }
  };

  const handleExportMyData = async (format: 'json' | 'csv') => {
    setBusy(true);
    setNotice(null);
    try {
      await downloadMyMerchantDataApi(format);
      setNotice({ ok: true, text: `আপনার ডেটা (${format.toUpperCase()}) ডাউনলোড হয়েছে।` });
    } catch (err) {
      setNotice({ ok: false, text: err instanceof Error ? err.message : 'এক্সপোর্ট করা যায়নি।' });
    } finally {
      setBusy(false);
    }
  };

  const handleRequestDeletion = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isOnline) {
      setNotice({ ok: false, text: getBlockedMessage() });
      return;
    }
    setBusy(true);
    setNotice(null);
    try {
      const msg = await submitMyDeletionRequestApi(deletionReason);
      setShowDeleteForm(false);
      setDeletionReason('');
      setNotice({ ok: true, text: msg });
      await loadData();
    } catch (err) {
      setNotice({ ok: false, text: err instanceof Error ? err.message : 'অনুরোধ জমা দেওয়া যায়নি।' });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-5">
      {notice && (
        <div
          role={notice.ok ? 'status' : 'alert'}
          className={`rounded-xl px-3.5 py-3 border text-sm flex items-start gap-2 ${
            notice.ok
              ? 'bg-[#ECF7F4] border-[#B8E2D7] text-[#0A5247]'
              : 'bg-[#FDF2F2] border-[#F5C6C6] text-[#9B1C1C]'
          }`}
        >
          {notice.ok ? (
            <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
          ) : (
            <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5" />
          )}
          <span>{notice.text}</span>
        </div>
      )}

      {/* 1. Optional Authenticator-App TOTP 2FA */}
      <div className="rounded-2xl bg-[#FAF6F0] border border-[#E8E2D9] p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <ShieldCheck className="w-4 h-4 brand-text shrink-0" />
            <h3 className="text-sm font-bold text-[#122622]">
              {tr('২-ধাপ যাচাই (Authenticator 2FA)', 'Two-Step Verification (TOTP 2FA)')}
            </h3>
          </div>
          <span
            data-testid="account-2fa-status-badge"
            className={`px-2.5 py-0.5 rounded-full text-xs font-bold ${
              twoFaEnabled
                ? 'bg-[#ECF7F4] text-[#0A5247] border border-[#B8E2D7]'
                : 'bg-white text-[#5A6A65] border border-[#D8D1C5]'
            }`}
          >
            {twoFaEnabled ? 'চালু আছে' : 'বন্ধ আছে'}
          </span>
        </div>

        <p className="text-xs text-[#4E5E59] leading-relaxed">
          {twoFaEnabled
            ? `Google Authenticator বা যেকোনো TOTP অ্যাপ দিয়ে লগইন সুরক্ষিত আছে। অবশিষ্ট রিকভারি কোড: ${formatNumber(recoveryLeft)}টি।`
            : 'অথেনটিকেটর অ্যাপ (Google Authenticator / Authy) যুক্ত করলে লগইনের সময় ৬ সংখ্যার কোড লাগবে। এটি চালু করলে বর্তমান সেশন বন্ধ হবে না।'}
        </p>

        {freshRecoveryCodes && freshRecoveryCodes.length > 0 && (
          <div
            data-testid="recovery-codes-box"
            className="rounded-xl bg-[#FFFDF8] border-2 border-[#E9A426] p-3.5 space-y-2.5"
          >
            <div className="text-xs font-bold text-[#7A4F00]">
              এক-ব্যবহারের ৮টি রিকভারি কোড (শুধুমাত্র একবার দেখানো হচ্ছে — নিরাপদে লিখে রাখুন)
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 font-mono text-xs text-[#122622]">
              {freshRecoveryCodes.map((c) => (
                <div
                  key={c}
                  className="rounded-lg bg-white border border-[#E8E2D9] px-2.5 py-1.5 text-center font-bold"
                >
                  {c}
                </div>
              ))}
            </div>
            <button
              type="button"
              onClick={() => void handleCopyRecoveryCodes()}
              className="min-h-[36px] px-3 py-1.5 rounded-lg bg-white border border-[#D8D1C5] text-xs font-semibold text-[#122622] inline-flex items-center gap-1.5 cursor-pointer"
            >
              {copiedCodes ? <Check className="w-3.5 h-3.5 brand-text" /> : <Copy className="w-3.5 h-3.5" />}
              {copiedCodes ? 'কপি হয়েছে' : 'সব কোড কপি করুন'}
            </button>
          </div>
        )}

        {!twoFaEnabled && !setupData && (
          <button
            type="button"
            disabled={busy}
            onClick={() => void handleStart2fa()}
            data-testid="start-2fa-setup-btn"
            className="min-h-[40px] px-4 py-2 rounded-xl brand-bg text-white text-xs font-semibold cursor-pointer disabled:opacity-60"
          >
            2FA চালু করুন
          </button>
        )}

        {setupData && (
          <form onSubmit={handleConfirm2fa} className="space-y-3 rounded-xl bg-white border border-[#E8E2D9] p-4">
            <div className="flex flex-col sm:flex-row items-center gap-4">
              <img
                src={setupData.qrDataUrl}
                alt="2FA QR Code"
                className="w-36 h-36 rounded-xl border border-[#E8E2D9] bg-white p-1"
              />
              <div className="space-y-2 flex-1 min-w-0">
                <div className="text-xs font-semibold text-[#122622]">
                  অথেনটিকেটর অ্যাপ দিয়ে QR স্ক্যান করুন অথবা ম্যানুয়াল কী দিন:
                </div>
                <div
                  data-no-translate="true"
                  data-testid="totp-manual-key"
                  className="rounded-lg bg-[#FAF6F0] border border-[#E8E2D9] px-3 py-2 font-mono text-xs break-all text-[#122622] select-all"
                >
                  {setupData.manualKey}
                </div>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <input
                type="text"
                inputMode="numeric"
                value={totpCode}
                onChange={(e) => setTotpCode(e.target.value)}
                placeholder="৬ সংখ্যার কোড"
                maxLength={10}
                required
                data-testid="totp-confirm-input"
                className="flex-1 min-w-[160px] min-h-[42px] px-3.5 py-2 rounded-xl bg-white border border-[#D8D1C5] font-mono text-sm text-[#122622]"
              />
              <button
                type="submit"
                disabled={busy}
                data-testid="totp-confirm-submit"
                className="min-h-[42px] px-4 py-2 rounded-xl brand-bg text-white text-xs font-semibold cursor-pointer disabled:opacity-60"
              >
                নিশ্চিত ও চালু করুন
              </button>
              <button
                type="button"
                onClick={() => setSetupData(null)}
                className="min-h-[42px] px-3 py-2 rounded-xl border border-[#D8D1C5] text-xs font-semibold text-[#5A6A65] cursor-pointer"
              >
                বাতিল
              </button>
            </div>
          </form>
        )}

        {twoFaEnabled && !showDisableForm && (
          <button
            type="button"
            onClick={() => setShowDisableForm(true)}
            className="min-h-[38px] px-3.5 py-1.5 rounded-xl border border-[#F5C6C6] bg-white text-xs font-semibold text-[#9B1C1C] cursor-pointer"
          >
            2FA বন্ধ করুন
          </button>
        )}

        {twoFaEnabled && showDisableForm && (
          <form onSubmit={handleDisable2fa} className="flex flex-wrap items-center gap-2">
            <input
              type="text"
              value={disableCode}
              onChange={(e) => setDisableCode(e.target.value)}
              placeholder="বর্তমান ৬ সংখ্যার বা রিকভারি কোড"
              required
              className="flex-1 min-w-[180px] min-h-[40px] px-3 py-2 rounded-xl bg-white border border-[#D8D1C5] font-mono text-xs"
            />
            <button
              type="submit"
              disabled={busy}
              className="min-h-[40px] px-3.5 py-2 rounded-xl bg-[#9B1C1C] text-white text-xs font-semibold cursor-pointer"
            >
              নিশ্চিত বন্ধ করুন
            </button>
            <button
              type="button"
              onClick={() => setShowDisableForm(false)}
              className="min-h-[40px] px-3 py-2 rounded-xl border border-[#D8D1C5] bg-white text-xs font-semibold text-[#5A6A65] cursor-pointer"
            >
              বাতিল
            </button>
          </form>
        )}
      </div>

      {/* 2. Linked Sign-In Methods (Email/Password + Google on Same Account) */}
      <div
        className="rounded-2xl bg-[#FAF6F0] border border-[#E8E2D9] p-4 space-y-3"
        data-testid="linked-providers-card"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Link2 className="w-4 h-4 brand-text shrink-0" />
            <h3 className="text-sm font-bold text-[#122622]">
              {tr('লগইন পদ্ধতি ও একই অ্যাকাউন্ট লিংক', 'Linked Sign-In Methods')}
            </h3>
          </div>
          {linkedProviders.bothLinked && (
            <span className="px-2.5 py-0.5 rounded-full text-xs font-bold bg-[#ECF7F4] text-[#0A5247] border border-[#B8E2D7]">
              {tr('দুটিই যুক্ত আছে', 'Both Linked')}
            </span>
          )}
        </div>

        <p className="text-xs text-[#4E5E59] leading-relaxed">
          {linkedProviders.bothLinked
            ? tr(
                'ইমেইল ও পাসওয়ার্ড এবং Google — দুটিই এই একই অ্যাকাউন্টে যুক্ত আছে। যেকোনো পদ্ধতিতে লগইন করলে এই একই অ্যাকাউন্ট খুলবে।',
                'Both Email/Password and Google are linked to this exact account. Signing in with either method opens the same account.'
              )
            : tr(
                'ইমেইল+পাসওয়ার্ড এবং একই Gmail দিয়ে Continue with Google — দুটিই যুক্ত রাখলে যেভাবেই লগইন করুন, একই অ্যাকাউন্ট খুলবে।',
                'Link both Email/Password and Google to this account so signing in with either method always opens the exact same account.'
              )}
        </p>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs">
          <div className="rounded-xl bg-white border border-[#E8E2D9] px-3 py-2.5 flex items-center justify-between gap-2">
            <span className="font-semibold text-[#122622]">
              {tr('ইমেইল ও পাসওয়ার্ড', 'Email & Password')}
            </span>
            <span
              className={`font-bold ${
                linkedProviders.hasPassword ? 'text-[#0E6B5C]' : 'text-[#8A5A00]'
              }`}
            >
              {linkedProviders.hasPassword
                ? tr('যুক্ত আছে', 'Connected')
                : tr('সেট করা নেই', 'Not set')}
            </span>
          </div>
          <div className="rounded-xl bg-white border border-[#E8E2D9] px-3 py-2.5 flex items-center justify-between gap-2">
            <span className="font-semibold text-[#122622]">
              {tr('Google অ্যাকাউন্ট', 'Google Sign-In')}
            </span>
            <span
              className={`font-bold ${
                linkedProviders.hasGoogle ? 'text-[#0E6B5C]' : 'text-[#8A5A00]'
              }`}
            >
              {linkedProviders.hasGoogle
                ? tr('যুক্ত আছে', 'Connected')
                : tr('যুক্ত নেই', 'Not linked')}
            </span>
          </div>
        </div>

        {(!linkedProviders.hasPassword || !linkedProviders.hasGoogle) && (
          <div className="flex flex-wrap gap-2">
            {!linkedProviders.hasPassword && (
              <button
                type="button"
                disabled={busy}
                onClick={() => setShowLinkPwdForm((v) => !v)}
                data-testid="link-password-toggle-btn"
                className="min-h-[40px] px-3.5 py-2 rounded-xl brand-bg text-white text-xs font-semibold cursor-pointer disabled:opacity-60"
              >
                {tr('পাসওয়ার্ড সেট করুন (একই অ্যাকাউন্টে)', 'Set Password for This Account')}
              </button>
            )}
            {!linkedProviders.hasGoogle && (
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleLinkGoogle()}
                data-testid="link-google-btn"
                className="min-h-[40px] px-3.5 py-2 rounded-xl bg-white border border-[#D8D1C5] text-xs font-semibold text-[#122622] hover:bg-[#F5EFE6] cursor-pointer disabled:opacity-60"
              >
                {tr('Google অ্যাকাউন্ট লিংক করুন', 'Link Google Account')}
              </button>
            )}
          </div>
        )}

        {showLinkPwdForm && !linkedProviders.hasPassword && (
          <form
            onSubmit={handleLinkPassword}
            className="rounded-xl bg-white border border-[#E8E2D9] p-3.5 space-y-2.5"
          >
            <p className="text-xs text-[#4E5E59]">
              {tr(
                `${userEmail} অ্যাকাউন্টের জন্য পাসওয়ার্ড সেট করুন — এরপর ইমেইল+পাসওয়ার্ড এবং Google দুটিতেই এই একই অ্যাকাউন্ট খুলবে।`,
                `Set a password for ${userEmail} so both Email/Password and Google open this exact same account.`
              )}
            </p>
            <div className="relative">
              <input
                type={showLinkPasswordText ? 'text' : 'password'}
                value={linkNewPassword}
                onChange={(e) => setLinkNewPassword(e.target.value)}
                placeholder={tr('নতুন পাসওয়ার্ড (কমপক্ষে ৬ অক্ষর)', 'New password (min 6 characters)')}
                minLength={6}
                maxLength={128}
                required
                className="w-full min-h-[40px] pl-3 pr-10 py-2 rounded-xl border border-[#D8D1C5] text-xs"
              />
              <button
                type="button"
                onClick={() => setShowLinkPasswordText((v) => !v)}
                aria-label={tr('পাসওয়ার্ড দেখুন/লুকান', 'Toggle password visibility')}
                className="absolute right-1.5 top-1/2 -translate-y-1/2 min-h-[32px] min-w-[32px] flex items-center justify-center text-[#5A6A65] cursor-pointer"
              >
                {showLinkPasswordText ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>
            <input
              type={showLinkPasswordText ? 'text' : 'password'}
              value={linkConfirmPassword}
              onChange={(e) => setLinkConfirmPassword(e.target.value)}
              placeholder={tr('পাসওয়ার্ড পুনরায় লিখুন', 'Confirm password')}
              minLength={6}
              maxLength={128}
              required
              className="w-full min-h-[40px] px-3 py-2 rounded-xl border border-[#D8D1C5] text-xs"
            />
            <div className="flex gap-2">
              <button
                type="submit"
                disabled={busy}
                data-testid="link-password-submit-btn"
                className="min-h-[38px] px-4 py-1.5 rounded-xl brand-bg text-white text-xs font-semibold cursor-pointer disabled:opacity-60"
              >
                {tr('পাসওয়ার্ড যুক্ত করুন', 'Save & Link Password')}
              </button>
              <button
                type="button"
                onClick={() => {
                  setShowLinkPwdForm(false);
                  setLinkNewPassword('');
                  setLinkConfirmPassword('');
                }}
                className="min-h-[38px] px-3 py-1.5 rounded-xl border border-[#D8D1C5] text-xs font-semibold text-[#5A6A65] cursor-pointer"
              >
                {tr('বাতিল', 'Cancel')}
              </button>
            </div>
          </form>
        )}
      </div>

      {/* 3. Password Change & Logout All */}
      <div className="rounded-2xl bg-[#FAF6F0] border border-[#E8E2D9] p-4 space-y-3">
        <div className="flex items-center gap-2">
          <KeyRound className="w-4 h-4 brand-text shrink-0" />
          <h3 className="text-sm font-bold text-[#122622]">পাসওয়ার্ড ও সব ডিভাইস লগআউট</h3>
        </div>
        <div className="text-xs text-[#5A6A65]">
          অ্যাকাউন্ট: <strong data-no-translate="true" className="text-[#122622]">{userEmail}</strong> · নিষ্ক্রিয় সেশন সীমা:{' '}
          <strong className="tabular-nums">{formatNumber(idleHours)} ঘণ্টা</strong>
        </div>

        <div className="flex flex-wrap gap-2">
          {linkedProviders.hasPassword && (
            <button
              type="button"
              disabled={busy}
              onClick={() => setShowPwdForm((v) => !v)}
              className="min-h-[40px] px-3.5 py-2 rounded-xl bg-white border border-[#D8D1C5] text-xs font-semibold text-[#122622] cursor-pointer"
            >
              পাসওয়ার্ড পরিবর্তন করুন
            </button>
          )}
          <button
            type="button"
            disabled={busy}
            onClick={() => void onSendPasswordReset()}
            className="min-h-[40px] px-3.5 py-2 rounded-xl bg-white border border-[#D8D1C5] text-xs font-semibold text-[#122622] cursor-pointer"
          >
            পাসওয়ার্ড রিসেট ইমেইল
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => void onLogoutAllDevices()}
            data-testid={portal === 'admin' ? 'admin-logout-all-btn' : 'merchant-logout-all-btn'}
            className="min-h-[40px] px-3.5 py-2 rounded-xl bg-[#FDF2F2] border border-[#F5C6C6] text-xs font-semibold text-[#9B1C1C] inline-flex items-center gap-1.5 cursor-pointer"
          >
            <LogOut className="w-3.5 h-3.5" />
            সব ডিভাইস থেকে লগআউট
          </button>
        </div>

        {showPwdForm && linkedProviders.hasPassword && (
          <form onSubmit={handleChangePassword} className="rounded-xl bg-white border border-[#E8E2D9] p-3.5 space-y-2.5">
            <p className="text-xs text-[#5A6A65]">
              পাসওয়ার্ড পরিবর্তন করলে এই ডিভাইস ছাড়া অন্যান্য সব ডিভাইসের সেশন স্বয়ংক্রিয়ভাবে বন্ধ হয়ে যাবে।
            </p>
            <input
              type="password"
              value={currentPassword}
              onChange={(e) => setCurrentPassword(e.target.value)}
              placeholder="বর্তমান পাসওয়ার্ড"
              required
              className="w-full min-h-[40px] px-3 py-2 rounded-xl border border-[#D8D1C5] text-xs"
            />
            <input
              type="password"
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              placeholder="নতুন পাসওয়ার্ড (কমপক্ষে ৬ অক্ষর)"
              minLength={6}
              required
              className="w-full min-h-[40px] px-3 py-2 rounded-xl border border-[#D8D1C5] text-xs"
            />
            <div className="flex gap-2">
              <button
                type="submit"
                disabled={busy}
                className="min-h-[38px] px-4 py-1.5 rounded-xl brand-bg text-white text-xs font-semibold cursor-pointer"
              >
                পাসওয়ার্ড আপডেট করুন
              </button>
              <button
                type="button"
                onClick={() => setShowPwdForm(false)}
                className="min-h-[38px] px-3 py-1.5 rounded-xl border border-[#D8D1C5] text-xs font-semibold text-[#5A6A65] cursor-pointer"
              >
                বাতিল
              </button>
            </div>
          </form>
        )}
      </div>

      {/* 3. Active Sessions List */}
      <div className="rounded-2xl bg-[#FAF6F0] border border-[#E8E2D9] p-4 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Laptop className="w-4 h-4 brand-text shrink-0" />
            <h3 className="text-sm font-bold text-[#122622]">সক্রিয় ডিভাইস ও সেশন</h3>
          </div>
          <span className="text-xs text-[#5A6A65] tabular-nums">
            {formatNumber(sessions.length)}টি
          </span>
        </div>

        {sessionsLoading ? (
          <p className="text-xs text-[#5A6A65]">লোড হচ্ছে...</p>
        ) : sessions.length === 0 ? (
          <p className="text-xs text-[#5A6A65]">বর্তমান সেশন সক্রিয় আছে।</p>
        ) : (
          <div className="space-y-2">
            {sessions.map((s) => (
              <div
                key={s.id}
                className="rounded-xl bg-white border border-[#E8E2D9] px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs"
              >
                <div className="space-y-0.5 min-w-0">
                  <div className="font-semibold text-[#122622] flex items-center gap-2">
                    <span data-no-translate="true">{s.deviceLabel}</span>
                    {s.isCurrent && (
                      <span className="px-2 py-0.5 rounded-md bg-[#ECF7F4] text-[#0A5247] text-[10px] font-bold">
                        বর্তমান ডিভাইস
                      </span>
                    )}
                  </div>
                  <div className="text-[#5A6A65] tabular-nums">
                    IP: <span className="font-mono">{s.maskedIp}</span> · শেষ সক্রিয়:{' '}
                    {new Date(s.lastActiveAtMs).toLocaleString('bn-BD')}
                  </div>
                </div>
                {!s.isCurrent && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleRevokeSession(s.id)}
                    className="min-h-[34px] px-3 py-1 rounded-lg border border-[#F5C6C6] bg-[#FDF2F2] text-[#9B1C1C] font-semibold cursor-pointer"
                  >
                    বাতিল করুন
                  </button>
                )}
              </div>
            ))}
          </div>
        )}
      </div>

      {/* 4. Merchant-Only Data Export & Account Deletion Request */}
      {portal === 'merchant' && !isSingleUser && (
        <div className="rounded-2xl bg-[#FAF6F0] border border-[#E8E2D9] p-4 space-y-3">
          <div className="flex items-center gap-2">
            <Download className="w-4 h-4 brand-text shrink-0" />
            <h3 className="text-sm font-bold text-[#122622]">আপনার ডেটা ও অ্যাকাউন্ট মুছে ফেলা</h3>
          </div>
          <p className="text-xs text-[#4E5E59] leading-relaxed">
            আপনার প্রোফাইল, ওয়েবসাইট, কনট্যাক্ট, টেমপ্লেট, মাস্কড বার্তার ইতিহাস ও লেনদেন ডাউনলোড করুন (কোনো গোপন কী থাকবে না)।
          </p>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleExportMyData('json')}
              data-testid="merchant-export-json-btn"
              className="min-h-[40px] px-3.5 py-2 rounded-xl bg-white border border-[#D8D1C5] text-xs font-semibold text-[#122622] inline-flex items-center gap-1.5 cursor-pointer"
            >
              <Download className="w-3.5 h-3.5 brand-text" />
              আমার ডেটা (JSON)
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleExportMyData('csv')}
              data-testid="merchant-export-csv-btn"
              className="min-h-[40px] px-3.5 py-2 rounded-xl bg-white border border-[#D8D1C5] text-xs font-semibold text-[#122622] inline-flex items-center gap-1.5 cursor-pointer"
            >
              <Download className="w-3.5 h-3.5 brand-text" />
              আমার ডেটা (CSV)
            </button>
          </div>

          <div className="pt-2 border-t border-[#E8E2D9] space-y-2">
            {deletionReq ? (
              <div className="rounded-xl bg-[#FFFDF8] border border-[#F3D79B] p-3 text-xs text-[#7A4F00]">
                অ্যাকাউন্ট মুছে ফেলার অনুরোধ:{' '}
                <strong>
                  {deletionReq.status === 'approved'
                    ? 'অনুমোদিত ও অ্যানোনিমাইজড'
                    : deletionReq.status === 'rejected'
                      ? 'প্রত্যাখ্যাত'
                      : 'মালিকের অনুমোদনের অপেক্ষায়'}
                </strong>
              </div>
            ) : !showDeleteForm ? (
              <button
                type="button"
                onClick={() => setShowDeleteForm(true)}
                className="min-h-[38px] px-3.5 py-1.5 rounded-xl border border-[#F5C6C6] bg-white text-xs font-semibold text-[#9B1C1C] inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
                অ্যাকাউন্ট মুছে ফেলার অনুরোধ করুন
              </button>
            ) : (
              <form onSubmit={handleRequestDeletion} className="space-y-2.5 rounded-xl bg-white border border-[#F5C6C6] p-3.5">
                <p className="text-xs text-[#7F1D1D] leading-relaxed">
                  অনুমোদনের পর আপনার নাম, ইমেইল, কনট্যাক্ট, টেমপ্লেট, ওয়েবসাইট ও API Key স্থায়ীভাবে মুছে/অ্যানোনিমাইজ করা হবে। আইনগত প্রয়োজনে পেমেন্ট ও লেজার রেকর্ড মাস্কড পরিচয়ে সংরক্ষিত থাকবে।
                </p>
                <textarea
                  value={deletionReason}
                  onChange={(e) => setDeletionReason(e.target.value)}
                  placeholder="কারণ লিখুন (ঐচ্ছিক)"
                  maxLength={300}
                  rows={2}
                  className="w-full px-3 py-2 rounded-xl border border-[#D8D1C5] text-xs"
                />
                <div className="flex gap-2">
                  <button
                    type="submit"
                    disabled={busy}
                    className="min-h-[38px] px-3.5 py-1.5 rounded-xl bg-[#9B1C1C] text-white text-xs font-semibold cursor-pointer"
                  >
                    অনুরোধ জমা দিন
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowDeleteForm(false)}
                    className="min-h-[38px] px-3 py-1.5 rounded-xl border border-[#D8D1C5] text-xs font-semibold text-[#5A6A65] cursor-pointer"
                  >
                    বাতিল
                  </button>
                </div>
              </form>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
