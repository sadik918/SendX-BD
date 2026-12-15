import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Edit3,
  Globe,
  KeyRound,
  Lock,
  RefreshCw,
  Save,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  Unlock,
} from 'lucide-react';
import {
  approveDeletionRequestApi,
  fetchAdminDeletionRequestsApi,
  fetchAdminSecuritySettingsApi,
  resetUser2faApi,
  saveAdminSecuritySettingsApi,
  unlockLoginGuardApi,
} from '../../services/prompt11Service';
import type {
  DataDeletionRequestRecord,
  LockedAccountEntry,
  SecuritySettings,
  UserProfile,
} from '../../types/models';
import {
  DEFAULT_SECURITY_SETTINGS,
  validateCanonicalShopUrl,
} from '../../utils/prompt11Rules';
import {
  DEFAULT_PRODUCTION_FRONTEND_URL,
  DEFAULT_TEST_FRONTEND_URL,
} from '../../utils/environmentRules';
import { IS_TEST_ENVIRONMENT } from '../../config/firebaseConfig';
import { formatNumber } from '../../utils/smsUtils';
import { useOffline } from '../OfflineContext';
import { usePreferences } from '../PreferencesContext';
import { AdminActionButton, AdminConfirmDialog, AdminSwitch } from './AdminActionUI';

interface AdminSecuritySettingsProps {
  customers: UserProfile[];
  onShowToast?: (msg: string, type?: 'success' | 'error') => void;
}

export function AdminSecuritySettings({ customers, onShowToast }: AdminSecuritySettingsProps) {
  const { tr } = usePreferences();
  const { isOnline, getBlockedMessage } = useOffline();

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [settings, setSettings] = useState<SecuritySettings>({ ...DEFAULT_SECURITY_SETTINGS });
  const [lockedAccounts, setLockedAccounts] = useState<LockedAccountEntry[]>([]);
  const [staffList, setStaffList] = useState<
    Array<{ uid: string; name: string; maskedEmail: string; totpEnabled: boolean }>
  >([]);
  const [twoFaUserIds, setTwoFaUserIds] = useState<string[]>([]);
  const [deletionRequests, setDeletionRequests] = useState<DataDeletionRequestRecord[]>([]);

  // Canonical URL edit lock
  const [domainEditing, setDomainEditing] = useState(false);
  const [canonicalInput, setCanonicalInput] = useState('');
  const [recommendedShopUrl, setRecommendedShopUrl] = useState(() =>
    IS_TEST_ENVIRONMENT ? DEFAULT_TEST_FRONTEND_URL : DEFAULT_PRODUCTION_FRONTEND_URL
  );
  const [payVerifyBaseUrl, setPayVerifyBaseUrl] = useState('');
  const [clearedCanonicalNotice, setClearedCanonicalNotice] = useState<{
    previousUrl: string;
    reasonBn: string;
  } | null>(null);
  const [fixingCanonical, setFixingCanonical] = useState(false);

  // CAPTCHA secret input (never pre-filled from server)
  const [captchaSecretInput, setCaptchaSecretInput] = useState('');

  // 2FA Reset form
  const [resetTargetUid, setResetTargetUid] = useState('');
  const [resetReason, setResetReason] = useState('');
  const [resetIdentityVerified, setResetIdentityVerified] = useState(false);
  const [resetting2fa, setResetting2fa] = useState(false);
  const [confirmReset2faOpen, setConfirmReset2faOpen] = useState(false);

  // Account deletion confirmation
  const [confirmDeletionTarget, setConfirmDeletionTarget] =
    useState<DataDeletionRequestRecord | null>(null);
  const [approvingDeletion, setApprovingDeletion] = useState(false);
  const [unlockingId, setUnlockingId] = useState<string | null>(null);

  // Feedback
  const [feedback, setFeedback] = useState<{ ok: boolean; text: string } | null>(null);

  const canonicalValidation = validateCanonicalShopUrl(canonicalInput, payVerifyBaseUrl);

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [sec, dels] = await Promise.all([
        fetchAdminSecuritySettingsApi(),
        fetchAdminDeletionRequestsApi(),
      ]);
      setSettings(sec.settings);
      setCanonicalInput(sec.settings.canonicalUrl || '');
      setDomainEditing(!sec.settings.canonicalUrl);
      if (sec.recommendedShopUrl) setRecommendedShopUrl(sec.recommendedShopUrl);
      setPayVerifyBaseUrl(sec.payVerifyBaseUrl || '');
      setClearedCanonicalNotice(sec.invalidCanonicalCleared ?? null);
      setLockedAccounts(sec.lockedAccounts);
      setStaffList(sec.staffList);
      setTwoFaUserIds(sec.twoFaUserIds);
      setDeletionRequests(dels);
    } catch (err) {
      setFeedback({
        ok: false,
        text: err instanceof Error ? err.message : 'নিরাপত্তা সেটিংস লোড করা যায়নি।',
      });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback(null);
    if (!isOnline) {
      setFeedback({ ok: false, text: getBlockedMessage() });
      return;
    }
    if (!canonicalValidation.valid) {
      const msg =
        canonicalValidation.reasonBn ||
        'কাস্টম ডোমেইন অবশ্যই বৈধ https:// শপ URL হতে হবে।';
      setFeedback({ ok: false, text: msg });
      onShowToast?.(msg, 'error');
      setDomainEditing(true);
      return;
    }
    setSaving(true);
    try {
      const payload: Record<string, unknown> = {
        maxFailedAttempts: settings.maxFailedAttempts,
        lockoutMinutes: settings.lockoutMinutes,
        merchantIdleTimeoutHours: settings.merchantIdleTimeoutHours,
        adminIdleTimeoutHours: settings.adminIdleTimeoutHours,
        captchaEnabled: settings.captchaEnabled,
        captchaSiteKey: settings.captchaSiteKey,
        canonicalUrl: canonicalValidation.normalized,
        backupReminderInterval: settings.backupReminderInterval,
        rateLimits: settings.rateLimits,
      };
      if (captchaSecretInput.trim()) {
        payload.captchaSecretKey = captchaSecretInput.trim();
      }
      const res = await saveAdminSecuritySettingsApi(payload);
      setSettings(res.settings);
      setCanonicalInput(res.settings.canonicalUrl || '');
      setDomainEditing(!res.settings.canonicalUrl);
      setClearedCanonicalNotice(null);
      setCaptchaSecretInput('');
      setFeedback({ ok: true, text: res.message });
      onShowToast?.(res.message, 'success');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'সেটিংস সংরক্ষণ করা যায়নি।';
      setFeedback({ ok: false, text: msg });
      onShowToast?.(msg, 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleFixCanonicalUrl = async () => {
    setFeedback(null);
    if (!isOnline) {
      setFeedback({ ok: false, text: getBlockedMessage() });
      return;
    }
    setFixingCanonical(true);
    try {
      const res = await saveAdminSecuritySettingsApi({
        canonicalUrl: recommendedShopUrl,
      });
      setSettings(res.settings);
      setCanonicalInput(res.settings.canonicalUrl || recommendedShopUrl);
      setDomainEditing(false);
      setClearedCanonicalNotice(null);
      const msg = `কাস্টম ডোমেইন ঠিক করে ${recommendedShopUrl} সংরক্ষণ করা হয়েছে।`;
      setFeedback({ ok: true, text: msg });
      onShowToast?.(msg, 'success');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'কাস্টম ডোমেইন ঠিক করা যায়নি।';
      setFeedback({ ok: false, text: msg });
      onShowToast?.(msg, 'error');
    } finally {
      setFixingCanonical(false);
    }
  };

  const handleUnlock = async (guardId: string) => {
    if (!isOnline) return;
    setUnlockingId(guardId);
    try {
      const msg = await unlockLoginGuardApi(guardId);
      setLockedAccounts((prev) => prev.filter((item) => item.id !== guardId));
      setFeedback({ ok: true, text: msg });
      onShowToast?.(msg, 'success');
    } catch (err) {
      setFeedback({
        ok: false,
        text: err instanceof Error ? err.message : 'লক খোলা যায়নি।',
      });
    } finally {
      setUnlockingId(null);
    }
  };

  const handleRequestReset2fa = (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback(null);
    if (!isOnline) {
      setFeedback({ ok: false, text: getBlockedMessage() });
      return;
    }
    setConfirmReset2faOpen(true);
  };

  const handleConfirmReset2fa = async () => {
    setFeedback(null);
    if (!isOnline) {
      setFeedback({ ok: false, text: getBlockedMessage() });
      setConfirmReset2faOpen(false);
      return;
    }
    setResetting2fa(true);
    try {
      const msg = await resetUser2faApi({
        targetUid: resetTargetUid.trim(),
        reason: resetReason.trim(),
        identityVerified: resetIdentityVerified,
      });
      setResetTargetUid('');
      setResetReason('');
      setResetIdentityVerified(false);
      setConfirmReset2faOpen(false);
      setFeedback({ ok: true, text: msg });
      onShowToast?.(msg, 'success');
      await loadAll();
    } catch (err) {
      setFeedback({
        ok: false,
        text: err instanceof Error ? err.message : '2FA রিসেট করা যায়নি।',
      });
    } finally {
      setResetting2fa(false);
    }
  };

  const handleConfirmApproveDeletion = async () => {
    if (!confirmDeletionTarget || !isOnline) return;
    setApprovingDeletion(true);
    try {
      const msg = await approveDeletionRequestApi(confirmDeletionTarget.userId);
      setConfirmDeletionTarget(null);
      setFeedback({ ok: true, text: msg });
      onShowToast?.(msg, 'success');
      await loadAll();
    } catch (err) {
      setFeedback({
        ok: false,
        text: err instanceof Error ? err.message : 'অনুমোদন করা যায়নি।',
      });
    } finally {
      setApprovingDeletion(false);
    }
  };

  const customersWith2fa = customers.filter((c) => twoFaUserIds.includes(c.uid));

  return (
    <div className="space-y-6" data-testid="admin-security-settings-page">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl sm:text-3xl font-bold text-[#122622]">
          {tr('নিরাপত্তা ও কাস্টম ডোমেইন', 'Security & Custom Domain')}
        </h1>
        <AdminActionButton
          variant="secondary"
          icon={<RefreshCw />}
          loading={loading}
          onClick={() => void loadAll()}
        >
          {tr('রিফ্রেশ', 'Refresh')}
        </AdminActionButton>
      </div>

      {feedback && (
        <div
          role={feedback.ok ? 'status' : 'alert'}
          className={`rounded-[16px] px-4 py-3 border text-sm flex items-start gap-2.5 ${
            feedback.ok
              ? 'bg-[#ECF7F4] border-[#B8E2D7] text-[#0A5247]'
              : 'bg-[#FDF2F2] border-[#F5C6C6] text-[#9B1C1C]'
          }`}
        >
          {feedback.ok ? (
            <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
          ) : (
            <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5" />
          )}
          <span>{feedback.text}</span>
        </div>
      )}

      <form onSubmit={handleSaveSettings} className="space-y-6">
        {/* 1. Canonical Custom Domain */}
        <section className="card-surface p-5 sm:p-6 border border-[#ECE5DA] space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Globe className="w-5 h-5 brand-text" />
              <h2 className="text-base font-bold text-[#122622]">
                {tr('কাস্টম ডোমেইন (Canonical URL)', 'Custom Domain (Canonical URL)')}
              </h2>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {settings.canonicalUrl && !domainEditing && (
                <>
                  <span className="px-2.5 py-0.5 rounded-full bg-[#EEF6F4] text-[#0E6B5C] text-xs font-bold">
                    {tr('সংরক্ষিত', 'Saved')}
                  </span>
                  <AdminActionButton
                    variant="secondary"
                    icon={<Edit3 />}
                    onClick={() => setDomainEditing(true)}
                  >
                    {tr('সম্পাদনা', 'Edit')}
                  </AdminActionButton>
                </>
              )}
              {(canonicalInput.trim() !== recommendedShopUrl || !canonicalValidation.valid || clearedCanonicalNotice) && (
                <AdminActionButton
                  variant="secondary"
                  loading={fixingCanonical}
                  disabled={fixingCanonical || !isOnline}
                  data-testid="fix-canonical-url-btn"
                  onClick={() => void handleFixCanonicalUrl()}
                >
                  {tr('শপ ডোমেইন ঠিক করুন', 'Fix to Shop URL')}
                </AdminActionButton>
              )}
            </div>
          </div>

          {clearedCanonicalNotice && (
            <div
              role="alert"
              data-testid="canonical-cleared-notice"
              className="rounded-xl px-4 py-3 border border-[#E5B85C] bg-[#FEF5E3] text-xs text-[#7A4B00] space-y-1"
            >
              <div className="font-bold">
                পূর্বের ভুল Canonical URL স্বয়ংক্রিয়ভাবে মুছে ফেলা হয়েছে:
              </div>
              <div className="font-mono break-all text-[#9B1C1C]">
                {clearedCanonicalNotice.previousUrl}
              </div>
              <div>{clearedCanonicalNotice.reasonBn}</div>
            </div>
          )}

          <div className="space-y-1.5">
            <label htmlFor="canonical-url-input" className="block text-xs font-semibold text-[#3B4B46]">
              {tr('শপের মূল ওয়েবসাইট ঠিকানা (https:// সহ — workers.dev বা PayVerify নয়)', 'Primary Shop URL (with https:// — never workers.dev or PayVerify)')}
            </label>
            <input
              id="canonical-url-input"
              data-testid="canonical-url-input"
              type="url"
              value={canonicalInput}
              disabled={!domainEditing}
              onChange={(e) => setCanonicalInput(e.target.value)}
              placeholder={recommendedShopUrl}
              className={`w-full min-h-[44px] px-3.5 py-2 rounded-xl border bg-white disabled:bg-[#FAF6F0] text-sm font-mono ${
                canonicalValidation.valid
                  ? 'border-[#D8D1C5]'
                  : 'border-[#DC2626] focus:border-[#DC2626]'
              }`}
            />
            {!canonicalValidation.valid && canonicalValidation.reasonBn && (
              <div
                role="alert"
                data-testid="canonical-validation-error"
                className="text-xs font-semibold text-[#9B1C1C] bg-[#FDF2F2] border border-[#F5C6C6] rounded-xl px-3 py-2 flex flex-wrap items-center justify-between gap-2"
              >
                <span>{canonicalValidation.reasonBn}</span>
                <button
                  type="button"
                  onClick={() => void handleFixCanonicalUrl()}
                  className="px-2.5 py-1 rounded-lg bg-[#0E6B5C] text-white font-semibold hover:opacity-90 cursor-pointer shrink-0"
                >
                  {recommendedShopUrl} ব্যবহার করুন
                </button>
              </div>
            )}
            <div className="text-xs text-[#4E5E59] bg-[#FAF6F0] border border-[#ECE5DA] rounded-xl px-3 py-2 flex flex-wrap items-center justify-between gap-2">
              <span>সক্রিয় চেকআউট রিটার্ন URL:</span>
              <span className="font-mono font-semibold text-[#0E6B5C] break-all">
                {(canonicalValidation.valid && canonicalValidation.normalized
                  ? canonicalValidation.normalized
                  : recommendedShopUrl)}/checkout/return?ref=...
              </span>
            </div>
            <p className="text-xs text-[#5A6A65] leading-relaxed">
              {tr(
                'সংরক্ষণ করলে নতুন রিচার্জ লিংক, পেমেন্ট রিটার্ন URL এবং স্টাফ আমন্ত্রণ লিংকে এই শপ ডোমেইন ব্যবহৃত হবে। ব্যাকএন্ড workers.dev বা পেমেন্ট গেটওয়ে ডোমেইন এখানে অনুমোদিত নয়।',
                'Once saved, new recharge links, payment return URLs, and staff invite links use this shop domain. Worker or payment gateway domains are blocked.'
              )}
            </p>
          </div>
        </section>

        {/* 2. Login Brute-Force & Session Idle Timeouts */}
        <section className="card-surface p-5 sm:p-6 border border-[#ECE5DA] space-y-4">
          <div className="flex items-center gap-2">
            <Lock className="w-5 h-5 brand-text" />
            <h2 className="text-base font-bold text-[#122622]">
              {tr('লগইন সুরক্ষা ও সেশন নিষ্ক্রিয়তার সীমা', 'Login Protection & Session Timeouts')}
            </h2>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="space-y-1">
              <label className="block text-xs font-semibold text-[#3B4B46]">
                {tr('ভুল চেষ্টার সীমা (লক হওয়ার আগে)', 'Failed attempts before lock')}
              </label>
              <input
                type="number"
                min={3}
                max={20}
                value={settings.maxFailedAttempts}
                onChange={(e) =>
                  setSettings((s) => ({ ...s, maxFailedAttempts: Number(e.target.value) || 5 }))
                }
                className="w-full min-h-[42px] px-3 rounded-xl border border-[#D8D1C5] bg-white text-sm tabular-nums"
              />
            </div>

            <div className="space-y-1">
              <label className="block text-xs font-semibold text-[#3B4B46]">
                {tr('সাময়িক লক সময় (মিনিট)', 'Temporary lockout duration (minutes)')}
              </label>
              <input
                type="number"
                min={5}
                max={120}
                value={settings.lockoutMinutes}
                onChange={(e) =>
                  setSettings((s) => ({ ...s, lockoutMinutes: Number(e.target.value) || 15 }))
                }
                className="w-full min-h-[42px] px-3 rounded-xl border border-[#D8D1C5] bg-white text-sm tabular-nums"
              />
            </div>

            <div className="space-y-1">
              <label className="block text-xs font-semibold text-[#3B4B46]">
                {tr('মার্চেন্ট সেশন মেয়াদ (ঘণ্টা, ডিফল্ট ১৬৮ = ৭ দিন)', 'Merchant idle timeout (hours, default 168)')}
              </label>
              <input
                type="number"
                min={1}
                max={720}
                value={settings.merchantIdleTimeoutHours}
                onChange={(e) =>
                  setSettings((s) => ({
                    ...s,
                    merchantIdleTimeoutHours: Number(e.target.value) || 168,
                  }))
                }
                className="w-full min-h-[42px] px-3 rounded-xl border border-[#D8D1C5] bg-white text-sm tabular-nums"
              />
            </div>

            <div className="space-y-1">
              <label className="block text-xs font-semibold text-[#3B4B46]">
                {tr('অ্যাডমিন ও স্টাফ সেশন মেয়াদ (ঘণ্টা, ডিফল্ট ২৪)', 'Admin & staff idle timeout (hours, default 24)')}
              </label>
              <input
                type="number"
                min={1}
                max={168}
                value={settings.adminIdleTimeoutHours}
                onChange={(e) =>
                  setSettings((s) => ({
                    ...s,
                    adminIdleTimeoutHours: Number(e.target.value) || 24,
                  }))
                }
                className="w-full min-h-[42px] px-3 rounded-xl border border-[#D8D1C5] bg-white text-sm tabular-nums"
              />
            </div>
          </div>
        </section>

        {/* 3. Public Endpoint Rate Limits */}
        <section className="card-surface p-5 sm:p-6 border border-[#ECE5DA] space-y-4">
          <div className="flex items-center gap-2">
            <ShieldCheck className="w-5 h-5 brand-text" />
            <h2 className="text-base font-bold text-[#122622]">
              {tr('পাবলিক এন্ডপয়েন্ট রেট লিমিট', 'Public Endpoint Rate Limits')}
            </h2>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3.5">
            {(
              [
                ['authPerMinPerIp', 'লগইন/রেজিস্ট্রেশন (প্রতি মি./IP)'],
                ['rechargePerMinPerIp', 'পাবলিক রিচার্জ (প্রতি মি./IP)'],
                ['sendApiPerMinPerKey', 'Send API (প্রতি মি./API Key)'],
                ['sandboxApiPerMinPerKey', 'স্যান্ডবক্স API (প্রতি মি./টেস্ট কী)'],
                ['sendApiPerMinPerIp', 'Send API (প্রতি মি./IP)'],
                ['gatewayPerMinPerDevice', 'গেটওয়ে ফোন (প্রতি মি./ডিভাইস)'],
                ['licencePerMinPerIp', 'লাইসেন্স যাচাই (প্রতি মি./IP)'],
                ['supportTicketPerHourPerUser', 'সাপোর্ট টিকিট (প্রতি ঘণ্টা)'],
              ] as const
            ).map(([field, label]) => (
              <div key={field} className="space-y-1">
                <label className="block text-xs font-semibold text-[#3B4B46]">{label}</label>
                <input
                  type="number"
                  min={2}
                  max={5000}
                  value={settings.rateLimits[field] ?? 20}
                  onChange={(e) =>
                    setSettings((s) => ({
                      ...s,
                      rateLimits: {
                        ...s.rateLimits,
                        [field]: Number(e.target.value) || s.rateLimits[field] || 20,
                      },
                    }))
                  }
                  className="w-full min-h-[40px] px-3 rounded-xl border border-[#D8D1C5] bg-white text-sm tabular-nums"
                />
              </div>
            ))}
          </div>
        </section>

        {/* 4. Optional Bot Protection CAPTCHA */}
        <section className="card-surface p-5 sm:p-6 border border-[#ECE5DA] space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-base font-bold text-[#122622]">
                {tr('বট সুরক্ষা (ঐচ্ছিক CAPTCHA)', 'Bot Protection (Optional CAPTCHA)')}
              </h2>
              <p className="text-xs text-[#5A6A65]">
                {tr(
                  'হানিপট ও টাইমিং সুরক্ষা সবসময় চালু থাকে। চাইলে অতিরিক্ত Cloudflare Turnstile যুক্ত করতে পারেন।',
                  'Privacy-light honeypot & timing checks are always active. Optionally add Cloudflare Turnstile.'
                )}
              </p>
            </div>
            <AdminSwitch
              checked={settings.captchaEnabled}
              onChange={(next) => setSettings((s) => ({ ...s, captchaEnabled: next }))}
              ariaLabel={tr('বট সুরক্ষা চালু করুন', 'Enable bot protection')}
              label={tr('চালু করুন', 'Enable')}
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="space-y-1">
              <label className="block text-xs font-semibold text-[#3B4B46]">
                Site Key
              </label>
              <input
                type="text"
                value={settings.captchaSiteKey}
                onChange={(e) =>
                  setSettings((s) => ({ ...s, captchaSiteKey: e.target.value }))
                }
                placeholder="0x4AAAAAA..."
                className="w-full min-h-[42px] px-3 rounded-xl border border-[#D8D1C5] bg-white text-sm font-mono"
              />
            </div>

            <div className="space-y-1">
              <div className="flex items-center justify-between">
                <label className="block text-xs font-semibold text-[#3B4B46]">
                  Secret Key
                </label>
                {settings.captchaSecretConfigured && (
                  <span
                    data-testid="captcha-secret-saved-badge"
                    className="text-[11px] font-bold text-[#0E6B5C]"
                  >
                    সংরক্ষিত ({settings.captchaSecretMasked})
                  </span>
                )}
              </div>
              <input
                type="password"
                value={captchaSecretInput}
                onChange={(e) => setCaptchaSecretInput(e.target.value)}
                placeholder={
                  settings.captchaSecretConfigured
                    ? 'অপরিবর্তিত রাখতে ফাঁকা রাখুন'
                    : 'Turnstile Secret Key লিখুন'
                }
                className="w-full min-h-[42px] px-3 rounded-xl border border-[#D8D1C5] bg-white text-sm font-mono"
              />
            </div>
          </div>

          <div className="flex justify-end pt-2">
            <AdminActionButton
              type="submit"
              variant="primary"
              icon={<Save />}
              loading={saving}
              loadingLabel="সংরক্ষণ হচ্ছে..."
              disabled={!isOnline}
              disabledReason="ইন্টারনেট সংযোগ নেই"
              data-testid="save-security-settings-btn"
            >
              নিরাপত্তা সেটিংস সংরক্ষণ করুন
            </AdminActionButton>
          </div>
        </section>
      </form>

      {/* 5. Active Locked Accounts / IPs */}
      <section className="card-surface p-5 sm:p-6 border border-[#ECE5DA] space-y-4">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Unlock className="w-5 h-5 brand-text" />
            <h2 className="text-base font-bold text-[#122622]">
              {tr('সাময়িকভাবে লক হওয়া অ্যাকাউন্ট', 'Temporarily Locked Accounts')}
            </h2>
          </div>
          <span className="text-xs font-semibold text-[#5A6A65] tabular-nums">
            {formatNumber(lockedAccounts.length)}টি
          </span>
        </div>

        {lockedAccounts.length === 0 ? (
          <p className="text-xs text-[#5A6A65]">
            {tr('এই মুহূর্তে কোনো অ্যাকাউন্ট বা IP লক অবস্থায় নেই।', 'No accounts or IPs are currently locked.')}
          </p>
        ) : (
          <div className="space-y-2">
            {lockedAccounts.map((lock) => (
              <div
                key={lock.id}
                className="rounded-xl border border-[#F3D79B] bg-[#FFFDF8] p-3.5 flex flex-wrap items-center justify-between gap-3"
              >
                <div className="space-y-0.5 text-xs">
                  <div className="font-bold text-[#122622] font-mono">
                    {lock.maskedTarget} ({lock.kind === 'email' ? 'ইমেইল' : 'IP'})
                  </div>
                  <div className="text-[#5A6A65] tabular-nums">
                    ব্যর্থ চেষ্টা: {formatNumber(lock.failedCount)} · মেয়াদ শেষ:{' '}
                    {new Date(lock.lockedUntilMs).toLocaleTimeString('bn-BD')}
                  </div>
                </div>
                <AdminActionButton
                  variant="secondary"
                  icon={<Unlock />}
                  loading={unlockingId === lock.id}
                  onClick={() => void handleUnlock(lock.id)}
                >
                  আনলক করুন
                </AdminActionButton>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* 6. Owner 2FA Reset (Staff or Verified Merchant) */}
      <section className="card-surface p-5 sm:p-6 border border-[#ECE5DA] space-y-4">
        <div className="flex items-center gap-2">
          <KeyRound className="w-5 h-5 brand-text" />
          <h2 className="text-base font-bold text-[#122622]">
            {tr('২-ধাপ যাচাইকরণ (2FA) রিসেট', 'Reset User 2FA')}
          </h2>
        </div>

        <form onSubmit={handleRequestReset2fa} className="space-y-3.5">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            <div className="space-y-1">
              <label className="block text-xs font-semibold text-[#3B4B46]">
                {tr('ব্যবহারকারী নির্বাচন করুন (স্টাফ বা মার্চেন্ট)', 'Select User (Staff or Merchant)')}
              </label>
              <select
                value={resetTargetUid}
                onChange={(e) => setResetTargetUid(e.target.value)}
                required
                className="w-full min-h-[42px] px-3 rounded-xl border border-[#D8D1C5] bg-white text-sm"
              >
                <option value="">নির্বাচন করুন...</option>
                {staffList.map((st) => (
                  <option key={st.uid} value={st.uid}>
                    [স্টাফ] {st.name} ({st.maskedEmail}) {st.totpEnabled ? '· 2FA চালু' : ''}
                  </option>
                ))}
                {customersWith2fa.map((c) => (
                  <option key={c.uid} value={c.uid}>
                    [মার্চেন্ট] {c.name} ({c.email}) · 2FA চালু
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-1">
              <label className="block text-xs font-semibold text-[#3B4B46]">
                {tr('রিসেটের লিখিত কারণ (অডিট লগে সংরক্ষিত হবে)', 'Written Reason (Logged to Audit Trail)')}
              </label>
              <input
                type="text"
                required
                minLength={5}
                maxLength={240}
                value={resetReason}
                onChange={(e) => setResetReason(e.target.value)}
                placeholder="যেমন: ফোন হারিয়ে যাওয়ায় ফোনে পরিচয় যাচাই করে রিসেট করা হলো"
                className="w-full min-h-[42px] px-3 rounded-xl border border-[#D8D1C5] bg-white text-sm"
              />
            </div>
          </div>

          <label className="flex items-start gap-2 text-xs text-[#3B4B46] cursor-pointer">
            <input
              type="checkbox"
              checked={resetIdentityVerified}
              onChange={(e) => setResetIdentityVerified(e.target.checked)}
              className="mt-0.5 w-4 h-4 accent-[#0E6B5C]"
            />
            <span>
              {tr(
                'আমি ব্যবহারকারীর পরিচয় আলাদাভাবে যাচাই করেছি এবং জানি যে রিসেটের পর তাঁর সব সেশন বাতিল হবে।',
                'I have verified the user’s identity out-of-band and understand their active sessions will be revoked.'
              )}
            </span>
          </label>

          <AdminActionButton
            type="submit"
            variant="danger"
            icon={<KeyRound />}
            loading={resetting2fa}
            loadingLabel="রিসেট হচ্ছে..."
            disabled={!resetTargetUid || !resetIdentityVerified || !isOnline}
            disabledReason={
              !isOnline
                ? 'ইন্টারনেট সংযোগ নেই'
                : !resetTargetUid
                  ? 'আগে ব্যবহারকারী নির্বাচন করুন'
                  : 'আগে পরিচয় যাচাইয়ের চেকবক্সে টিক দিন'
            }
          >
            2FA রিসেট করুন
          </AdminActionButton>
        </form>
      </section>

      {/* 7. Customer Account Deletion Requests */}
      <section className="card-surface p-5 sm:p-6 border border-[#ECE5DA] space-y-4">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Trash2 className="w-5 h-5 text-[#9B1C1C]" />
            <h2 className="text-base font-bold text-[#122622]">
              {tr('অ্যাকাউন্ট মুছে ফেলার অনুরোধ', 'Account Deletion Requests')}
            </h2>
          </div>
          <span className="text-xs font-semibold text-[#5A6A65] tabular-nums">
            {formatNumber(deletionRequests.filter((r) => r.status === 'pending').length)} অপেক্ষমাণ
          </span>
        </div>

        <p className="text-xs text-[#5A6A65]">
          {tr(
            'অনুমোদন করলে গ্রাহকের ব্যক্তিগত নাম, ইমেইল, কনট্যাক্ট, টেমপ্লেট ও API Key মুছে/অ্যানোনিমাইজ করা হবে; তবে হিসাবের স্বচ্ছতার জন্য পেমেন্ট ও লেজার রেকর্ড মাস্কড পরিচয়ে সংরক্ষিত থাকবে।',
            'Approving anonymises personal data (name, email, contacts, templates, API key) while keeping payment and ledger records intact with masked identifiers.'
          )}
        </p>

        {deletionRequests.length === 0 ? (
          <p className="text-xs text-[#5A6A65]">
            {tr('কোনো অ্যাকাউন্ট মুছে ফেলার অনুরোধ নেই।', 'No account deletion requests yet.')}
          </p>
        ) : (
          <div className="space-y-2.5">
            {deletionRequests.map((reqItem) => (
              <div
                key={reqItem.id}
                className="rounded-xl border border-[#E8E2D9] bg-[#FAF6F0] p-3.5 flex flex-wrap items-center justify-between gap-3"
              >
                <div className="space-y-0.5 text-xs">
                  <div className="font-bold text-[#122622]">
                    <span data-no-translate="true">{reqItem.userName}</span> ({reqItem.maskedEmail})
                  </div>
                  <div className="text-[#5A6A65]">
                    অবস্থা:{' '}
                    <strong>
                      {reqItem.status === 'pending'
                        ? 'অপেক্ষমাণ'
                        : reqItem.status === 'approved'
                          ? 'অনুমোদিত ও অ্যানোনিমাইজড'
                          : 'প্রত্যাখ্যাত'}
                    </strong>
                    {reqItem.reason ? ` · কারণ: ${reqItem.reason}` : ''}
                  </div>
                </div>
                {reqItem.status === 'pending' && (
                  <AdminActionButton
                    variant="danger"
                    icon={<AlertTriangle />}
                    disabled={!isOnline}
                    disabledReason="ইন্টারনেট সংযোগ নেই"
                    onClick={() => setConfirmDeletionTarget(reqItem)}
                  >
                    অনুমোদন ও অ্যানোনিমাইজ
                  </AdminActionButton>
                )}
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Confirm 2FA Reset */}
      <AdminConfirmDialog
        open={confirmReset2faOpen}
        title="ব্যবহারকারীর 2FA রিসেট করবেন?"
        tone="danger"
        confirmLabel="হ্যাঁ, 2FA রিসেট করুন"
        loadingLabel="রিসেট হচ্ছে..."
        cancelLabel="বাতিল"
        loading={resetting2fa}
        onClose={() => !resetting2fa && setConfirmReset2faOpen(false)}
        onConfirm={() => void handleConfirmReset2fa()}
        description={
          <>
            নির্বাচিত ব্যবহারকারীর ২-ধাপ যাচাইকরণ (2FA) মুছে ফেলা হবে এবং তাঁর সব চলমান সেশন লগআউট
            হয়ে যাবে। এই কাজটি অডিট লগে সংরক্ষিত থাকবে।
          </>
        }
      />

      {/* Confirm Permanent Account Deletion & Anonymization */}
      <AdminConfirmDialog
        open={Boolean(confirmDeletionTarget)}
        title="অ্যাকাউন্ট মুছে ফেলার অনুরোধ অনুমোদন করবেন?"
        tone="danger"
        confirmLabel="হ্যাঁ, অনুমোদন ও অ্যানোনিমাইজ করুন"
        loadingLabel="প্রক্রিয়াধীন..."
        cancelLabel="বাতিল"
        loading={approvingDeletion}
        onClose={() => !approvingDeletion && setConfirmDeletionTarget(null)}
        onConfirm={() => void handleConfirmApproveDeletion()}
        description={
          confirmDeletionTarget ? (
            <>
              <strong data-no-translate="true">{confirmDeletionTarget.userName}</strong> (
              {confirmDeletionTarget.maskedEmail})-এর ব্যক্তিগত নাম, ইমেইল, কনট্যাক্ট, টেমপ্লেট ও
              API Key স্থায়ীভাবে মুছে/অ্যানোনিমাইজ করা হবে। এই কাজটি আর ফিরিয়ে আনা যাবে না।
            </>
          ) : null
        }
      />
    </div>
  );
}
