import React, { useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Code2,
  Copy,
  Edit3,
  Info,
  KeyRound,
  Lock,
  RefreshCw,
  Send,
  Webhook,
} from 'lucide-react';
import {
  generateOrReplaceApiKey,
  saveCustomerWebhookConfig,
  sendCustomerTestWebhook,
} from '../../services/firestoreService';
import type {
  ApiKeyRecord,
  CustomerWebhookConfig,
  CustomerWebhookLog,
  UserProfile,
} from '../../types/models';
import { formatDateTime } from '../../utils/smsUtils';
import { Modal } from '../Modal';

interface CustomerApiKeyProps {
  user: UserProfile;
  apiKey: ApiKeyRecord | null;
  loading: boolean;
  webhookConfig: CustomerWebhookConfig | null;
  webhookLogs: CustomerWebhookLog[];
  initialSubTab?: 'key' | 'webhook' | 'docs' | null;
}

type ApiSubTab = 'key' | 'webhook' | 'docs';
type CodeLang = 'curl' | 'js' | 'php';

export function CustomerApiKey({
  user,
  apiKey,
  loading,
  webhookConfig,
  webhookLogs,
  initialSubTab = null,
}: CustomerApiKeyProps) {
  const [subTab, setSubTab] = useState<ApiSubTab>(initialSubTab ?? 'key');

  React.useEffect(() => {
    if (initialSubTab) {
      setSubTab(initialSubTab);
    }
  }, [initialSubTab]);

  // API Key states
  const [freshRawKey, setFreshRawKey] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Webhook states (locked until Edit)
  const [editingWebhook, setEditingWebhook] = useState(false);
  const [whUrlInput, setWhUrlInput] = useState('');
  const [whSecretInput, setWhSecretInput] = useState('');
  const [whRotateSecret, setWhRotateSecret] = useState(false);
  const [whSaving, setWhSaving] = useState(false);
  const [whFreshSecret, setWhFreshSecret] = useState<string | null>(null);
  const [whCopiedSecret, setWhCopiedSecret] = useState(false);
  const [whNotice, setWhNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const [whTesting, setWhTesting] = useState(false);
  const [whTestResult, setWhTestResult] = useState<{ ok: boolean; text: string } | null>(null);

  // Docs state
  const [codeLang, setCodeLang] = useState<CodeLang>('curl');
  const [copiedSnippet, setCopiedSnippet] = useState<string | null>(null);

  const origin = typeof window !== 'undefined' ? window.location.origin : 'https://your-domain.com';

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

  const handleCopyText = async (text: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedSnippet(label);
      setTimeout(() => setCopiedSnippet(null), 2000);
    } catch {
      // Ignore clipboard failure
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

  const handleStartEditWebhook = () => {
    setWhUrlInput(webhookConfig?.url || '');
    setWhSecretInput('');
    setWhRotateSecret(false);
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
      });
      if (res.freshSecret) {
        setWhFreshSecret(res.freshSecret);
      }
      setWhSecretInput('');
      setWhRotateSecret(false);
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

  const handleTestWebhook = async () => {
    setWhTesting(true);
    setWhTestResult(null);
    try {
      const res = await sendCustomerTestWebhook();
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

  const sendExample =
    codeLang === 'curl'
      ? `curl -X POST "${origin}/api/v1/sms/send" \\
  -H "Authorization: Bearer YOUR_API_KEY" \\
  -H "Content-Type: application/json" \\
  -H "Idempotency-Key: order-1042-otp" \\
  -d '{
    "to": "01712345678",
    "message": "আপনার অর্ডার #1042 নিশ্চিত হয়েছে।",
    "type": "otp"
  }'`
      : codeLang === 'js'
        ? `const res = await fetch("${origin}/api/v1/sms/send", {
  method: "POST",
  headers: {
    "Authorization": "Bearer YOUR_API_KEY",
    "Content-Type": "application/json",
    "Idempotency-Key": "order-1042-otp"
  },
  body: JSON.stringify({
    to: "01712345678",
    message: "আপনার অর্ডার #1042 নিশ্চিত হয়েছে।",
    type: "otp"
  })
});
const data = await res.json();`
        : `$ch = curl_init("${origin}/api/v1/sms/send");
curl_setopt_array($ch, [
  CURLOPT_POST => true,
  CURLOPT_RETURNTRANSFER => true,
  CURLOPT_HTTPHEADER => [
    "Authorization: Bearer YOUR_API_KEY",
    "Content-Type: application/json",
    "Idempotency-Key: order-1042-otp"
  ],
  CURLOPT_POSTFIELDS => json_encode([
    "to" => "01712345678",
    "message" => "আপনার অর্ডার #1042 নিশ্চিত হয়েছে।",
    "type" => "otp"
  ])
]);
$response = curl_exec($ch);`;

  const bulkExample =
    codeLang === 'curl'
      ? `curl -X POST "${origin}/api/v1/sms/bulk" \\
  -H "Authorization: Bearer YOUR_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{
    "to": ["01712345678", "01812345678"],
    "message": "আমাদের নতুন অফার শুরু হয়েছে!",
    "type": "campaign"
  }'`
      : codeLang === 'js'
        ? `await fetch("${origin}/api/v1/sms/bulk", {
  method: "POST",
  headers: {
    "Authorization": "Bearer YOUR_API_KEY",
    "Content-Type": "application/json"
  },
  body: JSON.stringify({
    to: ["01712345678", "01812345678"],
    message: "আমাদের নতুন অফার শুরু হয়েছে!",
    type: "campaign"
  })
});`
        : `$ch = curl_init("${origin}/api/v1/sms/bulk");
curl_setopt_array($ch, [
  CURLOPT_POST => true,
  CURLOPT_RETURNTRANSFER => true,
  CURLOPT_HTTPHEADER => [
    "Authorization: Bearer YOUR_API_KEY",
    "Content-Type: application/json"
  ],
  CURLOPT_POSTFIELDS => json_encode([
    "to" => ["01712345678", "01812345678"],
    "message" => "আমাদের নতুন অফার শুরু হয়েছে!",
    "type" => "campaign"
  ])
]);
$response = curl_exec($ch);`;

  const statusAndBalanceExample = `GET ${origin}/api/v1/sms/status/{messageId}
GET ${origin}/api/v1/balance
Header: Authorization: Bearer YOUR_API_KEY`;

  return (
    <div className="space-y-6 max-w-3xl">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl sm:text-3xl font-bold text-[#122622]">API Key ও Webhook</h1>
        <div
          role="tablist"
          aria-label="API সেকশন"
          className="inline-flex rounded-xl bg-white border border-[#E5DED3] p-1 gap-1"
        >
          {[
            { id: 'key' as const, label: 'API Key', icon: KeyRound },
            { id: 'webhook' as const, label: 'Webhook', icon: Webhook },
            { id: 'docs' as const, label: 'API ডক্স', icon: Code2 },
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

      {/* TAB 1: API KEY */}
      {subTab === 'key' && (
        <div className="space-y-6">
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
                <div className="text-sm font-bold text-[#122622]">নতুন API Key তৈরি হয়েছে</div>
                <p className="text-xs text-[#5A6A65] leading-relaxed">
                  এখনই Key-টি কপি করে নিরাপদ স্থানে সংরক্ষণ করুন। পেজ রিলোড করার পর সম্পূর্ণ Key আর দেখা যাবে না।
                </p>
              </div>

              <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5">
                <input
                  type="text"
                  readOnly
                  aria-label="সম্পূর্ণ API Key"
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
            {loading ? (
              <div className="space-y-3 animate-pulse">
                <div className="h-5 w-32 bg-[#ECE5DA] rounded" />
                <div className="h-11 w-full bg-[#ECE5DA] rounded-xl" />
              </div>
            ) : !apiKey ? (
              <div className="py-4 text-center space-y-4">
                <div className="w-12 h-12 rounded-2xl bg-[#EEF6F4] text-[#0E6B5C] mx-auto flex items-center justify-center">
                  <KeyRound className="w-6 h-6" />
                </div>
                <div className="space-y-1">
                  <p className="text-base font-semibold text-[#122622]">
                    এখনও কোনো API Key তৈরি করা হয়নি
                  </p>
                  <p className="text-sm text-[#5A6A65]">
                    আপনার ওয়েবসাইট থেকে SMS পাঠাতে একটি API Key তৈরি করুন।
                  </p>
                </div>
                <button
                  type="button"
                  disabled={busy || !user.isActive}
                  onClick={handleGenerate}
                  className="min-h-[46px] px-6 py-2.5 rounded-xl bg-[#0E6B5C] text-white font-semibold text-sm hover:bg-[#0B564A] disabled:opacity-60 transition-colors cursor-pointer"
                >
                  {busy ? 'তৈরি হচ্ছে...' : 'API Key তৈরি করুন'}
                </button>
              </div>
            ) : (
              <div className="space-y-5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-sm font-semibold text-[#0E6B5C]">
                    <Lock className="w-4 h-4" />
                    <span>সংরক্ষিত</span>
                  </div>
                  <div className="text-xs text-[#5A6A65] tabular-nums">
                    তৈরির তারিখ: {formatDateTime(apiKey.createdAt)}
                  </div>
                </div>

                <div className="space-y-1.5">
                  <label htmlFor="saved-masked-key" className="block text-sm font-medium text-[#3B4B46]">
                    সংরক্ষিত API Key (লক করা)
                  </label>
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
                    প্রতিটি অ্যাকাউন্টে একটি সক্রিয় API Key থাকে।
                  </span>
                  <button
                    type="button"
                    disabled={busy || !user.isActive}
                    onClick={() => setConfirmOpen(true)}
                    className="min-h-[44px] px-4 py-2 rounded-xl border border-[#0E6B5C]/30 text-[#0E6B5C] font-semibold text-sm inline-flex items-center gap-2 hover:bg-[#EEF6F4] disabled:opacity-60 transition-colors cursor-pointer"
                  >
                    <RefreshCw className="w-4 h-4" />
                    নতুন Key তৈরি করুন
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 2: DELIVERY WEBHOOK */}
      {subTab === 'webhook' && (
        <div className="space-y-6">
          {whFreshSecret && (
            <div className="card-surface p-5 border-2 border-[#E9A426] space-y-3">
              <div className="text-sm font-bold text-[#122622]">
                নতুন Webhook Secret তৈরি হয়েছে — এখনই কপি করুন
              </div>
              <p className="text-xs text-[#5A6A65] leading-relaxed">
                প্রতিটি ডেলিভারি ইভেন্টের <code className="font-mono">X-SendX-Signature</code> (HMAC-SHA256) যাচাই করতে এই Secret ব্যবহার করুন। পেজ রিলোডের পর এটি আর পূর্ণরূপে দেখা যাবে না।
              </p>
              <div className="flex flex-col sm:flex-row gap-2">
                <input
                  type="text"
                  readOnly
                  aria-label="সম্পূর্ণ Webhook Secret"
                  value={whFreshSecret}
                  className="flex-1 min-h-[44px] px-3.5 py-2 rounded-xl bg-[#FAF6F0] border border-[#D8D1C5] font-mono text-sm select-all"
                />
                <button
                  type="button"
                  onClick={async () => {
                    try {
                      await navigator.clipboard.writeText(whFreshSecret);
                      setWhCopiedSecret(true);
                      setTimeout(() => setWhCopiedSecret(false), 2000);
                    } catch {
                      // Ignore
                    }
                  }}
                  className="min-h-[44px] px-4 py-2 rounded-xl bg-[#0E6B5C] text-white text-sm font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  {whCopiedSecret ? <Check className="w-4 h-4" /> : <Copy className="w-4 h-4" />}
                  {whCopiedSecret ? 'কপি হয়েছে' : 'কপি করুন'}
                </button>
              </div>
            </div>
          )}

          <div className="card-surface p-5 sm:p-6 border border-[#ECE5DA] space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <h2 className="text-lg font-bold text-[#122622]">ডেলিভারি Webhook সেটিংস</h2>
                {!editingWebhook && webhookConfig?.url && (
                  <span className="inline-flex items-center gap-1 text-xs font-semibold text-[#0E6B5C]">
                    <Lock className="w-3.5 h-3.5" />
                    সংরক্ষিত
                  </span>
                )}
              </div>

              {!editingWebhook && (
                <div className="flex flex-wrap items-center gap-2">
                  {webhookConfig?.url && (
                    <button
                      type="button"
                      disabled={whTesting || !user.isActive}
                      onClick={handleTestWebhook}
                      className="min-h-[42px] px-3.5 py-2 rounded-xl border border-[#0E6B5C]/30 text-[#0E6B5C] text-xs sm:text-sm font-semibold inline-flex items-center gap-1.5 hover:bg-[#EEF6F4] disabled:opacity-60 cursor-pointer"
                    >
                      <Send className="w-3.5 h-3.5" />
                      {whTesting ? 'পাঠানো হচ্ছে...' : 'টেস্ট Webhook পাঠান'}
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={!user.isActive}
                    onClick={handleStartEditWebhook}
                    className="min-h-[42px] px-3.5 py-2 rounded-xl bg-[#0E6B5C] text-white text-xs sm:text-sm font-semibold inline-flex items-center gap-1.5 hover:bg-[#0B564A] disabled:opacity-60 cursor-pointer"
                  >
                    <Edit3 className="w-4 h-4" />
                    {webhookConfig?.url ? 'সম্পাদনা করুন' : 'Webhook সেট করুন'}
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
              <div className="space-y-4">
                <div className="space-y-1">
                  <div className="text-xs font-medium text-[#5A6A65]">Webhook URL</div>
                  <input
                    type="text"
                    readOnly
                    disabled
                    aria-label="সংরক্ষিত Webhook URL"
                    value={webhookConfig?.url || 'সেট করা হয়নি'}
                    className="w-full min-h-[44px] px-3.5 py-2 rounded-xl bg-[#FAF6F0] border border-[#E2DBD0] font-mono text-sm text-[#2A3A35] cursor-not-allowed"
                  />
                </div>
                <div className="space-y-1">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-medium text-[#5A6A65]">HMAC Signing Secret</span>
                    {webhookConfig?.maskedSecret && (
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
                    aria-label="সংরক্ষিত Webhook Secret"
                    value={webhookConfig?.maskedSecret || '—'}
                    className="w-full min-h-[44px] px-3.5 py-2 rounded-xl bg-[#FAF6F0] border border-[#E2DBD0] font-mono text-sm text-[#2A3A35] cursor-not-allowed"
                  />
                  {webhookConfig?.secretSavedAt && (
                    <div className="text-[11px] text-[#6B7A75] tabular-nums">
                      সংরক্ষণের তারিখ: {formatDateTime(webhookConfig.secretSavedAt)}
                    </div>
                  )}
                </div>
              </div>
            ) : (
              <form onSubmit={handleSaveWebhook} className="space-y-4">
                <div className="space-y-1.5">
                  <label htmlFor="customer-wh-url" className="block text-sm font-medium text-[#2A3A35]">
                    Webhook URL (https://)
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
                    কাস্টম Secret (ঐচ্ছিক — খালি রাখলে স্বয়ংক্রিয়ভাবে তৈরি/অপরিবর্তিত থাকবে)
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

                {webhookConfig?.maskedSecret && (
                  <label className="inline-flex items-center gap-2 text-sm text-[#2A3A35] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={whRotateSecret}
                      onChange={(e) => setWhRotateSecret(e.target.checked)}
                      className="w-4 h-4 accent-[#0E6B5C]"
                    />
                    <span>নতুন স্বয়ংক্রিয় Webhook Secret তৈরি করুন</span>
                  </label>
                )}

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

          {/* Delivery Webhook Attempt Logs */}
          <div className="space-y-3">
            <h2 className="text-lg font-bold text-[#122622]">সাম্প্রতিক Webhook ডেলিভারি লগ</h2>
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
                        <th className="px-4 py-3 font-semibold">ইভেন্ট</th>
                        <th className="px-4 py-3 font-semibold">Message ID</th>
                        <th className="px-4 py-3 font-semibold">চেষ্টা</th>
                        <th className="px-4 py-3 font-semibold">ফলাফল</th>
                        <th className="px-4 py-3 font-semibold">সময়</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#F0EAE1]">
                      {webhookLogs.map((log) => (
                        <tr key={log.id}>
                          <td className="px-4 py-3 font-mono text-xs font-semibold text-[#122622]">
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
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 3: API DOCS */}
      {subTab === 'docs' && (
        <div className="space-y-5">
          {/* Honest Sender Identity Note */}
          <div className="card-surface p-4 border border-[#ECE5DA] flex items-start gap-3">
            <Info className="w-5 h-5 text-[#0E6B5C] shrink-0 mt-0.5" />
            <p className="text-sm text-[#3B4B46] leading-relaxed">
              সকল SMS গেটওয়ে ফোনের সাধারণ SIM নম্বর থেকে পাঠানো হয় — কোনো ব্র্যান্ড-নেম মাস্কিং নেই। API রেট লিমিট: প্রতি মিনিটে সর্বোচ্চ ৬০টি রিকোয়েস্ট।
            </p>
          </div>

          <div className="flex items-center gap-2">
            {(
              [
                { id: 'curl', label: 'cURL' },
                { id: 'js', label: 'JavaScript' },
                { id: 'php', label: 'PHP' },
              ] as const
            ).map((lang) => (
              <button
                key={lang.id}
                type="button"
                onClick={() => setCodeLang(lang.id)}
                className={`min-h-[36px] px-3.5 py-1.5 rounded-lg text-xs font-semibold border cursor-pointer ${
                  codeLang === lang.id
                    ? 'bg-[#0E6B5C] text-white border-[#0E6B5C]'
                    : 'bg-white text-[#4E5E59] border-[#E5DED3]'
                }`}
              >
                {lang.label}
              </button>
            ))}
          </div>

          {/* Single SMS Send */}
          <div className="card-surface p-5 border border-[#ECE5DA] space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="text-sm font-bold text-[#122622]">
                ১. একটি SMS পাঠান — <span className="font-mono text-[#0E6B5C]">POST /api/v1/sms/send</span>
              </div>
              <button
                type="button"
                onClick={() => void handleCopyText(sendExample, 'send')}
                className="min-h-[34px] px-3 py-1 rounded-lg border border-[#D8D1C5] text-xs font-semibold text-[#122622] inline-flex items-center gap-1 cursor-pointer"
              >
                {copiedSnippet === 'send' ? <Check className="w-3.5 h-3.5 text-[#0E6B5C]" /> : <Copy className="w-3.5 h-3.5" />}
                {copiedSnippet === 'send' ? 'কপি হয়েছে' : 'কপি'}
              </button>
            </div>
            <pre className="p-4 rounded-xl bg-[#122622] text-[#EEF6F4] text-xs overflow-x-auto leading-relaxed">
              <code>{sendExample}</code>
            </pre>
            <p className="text-xs text-[#5A6A65]">
              <code className="font-mono">type</code>: <code className="font-mono">otp</code> বা <code className="font-mono">alert</code> দিলে উচ্চ অগ্রাধিকার পাবে; <code className="font-mono">campaign</code> সাধারণ কিউতে যাবে। <code className="font-mono">Idempotency-Key</code> দিলে ডুপ্লিকেট রিকোয়েস্টে দ্বিতীয়বার চার্জ কাটা হবে না।
            </p>
          </div>

          {/* Bulk SMS Send */}
          <div className="card-surface p-5 border border-[#ECE5DA] space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="text-sm font-bold text-[#122622]">
                ২. বাল্ক SMS (সর্বোচ্চ ৫০০ নম্বর) — <span className="font-mono text-[#0E6B5C]">POST /api/v1/sms/bulk</span>
              </div>
              <button
                type="button"
                onClick={() => void handleCopyText(bulkExample, 'bulk')}
                className="min-h-[34px] px-3 py-1 rounded-lg border border-[#D8D1C5] text-xs font-semibold text-[#122622] inline-flex items-center gap-1 cursor-pointer"
              >
                {copiedSnippet === 'bulk' ? <Check className="w-3.5 h-3.5 text-[#0E6B5C]" /> : <Copy className="w-3.5 h-3.5" />}
                {copiedSnippet === 'bulk' ? 'কপি হয়েছে' : 'কপি'}
              </button>
            </div>
            <pre className="p-4 rounded-xl bg-[#122622] text-[#EEF6F4] text-xs overflow-x-auto leading-relaxed">
              <code>{bulkExample}</code>
            </pre>
          </div>

          {/* Status & Balance */}
          <div className="card-surface p-5 border border-[#ECE5DA] space-y-3">
            <div className="text-sm font-bold text-[#122622]">
              ৩. SMS অবস্থা ও ওয়ালেট ব্যালেন্স যাচাই
            </div>
            <pre className="p-4 rounded-xl bg-[#122622] text-[#EEF6F4] text-xs overflow-x-auto leading-relaxed">
              <code>{statusAndBalanceExample}</code>
            </pre>
            <p className="text-xs text-[#5A6A65] leading-relaxed">
              ডেলিভারি Webhook প্রতিটি রিকোয়েস্টে <code className="font-mono">X-SendX-Signature: sha256=&lt;hex&gt;</code> হেডার পাঠায় (আপনার Webhook Secret দিয়ে raw JSON body-এর HMAC-SHA256 যাচাই করুন)। ব্যর্থ হলে সর্বোচ্চ ৩ বার পুনরায় চেষ্টা করা হয়।
            </p>
          </div>
        </div>
      )}

      {/* Confirmation Popup for Key Rotation */}
      <Modal
        open={confirmOpen}
        title="নতুন API Key তৈরি করবেন?"
        onClose={() => !busy && setConfirmOpen(false)}
      >
        <div className="space-y-5">
          <div className="rounded-xl bg-[#FFF8EB] border border-[#F3D79B] p-4 flex items-start gap-3 text-sm text-[#8A5A00]">
            <AlertTriangle className="w-5 h-5 shrink-0 mt-0.5" />
            <p className="leading-relaxed">
              নতুন API Key তৈরি করলে আপনার বর্তমান Key-টি <strong className="font-bold">সাথে সাথেই অকার্যকর</strong> হয়ে যাবে। আপনার ওয়েবসাইটে নতুন Key আপডেট করতে হবে।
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
              {busy ? 'তৈরি হচ্ছে...' : 'হ্যাঁ, নতুন Key তৈরি করুন'}
            </button>
          </div>
        </div>
      </Modal>
    </div>
  );
}
