import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Code2,
  Copy,
  Edit3,
  ExternalLink,
  FlaskConical,
  KeyRound,
  Lock,
  Play,
  RefreshCw,
  Send,
  Trash2,
  Webhook,
} from 'lucide-react';
import {
  generateOrReplaceApiKey,
  revokeApiKey,
  saveCustomerWebhookConfig,
  sendCustomerTestWebhook,
} from '../../services/firestoreService';
import {
  generateOrReplaceSandboxKeyApi,
  revokeSandboxKey,
  type CustomerSandboxUsageState,
} from '../../services/prompt12Service';
import type {
  ApiKeyRecord,
  CustomerWebhookConfig,
  CustomerWebhookLog,
  ExtendedCustomerWebhookConfig,
  ExtendedCustomerWebhookLog,
  SandboxKeyRecord,
  UserProfile,
} from '../../types/models';
import { SANDBOX_FIXED_BALANCE } from '../../utils/prompt12Rules';
import { formatDateTime, formatNumber } from '../../utils/smsUtils';
import { DeveloperDocsPage } from '../DeveloperDocsPage';
import { Modal } from '../Modal';
import { usePreferences } from '../PreferencesContext';

interface CustomerApiKeyProps {
  user: UserProfile;
  apiKey: ApiKeyRecord | null;
  loading: boolean;
  sandboxKey?: SandboxKeyRecord | null;
  sandboxKeyLoading?: boolean;
  sandboxUsage?: CustomerSandboxUsageState | null;
  webhookConfig: CustomerWebhookConfig | null;
  webhookLogs: CustomerWebhookLog[];
  initialSubTab?: 'key' | 'webhook' | 'docs' | null;
  docsAnchor?: string | null;
  onOpenPlayground?: () => void;
  onOpenWebhookLogs?: () => void;
}

type ApiSubTab = 'key' | 'webhook' | 'docs';

export function CustomerApiKey({
  user,
  apiKey,
  loading,
  sandboxKey = null,
  sandboxKeyLoading = false,
  sandboxUsage = null,
  webhookConfig,
  webhookLogs,
  initialSubTab = null,
  docsAnchor = null,
  onOpenPlayground,
  onOpenWebhookLogs,
}: CustomerApiKeyProps) {
  const { tr } = usePreferences();
  const [subTab, setSubTab] = useState<ApiSubTab>(initialSubTab ?? 'key');

  React.useEffect(() => {
    if (initialSubTab) {
      setSubTab(initialSubTab);
    }
  }, [initialSubTab]);

  // Live API Key states
  const [freshRawKey, setFreshRawKey] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [confirmRevokeLiveOpen, setConfirmRevokeLiveOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [liveNotice, setLiveNotice] = useState<string | null>(null);

  // Sandbox Test Key states (sxb_test_...)
  const [freshSandboxKey, setFreshSandboxKey] = useState<string | null>(null);
  const [copiedSandbox, setCopiedSandbox] = useState(false);
  const [confirmSandboxOpen, setConfirmSandboxOpen] = useState(false);
  const [confirmRevokeSandboxOpen, setConfirmRevokeSandboxOpen] = useState(false);
  const [sandboxBusy, setSandboxBusy] = useState(false);
  const [sandboxError, setSandboxError] = useState<string | null>(null);
  const [sandboxNotice, setSandboxNotice] = useState<string | null>(null);

  // Dual Live + Sandbox Webhook states (locked until Edit)
  const extWhConfig = webhookConfig as ExtendedCustomerWebhookConfig | null;
  const [editingWebhook, setEditingWebhook] = useState(false);
  const [whUrlInput, setWhUrlInput] = useState('');
  const [whSecretInput, setWhSecretInput] = useState('');
  const [whRotateSecret, setWhRotateSecret] = useState(false);
  const [whSandboxUrlInput, setWhSandboxUrlInput] = useState('');
  const [whSandboxSecretInput, setWhSandboxSecretInput] = useState('');
  const [whRotateSandboxSecret, setWhRotateSandboxSecret] = useState(false);
  const [whSaving, setWhSaving] = useState(false);
  const [whFreshSecret, setWhFreshSecret] = useState<string | null>(null);
  const [whFreshSandboxSecret, setWhFreshSandboxSecret] = useState<string | null>(null);
  const [whCopiedSecret, setWhCopiedSecret] = useState<'live' | 'sandbox' | null>(null);
  const [whNotice, setWhNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const [whTestMode, setWhTestMode] = useState<'live' | 'sandbox'>('live');
  const [whTesting, setWhTesting] = useState(false);
  const [whTestResult, setWhTestResult] = useState<{ ok: boolean; text: string } | null>(null);

  // Auto-clear success banners after 5s and on sub-tab navigation
  useEffect(() => {
    if (!liveNotice) return;
    const t = window.setTimeout(() => setLiveNotice(null), 5000);
    return () => window.clearTimeout(t);
  }, [liveNotice]);

  useEffect(() => {
    if (!sandboxNotice) return;
    const t = window.setTimeout(() => setSandboxNotice(null), 5000);
    return () => window.clearTimeout(t);
  }, [sandboxNotice]);

  useEffect(() => {
    if (!whNotice?.ok) return;
    const t = window.setTimeout(() => setWhNotice(null), 5000);
    return () => window.clearTimeout(t);
  }, [whNotice]);

  const handleGenerate = async () => {
    setError(null);
    setLiveNotice(null);
    setBusy(true);
    setCopied(false);
    try {
      const result = await generateOrReplaceApiKey(user.uid);
      setFreshRawKey(result.rawKey);
      setConfirmOpen(false);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : tr('API Key তৈরি করা যায়নি।', 'Could not generate API key.')
      );
    } finally {
      setBusy(false);
    }
  };

  const handleRevokeLive = async () => {
    setError(null);
    setLiveNotice(null);
    setBusy(true);
    try {
      await revokeApiKey(user.uid);
      setFreshRawKey(null);
      setConfirmRevokeLiveOpen(false);
      setLiveNotice(
        tr(
          'লাইভ API Key বাতিল ও মুছে ফেলা হয়েছে। এটি আর কোনো রিকোয়েস্টে কাজ করবে না।',
          'Live API key revoked and deleted. It can no longer authenticate requests.'
        )
      );
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : tr('লাইভ API Key বাতিল করা যায়নি।', 'Could not revoke live API key.')
      );
    } finally {
      setBusy(false);
    }
  };

  const handleGenerateSandbox = async () => {
    setSandboxError(null);
    setSandboxNotice(null);
    setSandboxBusy(true);
    setCopiedSandbox(false);
    try {
      const result = await generateOrReplaceSandboxKeyApi();
      setFreshSandboxKey(result.rawKey);
      setConfirmSandboxOpen(false);
    } catch (err) {
      setSandboxError(
        err instanceof Error
          ? err.message
          : tr('স্যান্ডবক্স টেস্ট কী তৈরি করা যায়নি।', 'Could not generate sandbox test key.')
      );
    } finally {
      setSandboxBusy(false);
    }
  };

  const handleRevokeSandbox = async () => {
    setSandboxError(null);
    setSandboxNotice(null);
    setSandboxBusy(true);
    try {
      await revokeSandboxKey(user.uid);
      setFreshSandboxKey(null);
      setConfirmRevokeSandboxOpen(false);
      setSandboxNotice(
        tr(
          'স্যান্ডবক্স টেস্ট কী বাতিল ও মুছে ফেলা হয়েছে। এটি আর কাজ করবে না।',
          'Sandbox test key revoked and deleted. It can no longer authenticate requests.'
        )
      );
    } catch (err) {
      setSandboxError(
        err instanceof Error
          ? err.message
          : tr('স্যান্ডবক্স টেস্ট কী বাতিল করা যায়নি।', 'Could not revoke sandbox key.')
      );
    } finally {
      setSandboxBusy(false);
    }
  };

  const handleCopyFullKey = async () => {
    if (!freshRawKey) return;
    try {
      await navigator.clipboard.writeText(freshRawKey);
      setCopied(true);
      setTimeout(() => setCopied(false), 2500);
    } catch {
      setError(
        tr(
          'ক্লিপবোর্ডে কপি করা যায়নি। অনুগ্রহ করে ম্যানুয়ালি কপি করুন।',
          'Could not copy to clipboard. Please copy manually.'
        )
      );
    }
  };

  const handleCopySandboxKey = async () => {
    if (!freshSandboxKey) return;
    try {
      await navigator.clipboard.writeText(freshSandboxKey);
      setCopiedSandbox(true);
      setTimeout(() => setCopiedSandbox(false), 2500);
    } catch {
      setSandboxError(
        tr(
          'ক্লিপবোর্ডে কপি করা যায়নি। অনুগ্রহ করে ম্যানুয়ালি কপি করুন।',
          'Could not copy to clipboard. Please copy manually.'
        )
      );
    }
  };

  const handleStartEditWebhook = () => {
    setWhUrlInput(extWhConfig?.url || '');
    setWhSecretInput('');
    setWhRotateSecret(false);
    setWhSandboxUrlInput(extWhConfig?.sandboxUrl || '');
    setWhSandboxSecretInput('');
    setWhRotateSandboxSecret(false);
    setWhNotice(null);
    setEditingWebhook(true);
  };

  const handleSaveWebhook = async (e: React.FormEvent) => {
    e.preventDefault();
    setWhSaving(true);
    setWhNotice(null);
    setWhTestResult(null);
    try {
      const res = await saveCustomerWebhookConfig({
        url: whUrlInput.trim(),
        secret: whSecretInput.trim() || undefined,
        rotateSecret: whRotateSecret,
        sandboxUrl: whSandboxUrlInput.trim(),
        sandboxSecret: whSandboxSecretInput.trim() || undefined,
        rotateSandboxSecret: whRotateSandboxSecret,
      });
      if (res.freshSecret) {
        setWhFreshSecret(res.freshSecret);
      }
      if (res.freshSandboxSecret) {
        setWhFreshSandboxSecret(res.freshSandboxSecret);
      }
      setWhSecretInput('');
      setWhRotateSecret(false);
      setWhSandboxSecretInput('');
      setWhRotateSandboxSecret(false);
      setEditingWebhook(false);
      setWhNotice({ ok: true, text: res.message });
    } catch (err) {
      setWhNotice({
        ok: false,
        text: err instanceof Error ? err.message : tr('Webhook সংরক্ষণ করা যায়নি।', 'Could not save webhook.'),
      });
    } finally {
      setWhSaving(false);
    }
  };

  const handleTestWebhook = async (modeOverride?: 'live' | 'sandbox') => {
    const modeToUse = modeOverride ?? whTestMode;
    setWhTesting(true);
    setWhTestResult(null);
    try {
      const res = await sendCustomerTestWebhook(modeToUse);
      setWhTestResult({ ok: res.delivered, text: res.messageBn });
    } catch (err) {
      setWhTestResult({
        ok: false,
        text: err instanceof Error ? err.message : tr('টেস্ট Webhook পাঠানো যায়নি।', 'Could not send test webhook.'),
      });
    } finally {
      setWhTesting(false);
    }
  };

  return (
    <div className={`space-y-6 ${subTab === 'docs' ? 'max-w-5xl' : 'max-w-3xl'}`}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl sm:text-3xl font-bold text-[#122622]">
          {tr('API Key ও Webhook', 'API Keys & Webhooks')}
        </h1>
        <div
          role="tablist"
          aria-label={tr('API সেকশন', 'API Sections')}
          className="inline-flex rounded-xl bg-white border border-[#E5DED3] p-1 gap-1"
        >
          {[
            { id: 'key' as const, label: 'API Key', icon: KeyRound },
            { id: 'webhook' as const, label: 'Webhook', icon: Webhook },
            { id: 'docs' as const, label: tr('API ডক্স', 'API Docs'), icon: Code2 },
          ].map((tab) => {
            const Icon = tab.icon;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={subTab === tab.id}
                onClick={() => {
                  setSubTab(tab.id);
                  setLiveNotice(null);
                  setSandboxNotice(null);
                  setWhNotice(null);
                  setWhTestResult(null);
                }}
                className={`min-h-[38px] px-3 py-1.5 rounded-lg text-xs sm:text-sm font-semibold inline-flex items-center gap-1.5 transition-colors cursor-pointer ${
                  subTab === tab.id
                    ? 'bg-[#0E6B5C] text-white'
                    : 'text-[#4E5E59] hover:text-[#122622]'
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                {tab.label}
              </button>
            );
          })}
        </div>
      </div>

      {!user.isActive && (
        <div
          role="alert"
          className="rounded-[16px] bg-[#FDF2F2] border border-[#F5C6C6] p-4 text-sm text-[#9B1C1C]"
        >
          {tr(
            'আপনার অ্যাকাউন্ট নিষ্ক্রিয় রয়েছে। নিষ্ক্রিয় অ্যাকাউন্টে API Key ব্যবহার বা নতুন Key তৈরি করা যাবে না।',
            'Your account is inactive. You cannot use or create API keys while inactive.'
          )}
        </div>
      )}

      {/* TAB 1: LIVE API KEY + SANDBOX TEST KEY */}
      {subTab === 'key' && (
        <div className="space-y-6">
          {/* Live API Key Section */}
          {error && (
            <div
              role="alert"
              className="rounded-[16px] bg-[#FDF2F2] border border-[#F5C6C6] p-4 text-sm text-[#9B1C1C]"
            >
              {error}
            </div>
          )}

          {liveNotice && (
            <div
              role="status"
              className="rounded-[16px] bg-[#EEF6F4] border border-[#C6E2DC] p-4 text-sm text-[#0E6B5C]"
            >
              {liveNotice}
            </div>
          )}

          {freshRawKey && (
            <div className="card-surface p-5 border-2 border-[#E9A426] space-y-4">
              <div className="space-y-1">
                <div className="text-sm font-bold text-[#122622]">
                  {tr('নতুন লাইভ API Key তৈরি হয়েছে', 'New Live API Key Generated')}
                </div>
                <p className="text-xs text-[#5A6A65] leading-relaxed">
                  {tr(
                    'এখনই Key-টি কপি করে নিরাপদ স্থানে সংরক্ষণ করুন। পেজ রিলোড করার পর সম্পূর্ণ Key আর দেখা যাবে না।',
                    'Copy and store this key safely right now. The full key will not be shown again after reloading.'
                  )}
                </p>
              </div>

              <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5">
                <input
                  type="text"
                  readOnly
                  aria-label={tr('সম্পূর্ণ লাইভ API Key', 'Full Live API Key')}
                  value={freshRawKey}
                  className="flex-1 min-h-[44px] px-3.5 py-2 rounded-xl bg-[#FAF6F0] border border-[#D8D1C5] font-mono text-sm text-[#122622] select-all"
                />
                <button
                  type="button"
                  onClick={handleCopyFullKey}
                  className="min-h-[44px] px-4 py-2 rounded-xl bg-[#0E6B5C] text-white text-sm font-semibold inline-flex items-center justify-center gap-2 hover:bg-[#0B564A] transition-colors whitespace-nowrap cursor-pointer"
                >
                  {copied ? <Check className="w-4 h-4" /> : <Copy className="w-4 h-4" />}
                  {copied ? tr('কপি হয়েছে', 'Copied') : tr('কপি করুন', 'Copy')}
                </button>
              </div>
            </div>
          )}

          <div className="card-surface overflow-hidden">
            <div className="card-header-teal px-5 sm:px-6 py-4 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2.5">
                <span className="w-8 h-8 rounded-lg icon-tile-teal flex items-center justify-center shrink-0">
                  <KeyRound className="w-4 h-4" />
                </span>
                <h2 className="text-lg font-bold text-[#1A2E2A]">
                  {tr('লাইভ API Key (আসল SMS)', 'Live API Key (Real SMS)')}
                </h2>
              </div>
              {apiKey && (
                <div className="status-pill-success inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-bold">
                  <Lock className="w-3.5 h-3.5" />
                  <span>{tr('সংরক্ষিত', 'Saved')}</span>
                </div>
              )}
            </div>
            <div className="p-5 sm:p-6 space-y-5">

            {loading ? (
              <div className="space-y-3 animate-pulse">
                <div className="h-5 w-32 bg-[#ECE5DA] rounded" />
                <div className="h-11 w-full bg-[#ECE5DA] rounded-xl" />
              </div>
            ) : !apiKey ? (
              <div className="py-4 text-center space-y-4">
                <div className="space-y-1">
                  <p className="text-base font-semibold text-[#122622]">
                    {tr('এখনও কোনো লাইভ API Key তৈরি করা হয়নি', 'No Live API Key created yet')}
                  </p>
                  <p className="text-sm text-[#5A6A65]">
                    {tr(
                      'আপনার ওয়েবসাইট থেকে আসল SMS পাঠাতে একটি লাইভ API Key তৈরি করুন।',
                      'Generate a Live API Key to send real SMS from your website or app.'
                    )}
                  </p>
                </div>
                <button
                  type="button"
                  disabled={busy || !user.isActive}
                  onClick={handleGenerate}
                  className="min-h-[46px] px-6 py-2.5 rounded-xl bg-[#0E6B5C] text-white font-semibold text-sm hover:bg-[#0B564A] disabled:opacity-60 transition-colors cursor-pointer"
                >
                  {busy
                    ? tr('তৈরি হচ্ছে...', 'Generating...')
                    : tr('লাইভ API Key তৈরি করুন', 'Generate Live API Key')}
                </button>
              </div>
            ) : (
              <div className="space-y-5">
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <label htmlFor="saved-masked-key" className="block text-sm font-medium text-[#3B4B46]">
                      {tr('সংরক্ষিত লাইভ API Key (লক করা)', 'Saved Live API Key (Locked)')}
                    </label>
                    <span className="text-xs text-[#5A6A65] tabular-nums">
                      {tr('তৈরির তারিখ:', 'Created:')} {formatDateTime(apiKey.createdAt)}
                    </span>
                  </div>
                  <input
                    id="saved-masked-key"
                    type="text"
                    readOnly
                    disabled
                    value={apiKey.maskedKey}
                    className="w-full min-h-[46px] px-3.5 py-2.5 rounded-xl bg-[#FAF6F0] border border-[#E2DBD0] font-mono text-[15px] text-[#2A3A35] tracking-wide cursor-not-allowed"
                  />
                  <p className="text-xs text-[#6B7A75]">
                    {tr(
                      'নিরাপত্তার জন্য শুধুমাত্র প্রথম ৬টি এবং শেষ ৪টি অক্ষর দেখানো হচ্ছে।',
                      'Only the first 6 and last 4 characters are shown for security.'
                    )}
                  </p>
                </div>

                <div className="pt-2 border-t border-[#F0EAE1] flex flex-wrap items-center justify-between gap-3">
                  <span className="text-xs text-[#5A6A65]">
                    {tr(
                      'প্রতিটি অ্যাকাউন্টে একটি সক্রিয় লাইভ API Key থাকে।',
                      'Each account holds one active Live API Key at a time.'
                    )}
                  </span>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      disabled={busy || !user.isActive}
                      onClick={() => {
                        setLiveNotice(null);
                        setConfirmOpen(true);
                      }}
                      className="btn-secondary-teal min-h-[44px] px-4 py-2 rounded-xl font-semibold text-sm inline-flex items-center gap-2 disabled:opacity-60 transition-colors cursor-pointer"
                    >
                      <RefreshCw className="w-4 h-4" />
                      {tr('নতুন লাইভ Key তৈরি করুন', 'Regenerate Live Key')}
                    </button>
                    <button
                      type="button"
                      disabled={busy || !user.isActive}
                      onClick={() => {
                        setLiveNotice(null);
                        setConfirmRevokeLiveOpen(true);
                      }}
                      data-testid="revoke-live-key-btn"
                      className="min-h-[44px] px-4 py-2 rounded-xl border border-[#F5C6C6] text-[#9B1C1C] font-semibold text-sm inline-flex items-center gap-2 hover:bg-[#FDF2F2] disabled:opacity-60 transition-colors cursor-pointer"
                    >
                      <Trash2 className="w-4 h-4" />
                      {tr('বাতিল / মুছুন', 'Revoke / Delete')}
                    </button>
                  </div>
                </div>
              </div>
            )}
            </div>
          </div>

          {/* Sandbox Test Key Card (sxb_test_...) */}
          {sandboxError && (
            <div
              role="alert"
              className="rounded-[16px] bg-[#FDF2F2] border border-[#F5C6C6] p-4 text-sm text-[#9B1C1C]"
            >
              {sandboxError}
            </div>
          )}

          {sandboxNotice && (
            <div
              role="status"
              className="rounded-[16px] bg-[#EEF6F4] border border-[#C6E2DC] p-4 text-sm text-[#0E6B5C]"
            >
              {sandboxNotice}
            </div>
          )}

          {freshSandboxKey && (
            <div className="card-surface p-5 border-2 border-[#E9A426] space-y-4">
              <div className="space-y-1">
                <div className="text-sm font-bold text-[#122622]">
                  {tr(
                    'নতুন স্যান্ডবক্স টেস্ট কী (sxb_test_...) তৈরি হয়েছে',
                    'New Sandbox Test Key (sxb_test_...) Generated'
                  )}
                </div>
                <p className="text-xs text-[#5A6A65] leading-relaxed">
                  {tr(
                    'এখনই টেস্ট কী-টি কপি করে রাখুন। পেজ রিলোড করলে এটি মাস্ক হয়ে যাবে। এতে আসল SMS যাবে না এবং ব্যালেন্স কাটবে না।',
                    'Copy this test key now. It will be masked after reload. Zero real SMS or balance deductions occur.'
                  )}
                </p>
              </div>

              <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5">
                <input
                  type="text"
                  readOnly
                  aria-label={tr('সম্পূর্ণ স্যান্ডবক্স টেস্ট কী', 'Full Sandbox Test Key')}
                  value={freshSandboxKey}
                  className="flex-1 min-h-[44px] px-3.5 py-2 rounded-xl bg-[#FAF6F0] border border-[#D8D1C5] font-mono text-sm text-[#122622] select-all"
                />
                <button
                  type="button"
                  onClick={handleCopySandboxKey}
                  className="min-h-[44px] px-4 py-2 rounded-xl bg-[#0E6B5C] text-white text-sm font-semibold inline-flex items-center justify-center gap-2 hover:bg-[#0B564A] transition-colors whitespace-nowrap cursor-pointer"
                >
                  {copiedSandbox ? <Check className="w-4 h-4" /> : <Copy className="w-4 h-4" />}
                  {copiedSandbox ? tr('কপি হয়েছে', 'Copied') : tr('কপি করুন', 'Copy')}
                </button>
              </div>
            </div>
          )}

          <div
            data-testid="sandbox-api-key-card"
            className="card-surface overflow-hidden"
          >
            <div className="card-header-marigold px-5 sm:px-6 py-4 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2.5">
                <span className="w-8 h-8 rounded-lg icon-tile-marigold flex items-center justify-center shrink-0">
                  <FlaskConical className="w-4 h-4" />
                </span>
                <h2 className="text-lg font-bold text-[#1A2E2A]">
                  {tr('স্যান্ডবক্স টেস্ট কী (ফ্রি টেস্ট মোড)', 'Sandbox Test Key (Free Test Mode)')}
                </h2>
              </div>
              {sandboxKey && (
                <div className="status-pill-success inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-bold">
                  <Lock className="w-3.5 h-3.5" />
                  <span>{tr('সংরক্ষিত', 'Saved')}</span>
                </div>
              )}
            </div>
            <div className="p-5 sm:p-6 space-y-5">

            {sandboxUsage?.sandboxDisabledByAdmin && (
              <div
                role="alert"
                className="rounded-xl bg-[#FDF2F2] border border-[#F5C6C6] p-3.5 text-xs text-[#9B1C1C]"
              >
                {tr(
                  'অ্যাডমিন আপনার স্যান্ডবক্স অ্যাক্সেস সাময়িকভাবে বন্ধ রেখেছেন।',
                  'An admin has temporarily disabled your sandbox access.'
                )}
                {sandboxUsage.sandboxDisabledReasonBn ? ` ${sandboxUsage.sandboxDisabledReasonBn}` : ''}
              </div>
            )}

            <p className="text-xs sm:text-sm text-[#5A6A65] leading-relaxed">
              {tr(
                `স্যান্ডবক্স কী (sxb_test_...) সম্পূর্ণ আলাদা ও বিনামূল্যে ব্যবহারযোগ্য — স্থির টেস্ট ব্যালেন্স ${formatNumber(SANDBOX_FIXED_BALANCE)} SMS। কোনো আসল গেটওয়ে ফোন বা লাইভ ব্যালেন্স ব্যবহৃত হয় না।`,
                `Your Sandbox key (sxb_test_...) is isolated and free to test with a fixed ${formatNumber(SANDBOX_FIXED_BALANCE)} SMS test balance. No real gateway phone or live credits are used.`
              )}
            </p>

            {sandboxKeyLoading ? (
              <div className="space-y-3 animate-pulse">
                <div className="h-5 w-32 bg-[#ECE5DA] rounded" />
                <div className="h-11 w-full bg-[#ECE5DA] rounded-xl" />
              </div>
            ) : !sandboxKey ? (
              <div className="flex flex-wrap items-center gap-3 pt-1">
                <button
                  type="button"
                  disabled={sandboxBusy || !user.isActive || Boolean(sandboxUsage?.sandboxDisabledByAdmin)}
                  onClick={handleGenerateSandbox}
                  data-testid="generate-sandbox-key-btn"
                  className="min-h-[44px] px-5 py-2 rounded-xl bg-[#E9A426] text-[#122622] font-bold text-sm hover:opacity-90 disabled:opacity-60 transition-opacity cursor-pointer"
                >
                  {sandboxBusy
                    ? tr('তৈরি হচ্ছে...', 'Generating...')
                    : tr('স্যান্ডবক্স টেস্ট কী তৈরি করুন', 'Generate Sandbox Key')}
                </button>
                {onOpenPlayground && (
                  <button
                    type="button"
                    onClick={onOpenPlayground}
                    className="btn-secondary-teal min-h-[44px] px-4 py-2 rounded-xl text-sm font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <Play className="w-4 h-4" />
                    {tr('API টেস্ট করুন', 'Open Playground')}
                  </button>
                )}
              </div>
            ) : (
              <div className="space-y-4">
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <label htmlFor="saved-sandbox-masked-key" className="block text-sm font-medium text-[#3B4B46]">
                      {tr('সংরক্ষিত স্যান্ডবক্স টেস্ট কী (লক করা)', 'Saved Sandbox Test Key (Locked)')}
                    </label>
                    <span className="text-xs text-[#5A6A65] tabular-nums">
                      {tr('তৈরির তারিখ:', 'Created:')} {formatDateTime(sandboxKey.createdAt)}
                    </span>
                  </div>
                  <input
                    id="saved-sandbox-masked-key"
                    type="text"
                    readOnly
                    disabled
                    value={sandboxKey.maskedKey}
                    className="w-full min-h-[46px] px-3.5 py-2.5 rounded-xl bg-[#FAF6F0] border border-[#E2DBD0] font-mono text-[15px] text-[#2A3A35] tracking-wide cursor-not-allowed"
                  />
                </div>

                <div className="pt-2 border-t border-[#F0EAE1] flex flex-wrap items-center justify-between gap-3">
                  {onOpenPlayground ? (
                    <button
                      type="button"
                      onClick={onOpenPlayground}
                      className="min-h-[44px] px-4 py-2 rounded-xl brand-bg text-white text-sm font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                    >
                      <Play className="w-4 h-4" />
                      {tr('API টেস্ট করুন', 'Open Playground')}
                    </button>
                  ) : (
                    <span className="text-xs text-[#5A6A65]">
                      {tr('টেস্ট মোডে ফ্রি পরীক্ষা করুন', 'Free testing in sandbox mode')}
                    </span>
                  )}

                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      disabled={sandboxBusy || !user.isActive || Boolean(sandboxUsage?.sandboxDisabledByAdmin)}
                      onClick={() => {
                        setSandboxNotice(null);
                        setConfirmSandboxOpen(true);
                      }}
                      className="btn-secondary-teal min-h-[44px] px-4 py-2 rounded-xl font-semibold text-sm inline-flex items-center gap-2 disabled:opacity-60 cursor-pointer"
                    >
                      <RefreshCw className="w-4 h-4" />
                      {tr('নতুন টেস্ট কী তৈরি করুন', 'Regenerate Test Key')}
                    </button>
                    <button
                      type="button"
                      disabled={sandboxBusy || !user.isActive}
                      onClick={() => {
                        setSandboxNotice(null);
                        setConfirmRevokeSandboxOpen(true);
                      }}
                      data-testid="revoke-sandbox-key-btn"
                      className="min-h-[44px] px-4 py-2 rounded-xl border border-[#F5C6C6] text-[#9B1C1C] font-semibold text-sm inline-flex items-center gap-2 hover:bg-[#FDF2F2] disabled:opacity-60 cursor-pointer"
                    >
                      <Trash2 className="w-4 h-4" />
                      {tr('বাতিল / মুছুন', 'Revoke / Delete')}
                    </button>
                  </div>
                </div>
              </div>
            )}
            </div>
          </div>
        </div>
      )}

      {/* TAB 2: DELIVERY WEBHOOK (LIVE + SANDBOX) */}
      {subTab === 'webhook' && (
        <div className="space-y-6">
          {whFreshSecret && (
            <div className="card-surface p-5 border-2 border-[#E9A426] space-y-3">
              <div className="text-sm font-bold text-[#122622]">
                {tr(
                  'নতুন Live Webhook Secret তৈরি হয়েছে — এখনই কপি করুন',
                  'New Live Webhook Secret created — copy it now'
                )}
              </div>
              <p className="text-xs text-[#5A6A65] leading-relaxed">
                {tr(
                  'প্রতিটি লাইভ ডেলিভারি ইভেন্টের X-SendX-Signature (HMAC-SHA256) যাচাই করতে এই Secret ব্যবহার করুন।',
                  'Use this secret to verify X-SendX-Signature (HMAC-SHA256) on every live delivery event.'
                )}
              </p>
              <div className="flex flex-col sm:flex-row gap-2">
                <input
                  type="text"
                  readOnly
                  aria-label={tr('সম্পূর্ণ Live Webhook Secret', 'Full Live Webhook Secret')}
                  value={whFreshSecret}
                  className="flex-1 min-h-[44px] px-3.5 py-2 rounded-xl bg-[#FAF6F0] border border-[#D8D1C5] font-mono text-sm select-all"
                />
                <button
                  type="button"
                  onClick={async () => {
                    try {
                      await navigator.clipboard.writeText(whFreshSecret);
                      setWhCopiedSecret('live');
                      setTimeout(() => setWhCopiedSecret(null), 2000);
                    } catch {
                      // Ignore
                    }
                  }}
                  className="min-h-[44px] px-4 py-2 rounded-xl bg-[#0E6B5C] text-white text-sm font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  {whCopiedSecret === 'live' ? <Check className="w-4 h-4" /> : <Copy className="w-4 h-4" />}
                  {whCopiedSecret === 'live' ? tr('কপি হয়েছে', 'Copied') : tr('কপি করুন', 'Copy')}
                </button>
              </div>
            </div>
          )}

          {whFreshSandboxSecret && (
            <div className="card-surface p-5 border-2 border-[#E9A426] space-y-3">
              <div className="text-sm font-bold text-[#122622]">
                {tr(
                  'নতুন Sandbox Webhook Secret তৈরি হয়েছে — এখনই কপি করুন',
                  'New Sandbox Webhook Secret created — copy it now'
                )}
              </div>
              <p className="text-xs text-[#5A6A65] leading-relaxed">
                {tr(
                  'স্যান্ডবক্স ডেলিভারি ইভেন্টের X-SendX-Signature যাচাই করতে এই Secret ব্যবহার করুন।',
                  'Use this secret to verify X-SendX-Signature on sandbox delivery events.'
                )}
              </p>
              <div className="flex flex-col sm:flex-row gap-2">
                <input
                  type="text"
                  readOnly
                  aria-label={tr('সম্পূর্ণ Sandbox Webhook Secret', 'Full Sandbox Webhook Secret')}
                  value={whFreshSandboxSecret}
                  className="flex-1 min-h-[44px] px-3.5 py-2 rounded-xl bg-[#FAF6F0] border border-[#D8D1C5] font-mono text-sm select-all"
                />
                <button
                  type="button"
                  onClick={async () => {
                    try {
                      await navigator.clipboard.writeText(whFreshSandboxSecret);
                      setWhCopiedSecret('sandbox');
                      setTimeout(() => setWhCopiedSecret(null), 2000);
                    } catch {
                      // Ignore
                    }
                  }}
                  className="min-h-[44px] px-4 py-2 rounded-xl bg-[#0E6B5C] text-white text-sm font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  {whCopiedSecret === 'sandbox' ? <Check className="w-4 h-4" /> : <Copy className="w-4 h-4" />}
                  {whCopiedSecret === 'sandbox' ? tr('কপি হয়েছে', 'Copied') : tr('কপি করুন', 'Copy')}
                </button>
              </div>
            </div>
          )}

          {sandboxUsage?.webhooksPaused && (
            <div
              role="alert"
              className="card-surface p-4 border-2 border-[#9B1C1C]/40 bg-[#FDF2F2] flex flex-wrap items-center justify-between gap-3 text-xs sm:text-sm text-[#9B1C1C]"
            >
              <div>
                <strong>
                  {tr(
                    'অতিরিক্ত ব্যর্থতার কারণে লাইভ Webhook স্বয়ংক্রিয়ভাবে স্থগিত আছে।',
                    'Live webhooks were automatically paused due to repeated failures.'
                  )}
                </strong>
                <div className="mt-0.5 text-xs">
                  {tr(
                    'আপনার এন্ডপয়েন্ট ঠিক থাকলে নিচে থেকে "টেস্ট Webhook পাঠান" চাপলে সফল হলেই পুনরায় চালু হবে।',
                    'Once your endpoint is healthy, send a test webhook below to resume automatically.'
                  )}
                </div>
              </div>
              <button
                type="button"
                disabled={whTesting}
                onClick={() => void handleTestWebhook('live')}
                className="min-h-[38px] px-3.5 py-1.5 rounded-xl bg-[#9B1C1C] text-white text-xs font-semibold cursor-pointer"
              >
                {whTesting
                  ? tr('পাঠানো হচ্ছে...', 'Sending...')
                  : tr('টেস্ট করে পুনরায় চালু করুন', 'Test & Resume')}
              </button>
            </div>
          )}

          <div className="card-surface p-5 sm:p-6 border border-[#ECE5DA] space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <h2 className="text-lg font-bold text-[#122622]">
                  {tr('ডেলিভারি Webhook সেটিংস', 'Delivery Webhook Settings')}
                </h2>
                {!editingWebhook && (extWhConfig?.url || extWhConfig?.sandboxUrl) && (
                  <span className="inline-flex items-center gap-1 text-xs font-semibold text-[#0E6B5C]">
                    <Lock className="w-3.5 h-3.5" />
                    {tr('সংরক্ষিত', 'Saved')}
                  </span>
                )}
              </div>

              {!editingWebhook && (
                <div className="flex flex-wrap items-center gap-2">
                  {(extWhConfig?.url || extWhConfig?.sandboxUrl) && (
                    <div className="inline-flex items-center gap-1.5">
                      <select
                        aria-label={tr('টেস্ট Webhook মোড', 'Test Webhook Mode')}
                        value={whTestMode}
                        onChange={(e) => setWhTestMode(e.target.value as 'live' | 'sandbox')}
                        className="min-h-[42px] px-2.5 rounded-xl border border-[#D8D1C5] bg-white text-xs font-semibold text-[#122622]"
                      >
                        <option value="live">{tr('লাইভ টেস্ট', 'Live Test')}</option>
                        <option value="sandbox">{tr('স্যান্ডবক্স টেস্ট', 'Sandbox Test')}</option>
                      </select>
                      <button
                        type="button"
                        disabled={whTesting || !user.isActive}
                        onClick={() => void handleTestWebhook()}
                        className="min-h-[42px] px-3.5 py-2 rounded-xl border border-[#0E6B5C]/30 text-[#0E6B5C] text-xs sm:text-sm font-semibold inline-flex items-center gap-1.5 hover:bg-[#EEF6F4] disabled:opacity-60 cursor-pointer"
                      >
                        <Send className="w-3.5 h-3.5" />
                        {whTesting
                          ? tr('পাঠানো হচ্ছে...', 'Sending...')
                          : tr('টেস্ট Webhook পাঠান', 'Send Test Webhook')}
                      </button>
                    </div>
                  )}
                  <button
                    type="button"
                    disabled={!user.isActive}
                    onClick={handleStartEditWebhook}
                    className="min-h-[42px] px-3.5 py-2 rounded-xl bg-[#0E6B5C] text-white text-xs sm:text-sm font-semibold inline-flex items-center gap-1.5 hover:bg-[#0B564A] disabled:opacity-60 cursor-pointer"
                  >
                    <Edit3 className="w-4 h-4" />
                    {extWhConfig?.url || extWhConfig?.sandboxUrl
                      ? tr('সম্পাদনা করুন', 'Edit')
                      : tr('Webhook সেট করুন', 'Configure Webhook')}
                  </button>
                </div>
              )}
            </div>

            {whNotice && (
              <div
                role="status"
                className={`rounded-xl px-4 py-3 text-sm border ${
                  whNotice.ok
                    ? 'bg-[#EEF6F4] border-[#BBDAD3] text-[#0E6B5C]'
                    : 'bg-[#FDF2F2] border-[#F5C6C6] text-[#9B1C1C]'
                }`}
              >
                {whNotice.text}
              </div>
            )}

            {whTestResult && (
              <div
                role="status"
                className={`rounded-xl px-4 py-3 text-sm border flex items-start gap-2 ${
                  whTestResult.ok
                    ? 'bg-[#EEF6F4] border-[#BBDAD3] text-[#0E6B5C]'
                    : 'bg-[#FFF8EB] border-[#F3D79B] text-[#8A5A00]'
                }`}
              >
                {whTestResult.ok ? (
                  <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
                ) : (
                  <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                )}
                <span>{whTestResult.text}</span>
              </div>
            )}

            {!editingWebhook ? (
              <div className="space-y-5">
                {/* Live Webhook Display */}
                <div className="rounded-xl bg-[#FAF6F0]/70 border border-[#ECE5DA] p-4 space-y-3">
                  <div className="text-xs font-bold text-[#0E6B5C]">
                    {tr('লাইভ ডেলিভারি Webhook', 'Live Delivery Webhook')}
                  </div>
                  <div className="space-y-1">
                    <div className="text-xs font-medium text-[#5A6A65]">
                      {tr('লাইভ Webhook URL', 'Live Webhook URL')}
                    </div>
                    <input
                      type="text"
                      readOnly
                      disabled
                      aria-label={tr('সংরক্ষিত Live Webhook URL', 'Saved Live Webhook URL')}
                      value={extWhConfig?.url || tr('সেট করা হয়নি', 'Not configured')}
                      className="w-full min-h-[42px] px-3.5 py-2 rounded-xl bg-white border border-[#E2DBD0] font-mono text-sm text-[#2A3A35] cursor-not-allowed"
                    />
                  </div>
                  <div className="space-y-1">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-medium text-[#5A6A65]">
                        {tr('লাইভ HMAC Secret', 'Live HMAC Secret')}
                      </span>
                      {extWhConfig?.maskedSecret && (
                        <span className="inline-flex items-center gap-1 text-xs font-semibold text-[#0E6B5C]">
                          <Lock className="w-3 h-3" />
                          {tr('সংরক্ষিত', 'Saved')}
                        </span>
                      )}
                    </div>
                    <input
                      type="text"
                      readOnly
                      disabled
                      aria-label={tr('সংরক্ষিত Live Webhook Secret', 'Saved Live Webhook Secret')}
                      value={extWhConfig?.maskedSecret || '—'}
                      className="w-full min-h-[42px] px-3.5 py-2 rounded-xl bg-white border border-[#E2DBD0] font-mono text-sm text-[#2A3A35] cursor-not-allowed"
                    />
                  </div>
                </div>

                {/* Sandbox Webhook Display */}
                <div className="rounded-xl bg-[#FAF6F0]/70 border border-[#ECE5DA] p-4 space-y-3">
                  <div className="text-xs font-bold text-[#A66E0A]">
                    {tr(
                      'স্যান্ডবক্স টেস্ট Webhook (ঐচ্ছিক — না দিলে লাইভ URL-এ যাবে)',
                      'Sandbox Test Webhook (optional — falls back to Live URL if empty)'
                    )}
                  </div>
                  <div className="space-y-1">
                    <div className="text-xs font-medium text-[#5A6A65]">
                      {tr('স্যান্ডবক্স Webhook URL', 'Sandbox Webhook URL')}
                    </div>
                    <input
                      type="text"
                      readOnly
                      disabled
                      aria-label={tr('সংরক্ষিত Sandbox Webhook URL', 'Saved Sandbox Webhook URL')}
                      value={extWhConfig?.sandboxUrl || tr('সেট করা হয়নি', 'Not configured')}
                      className="w-full min-h-[42px] px-3.5 py-2 rounded-xl bg-white border border-[#E2DBD0] font-mono text-sm text-[#2A3A35] cursor-not-allowed"
                    />
                  </div>
                  <div className="space-y-1">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-medium text-[#5A6A65]">
                        {tr('স্যান্ডবক্স HMAC Secret', 'Sandbox HMAC Secret')}
                      </span>
                      {extWhConfig?.sandboxMaskedSecret && (
                        <span className="inline-flex items-center gap-1 text-xs font-semibold text-[#0E6B5C]">
                          <Lock className="w-3 h-3" />
                          {tr('সংরক্ষিত', 'Saved')}
                        </span>
                      )}
                    </div>
                    <input
                      type="text"
                      readOnly
                      disabled
                      aria-label={tr('সংরক্ষিত Sandbox Webhook Secret', 'Saved Sandbox Webhook Secret')}
                      value={extWhConfig?.sandboxMaskedSecret || '—'}
                      className="w-full min-h-[42px] px-3.5 py-2 rounded-xl bg-white border border-[#E2DBD0] font-mono text-sm text-[#2A3A35] cursor-not-allowed"
                    />
                  </div>
                </div>
              </div>
            ) : (
              <form onSubmit={handleSaveWebhook} className="space-y-5">
                <div className="rounded-xl border border-[#ECE5DA] p-4 space-y-3">
                  <div className="text-xs font-bold text-[#0E6B5C]">
                    {tr('লাইভ ডেলিভারি Webhook', 'Live Delivery Webhook')}
                  </div>
                  <div className="space-y-1.5">
                    <label htmlFor="customer-wh-url" className="block text-sm font-medium text-[#2A3A35]">
                      {tr('লাইভ Webhook URL (https://)', 'Live Webhook URL (https://)')}
                    </label>
                    <input
                      id="customer-wh-url"
                      type="url"
                      value={whUrlInput}
                      onChange={(e) => setWhUrlInput(e.target.value)}
                      placeholder="https://myshop.com/api/sendx-webhook"
                      maxLength={300}
                      className="w-full min-h-[44px] px-3.5 py-2 rounded-xl border border-[#D8D1C5] font-mono text-sm focus:outline-none focus:border-[#0E6B5C]"
                    />
                  </div>

                  <div className="space-y-1.5">
                    <label htmlFor="customer-wh-secret" className="block text-sm font-medium text-[#2A3A35]">
                      {tr(
                        'লাইভ Secret (খালি রাখলে আগেরটি অপরিবর্তিত থাকবে)',
                        'Live Secret (leave blank to keep existing)'
                      )}
                    </label>
                    <input
                      id="customer-wh-secret"
                      type="password"
                      autoComplete="new-password"
                      value={whSecretInput}
                      onChange={(e) => setWhSecretInput(e.target.value)}
                      placeholder={tr('কমপক্ষে ১২ অক্ষর', 'At least 12 characters')}
                      maxLength={128}
                      disabled={whRotateSecret}
                      className="w-full min-h-[44px] px-3.5 py-2 rounded-xl border border-[#D8D1C5] font-mono text-sm focus:outline-none focus:border-[#0E6B5C] disabled:opacity-50"
                    />
                  </div>

                  {extWhConfig?.maskedSecret && (
                    <label className="inline-flex items-center gap-2 text-sm text-[#2A3A35] cursor-pointer">
                      <input
                        type="checkbox"
                        checked={whRotateSecret}
                        onChange={(e) => setWhRotateSecret(e.target.checked)}
                        className="w-4 h-4 accent-[#0E6B5C]"
                      />
                      <span>
                        {tr(
                          'নতুন স্বয়ংক্রিয় Live Webhook Secret তৈরি করুন',
                          'Generate a new automatic Live Webhook Secret'
                        )}
                      </span>
                    </label>
                  )}
                </div>

                <div className="rounded-xl border border-[#ECE5DA] p-4 space-y-3">
                  <div className="text-xs font-bold text-[#A66E0A]">
                    {tr('স্যান্ডবক্স টেস্ট Webhook (ঐচ্ছিক)', 'Sandbox Test Webhook (optional)')}
                  </div>
                  <div className="space-y-1.5">
                    <label htmlFor="customer-sbx-wh-url" className="block text-sm font-medium text-[#2A3A35]">
                      {tr('স্যান্ডবক্স Webhook URL (https://)', 'Sandbox Webhook URL (https://)')}
                    </label>
                    <input
                      id="customer-sbx-wh-url"
                      type="url"
                      value={whSandboxUrlInput}
                      onChange={(e) => setWhSandboxUrlInput(e.target.value)}
                      placeholder="https://staging.myshop.com/api/sendx-webhook"
                      maxLength={300}
                      className="w-full min-h-[44px] px-3.5 py-2 rounded-xl border border-[#D8D1C5] font-mono text-sm focus:outline-none focus:border-[#0E6B5C]"
                    />
                  </div>

                  <div className="space-y-1.5">
                    <label htmlFor="customer-sbx-wh-secret" className="block text-sm font-medium text-[#2A3A35]">
                      {tr(
                        'স্যান্ডবক্স Secret (খালি রাখলে আগেরটি অপরিবর্তিত থাকবে)',
                        'Sandbox Secret (leave blank to keep existing)'
                      )}
                    </label>
                    <input
                      id="customer-sbx-wh-secret"
                      type="password"
                      autoComplete="new-password"
                      value={whSandboxSecretInput}
                      onChange={(e) => setWhSandboxSecretInput(e.target.value)}
                      placeholder={tr('কমপক্ষে ১২ অক্ষর', 'At least 12 characters')}
                      maxLength={128}
                      disabled={whRotateSandboxSecret}
                      className="w-full min-h-[44px] px-3.5 py-2 rounded-xl border border-[#D8D1C5] font-mono text-sm focus:outline-none focus:border-[#0E6B5C] disabled:opacity-50"
                    />
                  </div>

                  {extWhConfig?.sandboxMaskedSecret && (
                    <label className="inline-flex items-center gap-2 text-sm text-[#2A3A35] cursor-pointer">
                      <input
                        type="checkbox"
                        checked={whRotateSandboxSecret}
                        onChange={(e) => setWhRotateSandboxSecret(e.target.checked)}
                        className="w-4 h-4 accent-[#0E6B5C]"
                      />
                      <span>
                        {tr(
                          'নতুন স্বয়ংক্রিয় Sandbox Webhook Secret তৈরি করুন',
                          'Generate a new automatic Sandbox Webhook Secret'
                        )}
                      </span>
                    </label>
                  )}
                </div>

                <div className="flex justify-end gap-2.5 pt-2">
                  <button
                    type="button"
                    disabled={whSaving}
                    onClick={() => setEditingWebhook(false)}
                    className="min-h-[44px] px-4 py-2 rounded-xl border border-[#D8D1C5] text-sm font-semibold text-[#4E5E59] cursor-pointer"
                  >
                    {tr('বাতিল', 'Cancel')}
                  </button>
                  <button
                    type="submit"
                    disabled={whSaving}
                    className="min-h-[44px] px-5 py-2 rounded-xl bg-[#0E6B5C] text-white text-sm font-semibold hover:bg-[#0B564A] disabled:opacity-60 cursor-pointer"
                  >
                    {whSaving ? tr('সংরক্ষণ হচ্ছে...', 'Saving...') : tr('সংরক্ষণ করুন', 'Save')}
                  </button>
                </div>
              </form>
            )}
          </div>

          {/* Delivery Webhook Attempt Logs Summary */}
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-lg font-bold text-[#122622]">
                {tr('সাম্প্রতিক Webhook ডেলিভারি লগ', 'Recent Webhook Delivery Logs')}
              </h2>
              {onOpenWebhookLogs && (
                <button
                  type="button"
                  onClick={onOpenWebhookLogs}
                  className="text-xs sm:text-sm font-semibold brand-text inline-flex items-center gap-1 hover:underline cursor-pointer"
                >
                  {tr('বিস্তারিত লগ ও পুনরায় পাঠান', 'Full logs & resend')}
                  <ExternalLink className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
            {webhookLogs.length === 0 ? (
              <div className="card-surface p-6 border border-[#ECE5DA] text-center text-sm text-[#5A6A65]">
                {tr(
                  'এখনও কোনো Webhook ডেলিভারি প্রচেষ্টা রেকর্ড হয়নি।',
                  'No webhook delivery attempts recorded yet.'
                )}
              </div>
            ) : (
              <div className="card-surface border border-[#ECE5DA] overflow-hidden">
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-sm">
                    <thead>
                      <tr>
                        <th className="px-4 py-3 font-semibold">{tr('মোড / ইভেন্ট', 'Mode / Event')}</th>
                        <th className="px-4 py-3 font-semibold">{tr('মেসেজ আইডি', 'Message ID')}</th>
                        <th className="px-4 py-3 font-semibold">{tr('চেষ্টা', 'Attempt')}</th>
                        <th className="px-4 py-3 font-semibold">{tr('ফলাফল', 'Result')}</th>
                        <th className="px-4 py-3 font-semibold">{tr('সময়', 'Time')}</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#F0EAE1]">
                      {webhookLogs.slice(0, 10).map((log) => {
                        const ext = log as ExtendedCustomerWebhookLog;
                        return (
                          <tr key={log.id}>
                            <td className="px-4 py-3 font-mono text-xs font-semibold text-[#122622]">
                              <span
                                className={`mr-1.5 px-1.5 py-0.5 rounded text-[10px] font-bold ${
                                  ext.mode === 'sandbox'
                                    ? 'bg-[#FFF3DC] text-[#8A5A00]'
                                    : 'bg-[#EEF6F4] text-[#0E6B5C]'
                                }`}
                              >
                                {ext.mode === 'sandbox' ? 'SANDBOX' : 'LIVE'}
                              </span>
                              {log.event}
                            </td>
                            <td className="px-4 py-3 font-mono text-xs text-[#5A6A65]">
                              {log.messageId}
                            </td>
                            <td className="px-4 py-3 text-xs tabular-nums">#{log.attempt}</td>
                            <td className="px-4 py-3 text-xs font-semibold">
                              {log.ok ? (
                                <span className="text-[#0E6B5C]">
                                  {tr(`সফল (HTTP ${log.httpStatus})`, `Delivered (HTTP ${log.httpStatus})`)}
                                </span>
                              ) : (
                                <span className="text-[#9B1C1C]">
                                  {tr('ব্যর্থ', 'Failed')} ({log.errorMessage || `HTTP ${log.httpStatus ?? '—'}`})
                                </span>
                              )}
                            </td>
                            <td className="px-4 py-3 text-xs text-[#5A6A65] tabular-nums whitespace-nowrap">
                              {formatDateTime(log.createdAt)}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 3: EMBEDDED FULL DEVELOPER DOCS */}
      {subTab === 'docs' && (
        <DeveloperDocsPage
          embedded
          initialAnchor={docsAnchor}
          onOpenPlayground={onOpenPlayground}
        />
      )}

      {/* Confirmation Popup for Live Key Rotation */}
      <Modal
        open={confirmOpen}
        title={tr('নতুন লাইভ API Key তৈরি করবেন?', 'Regenerate Live API Key?')}
        onClose={() => !busy && setConfirmOpen(false)}
      >
        <div className="space-y-5">
          <div className="rounded-xl bg-[#FFF8EB] border border-[#F3D79B] p-4 flex items-start gap-3 text-sm text-[#8A5A00]">
            <AlertTriangle className="w-5 h-5 shrink-0 mt-0.5" />
            <p className="leading-relaxed">
              {tr(
                'নতুন লাইভ API Key তৈরি করলে আপনার বর্তমান লাইভ Key-টি সাথে সাথেই অকার্যকর হয়ে যাবে। আপনার ওয়েবসাইটে নতুন Key আপডেট করতে হবে।',
                'Generating a new Live API key immediately invalidates your current key. Update your website integrations with the new key.'
              )}
            </p>
          </div>

          <div className="flex items-center justify-end gap-3">
            <button
              type="button"
              disabled={busy}
              onClick={() => setConfirmOpen(false)}
              className="min-h-[44px] px-4 py-2 rounded-xl border border-[#D8D1C5] text-sm font-semibold text-[#3B4B46] hover:bg-[#FAF6F0] cursor-pointer"
            >
              {tr('বাতিল', 'Cancel')}
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={handleGenerate}
              className="min-h-[44px] px-5 py-2 rounded-xl bg-[#0E6B5C] text-white text-sm font-semibold hover:bg-[#0B564A] disabled:opacity-60 cursor-pointer"
            >
              {busy
                ? tr('তৈরি হচ্ছে...', 'Generating...')
                : tr('হ্যাঁ, নতুন লাইভ Key তৈরি করুন', 'Yes, Regenerate Key')}
            </button>
          </div>
        </div>
      </Modal>

      {/* Confirmation Popup for Live Key Revoke / Delete */}
      <Modal
        open={confirmRevokeLiveOpen}
        title={tr('লাইভ API Key বাতিল ও মুছে ফেলবেন?', 'Revoke & Delete Live API Key?')}
        onClose={() => !busy && setConfirmRevokeLiveOpen(false)}
      >
        <div className="space-y-5">
          <div className="rounded-xl bg-[#FDF2F2] border border-[#F5C6C6] p-4 flex items-start gap-3 text-sm text-[#9B1C1C]">
            <AlertTriangle className="w-5 h-5 shrink-0 mt-0.5" />
            <div className="space-y-1.5 leading-relaxed">
              <p>
                {tr(
                  'আপনি কি নিশ্চিতভাবে আপনার লাইভ API Key-টি বাতিল ও মুছে ফেলতে চান? এই কী ব্যবহার করা সব ওয়েবসাইট/অ্যাপ থেকে SMS পাঠানো সাথে সাথে বন্ধ হয়ে যাবে।',
                  'Are you sure you want to revoke and delete your Live API key? Any website or integration using it will immediately stop working.'
                )}
              </p>
              {apiKey?.maskedKey && (
                <div className="font-mono text-xs font-bold text-[#7F1D1D] bg-white/70 px-2.5 py-1 rounded border border-[#F5C6C6] inline-block">
                  {apiKey.maskedKey}
                </div>
              )}
            </div>
          </div>

          <div className="flex items-center justify-end gap-3">
            <button
              type="button"
              disabled={busy}
              onClick={() => setConfirmRevokeLiveOpen(false)}
              className="min-h-[44px] px-4 py-2 rounded-xl border border-[#D8D1C5] text-sm font-semibold text-[#3B4B46] hover:bg-[#FAF6F0] cursor-pointer"
            >
              {tr('বাতিল', 'Cancel')}
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleRevokeLive()}
              data-testid="confirm-revoke-live-key-btn"
              className="min-h-[44px] px-5 py-2 rounded-xl bg-[#B42318] text-white text-sm font-semibold hover:bg-[#912018] disabled:opacity-60 cursor-pointer"
            >
              {busy
                ? tr('বাতিল করা হচ্ছে...', 'Revoking...')
                : tr('হ্যাঁ, বাতিল ও মুছুন', 'Yes, Revoke & Delete')}
            </button>
          </div>
        </div>
      </Modal>

      {/* Confirmation Popup for Sandbox Key Rotation */}
      <Modal
        open={confirmSandboxOpen}
        title={tr('নতুন স্যান্ডবক্স টেস্ট কী তৈরি করবেন?', 'Regenerate Sandbox Test Key?')}
        onClose={() => !sandboxBusy && setConfirmSandboxOpen(false)}
      >
        <div className="space-y-5">
          <div className="rounded-xl bg-[#FFF8EB] border border-[#F3D79B] p-4 flex items-start gap-3 text-sm text-[#8A5A00]">
            <AlertTriangle className="w-5 h-5 shrink-0 mt-0.5" />
            <p className="leading-relaxed">
              {tr(
                'নতুন স্যান্ডবক্স টেস্ট কী তৈরি করলে আগের sxb_test_... কী-টি অকার্যকর হয়ে যাবে। আপনার লাইভ API Key অপরিবর্তিত থাকবে।',
                'Generating a new Sandbox test key invalidates the previous sxb_test_... key. Your Live API key remains unchanged.'
              )}
            </p>
          </div>

          <div className="flex items-center justify-end gap-3">
            <button
              type="button"
              disabled={sandboxBusy}
              onClick={() => setConfirmSandboxOpen(false)}
              className="min-h-[44px] px-4 py-2 rounded-xl border border-[#D8D1C5] text-sm font-semibold text-[#3B4B46] hover:bg-[#FAF6F0] cursor-pointer"
            >
              {tr('বাতিল', 'Cancel')}
            </button>
            <button
              type="button"
              disabled={sandboxBusy}
              onClick={handleGenerateSandbox}
              className="min-h-[44px] px-5 py-2 rounded-xl bg-[#0E6B5C] text-white text-sm font-semibold hover:bg-[#0B564A] disabled:opacity-60 cursor-pointer"
            >
              {sandboxBusy
                ? tr('তৈরি হচ্ছে...', 'Generating...')
                : tr('হ্যাঁ, নতুন টেস্ট কী তৈরি করুন', 'Yes, Regenerate Test Key')}
            </button>
          </div>
        </div>
      </Modal>

      {/* Confirmation Popup for Sandbox Key Revoke / Delete */}
      <Modal
        open={confirmRevokeSandboxOpen}
        title={tr('স্যান্ডবক্স টেস্ট কী বাতিল ও মুছে ফেলবেন?', 'Revoke & Delete Sandbox Test Key?')}
        onClose={() => !sandboxBusy && setConfirmRevokeSandboxOpen(false)}
      >
        <div className="space-y-5">
          <div className="rounded-xl bg-[#FDF2F2] border border-[#F5C6C6] p-4 flex items-start gap-3 text-sm text-[#9B1C1C]">
            <AlertTriangle className="w-5 h-5 shrink-0 mt-0.5" />
            <div className="space-y-1.5 leading-relaxed">
              <p>
                {tr(
                  'আপনি কি নিশ্চিতভাবে আপনার স্যান্ডবক্স টেস্ট কী-টি বাতিল ও মুছে ফেলতে চান? এটি সাথে সাথেই অকার্যকর হবে। আপনার লাইভ API Key অপরিবর্তিত থাকবে।',
                  'Are you sure you want to revoke and delete your Sandbox test key? It will stop working immediately. Your Live API key will not be affected.'
                )}
              </p>
              {sandboxKey?.maskedKey && (
                <div className="font-mono text-xs font-bold text-[#7F1D1D] bg-white/70 px-2.5 py-1 rounded border border-[#F5C6C6] inline-block">
                  {sandboxKey.maskedKey}
                </div>
              )}
            </div>
          </div>

          <div className="flex items-center justify-end gap-3">
            <button
              type="button"
              disabled={sandboxBusy}
              onClick={() => setConfirmRevokeSandboxOpen(false)}
              className="min-h-[44px] px-4 py-2 rounded-xl border border-[#D8D1C5] text-sm font-semibold text-[#3B4B46] hover:bg-[#FAF6F0] cursor-pointer"
            >
              {tr('বাতিল', 'Cancel')}
            </button>
            <button
              type="button"
              disabled={sandboxBusy}
              onClick={() => void handleRevokeSandbox()}
              data-testid="confirm-revoke-sandbox-key-btn"
              className="min-h-[44px] px-5 py-2 rounded-xl bg-[#B42318] text-white text-sm font-semibold hover:bg-[#912018] disabled:opacity-60 cursor-pointer"
            >
              {sandboxBusy
                ? tr('বাতিল করা হচ্ছে...', 'Revoking...')
                : tr('হ্যাঁ, বাতিল ও মুছুন', 'Yes, Revoke & Delete')}
            </button>
          </div>
        </div>
      </Modal>
    </div>
  );
}
