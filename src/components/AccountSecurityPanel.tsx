import React, { useEffect, useState } from 'react';
import {
  Check,
  CheckCircle2,
  Copy,
  Download,
  Eye,
  EyeOff,
  History,
  KeyRound,
  Laptop,
  Link2,
  LogOut,
  Mail,
  MapPin,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  Unlink2,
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
  initiateEmailChangeForCurrentUser,
  linkGoogleToCurrentUser,
  linkPasswordToCurrentUser,
  revokeOtherSessionsApi,
  revokeSessionApi,
  start2faSetupApi,
  submitMyDeletionRequestApi,
  unlinkGoogleFromCurrentUser,
  type ExtendedLinkedProviderState,
} from '../services/prompt11Service';
import type { DataDeletionRequestRecord, UserSessionRecord } from '../types/models';
import { getPortalAuth } from '../lib/firebase';
import { ensureCurrentSessionIncluded } from '../utils/adminTabHelpers';
import { validateLinkPasswordForm } from '../utils/authFormRules';
import { canUnlinkGoogleProvider } from '../utils/checkoutRecoveryRules';
import { formatNumber } from '../utils/smsUtils';
import { useOffline } from './OfflineContext';
import { usePreferences } from './PreferencesContext';

interface AccountSecurityPanelProps {
  portal: 'merchant' | 'admin';
  userEmail: string;
  pendingEmailChange?: string | null;
  onSendPasswordReset: () => Promise<void>;
  onLogoutAllDevices: () => Promise<void>;
  isSingleUser?: boolean;
}

export function AccountSecurityPanel({
  portal,
  userEmail,
  pendingEmailChange = null,
  onSendPasswordReset,
  onLogoutAllDevices,
  isSingleUser = false,
}: AccountSecurityPanelProps) {
  const { language, tr } = usePreferences();
  const { isOnline, getBlockedMessage } = useOffline();

  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  // Linked Sign-In Methods (Email/Password + Google on the exact same Firebase UID)
  const [linkedProviders, setLinkedProviders] = useState<ExtendedLinkedProviderState>(() =>
    getLinkedAuthProviders(portal)
  );
  const [showLinkPwdForm, setShowLinkPwdForm] = useState(false);
  const [linkNewPassword, setLinkNewPassword] = useState('');
  const [linkConfirmPassword, setLinkConfirmPassword] = useState('');
  const [showLinkPasswordText, setShowLinkPasswordText] = useState(false);

  // Verified Email Change / Account Transfer
  const [showEmailChangeForm, setShowEmailChangeForm] = useState(false);
  const [newEmailInput, setNewEmailInput] = useState('');
  const [emailChangePassword, setEmailChangePassword] = useState('');
  const [localPendingEmail, setLocalPendingEmail] = useState<string | null>(
    pendingEmailChange ?? null
  );

  // Active Sessions & Login History
  const [sessions, setSessions] = useState<UserSessionRecord[]>([]);
  const [loginHistory, setLoginHistory] = useState<UserSessionRecord[]>([]);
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
    setLinkedProviders(getLinkedAuthProviders(portal));
    try {
      const [sRes, faRes] = await Promise.all([
        fetchActiveSessionsApi(portal).catch(() => ({
          sessions: [],
          loginHistory: [],
          idleTimeoutHours: { merchant: 168, admin: 24 },
        })),
        fetch2faStatusApi(portal).catch(() => ({
          enabled: false,
          recoveryCodesRemaining: 0,
          enrolledAtIso: null,
        })),
      ]);
      const fbUser = getPortalAuth(portal).currentUser;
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
      setLoginHistory(
        sRes.loginHistory.length > 0
          ? sRes.loginHistory
          : mergedSessions.map((s) => ({
              ...s,
              status: s.status ?? (s.revokedAtMs ? 'revoked' : 'active'),
            }))
      );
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

  useEffect(() => {
    if (!notice || !notice.ok) return;
    const t = window.setTimeout(() => setNotice(null), 5000);
    return () => window.clearTimeout(t);
  }, [notice]);

  const handleRevokeSession = async (sessionId: string) => {
    if (!isOnline) {
      setNotice({ ok: false, text: getBlockedMessage() });
      return;
    }
    setBusy(true);
    setNotice(null);
    try {
      const msg = await revokeSessionApi(sessionId, portal);
      setNotice({ ok: true, text: msg });
      await loadData();
    } catch (err) {
      setNotice({
        ok: false,
        text: err instanceof Error ? err.message : tr('সেশন বাতিল করা যায়নি।', 'Could not revoke session.'),
      });
    } finally {
      setBusy(false);
    }
  };

  const handleRevokeOtherSessions = async () => {
    if (!isOnline) {
      setNotice({ ok: false, text: getBlockedMessage() });
      return;
    }
    setBusy(true);
    setNotice(null);
    try {
      const res = await revokeOtherSessionsApi(portal);
      setNotice({ ok: true, text: res.message });
      await loadData();
    } catch (err) {
      setNotice({
        ok: false,
        text:
          err instanceof Error
            ? err.message
            : tr('অন্যান্য ডিভাইসের সেশন বাতিল করা যায়নি।', 'Could not revoke other device sessions.'),
      });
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
      setNotice({
        ok: false,
        text: validation.error || tr('সঠিক পাসওয়ার্ড দিন।', 'Please enter a valid password.'),
      });
      return;
    }
    setBusy(true);
    setNotice(null);
    try {
      const msg = await linkPasswordToCurrentUser(linkNewPassword, language, portal);
      setLinkNewPassword('');
      setLinkConfirmPassword('');
      setShowLinkPwdForm(false);
      setLinkedProviders(getLinkedAuthProviders(portal));
      setNotice({ ok: true, text: msg });
    } catch (err) {
      setNotice({
        ok: false,
        text: err instanceof Error ? err.message : tr('পাসওয়ার্ড যুক্ত করা যায়নি।', 'Could not link password.'),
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
      const msg = await linkGoogleToCurrentUser(language, portal);
      setLinkedProviders(getLinkedAuthProviders(portal));
      setNotice({ ok: true, text: msg });
    } catch (err) {
      setNotice({
        ok: false,
        text: err instanceof Error ? err.message : tr('Google অ্যাকাউন্ট যুক্ত করা যায়নি।', 'Could not link Google account.'),
      });
    } finally {
      setBusy(false);
    }
  };

  const handleUnlinkGoogle = async () => {
    if (!isOnline) {
      setNotice({ ok: false, text: getBlockedMessage() });
      return;
    }
    const guard = canUnlinkGoogleProvider(linkedProviders);
    if (!guard.allowed) {
      setNotice({ ok: false, text: guard.reasonBn || tr('আগে পাসওয়ার্ড সেট করুন।', 'Set a password first.') });
      return;
    }
    setBusy(true);
    setNotice(null);
    try {
      const msg = await unlinkGoogleFromCurrentUser(language, portal);
      setLinkedProviders(getLinkedAuthProviders(portal));
      setNotice({ ok: true, text: msg });
    } catch (err) {
      setNotice({
        ok: false,
        text:
          err instanceof Error
            ? err.message
            : tr('Google বিচ্ছিন্ন করা যায়নি।', 'Could not unlink Google account.'),
      });
    } finally {
      setBusy(false);
    }
  };

  const handleInitiateEmailChange = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isOnline) {
      setNotice({ ok: false, text: getBlockedMessage() });
      return;
    }
    setBusy(true);
    setNotice(null);
    try {
      const res = await initiateEmailChangeForCurrentUser({
        newEmail: newEmailInput,
        currentPassword: emailChangePassword,
        language,
        portal,
      });
      setLocalPendingEmail(res.pendingEmail);
      setNewEmailInput('');
      setEmailChangePassword('');
      setShowEmailChangeForm(false);
      setNotice({ ok: true, text: res.message });
    } catch (err) {
      setNotice({
        ok: false,
        text:
          err instanceof Error
            ? err.message
            : tr('ইমেইল পরিবর্তনের অনুরোধ পাঠানো যায়নি।', 'Could not start email change.'),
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
      const msg = await changePasswordAndRevokeOthers(currentPassword, newPassword, portal);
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
            : tr(
                'বর্তমান পাসওয়ার্ড সঠিক নয় বা পাসওয়ার্ড পরিবর্তন করা যায়নি।',
                'Current password is incorrect or password could not be updated.'
              ),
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
      const res = await start2faSetupApi(portal);
      setSetupData({ manualKey: res.manualKey, qrDataUrl: res.qrDataUrl });
      setTotpCode('');
      setFreshRecoveryCodes(null);
    } catch (err) {
      setNotice({
        ok: false,
        text: err instanceof Error ? err.message : tr('2FA সেটআপ শুরু করা যায়নি।', 'Could not start 2FA setup.'),
      });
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
      const res = await confirm2faSetupApi(totpCode, portal);
      setSetupData(null);
      setTotpCode('');
      setTwoFaEnabled(true);
      setRecoveryLeft(res.recoveryCodes.length);
      setFreshRecoveryCodes(res.recoveryCodes);
      setNotice({ ok: true, text: res.message });
    } catch (err) {
      setNotice({
        ok: false,
        text: err instanceof Error ? err.message : tr('কোড সঠিক নয়।', 'Invalid verification code.'),
      });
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
      const msg = await disable2faApi(disableCode, portal);
      setTwoFaEnabled(false);
      setRecoveryLeft(0);
      setDisableCode('');
      setShowDisableForm(false);
      setFreshRecoveryCodes(null);
      setNotice({ ok: true, text: msg });
    } catch (err) {
      setNotice({
        ok: false,
        text: err instanceof Error ? err.message : tr('2FA বন্ধ করা যায়নি।', 'Could not disable 2FA.'),
      });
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
      setNotice({
        ok: true,
        text: tr(
          `আপনার ডেটা (${format.toUpperCase()}) ডাউনলোড হয়েছে।`,
          `Your data (${format.toUpperCase()}) has been downloaded.`
        ),
      });
    } catch (err) {
      setNotice({
        ok: false,
        text: err instanceof Error ? err.message : tr('এক্সপোর্ট করা যায়নি।', 'Could not export data.'),
      });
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
      setNotice({
        ok: false,
        text: err instanceof Error ? err.message : tr('অনুরোধ জমা দেওয়া যায়নি।', 'Could not submit request.'),
      });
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
            {twoFaEnabled ? tr('চালু আছে', 'Enabled') : tr('বন্ধ আছে', 'Disabled')}
          </span>
        </div>

        <p className="text-xs text-[#4E5E59] leading-relaxed">
          {twoFaEnabled
            ? tr(
                `Google Authenticator বা যেকোনো TOTP অ্যাপ দিয়ে লগইন সুরক্ষিত আছে। অবশিষ্ট রিকভারি কোড: ${formatNumber(recoveryLeft)}টি।`,
                `Protected with Google Authenticator or any TOTP app. Remaining recovery codes: ${formatNumber(recoveryLeft)}.`
              )
            : tr(
                'অথেনটিকেটর অ্যাপ (Google Authenticator / Authy) যুক্ত করলে লগইনের সময় ৬ সংখ্যার কোড লাগবে। এটি চালু করলে বর্তমান সেশন বন্ধ হবে না।',
                'Link an authenticator app (Google Authenticator / Authy) to require a 6-digit code at sign-in. Enabling 2FA will not end your current session.'
              )}
        </p>

        {freshRecoveryCodes && freshRecoveryCodes.length > 0 && (
          <div
            data-testid="recovery-codes-box"
            className="rounded-xl bg-[#FFFDF8] border-2 border-[#E9A426] p-3.5 space-y-2.5"
          >
            <div className="text-xs font-bold text-[#7A4F00]">
              {tr(
                'এক-ব্যবহারের ৮টি রিকভারি কোড (শুধুমাত্র একবার দেখানো হচ্ছে — নিরাপদে লিখে রাখুন)',
                '8 one-time recovery codes (shown only once — store them safely)'
              )}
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
              {copiedCodes ? tr('কপি হয়েছে', 'Copied') : tr('সব কোড কপি করুন', 'Copy all codes')}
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
            {tr('2FA চালু করুন', 'Enable 2FA')}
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
                  {tr(
                    'অথেনটিকেটর অ্যাপ দিয়ে QR স্ক্যান করুন অথবা ম্যানুয়াল কী দিন:',
                    'Scan the QR code with your authenticator app or enter the manual key:'
                  )}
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
                placeholder={tr('৬ সংখ্যার কোড', '6-digit code')}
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
                {tr('নিশ্চিত ও চালু করুন', 'Confirm & Enable')}
              </button>
              <button
                type="button"
                onClick={() => setSetupData(null)}
                className="min-h-[42px] px-3 py-2 rounded-xl border border-[#D8D1C5] text-xs font-semibold text-[#5A6A65] cursor-pointer"
              >
                {tr('বাতিল', 'Cancel')}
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
            {tr('2FA বন্ধ করুন', 'Disable 2FA')}
          </button>
        )}

        {twoFaEnabled && showDisableForm && (
          <form onSubmit={handleDisable2fa} className="flex flex-wrap items-center gap-2">
            <input
              type="text"
              value={disableCode}
              onChange={(e) => setDisableCode(e.target.value)}
              placeholder={tr('বর্তমান ৬ সংখ্যার বা রিকভারি কোড', 'Current 6-digit or recovery code')}
              required
              className="flex-1 min-w-[180px] min-h-[40px] px-3 py-2 rounded-xl bg-white border border-[#D8D1C5] font-mono text-xs"
            />
            <button
              type="submit"
              disabled={busy}
              className="min-h-[40px] px-3.5 py-2 rounded-xl bg-[#9B1C1C] text-white text-xs font-semibold cursor-pointer"
            >
              {tr('নিশ্চিত বন্ধ করুন', 'Confirm Disable')}
            </button>
            <button
              type="button"
              onClick={() => setShowDisableForm(false)}
              className="min-h-[40px] px-3 py-2 rounded-xl border border-[#D8D1C5] bg-white text-xs font-semibold text-[#5A6A65] cursor-pointer"
            >
              {tr('বাতিল', 'Cancel')}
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
            <div className="min-w-0">
              <div className="font-semibold text-[#122622]">
                {tr('Google অ্যাকাউন্ট', 'Google Sign-In')}
              </div>
              {linkedProviders.hasGoogle && linkedProviders.googleEmail && (
                <div
                  data-no-translate="true"
                  className="text-[11px] text-[#5A6A65] truncate"
                >
                  {linkedProviders.googleEmail}
                </div>
              )}
            </div>
            <span
              className={`font-bold shrink-0 ${
                linkedProviders.hasGoogle ? 'text-[#0E6B5C]' : 'text-[#8A5A00]'
              }`}
            >
              {linkedProviders.hasGoogle
                ? tr('যুক্ত আছে', 'Connected')
                : tr('যুক্ত নেই', 'Not linked')}
            </span>
          </div>
        </div>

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
              {tr('Google যুক্ত করুন', 'Link Google')}
            </button>
          )}
          {linkedProviders.hasGoogle && (
            <button
              type="button"
              disabled={busy || !linkedProviders.hasPassword}
              onClick={() => void handleUnlinkGoogle()}
              data-testid="unlink-google-btn"
              title={
                !linkedProviders.hasPassword
                  ? tr(
                      'Google বিচ্ছিন্ন করার আগে পাসওয়ার্ড সেট করুন',
                      'Set a password before unlinking Google'
                    )
                  : undefined
              }
              className="min-h-[40px] px-3.5 py-2 rounded-xl bg-white border border-[#F5C6C6] text-xs font-semibold text-[#9B1C1C] hover:bg-[#FDF2F2] inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
            >
              <Unlink2 className="w-3.5 h-3.5" />
              {tr('Google বিচ্ছিন্ন করুন', 'Unlink Google')}
            </button>
          )}
        </div>
        {linkedProviders.hasGoogle && !linkedProviders.hasPassword && (
          <p className="text-[11px] text-[#7A4F00]">
            {tr(
              'Google বিচ্ছিন্ন করার আগে অ্যাকাউন্টের জন্য পাসওয়ার্ড সেট করুন, যাতে লগইন অ্যাক্সেস হারানো না যায়।',
              'Set a password before unlinking Google so you never lose access to your account.'
            )}
          </p>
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

      {/* 2B. Email Change / Account Transfer (Same Wallet, Plan & API Keys) */}
      <div
        className="rounded-2xl bg-[#FAF6F0] border border-[#E8E2D9] p-4 space-y-3"
        data-testid="email-change-card"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Mail className="w-4 h-4 brand-text shrink-0" />
            <h3 className="text-sm font-bold text-[#122622]">
              {tr('ইমেইল পরিবর্তন / ট্রান্সফার', 'Change Email Address')}
            </h3>
          </div>
          {(localPendingEmail || pendingEmailChange) && (
            <span className="px-2.5 py-0.5 rounded-md bg-[#FFF8EB] border border-[#F3D79B] text-[11px] font-bold text-[#7A4F00]">
              {tr('যাচাই অপেক্ষমাণ', 'Verification Pending')}
            </span>
          )}
        </div>

        <p className="text-xs text-[#4E5E59] leading-relaxed">
          {tr(
            'অ্যাকাউন্টের ইমেইল পরিবর্তন করলে নতুন ইমেইলে ভেরিফিকেশন লিংক যাবে। লিংক নিশ্চিত করলেই ইমেইল আপডেট হবে — আপনার SMS ব্যালেন্স, প্ল্যান, কনট্যাক্ট ও API Key অপরিবর্তিত থাকবে।',
            'Changing your email sends a verification link to the new address. Once verified, your email updates while keeping your SMS balance, plan, contacts, and API keys intact.'
          )}
        </p>

        {(localPendingEmail || pendingEmailChange) && (
          <div className="rounded-xl bg-[#FFFDF8] border border-[#F3D79B] px-3 py-2 text-xs text-[#7A4F00]">
            {tr('অপেক্ষমাণ নতুন ইমেইল:', 'Pending new email:')}{' '}
            <strong data-no-translate="true" className="font-mono">
              {localPendingEmail || pendingEmailChange}
            </strong>{' '}
            — {tr('ইনবক্সে পাঠানো লিংকে ক্লিক করে নিশ্চিত করুন।', 'Click the link sent to that inbox to confirm.')}
          </div>
        )}

        {!showEmailChangeForm ? (
          <button
            type="button"
            disabled={busy}
            onClick={() => setShowEmailChangeForm(true)}
            data-testid="open-email-change-btn"
            className="min-h-[40px] px-3.5 py-2 rounded-xl bg-white border border-[#D8D1C5] text-xs font-semibold text-[#122622] hover:bg-[#F5EFE6] cursor-pointer disabled:opacity-60"
          >
            {tr('ইমেইল পরিবর্তন', 'Change Email')}
          </button>
        ) : (
          <form
            onSubmit={handleInitiateEmailChange}
            className="rounded-xl bg-white border border-[#E8E2D9] p-3.5 space-y-2.5"
          >
            <div className="text-xs text-[#5A6A65]">
              {tr('বর্তমান ইমেইল:', 'Current email:')}{' '}
              <strong data-no-translate="true" className="text-[#122622]">
                {userEmail}
              </strong>
            </div>
            <input
              type="email"
              value={newEmailInput}
              onChange={(e) => setNewEmailInput(e.target.value)}
              placeholder={tr('নতুন ইমেইল ঠিকানা (যেমন: new@business.com)', 'New email address')}
              required
              data-testid="email-change-new-input"
              className="w-full min-h-[40px] px-3 py-2 rounded-xl border border-[#D8D1C5] text-xs"
            />
            {linkedProviders.hasPassword && (
              <input
                type="password"
                value={emailChangePassword}
                onChange={(e) => setEmailChangePassword(e.target.value)}
                placeholder={tr('নিরাপত্তার জন্য বর্তমান পাসওয়ার্ড দিন', 'Current password for verification')}
                minLength={6}
                required
                data-testid="email-change-password-input"
                className="w-full min-h-[40px] px-3 py-2 rounded-xl border border-[#D8D1C5] text-xs"
              />
            )}
            <div className="flex gap-2">
              <button
                type="submit"
                disabled={busy}
                data-testid="email-change-submit-btn"
                className="min-h-[38px] px-4 py-1.5 rounded-xl brand-bg text-white text-xs font-semibold cursor-pointer disabled:opacity-60"
              >
                {busy
                  ? tr('পাঠানো হচ্ছে...', 'Sending...')
                  : tr('যাচাই লিংক পাঠান', 'Send Verification Link')}
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  setShowEmailChangeForm(false);
                  setNewEmailInput('');
                  setEmailChangePassword('');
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
          <h3 className="text-sm font-bold text-[#122622]">
            {tr('পাসওয়ার্ড ও সব ডিভাইস লগআউট', 'Password & Sign Out All Devices')}
          </h3>
        </div>
        <div className="text-xs text-[#5A6A65]">
          {tr('অ্যাকাউন্ট:', 'Account:')}{' '}
          <strong data-no-translate="true" className="text-[#122622]">{userEmail}</strong> ·{' '}
          {tr('নিষ্ক্রিয় সেশন সীমা:', 'Idle session timeout:')}{' '}
          <strong className="tabular-nums">
            {formatNumber(idleHours)} {tr('ঘণ্টা', 'hours')}
          </strong>
        </div>

        <div className="flex flex-wrap gap-2">
          {linkedProviders.hasPassword && (
            <button
              type="button"
              disabled={busy}
              onClick={() => setShowPwdForm((v) => !v)}
              className="min-h-[40px] px-3.5 py-2 rounded-xl bg-white border border-[#D8D1C5] text-xs font-semibold text-[#122622] cursor-pointer"
            >
              {tr('পাসওয়ার্ড পরিবর্তন করুন', 'Change Password')}
            </button>
          )}
          <button
            type="button"
            disabled={busy}
            onClick={() => void onSendPasswordReset()}
            className="min-h-[40px] px-3.5 py-2 rounded-xl bg-white border border-[#D8D1C5] text-xs font-semibold text-[#122622] cursor-pointer"
          >
            {tr('পাসওয়ার্ড রিসেট ইমেইল', 'Send Password Reset Email')}
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => void onLogoutAllDevices()}
            data-testid={portal === 'admin' ? 'admin-logout-all-btn' : 'merchant-logout-all-btn'}
            className="min-h-[40px] px-3.5 py-2 rounded-xl bg-[#FDF2F2] border border-[#F5C6C6] text-xs font-semibold text-[#9B1C1C] inline-flex items-center gap-1.5 cursor-pointer"
          >
            <LogOut className="w-3.5 h-3.5" />
            {tr('সব ডিভাইস থেকে লগআউট', 'Sign Out All Devices')}
          </button>
        </div>

        {showPwdForm && linkedProviders.hasPassword && (
          <form onSubmit={handleChangePassword} className="rounded-xl bg-white border border-[#E8E2D9] p-3.5 space-y-2.5">
            <p className="text-xs text-[#5A6A65]">
              {tr(
                'পাসওয়ার্ড পরিবর্তন করলে এই ডিভাইস ছাড়া অন্যান্য সব ডিভাইসের সেশন স্বয়ংক্রিয়ভাবে বন্ধ হয়ে যাবে।',
                'Changing your password automatically signs out all other active devices.'
              )}
            </p>
            <input
              type="password"
              value={currentPassword}
              onChange={(e) => setCurrentPassword(e.target.value)}
              placeholder={tr('বর্তমান পাসওয়ার্ড', 'Current password')}
              required
              className="w-full min-h-[40px] px-3 py-2 rounded-xl border border-[#D8D1C5] text-xs"
            />
            <input
              type="password"
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              placeholder={tr('নতুন পাসওয়ার্ড (কমপক্ষে ৬ অক্ষর)', 'New password (at least 6 characters)')}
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
                {tr('পাসওয়ার্ড আপডেট করুন', 'Update Password')}
              </button>
              <button
                type="button"
                onClick={() => setShowPwdForm(false)}
                className="min-h-[38px] px-3 py-1.5 rounded-xl border border-[#D8D1C5] text-xs font-semibold text-[#5A6A65] cursor-pointer"
              >
                {tr('বাতিল', 'Cancel')}
              </button>
            </div>
          </form>
        )}
      </div>

      {/* 4. Active Sessions List */}
      <div
        className="rounded-2xl bg-[#FAF6F0] border border-[#E8E2D9] p-4 space-y-3"
        data-testid="active-sessions-card"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Laptop className="w-4 h-4 brand-text shrink-0" />
            <h3 className="text-sm font-bold text-[#122622]">
              {tr('সক্রিয় ডিভাইস ও সেশন', 'Active Devices & Sessions')}
            </h3>
          </div>
          <div className="flex items-center gap-2">
            <span className="text-xs text-[#5A6A65] tabular-nums">
              {language === 'en'
                ? `${formatNumber(sessions.length)} active`
                : `${formatNumber(sessions.length)}টি সক্রিয়`}
            </span>
            {sessions.some((s) => !s.isCurrent) && (
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleRevokeOtherSessions()}
                data-testid="revoke-other-sessions-btn"
                className="min-h-[34px] px-3 py-1 rounded-lg border border-[#F5C6C6] bg-[#FDF2F2] text-xs font-semibold text-[#9B1C1C] hover:bg-[#FDE8E8] cursor-pointer disabled:opacity-60"
              >
                {tr('অন্য সব ডিভাইস লগআউট', 'Log out other devices')}
              </button>
            )}
          </div>
        </div>

        <p className="text-xs text-[#5A6A65] leading-relaxed">
          {tr(
            'প্রতিটি ট্যাব ও পোর্টালের সেশন আলাদা থাকে। কোনো অচেনা ডিভাইস দেখলে সাথে সাথে বাতিল করুন — সেই ট্যাবের পরবর্তী অনুরোধেই লগআউট হয়ে যাবে।',
            'Each tab and portal keeps its own isolated session. Revoke any unfamiliar device immediately — it is signed out on its next request.'
          )}
        </p>

        {sessionsLoading ? (
          <p className="text-xs text-[#5A6A65]">{tr('লোড হচ্ছে...', 'Loading...')}</p>
        ) : sessions.length === 0 ? (
          <p className="text-xs text-[#5A6A65]">
            {tr('বর্তমান সেশন সক্রিয় আছে।', 'Your current session is active.')}
          </p>
        ) : (
          <div className="space-y-2">
            {sessions.map((s) => (
              <div
                key={s.id}
                className="rounded-xl bg-white border border-[#E8E2D9] px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs"
              >
                <div className="space-y-1 min-w-0">
                  <div className="font-semibold text-[#122622] flex flex-wrap items-center gap-1.5">
                    <span data-no-translate="true">{s.deviceLabel}</span>
                    <span className="px-1.5 py-0.5 rounded bg-[#FAF6F0] border border-[#E8E2D9] text-[10px] font-semibold text-[#4E5E59]">
                      {s.portal === 'admin'
                        ? tr('অ্যাডমিন', 'Admin')
                        : tr('মার্চেন্ট', 'Merchant')}
                    </span>
                    {s.isCurrent && (
                      <span className="px-2 py-0.5 rounded-md bg-[#ECF7F4] text-[#0A5247] text-[10px] font-bold">
                        {tr('বর্তমান সেশন', 'Current Session')}
                      </span>
                    )}
                    {s.isNewDevice && (
                      <span className="px-2 py-0.5 rounded-md bg-[#FFF8EB] text-[#8F5B00] border border-[#F2D59B] text-[10px] font-bold">
                        {tr('নতুন ডিভাইস', 'New Device')}
                      </span>
                    )}
                  </div>
                  <div className="text-[#5A6A65] tabular-nums flex flex-wrap items-center gap-x-2 gap-y-0.5">
                    <span>
                      IP: <span className="font-mono">{s.maskedIp}</span>
                    </span>
                    {s.location && (
                      <span className="inline-flex items-center gap-1" data-no-translate="true">
                        <MapPin className="w-3 h-3 text-[#7A8A84]" />
                        {s.location}
                      </span>
                    )}
                    <span>
                      · {tr('লগইন:', 'Signed in:')}{' '}
                      {new Date(s.createdAtMs).toLocaleString(language === 'en' ? 'en-US' : 'bn-BD')}
                    </span>
                    <span>
                      · {tr('শেষ সক্রিয়:', 'Last active:')}{' '}
                      {new Date(s.lastActiveAtMs).toLocaleString(language === 'en' ? 'en-US' : 'bn-BD')}
                    </span>
                  </div>
                </div>
                {!s.isCurrent && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleRevokeSession(s.id)}
                    className="min-h-[34px] px-3 py-1 rounded-lg border border-[#F5C6C6] bg-[#FDF2F2] text-[#9B1C1C] font-semibold cursor-pointer disabled:opacity-60"
                  >
                    {tr('বাতিল করুন', 'Revoke')}
                  </button>
                )}
              </div>
            ))}
          </div>
        )}
      </div>

      {/* 5. Login History Across Browsers & Devices */}
      <div
        className="rounded-2xl bg-[#FAF6F0] border border-[#E8E2D9] p-4 space-y-3"
        data-testid="login-history-card"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <History className="w-4 h-4 brand-text shrink-0" />
            <h3 className="text-sm font-bold text-[#122622]">
              {tr('লগইন হিস্ট্রি', 'Login History')}
            </h3>
          </div>
          <span className="text-xs text-[#5A6A65] tabular-nums">
            {language === 'en'
              ? `${formatNumber(loginHistory.length)} records`
              : `${formatNumber(loginHistory.length)}টি রেকর্ড`}
          </span>
        </div>

        {sessionsLoading ? (
          <p className="text-xs text-[#5A6A65]">{tr('লোড হচ্ছে...', 'Loading...')}</p>
        ) : loginHistory.length === 0 ? (
          <p className="text-xs text-[#5A6A65]">
            {tr('এখনও কোনো লগইন হিস্ট্রি জমা হয়নি।', 'No login history recorded yet.')}
          </p>
        ) : (
          <div className="space-y-2 max-h-[320px] overflow-y-auto pr-0.5">
            {loginHistory.map((item) => {
              const status =
                item.status ?? (item.revokedAtMs ? 'revoked' : 'active');
              const statusBadgeClass =
                status === 'active'
                  ? 'bg-[#ECF7F4] text-[#0A5247] border-[#B8E2D7]'
                  : status === 'revoked'
                    ? 'bg-[#FDF2F2] text-[#9B1C1C] border-[#F5C6C6]'
                    : 'bg-[#FAF6F0] text-[#5A6A65] border-[#D8D1C5]';
              const statusLabel =
                status === 'active'
                  ? tr('সক্রিয়', 'Active')
                  : status === 'revoked'
                    ? tr('বাতিল', 'Revoked')
                    : tr('মেয়াদোত্তীর্ণ', 'Expired');
              return (
                <div
                  key={`hist-${item.id}`}
                  className="rounded-xl bg-white border border-[#E8E2D9] px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs"
                >
                  <div className="space-y-0.5 min-w-0">
                    <div className="font-semibold text-[#122622] flex flex-wrap items-center gap-1.5">
                      <span data-no-translate="true">{item.deviceLabel}</span>
                      <span className="px-1.5 py-0.5 rounded bg-[#FAF6F0] border border-[#E8E2D9] text-[10px] font-semibold text-[#4E5E59]">
                        {item.portal === 'admin'
                          ? tr('অ্যাডমিন', 'Admin')
                          : tr('মার্চেন্ট', 'Merchant')}
                      </span>
                      {item.isCurrent && (
                        <span className="px-1.5 py-0.5 rounded bg-[#ECF7F4] text-[#0A5247] text-[10px] font-bold">
                          {tr('এই ট্যাব', 'This Tab')}
                        </span>
                      )}
                      {item.isNewDevice && (
                        <span className="px-1.5 py-0.5 rounded bg-[#FFF8EB] text-[#8F5B00] border border-[#F2D59B] text-[10px] font-bold">
                          {tr('নতুন ডিভাইস', 'New Device')}
                        </span>
                      )}
                    </div>
                    <div className="text-[#5A6A65] tabular-nums flex flex-wrap items-center gap-x-2 gap-y-0.5">
                      <span>
                        IP: <span className="font-mono">{item.maskedIp}</span>
                      </span>
                      {item.location && (
                        <span className="inline-flex items-center gap-1" data-no-translate="true">
                          <MapPin className="w-3 h-3 text-[#7A8A84]" />
                          {item.location}
                        </span>
                      )}
                      <span>
                        · {new Date(item.createdAtMs).toLocaleString(language === 'en' ? 'en-US' : 'bn-BD')}
                      </span>
                    </div>
                  </div>
                  <span
                    className={`px-2 py-0.5 rounded-md border text-[10px] font-bold shrink-0 ${statusBadgeClass}`}
                  >
                    {statusLabel}
                  </span>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* 6. Merchant-Only Data Export & Account Deletion Request */}
      {portal === 'merchant' && !isSingleUser && (
        <div className="rounded-2xl bg-[#FAF6F0] border border-[#E8E2D9] p-4 space-y-3">
          <div className="flex items-center gap-2">
            <Download className="w-4 h-4 brand-text shrink-0" />
            <h3 className="text-sm font-bold text-[#122622]">
              {tr('আপনার ডেটা ও অ্যাকাউন্ট মুছে ফেলা', 'Your Data & Account Deletion')}
            </h3>
          </div>
          <p className="text-xs text-[#4E5E59] leading-relaxed">
            {tr(
              'আপনার প্রোফাইল, ওয়েবসাইট, কনট্যাক্ট, টেমপ্লেট, মাস্কড বার্তার ইতিহাস ও লেনদেন ডাউনলোড করুন (কোনো গোপন কী থাকবে না)।',
              'Download your profile, websites, contacts, templates, masked message history, and ledger records (secret keys are excluded).'
            )}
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
              {tr('আমার ডেটা (JSON)', 'Export My Data (JSON)')}
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleExportMyData('csv')}
              data-testid="merchant-export-csv-btn"
              className="min-h-[40px] px-3.5 py-2 rounded-xl bg-white border border-[#D8D1C5] text-xs font-semibold text-[#122622] inline-flex items-center gap-1.5 cursor-pointer"
            >
              <Download className="w-3.5 h-3.5 brand-text" />
              {tr('আমার ডেটা (CSV)', 'Export My Data (CSV)')}
            </button>
          </div>

          <div className="pt-2 border-t border-[#E8E2D9] space-y-2">
            {deletionReq ? (
              <div className="rounded-xl bg-[#FFFDF8] border border-[#F3D79B] p-3 text-xs text-[#7A4F00]">
                {tr('অ্যাকাউন্ট মুছে ফেলার অনুরোধ:', 'Account deletion request:')}{' '}
                <strong>
                  {deletionReq.status === 'approved'
                    ? tr('অনুমোদিত ও অ্যানোনিমাইজড', 'Approved & Anonymized')
                    : deletionReq.status === 'rejected'
                      ? tr('প্রত্যাখ্যাত', 'Rejected')
                      : tr('মালিকের অনুমোদনের অপেক্ষায়', 'Pending Owner Approval')}
                </strong>
              </div>
            ) : !showDeleteForm ? (
              <button
                type="button"
                onClick={() => setShowDeleteForm(true)}
                className="min-h-[38px] px-3.5 py-1.5 rounded-xl border border-[#F5C6C6] bg-white text-xs font-semibold text-[#9B1C1C] inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
                {tr('অ্যাকাউন্ট মুছে ফেলার অনুরোধ করুন', 'Request Account Deletion')}
              </button>
            ) : (
              <form onSubmit={handleRequestDeletion} className="space-y-2.5 rounded-xl bg-white border border-[#F5C6C6] p-3.5">
                <p className="text-xs text-[#7F1D1D] leading-relaxed">
                  {tr(
                    'অনুমোদনের পর আপনার নাম, ইমেইল, কনট্যাক্ট, টেমপ্লেট, ওয়েবসাইট ও API Key স্থায়ীভাবে মুছে/অ্যানোনিমাইজ করা হবে। আইনগত প্রয়োজনে পেমেন্ট ও লেজার রেকর্ড মাস্কড পরিচয়ে সংরক্ষিত থাকবে।',
                    'Once approved, your name, email, contacts, templates, websites, and API keys will be permanently removed or anonymized. Masked payment and ledger records are retained for compliance.'
                  )}
                </p>
                <textarea
                  value={deletionReason}
                  onChange={(e) => setDeletionReason(e.target.value)}
                  placeholder={tr('কারণ লিখুন (ঐচ্ছিক)', 'Reason (optional)')}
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
                    {tr('অনুরোধ জমা দিন', 'Submit Request')}
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowDeleteForm(false)}
                    className="min-h-[38px] px-3 py-1.5 rounded-xl border border-[#D8D1C5] text-xs font-semibold text-[#5A6A65] cursor-pointer"
                  >
                    {tr('বাতিল', 'Cancel')}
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
