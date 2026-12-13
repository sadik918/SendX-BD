import React, { useState } from 'react';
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
  Webhook,
} from 'lucide-react';
import {
  generateOrReplaceApiKey,
  saveCustomerWebhookConfig,
  sendCustomerTestWebhook,
} from '../../services/firestoreService';
import {
  generateOrReplaceSandboxKeyApi,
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
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Sandbox Test Key states (sxb_test_...)
  const [freshSandboxKey, setFreshSandboxKey] = useState<string | null>(null);
  const [copiedSandbox, setCopiedSandbox] = useState(false);
  const [confirmSandboxOpen, setConfirmSandboxOpen] = useState(false);
  const [sandboxBusy, setSandboxBusy] = useState(false);
  const [sandboxError, setSandboxError] = useState<string | null>(null);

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

  const handleGenerate = async () => {
    setError(null);
    setBusy(true);
    setCopied(false);
    try {
      const result = await generateOrReplaceApiKey(user.uid);
      setFreshRawKey(result.rawKey);
      setConfirmOpen(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'API Key তৈরি করা যায়নি।');
    } finally {
      setBusy(false);
    }
  };

  const handleGenerateSandbox = async () => {
    setSandboxError(null);
    setSandboxBusy(true);
    setCopiedSandbox(false);
    try {
      const result = await generateOrReplaceSandboxKeyApi();
      setFreshSandboxKey(result.rawKey);
      setConfirmSandboxOpen(false);
    } catch (err) {
      setSandboxError(err instanceof Error ? err.message : 'স্যান্ডবক্স টেস্ট কী তৈরি করা যায়নি।');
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
      setError('ক্লিপবোর্ডে কপি করা যায়নি। অনুগ্রহ করে ম্যানুয়ালি কপি করুন।');
    }
  };

  const handleCopySandboxKey = async () => {
    if (!freshSandboxKey) return;
    try {
      await navigator.clipboard.writeText(freshSandboxKey);
      setCopiedSandbox(true);
      setTimeout(() => setCopiedSandbox(false), 2500);
    } catch {
      setSandboxError('ক্লিপবোর্ডে কপি করা যায়নি। অনুগ্রহ করে ম্যানুয়ালি কপি করুন।');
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
        text: err instanceof Error ? err.message : 'Webhook সংরক্ষণ করা যায়নি।',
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
        text: err instanceof Error ? err.message : 'টেস্ট Webhook পাঠানো যায়নি।',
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
          aria-label="API সেকশন"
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
                onClick={() => setSubTab(tab.id)}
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
          আপনার অ্যাকাউন্ট নিষ্ক্রিয় রয়েছে। নিষ্ক্রিয় অ্যাকাউন্টে API Key ব্যবহার বা নতুন Key তৈরি করা যাবে না।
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

          {freshRawKey && (
            <div className="card-surface p-5 border-2 border-[#E9A426] space-y-4">
              <div className="space-y-1">
                <div className="text-sm font-bold text-[#122622]">নতুন লাইভ API Key তৈরি হয়েছে</div>
                <p className="text-xs text-[#5A6A65] leading-relaxed">
                  এখনই Key-টি কপি করে নিরাপদ স্থানে সংরক্ষণ করুন। পেজ রিলোড করার পর সম্পূর্ণ Key আর দেখা যাবে না।
                </p>
              </div>

              <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5">
                <input
                  type="text"
                  readOnly
                  aria-label="সম্পূর্ণ লাইভ API Key"
                  value={freshRawKey}
                  className="flex-1 min-h-[44px] px-3.5 py-2 rounded-xl bg-[#FAF6F0] border border-[#D8D1C5] font-mono text-sm text-[#122622] select-all"
                />
                <button
                  type="button"
                  onClick={handleCopyFullKey}
                  className="min-h-[44px] px-4 py-2 rounded-xl bg-[#0E6B5C] text-white text-sm font-semibold inline-flex items-center justify-center gap-2 hover:bg-[#0B564A] transition-colors whitespace-nowrap cursor-pointer"
                >
                  {copied ? <Check className="w-4 h-4" /> : <Copy className="w-4 h-4" />}
                  {copied ? 'কপি হয়েছে' : 'কপি করুন'}
                </button>
              </div>
            </div>
          )}

          <div className="card-surface p-5 sm:p-6 border border-[#ECE5DA] space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <KeyRound className="w-5 h-5 brand-text" />
                <h2 className="text-lg font-bold text-[#122622]">
                  {tr('লাইভ API Key (আসল SMS)', 'Live API Key (Real SMS)')}
                </h2>
              </div>
              {apiKey && (
                <div className="flex items-center gap-2 text-sm font-semibold text-[#0E6B5C]">
                  <Lock className="w-4 h-4" />
                  <span>সংরক্ষিত</span>
                </div>
              )}
            </div>

            {loading ? (
              <div className="space-y-3 animate-pulse">
                <div className="h-5 w-32 bg-[#ECE5DA] rounded" />
                <div className="h-11 w-full bg-[#ECE5DA] rounded-xl" />
              </div>
            ) : !apiKey ? (
              <div className="py-4 text-center space-y-4">
                <div className="space-y-1">
                  <p className="text-base font-semibold text-[#122622]">
                    এখনও কোনো লাইভ API Key তৈরি করা হয়নি
                  </p>
                  <p className="text-sm text-[#5A6A65]">
                    আপনার ওয়েবসাইট থেকে আসল SMS পাঠাতে একটি লাইভ API Key তৈরি করুন।
                  </p>
                </div>
                <button
                  type="button"
                  disabled={busy || !user.isActive}
                  onClick={handleGenerate}
                  className="min-h-[46px] px-6 py-2.5 rounded-xl bg-[#0E6B5C] text-white font-semibold text-sm hover:bg-[#0B564A] disabled:opacity-60 transition-colors cursor-pointer"
                >
                  {busy ? 'তৈরি হচ্ছে...' : 'লাইভ API Key তৈরি করুন'}
                </button>
              </div>
            ) : (
              <div className="space-y-5">
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <label htmlFor="saved-masked-key" className="block text-sm font-medium text-[#3B4B46]">
                      সংরক্ষিত লাইভ API Key (লক করা)
                    </label>
                    <span className="text-xs text-[#5A6A65] tabular-nums">
                      তৈরির তারিখ: {formatDateTime(apiKey.createdAt)}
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
                    নিরাপত্তার জন্য শুধুমাত্র প্রথম ৬টি এবং শেষ ৪টি অক্ষর দেখানো হচ্ছে।
                  </p>
                </div>

                <div className="pt-2 border-t border-[#F0EAE1] flex flex-wrap items-center justify-between gap-3">
                  <span className="text-xs text-[#5A6A65]">
                    প্রতিটি অ্যাকাউন্টে একটি সক্রিয় লাইভ API Key থাকে।
                  </span>
                  <button
                    type="button"
                    disabled={busy || !user.isActive}
                    onClick={() => setConfirmOpen(true)}
                    className="min-h-[44px] px-4 py-2 rounded-xl border border-[#0E6B5C]/30 text-[#0E6B5C] font-semibold text-sm inline-flex items-center gap-2 hover:bg-[#EEF6F4] disabled:opacity-60 transition-colors cursor-pointer"
                  >
                    <RefreshCw className="w-4 h-4" />
                    নতুন লাইভ Key তৈরি করুন
                  </button>
                </div>
              </div>
            )}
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

          {freshSandboxKey && (
            <div className="card-surface p-5 border-2 border-[#E9A426] space-y-4">
              <div className="space-y-1">
                <div className="text-sm font-bold text-[#122622]">
                  নতুন স্যান্ডবক্স টেস্ট কী (sxb_test_...) তৈরি হয়েছে
                </div>
                <p className="text-xs text-[#5A6A65] leading-relaxed">
                  এখনই টেস্ট কী-টি কপি করে রাখুন। পেজ রিলোড করলে এটি মাস্ক হয়ে যাবে। এতে আসল SMS যাবে না এবং ব্যালেন্স কাটবে না।
                </p>
              </div>

              <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5">
                <input
                  type="text"
                  readOnly
                  aria-label="সম্পূর্ণ স্যান্ডবক্স টেস্ট কী"
                  value={freshSandboxKey}
                  className="flex-1 min-h-[44px] px-3.5 py-2 rounded-xl bg-[#FAF6F0] border border-[#D8D1C5] font-mono text-sm text-[#122622] select-all"
                />
                <button
                  type="button"
                  onClick={handleCopySandboxKey}
                  className="min-h-[44px] px-4 py-2 rounded-xl bg-[#0E6B5C] text-white text-sm font-semibold inline-flex items-center justify-center gap-2 hover:bg-[#0B564A] transition-colors whitespace-nowrap cursor-pointer"
                >
                  {copiedSandbox ? <Check className="w-4 h-4" /> : <Copy className="w-4 h-4" />}
                  {copiedSandbox ? 'কপি হয়েছে' : 'কপি করুন'}
                </button>
              </div>
            </div>
          )}

          <div
            data-testid="sandbox-api-key-card"
            className="card-surface p-5 sm:p-6 border border-[#ECE5DA] space-y-5"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <FlaskConical className="w-5 h-5 text-[#A66E0A]" />
                <h2 className="text-lg font-bold text-[#122622]">
                  {tr('স্যান্ডবক্স টেস্ট কী (ফ্রি টেস্ট মোড)', 'Sandbox Test Key (Free Test Mode)')}
                </h2>
              </div>
              {sandboxKey && (
                <div className="flex items-center gap-2 text-sm font-semibold text-[#0E6B5C]">
                  <Lock className="w-4 h-4" />
                  <span>সংরক্ষিত</span>
                </div>
              )}
            </div>

            {sandboxUsage?.sandboxDisabledByAdmin && (
              <div
                role="alert"
                className="rounded-xl bg-[#FDF2F2] border border-[#F5C6C6] p-3.5 text-xs text-[#9B1C1C]"
              >
                অ্যাডমিন আপনার স্যান্ডবক্স অ্যাক্সেস সাময়িকভাবে বন্ধ রেখেছেন।
                {sandboxUsage.sandboxDisabledReasonBn ? ` কারণ: ${sandboxUsage.sandboxDisabledReasonBn}` : ''}
              </div>
            )}

            <p className="text-xs sm:text-sm text-[#5A6A65] leading-relaxed">
              স্যান্ডবক্স কী (<code className="font-mono">sxb_test_...</code>) সম্পূর্ণ আলাদা ও বিনামূল্যে ব্যবহারযোগ্য — স্থির টেস্ট ব্যালেন্স{' '}
              <strong className="text-[#122622] tabular-nums">{formatNumber(SANDBOX_FIXED_BALANCE)} SMS</strong>। কোনো আসল গেটওয়ে ফোন বা লাইভ ব্যালেন্স ব্যবহৃত হয় না।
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
                  {sandboxBusy ? 'তৈরি হচ্ছে...' : 'স্যান্ডবক্স টেস্ট কী তৈরি করুন'}
                </button>
                {onOpenPlayground && (
                  <button
                    type="button"
                    onClick={onOpenPlayground}
                    className="min-h-[44px] px-4 py-2 rounded-xl border border-[#D8D1C5] text-sm font-semibold text-[#122622] inline-flex items-center gap-1.5 hover:bg-[#FAF6F0] cursor-pointer"
                  >
                    <Play className="w-4 h-4 brand-text" />
                    API টেস্ট করুন
                  </button>
                )}
              </div>
            ) : (
              <div className="space-y-4">
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <label htmlFor="saved-sandbox-masked-key" className="block text-sm font-medium text-[#3B4B46]">
                      সংরক্ষিত স্যান্ডবক্স টেস্ট কী (লক করা)
                    </label>
                    <span className="text-xs text-[#5A6A65] tabular-nums">
                      তৈরির তারিখ: {formatDateTime(sandboxKey.createdAt)}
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
                      API টেস্ট করুন
                    </button>
                  ) : (
                    <span className="text-xs text-[#5A6A65]">টেস্ট মোডে ফ্রি পরীক্ষা করুন</span>
                  )}

                  <button
                    type="button"
                    disabled={sandboxBusy || !user.isActive || Boolean(sandboxUsage?.sandboxDisabledByAdmin)}
                    onClick={() => setConfirmSandboxOpen(true)}
                    className="min-h-[44px] px-4 py-2 rounded-xl border border-[#D8D1C5] text-[#122622] font-semibold text-sm inline-flex items-center gap-2 hover:bg-[#FAF6F0] disabled:opacity-60 cursor-pointer"
                  >
                    <RefreshCw className="w-4 h-4" />
                    নতুন টেস্ট কী তৈরি করুন
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 2: DELIVERY WEBHOOK (LIVE + SANDBOX) */}
      {subTab === 'webhook' && (
        <div className="space-y-6">
          {whFreshSecret && (
            <div className="card-surface p-5 border-2 border-[#E9A426] space-y-3">
              <div className="text-sm font-bold text-[#122622]">
                নতুন Live Webhook Secret তৈরি হয়েছে — এখনই কপি করুন
              </div>
              <p className="text-xs text-[#5A6A65] leading-relaxed">
                প্রতিটি লাইভ ডেলিভারি ইভেন্টের <code className="font-mono">X-SendX-Signature</code> (HMAC-SHA256) যাচাই করতে এই Secret ব্যবহার করুন।
              </p>
              <div className="flex flex-col sm:flex-row gap-2">
                <input
                  type="text"
                  readOnly
                  aria-label="সম্পূর্ণ Live Webhook Secret"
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
                  {whCopiedSecret === 'live' ? 'কপি হয়েছে' : 'কপি করুন'}
                </button>
              </div>
            </div>
          )}

          {whFreshSandboxSecret && (
            <div className="card-surface p-5 border-2 border-[#E9A426] space-y-3">
              <div className="text-sm font-bold text-[#122622]">
                নতুন Sandbox Webhook Secret তৈরি হয়েছে — এখনই কপি করুন
              </div>
              <p className="text-xs text-[#5A6A65] leading-relaxed">
                স্যান্ডবক্স ডেলিভারি ইভেন্টের <code className="font-mono">X-SendX-Signature</code> যাচাই করতে এই Secret ব্যবহার করুন।
              </p>
              <div className="flex flex-col sm:flex-row gap-2">
                <input
                  type="text"
                  readOnly
                  aria-label="সম্পূর্ণ Sandbox Webhook Secret"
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
                  {whCopiedSecret === 'sandbox' ? 'কপি হয়েছে' : 'কপি করুন'}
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
                <strong>অতিরিক্ত ব্যর্থতার কারণে লাইভ Webhook স্বয়ংক্রিয়ভাবে স্থগিত আছে।</strong>
                <div className="mt-0.5 text-xs">
                  আপনার এন্ডপয়েন্ট ঠিক থাকলে নিচে থেকে &quot;টেস্ট Webhook পাঠান&quot; চাপলে সফল হলেই পুনরায় চালু হবে।
                </div>
              </div>
              <button
                type="button"
                disabled={whTesting}
                onClick={() => void handleTestWebhook('live')}
                className="min-h-[38px] px-3.5 py-1.5 rounded-xl bg-[#9B1C1C] text-white text-xs font-semibold cursor-pointer"
              >
                {whTesting ? 'পাঠানো হচ্ছে...' : 'টেস্ট করে পুনরায় চালু করুন'}
              </button>
            </div>
          )}

          <div className="card-surface p-5 sm:p-6 border border-[#ECE5DA] space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <h2 className="text-lg font-bold text-[#122622]">ডেলিভারি Webhook সেটিংস</h2>
                {!editingWebhook && (extWhConfig?.url || extWhConfig?.sandboxUrl) && (
                  <span className="inline-flex items-center gap-1 text-xs font-semibold text-[#0E6B5C]">
                    <Lock className="w-3.5 h-3.5" />
                    সংরক্ষিত
                  </span>
                )}
              </div>

              {!editingWebhook && (
                <div className="flex flex-wrap items-center gap-2">
                  {(extWhConfig?.url || extWhConfig?.sandboxUrl) && (
                    <div className="inline-flex items-center gap-1.5">
                      <select
                        aria-label="টেস্ট Webhook মোড"
                        value={whTestMode}
                        onChange={(e) => setWhTestMode(e.target.value as 'live' | 'sandbox')}
                        className="min-h-[42px] px-2.5 rounded-xl border border-[#D8D1C5] bg-white text-xs font-semibold text-[#122622]"
                      >
                        <option value="live">Live টেস্ট</option>
                        <option value="sandbox">Sandbox টেস্ট</option>
                      </select>
                      <button
                        type="button"
                        disabled={whTesting || !user.isActive}
                        onClick={() => void handleTestWebhook()}
                        className="min-h-[42px] px-3.5 py-2 rounded-xl border border-[#0E6B5C]/30 text-[#0E6B5C] text-xs sm:text-sm font-semibold inline-flex items-center gap-1.5 hover:bg-[#EEF6F4] disabled:opacity-60 cursor-pointer"
                      >
                        <Send className="w-3.5 h-3.5" />
                        {whTesting ? 'পাঠানো হচ্ছে...' : 'টেস্ট Webhook পাঠান'}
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
                    {extWhConfig?.url || extWhConfig?.sandboxUrl ? 'সম্পাদনা করুন' : 'Webhook সেট করুন'}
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
                  <div className="text-xs font-bold text-[#0E6B5C]">LIVE ডেলিভারি Webhook</div>
                  <div className="space-y-1">
                    <div className="text-xs font-medium text-[#5A6A65]">Live Webhook URL</div>
                    <input
                      type="text"
                      readOnly
                      disabled
                      aria-label="সংরক্ষিত Live Webhook URL"
                      value={extWhConfig?.url || 'সেট করা হয়নি'}
                      className="w-full min-h-[42px] px-3.5 py-2 rounded-xl bg-white border border-[#E2DBD0] font-mono text-sm text-[#2A3A35] cursor-not-allowed"
                    />
                  </div>
                  <div className="space-y-1">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-medium text-[#5A6A65]">Live HMAC Secret</span>
                      {extWhConfig?.maskedSecret && (
                        <span className="inline-flex items-center gap-1 text-xs font-semibold text-[#0E6B5C]">
                          <Lock className="w-3 h-3" />
                          সংরক্ষিত
                        </span>
                      )}
                    </div>
                    <input
                      type="text"
                      readOnly
                      disabled
                      aria-label="সংরক্ষিত Live Webhook Secret"
                      value={extWhConfig?.maskedSecret || '—'}
                      className="w-full min-h-[42px] px-3.5 py-2 rounded-xl bg-white border border-[#E2DBD0] font-mono text-sm text-[#2A3A35] cursor-not-allowed"
                    />
                  </div>
                </div>

                {/* Sandbox Webhook Display */}
                <div className="rounded-xl bg-[#FAF6F0]/70 border border-[#ECE5DA] p-4 space-y-3">
                  <div className="text-xs font-bold text-[#A66E0A]">
                    SANDBOX টেস্ট Webhook (ঐচ্ছিক — না দিলে Live URL-এ যাবে)
                  </div>
                  <div className="space-y-1">
                    <div className="text-xs font-medium text-[#5A6A65]">Sandbox Webhook URL</div>
                    <input
                      type="text"
                      readOnly
                      disabled
                      aria-label="সংরক্ষিত Sandbox Webhook URL"
                      value={extWhConfig?.sandboxUrl || 'সেট করা হয়নি'}
                      className="w-full min-h-[42px] px-3.5 py-2 rounded-xl bg-white border border-[#E2DBD0] font-mono text-sm text-[#2A3A35] cursor-not-allowed"
                    />
                  </div>
                  <div className="space-y-1">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-medium text-[#5A6A65]">Sandbox HMAC Secret</span>
                      {extWhConfig?.sandboxMaskedSecret && (
                        <span className="inline-flex items-center gap-1 text-xs font-semibold text-[#0E6B5C]">
                          <Lock className="w-3 h-3" />
                          সংরক্ষিত
                        </span>
                      )}
                    </div>
                    <input
                      type="text"
                      readOnly
                      disabled
                      aria-label="সংরক্ষিত Sandbox Webhook Secret"
                      value={extWhConfig?.sandboxMaskedSecret || '—'}
                      className="w-full min-h-[42px] px-3.5 py-2 rounded-xl bg-white border border-[#E2DBD0] font-mono text-sm text-[#2A3A35] cursor-not-allowed"
                    />
                  </div>
                </div>
              </div>
            ) : (
              <form onSubmit={handleSaveWebhook} className="space-y-5">
                <div className="rounded-xl border border-[#ECE5DA] p-4 space-y-3">
                  <div className="text-xs font-bold text-[#0E6B5C]">LIVE ডেলিভারি Webhook</div>
                  <div className="space-y-1.5">
                    <label htmlFor="customer-wh-url" className="block text-sm font-medium text-[#2A3A35]">
                      Live Webhook URL (https://)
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
                      Live Secret (খালি রাখলে আগেরটি অপরিবর্তিত থাকবে)
                    </label>
                    <input
                      id="customer-wh-secret"
                      type="password"
                      autoComplete="new-password"
                      value={whSecretInput}
                      onChange={(e) => setWhSecretInput(e.target.value)}
                      placeholder="কমপক্ষে ১২ অক্ষর"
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
                      <span>নতুন স্বয়ংক্রিয় Live Webhook Secret তৈরি করুন</span>
                    </label>
                  )}
                </div>

                <div className="rounded-xl border border-[#ECE5DA] p-4 space-y-3">
                  <div className="text-xs font-bold text-[#A66E0A]">
                    SANDBOX টেস্ট Webhook (ঐচ্ছিক)
                  </div>
                  <div className="space-y-1.5">
                    <label htmlFor="customer-sbx-wh-url" className="block text-sm font-medium text-[#2A3A35]">
                      Sandbox Webhook URL (https://)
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
                      Sandbox Secret (খালি রাখলে আগেরটি অপরিবর্তিত থাকবে)
                    </label>
                    <input
                      id="customer-sbx-wh-secret"
                      type="password"
                      autoComplete="new-password"
                      value={whSandboxSecretInput}
                      onChange={(e) => setWhSandboxSecretInput(e.target.value)}
                      placeholder="কমপক্ষে ১২ অক্ষর"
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
                      <span>নতুন স্বয়ংক্রিয় Sandbox Webhook Secret তৈরি করুন</span>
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
                    বাতিল
                  </button>
                  <button
                    type="submit"
                    disabled={whSaving}
                    className="min-h-[44px] px-5 py-2 rounded-xl bg-[#0E6B5C] text-white text-sm font-semibold hover:bg-[#0B564A] disabled:opacity-60 cursor-pointer"
                  >
                    {whSaving ? 'সংরক্ষণ হচ্ছে...' : 'সংরক্ষণ করুন'}
                  </button>
                </div>
              </form>
            )}
          </div>

          {/* Delivery Webhook Attempt Logs Summary */}
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-lg font-bold text-[#122622]">সাম্প্রতিক Webhook ডেলিভারি লগ</h2>
              {onOpenWebhookLogs && (
                <button
                  type="button"
                  onClick={onOpenWebhookLogs}
                  className="text-xs sm:text-sm font-semibold brand-text inline-flex items-center gap-1 hover:underline cursor-pointer"
                >
                  বিস্তারিত লগ ও পুনরায় পাঠান
                  <ExternalLink className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
            {webhookLogs.length === 0 ? (
              <div className="card-surface p-6 border border-[#ECE5DA] text-center text-sm text-[#5A6A65]">
                এখনও কোনো Webhook ডেলিভারি প্রচেষ্টা রেকর্ড হয়নি।
              </div>
            ) : (
              <div className="card-surface border border-[#ECE5DA] overflow-hidden">
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-sm">
                    <thead className="bg-[#FAF6F0] text-[#4E5E59] border-b border-[#ECE5DA]">
                      <tr>
                        <th className="px-4 py-3 font-semibold">মোড / ইভেন্ট</th>
                        <th className="px-4 py-3 font-semibold">Message ID</th>
                        <th className="px-4 py-3 font-semibold">চেষ্টা</th>
                        <th className="px-4 py-3 font-semibold">ফলাফল</th>
                        <th className="px-4 py-3 font-semibold">সময়</th>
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
                                <span className="text-[#0E6B5C]">সফল (HTTP {log.httpStatus})</span>
                              ) : (
                                <span className="text-[#9B1C1C]">
                                  ব্যর্থ ({log.errorMessage || `HTTP ${log.httpStatus ?? '—'}`})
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
        title="নতুন লাইভ API Key তৈরি করবেন?"
        onClose={() => !busy && setConfirmOpen(false)}
      >
        <div className="space-y-5">
          <div className="rounded-xl bg-[#FFF8EB] border border-[#F3D79B] p-4 flex items-start gap-3 text-sm text-[#8A5A00]">
            <AlertTriangle className="w-5 h-5 shrink-0 mt-0.5" />
            <p className="leading-relaxed">
              নতুন লাইভ API Key তৈরি করলে আপনার বর্তমান লাইভ Key-টি{' '}
              <strong className="font-bold">সাথে সাথেই অকার্যকর</strong> হয়ে যাবে। আপনার ওয়েবসাইটে নতুন Key আপডেট করতে হবে।
            </p>
          </div>

          <div className="flex items-center justify-end gap-3">
            <button
              type="button"
              disabled={busy}
              onClick={() => setConfirmOpen(false)}
              className="min-h-[44px] px-4 py-2 rounded-xl border border-[#D8D1C5] text-sm font-semibold text-[#3B4B46] hover:bg-[#FAF6F0] cursor-pointer"
            >
              বাতিল
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={handleGenerate}
              className="min-h-[44px] px-5 py-2 rounded-xl bg-[#0E6B5C] text-white text-sm font-semibold hover:bg-[#0B564A] disabled:opacity-60 cursor-pointer"
            >
              {busy ? 'তৈরি হচ্ছে...' : 'হ্যাঁ, নতুন লাইভ Key তৈরি করুন'}
            </button>
          </div>
        </div>
      </Modal>

      {/* Confirmation Popup for Sandbox Key Rotation */}
      <Modal
        open={confirmSandboxOpen}
        title="নতুন স্যান্ডবক্স টেস্ট কী তৈরি করবেন?"
        onClose={() => !sandboxBusy && setConfirmSandboxOpen(false)}
      >
        <div className="space-y-5">
          <div className="rounded-xl bg-[#FFF8EB] border border-[#F3D79B] p-4 flex items-start gap-3 text-sm text-[#8A5A00]">
            <AlertTriangle className="w-5 h-5 shrink-0 mt-0.5" />
            <p className="leading-relaxed">
              নতুন স্যান্ডবক্স টেস্ট কী তৈরি করলে আগের <code className="font-mono">sxb_test_...</code> কী-টি অকার্যকর হয়ে যাবে। আপনার লাইভ API Key অপরিবর্তিত থাকবে।
            </p>
          </div>

          <div className="flex items-center justify-end gap-3">
            <button
              type="button"
              disabled={sandboxBusy}
              onClick={() => setConfirmSandboxOpen(false)}
              className="min-h-[44px] px-4 py-2 rounded-xl border border-[#D8D1C5] text-sm font-semibold text-[#3B4B46] hover:bg-[#FAF6F0] cursor-pointer"
            >
              বাতিল
            </button>
            <button
              type="button"
              disabled={sandboxBusy}
              onClick={handleGenerateSandbox}
              className="min-h-[44px] px-5 py-2 rounded-xl bg-[#0E6B5C] text-white text-sm font-semibold hover:bg-[#0B564A] disabled:opacity-60 cursor-pointer"
            >
              {sandboxBusy ? 'তৈরি হচ্ছে...' : 'হ্যাঁ, নতুন টেস্ট কী তৈরি করুন'}
            </button>
          </div>
        </div>
      </Modal>
    </div>
  );
}
