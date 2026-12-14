import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  BookOpen,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  KeyRound,
  Play,
  ShieldAlert,
  Sparkles,
} from 'lucide-react';
import { API_BASE_URLS } from '../../config/apiConfig';
import {
  executePlaygroundRequestApi,
  type PlaygroundExecuteResponse,
} from '../../services/prompt12Service';
import type {
  ApiKeyMode,
  ApiKeyRecord,
  PlaygroundHistoryRecord,
  SandboxKeyRecord,
  WebsiteRecord,
} from '../../types/models';
import {
  buildApiCodeSnippet,
  maskPhonePreview,
  SANDBOX_TEST_NUMBERS,
  SENDX_API_ENDPOINTS,
  SENDX_API_ERROR_CODES,
  type GuideCodeLanguage,
  type PlaygroundEndpointId,
} from '../../utils/prompt12Rules';
import { analyzeSmsText, formatNumber } from '../../utils/smsUtils';
import { Modal } from '../Modal';
import { useOffline } from '../OfflineContext';
import { usePreferences } from '../PreferencesContext';

interface CustomerPlaygroundProps {
  apiKey: ApiKeyRecord | null;
  sandboxKey: SandboxKeyRecord | null;
  websites: WebsiteRecord[];
  history: PlaygroundHistoryRecord[];
  isSingleUserMode: boolean;
  onOpenApiKeyPage: () => void;
  onOpenDocsAnchor: (anchor?: string) => void;
}

const CODE_LANGS: ReadonlyArray<{ id: GuideCodeLanguage; label: string }> = [
  { id: 'curl', label: 'cURL' },
  { id: 'php', label: 'PHP' },
  { id: 'js', label: 'JavaScript' },
  { id: 'python', label: 'Python' },
  { id: 'node', label: 'Node.js' },
];

export function CustomerPlayground({
  apiKey,
  sandboxKey,
  websites,
  history,
  isSingleUserMode,
  onOpenApiKeyPage,
  onOpenDocsAnchor,
}: CustomerPlaygroundProps) {
  const { language, tr } = usePreferences();
  const { isOnline, getBlockedMessage } = useOffline();

  const [mode, setMode] = useState<ApiKeyMode>('sandbox');
  const [endpoint, setEndpoint] = useState<PlaygroundEndpointId>(() => {
    if (typeof window !== 'undefined') {
      const qEp = new URLSearchParams(window.location.search).get('endpoint');
      if (qEp === 'send' || qEp === 'bulk' || qEp === 'status' || qEp === 'balance') {
        return qEp;
      }
    }
    return 'send';
  });
  const [selectedWebsiteId, setSelectedWebsiteId] = useState<string>('');
  const [optionalKeyInput, setOptionalKeyInput] = useState('');
  const [toInput, setToInput] = useState('01700000001');
  const [bulkToInput, setBulkToInput] = useState('01700000001, 01700000002');
  const [messageInput, setMessageInput] = useState('আপনার যাচাইকরণ কোড: 482910');
  const [smsType, setSmsType] = useState<'otp' | 'alert' | 'campaign'>('otp');
  const [messageIdInput, setMessageIdInput] = useState('');
  const [idempotencyKeyInput, setIdempotencyKeyInput] = useState('');

  const [liveConfirmOpen, setLiveConfirmOpen] = useState(false);
  const [liveConfirmText, setLiveConfirmText] = useState('');

  const [running, setRunning] = useState(false);
  const [execError, setExecError] = useState<string | null>(null);
  const [execResult, setExecResult] = useState<PlaygroundExecuteResponse | null>(null);
  const [localRuns, setLocalRuns] = useState<PlaygroundHistoryRecord[]>([]);

  const [codeTab, setCodeTab] = useState<GuideCodeLanguage>('curl');
  const [copiedSnippet, setCopiedSnippet] = useState(false);

  const origin = API_BASE_URLS[0];

  const activeEndpointSpec = useMemo(
    () => SENDX_API_ENDPOINTS.find((e) => e.id === endpoint) ?? SENDX_API_ENDPOINTS[0],
    [endpoint]
  );

  const smsAnalysis = useMemo(() => analyzeSmsText(messageInput), [messageInput]);

  const parsedBulkNumbers = useMemo(
    () =>
      bulkToInput
        .split(/[\n,;]+/)
        .map((s) => s.trim())
        .filter(Boolean),
    [bulkToInput]
  );

  const activeKeyMissing = mode === 'sandbox' ? !sandboxKey : !apiKey;

  const codeSnippet = useMemo(
    () =>
      buildApiCodeSnippet({
        endpointId: endpoint,
        lang: codeTab,
        baseUrl: origin,
        mode,
        to: toInput,
        bulkTo: parsedBulkNumbers,
        message: messageInput,
        type: smsType,
        messageId: messageIdInput || 'sbm_sample_id',
        idempotencyKey: idempotencyKeyInput,
        websiteId: selectedWebsiteId,
      }),
    [
      endpoint,
      codeTab,
      origin,
      mode,
      toInput,
      parsedBulkNumbers,
      messageInput,
      smsType,
      messageIdInput,
      idempotencyKeyInput,
      selectedWebsiteId,
    ]
  );

  const matchedErrorDoc = useMemo(() => {
    if (!execResult || execResult.apiOk) return null;
    const code = String(execResult.responseJson?.errorCode || '').toUpperCase();
    const status = execResult.apiHttpStatus;
    return (
      SENDX_API_ERROR_CODES.find(
        (e) =>
          (code && e.errorCode.toUpperCase().includes(code)) ||
          e.httpStatus === status
      ) ?? null
    );
  }, [execResult]);

  const runExecute = async (confirmedLiveString?: string) => {
    setExecError(null);
    if (!isOnline) {
      setExecError(getBlockedMessage());
      return;
    }

    const payloadObj: Record<string, unknown> =
      endpoint === 'send'
        ? {
            to: toInput.trim(),
            message: messageInput,
            type: smsType,
            websiteId: selectedWebsiteId || undefined,
            idempotencyKey: idempotencyKeyInput.trim() || undefined,
          }
        : endpoint === 'bulk'
          ? {
              to: parsedBulkNumbers,
              message: messageInput,
              type: smsType,
              websiteId: selectedWebsiteId || undefined,
              idempotencyKey: idempotencyKeyInput.trim() || undefined,
            }
          : endpoint === 'status'
            ? { messageId: messageIdInput.trim() }
            : {};

    setRunning(true);
    try {
      const res = await executePlaygroundRequestApi({
        mode,
        endpoint,
        optionalApiKey: optionalKeyInput.trim() || undefined,
        confirmLiveText: confirmedLiveString,
        payload: payloadObj,
      });
      setExecResult(res);
      const runNowMs = Date.now();
      const maskedTarget =
        endpoint === 'send'
          ? maskPhonePreview(toInput.trim())
          : endpoint === 'bulk'
            ? `${parsedBulkNumbers.length} ${parsedBulkNumbers.length === 1 ? 'number' : 'numbers'}`
            : endpoint === 'status'
              ? messageIdInput.trim() || null
              : null;
      const summaryEn = res.apiOk
        ? `Success (HTTP ${res.apiHttpStatus})`
        : String(res.responseJson?.error || res.responseJson?.message || `HTTP ${res.apiHttpStatus}`);
      const summaryBn = res.apiOk
        ? `সফল (HTTP ${res.apiHttpStatus})`
        : String(res.responseJson?.message || res.responseJson?.error || `HTTP ${res.apiHttpStatus}`);

      let executedPath = activeEndpointSpec.path;
      try {
        if (res.displayedRequest?.url) {
          executedPath = new URL(res.displayedRequest.url, window.location.origin).pathname;
        }
      } catch {
        executedPath = activeEndpointSpec.path;
      }

      setLocalRuns((prev) => [
        {
          id: `local_${runNowMs}_${Math.random().toString(36).slice(2, 7)}`,
          userId: '',
          endpoint: executedPath,
          method: activeEndpointSpec.method,
          mode: res.mode,
          httpStatus: res.apiHttpStatus,
          durationMs: Math.max(0, Math.round(res.durationMs)),
          maskedRecipient: maskedTarget,
          summaryBn,
          summaryEn,
          createdAtMs: runNowMs,
          createdAt: null,
        },
        ...prev.slice(0, 19),
      ]);
      setLiveConfirmOpen(false);
      setLiveConfirmText('');
      // Auto-populate messageId field for quick status check
      const returnedId =
        typeof res.responseJson?.messageId === 'string'
          ? res.responseJson.messageId
          : Array.isArray(res.responseJson?.messageIds) && typeof res.responseJson.messageIds[0] === 'string'
            ? String(res.responseJson.messageIds[0])
            : '';
      if (returnedId) {
        setMessageIdInput(returnedId);
      }
    } catch (err) {
      setExecError(
        err instanceof Error
          ? err.message
          : tr('রিকোয়েস্ট পাঠানো যায়নি।', 'Could not send request.')
      );
    } finally {
      setRunning(false);
    }
  };

  // Single source of truth: reconcile Firestore history rows with exact local execution metrics
  const displayHistory = useMemo(() => {
    const normalizePathForMatch = (ep: string) =>
      ep.startsWith('/api/v1/sms/status/') ? '/api/v1/sms/status/:id' : ep;
    const usedLocalIds = new Set<string>();
    const reconciled = history.map((item) => {
      const itemNorm = normalizePathForMatch(item.endpoint);
      const matchedLocal = localRuns.find((lr) => {
        if (usedLocalIds.has(lr.id)) return false;
        if (lr.mode !== item.mode || lr.method !== item.method) return false;
        const lrNorm = normalizePathForMatch(lr.endpoint);
        const sameEndpoint =
          lr.endpoint === item.endpoint ||
          lrNorm === itemNorm ||
          item.endpoint.endsWith(lr.endpoint) ||
          lr.endpoint.endsWith(item.endpoint);
        if (!sameEndpoint) return false;
        return Math.abs((item.createdAtMs || lr.createdAtMs) - lr.createdAtMs) <= 15000;
      });
      if (matchedLocal) {
        usedLocalIds.add(matchedLocal.id);
        return {
          ...item,
          httpStatus: matchedLocal.httpStatus || item.httpStatus,
          durationMs: matchedLocal.durationMs,
        };
      }
      return item;
    });

    const pendingLocals = localRuns.filter((lr) => !usedLocalIds.has(lr.id));
    return [...pendingLocals, ...reconciled]
      .sort((a, b) => (b.createdAtMs || 0) - (a.createdAtMs || 0))
      .slice(0, 50);
  }, [history, localRuns]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (mode === 'live') {
      setLiveConfirmText('');
      setLiveConfirmOpen(true);
      return;
    }
    void runExecute();
  };

  const handleCopySnippet = async () => {
    try {
      await navigator.clipboard.writeText(codeSnippet);
      setCopiedSnippet(true);
      setTimeout(() => setCopiedSnippet(false), 2000);
    } catch {
      // ignore
    }
  };

  return (
    <div className="space-y-6" data-testid="customer-playground-page">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl sm:text-3xl font-bold text-[#122622]">
          {tr('API টেস্ট করুন', 'API Playground')}
        </h1>

        <div className="flex items-center gap-2">
          <div className="inline-flex rounded-xl bg-white border border-[#E5DED3] p-1 gap-1">
            <button
              type="button"
              onClick={() => {
                setMode('sandbox');
                setExecError(null);
              }}
              data-testid="playground-mode-sandbox"
              className={`min-h-[38px] px-3.5 py-1.5 rounded-lg text-xs sm:text-sm font-bold cursor-pointer transition-colors ${
                mode === 'sandbox'
                  ? 'bg-[#0E6B5C] text-white'
                  : 'text-[#4E5E59] hover:text-[#122622]'
              }`}
            >
              {tr('স্যান্ডবক্স (ফ্রি টেস্ট)', 'SANDBOX (Free Test)')}
            </button>
            <button
              type="button"
              onClick={() => {
                setMode('live');
                setExecError(null);
              }}
              data-testid="playground-mode-live"
              className={`min-h-[38px] px-3.5 py-1.5 rounded-lg text-xs sm:text-sm font-bold cursor-pointer transition-colors ${
                mode === 'live'
                  ? 'bg-[#9B1C1C] text-white'
                  : 'text-[#4E5E59] hover:text-[#122622]'
              }`}
            >
              {tr('লাইভ (আসল SMS)', 'LIVE (Real SMS)')}
            </button>
          </div>
        </div>
      </div>

      {mode === 'live' ? (
        <div
          role="alert"
          className="rounded-[16px] bg-[#FDF2F2] border border-[#F5C6C6] p-4 flex items-start gap-3 text-xs sm:text-sm text-[#9B1C1C]"
        >
          <ShieldAlert className="w-5 h-5 shrink-0 mt-0.5" />
          <span>
            {isSingleUserMode
              ? tr(
                  'লাইভ মোড নির্বাচিত — এটি আপনার আসল গেটওয়ে ফোন ও SIM স্টক থেকে সত্যিকারের SMS পাঠাবে।',
                  'LIVE mode selected — executing here sends a real SMS via your gateway SIM stock.'
                )
              : tr(
                  'সতর্কতা: লাইভ মোড নির্বাচিত — এটি আসল প্রাপকের ফোনে SMS পাঠাবে এবং আপনার ওয়ালেট ব্যালেন্স থেকে পার্ট কাটবে।',
                  'Warning: LIVE mode sends real SMS and deducts live wallet SMS balance.'
                )}
          </span>
        </div>
      ) : (
        <div className="rounded-[16px] bg-[#EEF6F4] border border-[#C6DFD9] p-4 flex items-start gap-3 text-xs sm:text-sm text-[#21453D]">
          <Sparkles className="w-5 h-5 brand-text shrink-0 mt-0.5" />
          <span>
            {tr(
              'স্যান্ডবক্স মোড চালু আছে — সম্পূর্ণ ফ্রি, কোনো আসল SMS যায় না এবং কোনো ব্যালেন্স কাটে না।',
              'SANDBOX mode active — completely free, zero real SMS sent, zero balance deducted.'
            )}
          </span>
        </div>
      )}

      {activeKeyMissing && (
        <div className="card-surface p-5 border-2 border-[#E9A426] bg-[#FFFDF8] flex flex-wrap items-center justify-between gap-3">
          <div className="space-y-0.5">
            <div className="text-sm font-bold text-[#122622]">
              {mode === 'sandbox'
                ? tr('স্যান্ডবক্স টেস্ট কী (sxb_test_...) তৈরি করা নেই', 'Sandbox Test Key (sxb_test_...) Not Created Yet')
                : tr('লাইভ API Key (sxb_...) তৈরি করা নেই', 'Live API Key (sxb_...) Not Created Yet')}
            </div>
            <p className="text-xs text-[#5A6A65]">
              {tr(
                'প্লেগ্রাউন্ড চালানোর আগে API Key পেজ থেকে একটি কী তৈরি করুন।',
                'Create your key from the API Key page before executing requests.'
              )}
            </p>
          </div>
          <button
            type="button"
            onClick={onOpenApiKeyPage}
            className="min-h-[42px] px-4 py-2 rounded-xl brand-bg text-white text-xs sm:text-sm font-semibold inline-flex items-center gap-1.5 cursor-pointer"
          >
            <KeyRound className="w-4 h-4" />
            {tr('API Key পেজে যান', 'Go to API Key Page')}
          </button>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 items-start">
        {/* Left: Request Builder Form */}
        <form onSubmit={handleSubmit} className="card-surface p-5 sm:p-6 border border-[#ECE5DA] space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="space-y-1">
              <label htmlFor="pg-endpoint" className="block text-xs font-semibold text-[#3B4B46]">
                {tr('API এন্ডপয়েন্ট', 'Endpoint')}
              </label>
              <select
                id="pg-endpoint"
                value={endpoint}
                onChange={(e) => setEndpoint(e.target.value as PlaygroundEndpointId)}
                className="w-full min-h-[44px] px-3 rounded-xl border border-[#D8D1C5] bg-white text-sm font-semibold"
              >
                {SENDX_API_ENDPOINTS.map((ep) => (
                  <option key={ep.id} value={ep.id}>
                    {ep.method} {ep.path}
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-1">
              <label htmlFor="pg-website" className="block text-xs font-semibold text-[#3B4B46]">
                {tr('ওয়েবসাইট (ঐচ্ছিক)', 'Website (Optional)')}
              </label>
              <select
                id="pg-website"
                value={selectedWebsiteId}
                onChange={(e) => setSelectedWebsiteId(e.target.value)}
                disabled={endpoint === 'status' || endpoint === 'balance'}
                className="w-full min-h-[44px] px-3 rounded-xl border border-[#D8D1C5] bg-white text-sm disabled:opacity-50"
              >
                <option value="">{tr('কোনোটি নয়', 'None')}</option>
                {websites.map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.name} ({w.domain})
                  </option>
                ))}
              </select>
            </div>
          </div>

          <p className="text-xs text-[#5A6A65]">
            {language === 'en' ? activeEndpointSpec.summaryEn : activeEndpointSpec.summaryBn}
          </p>

          {/* Optional explicit API key field (never stored) */}
          <div className="space-y-1">
            <label htmlFor="pg-optional-key" className="block text-xs font-semibold text-[#3B4B46]">
              {tr('কাস্টম কী যাচাই (ঐচ্ছিক — খালি রাখলে আপনার সংরক্ষিত কী ব্যবহৃত হবে)', 'Optional API Key Check (leave blank to use your saved key)')}
            </label>
            <input
              id="pg-optional-key"
              type="password"
              autoComplete="off"
              value={optionalKeyInput}
              onChange={(e) => setOptionalKeyInput(e.target.value)}
              placeholder={mode === 'sandbox' ? 'sxb_test_...' : 'sxb_...'}
              className="w-full min-h-[42px] px-3.5 py-2 rounded-xl border border-[#D8D1C5] font-mono text-xs bg-white"
            />
          </div>

          {endpoint === 'send' && (
            <>
              <div className="space-y-1.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label htmlFor="pg-to" className="text-xs font-semibold text-[#3B4B46]">
                    {tr('প্রাপক নম্বর (to)', 'Recipient (to)')}
                  </label>
                  {mode === 'sandbox' && (
                    <div className="flex flex-wrap gap-1">
                      {SANDBOX_TEST_NUMBERS.map((t) => (
                        <button
                          key={t.number}
                          type="button"
                          onClick={() => setToInput(t.number)}
                          className={`px-2 py-0.5 rounded text-[11px] font-mono font-semibold border cursor-pointer ${
                            toInput === t.number
                              ? 'brand-bg text-white border-[var(--brand-primary)]'
                              : 'bg-[#FAF6F0] text-[#3B4B46] border-[#D8D1C5]'
                          }`}
                        >
                          {t.number}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
                <input
                  id="pg-to"
                  type="text"
                  value={toInput}
                  onChange={(e) => setToInput(e.target.value)}
                  placeholder="01712345678"
                  required
                  className="w-full min-h-[44px] px-3.5 py-2 rounded-xl border border-[#D8D1C5] font-mono text-sm bg-white tabular-nums"
                />
              </div>

              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <label htmlFor="pg-message" className="text-xs font-semibold text-[#3B4B46]">
                    {tr('বার্তা (message)', 'Message')}
                  </label>
                  <span className="text-[11px] font-semibold brand-text tabular-nums">
                    {smsAnalysis.encoding === 'unicode'
                      ? tr('বাংলা (Unicode)', 'Bangla (Unicode)')
                      : tr('ইংরেজি (GSM-7)', 'English (GSM-7)')}{' '}
                    · {formatNumber(smsAnalysis.charCount)} {tr('অক্ষর', 'chars')} ·{' '}
                    {formatNumber(smsAnalysis.parts)} {tr('পার্ট', 'part(s)')}
                  </span>
                </div>
                <textarea
                  id="pg-message"
                  rows={3}
                  maxLength={1000}
                  required
                  value={messageInput}
                  onChange={(e) => setMessageInput(e.target.value)}
                  className="w-full px-3.5 py-2.5 rounded-xl border border-[#D8D1C5] text-sm bg-white"
                />
              </div>
            </>
          )}

          {endpoint === 'bulk' && (
            <>
              <div className="space-y-1.5">
                <label htmlFor="pg-bulk-to" className="block text-xs font-semibold text-[#3B4B46]">
                  {tr('নম্বরসমূহ (কমা বা নতুন লাইন দিয়ে আলাদা)', 'Recipients (comma or newline separated)')}
                </label>
                <textarea
                  id="pg-bulk-to"
                  rows={2}
                  required
                  value={bulkToInput}
                  onChange={(e) => setBulkToInput(e.target.value)}
                  className="w-full px-3.5 py-2 rounded-xl border border-[#D8D1C5] font-mono text-xs bg-white"
                />
              </div>
              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <label htmlFor="pg-bulk-msg" className="text-xs font-semibold text-[#3B4B46]">
                    {tr('বার্তা (message)', 'Message')}
                  </label>
                  <span className="text-[11px] font-semibold brand-text tabular-nums">
                    {formatNumber(parsedBulkNumbers.length)} {tr('জন', 'recipients')} ×{' '}
                    {formatNumber(smsAnalysis.parts)} ={' '}
                    {formatNumber(parsedBulkNumbers.length * smsAnalysis.parts)} {tr('মোট পার্ট', 'total parts')}
                  </span>
                </div>
                <textarea
                  id="pg-bulk-msg"
                  rows={3}
                  maxLength={1000}
                  required
                  value={messageInput}
                  onChange={(e) => setMessageInput(e.target.value)}
                  className="w-full px-3.5 py-2.5 rounded-xl border border-[#D8D1C5] text-sm bg-white"
                />
              </div>
            </>
          )}

          {(endpoint === 'send' || endpoint === 'bulk') && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1">
                <label htmlFor="pg-type" className="block text-xs font-semibold text-[#3B4B46]">
                  {tr('SMS ধরন (type)', 'SMS Type')}
                </label>
                <select
                  id="pg-type"
                  value={smsType}
                  onChange={(e) => setSmsType(e.target.value as 'otp' | 'alert' | 'campaign')}
                  className="w-full min-h-[42px] px-3 rounded-xl border border-[#D8D1C5] bg-white text-sm"
                >
                  <option value="otp">{tr('otp (উচ্চ অগ্রাধিকার)', 'otp (High Priority)')}</option>
                  <option value="alert">{tr('alert (উচ্চ অগ্রাধিকার)', 'alert (High Priority)')}</option>
                  <option value="campaign">{tr('campaign (সাধারণ কিউ)', 'campaign (Normal Queue)')}</option>
                </select>
              </div>
              <div className="space-y-1">
                <label htmlFor="pg-idem" className="block text-xs font-semibold text-[#3B4B46]">
                  Idempotency-Key ({tr('ঐচ্ছিক', 'Optional')})
                </label>
                <input
                  id="pg-idem"
                  type="text"
                  value={idempotencyKeyInput}
                  onChange={(e) => setIdempotencyKeyInput(e.target.value)}
                  placeholder="order-1042-otp"
                  className="w-full min-h-[42px] px-3 rounded-xl border border-[#D8D1C5] bg-white font-mono text-xs"
                />
              </div>
            </div>
          )}

          {endpoint === 'status' && (
            <div className="space-y-1.5">
              <label htmlFor="pg-msgid" className="block text-xs font-semibold text-[#3B4B46]">
                {tr('মেসেজ ID', 'Message ID')}
              </label>
              <input
                id="pg-msgid"
                type="text"
                required
                value={messageIdInput}
                onChange={(e) => setMessageIdInput(e.target.value)}
                placeholder={tr('sbm_... বা msg_...', 'sbm_... or msg_...')}
                className="w-full min-h-[44px] px-3.5 py-2 rounded-xl border border-[#D8D1C5] bg-white font-mono text-sm"
              />
            </div>
          )}

          {execError && (
            <div role="alert" className="rounded-xl bg-[#FDF2F2] border border-[#F5C6C6] px-4 py-3 text-xs text-[#9B1C1C]">
              {execError}
            </div>
          )}

          <button
            type="submit"
            disabled={running || activeKeyMissing}
            data-testid="playground-send-btn"
            className={`w-full min-h-[48px] px-5 py-2.5 rounded-xl text-white font-bold text-sm inline-flex items-center justify-center gap-2 disabled:opacity-60 cursor-pointer ${
              mode === 'live' ? 'bg-[#9B1C1C] hover:bg-[#7F1D1D]' : 'brand-bg'
            }`}
          >
            <Play className="w-4 h-4" />
            {running
              ? tr('পাঠানো হচ্ছে...', 'Sending...')
              : mode === 'live'
                ? tr('লাইভ রিকোয়েস্ট পাঠান', 'Execute Live Request')
                : tr('স্যান্ডবক্স টেস্ট পাঠান', 'Send Sandbox Test')}
          </button>
        </form>

        {/* Right: Code Tabs + Response + Error Helper */}
        <div className="space-y-5">
          {/* Copyable 5-Language Snippets (Always Placeholder Keys) */}
          <div className="card-surface p-5 border border-[#ECE5DA] space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-sm font-bold text-[#122622]">
                {tr('কপিযোগ্য কোড (প্লেসহোল্ডার কী)', 'Copyable Code (Placeholder Key)')}
              </span>
              <button
                type="button"
                onClick={() => void handleCopySnippet()}
                className="min-h-[34px] px-3 py-1 rounded-lg border border-[#D8D1C5] bg-white text-xs font-semibold text-[#122622] inline-flex items-center gap-1 cursor-pointer"
              >
                {copiedSnippet ? <Check className="w-3.5 h-3.5 brand-text" /> : <Copy className="w-3.5 h-3.5" />}
                {copiedSnippet ? tr('কপি হয়েছে', 'Copied') : tr('কপি', 'Copy')}
              </button>
            </div>

            <div className="flex flex-wrap gap-1">
              {CODE_LANGS.map((l) => (
                <button
                  key={l.id}
                  type="button"
                  onClick={() => setCodeTab(l.id)}
                  className={`min-h-[32px] px-2.5 py-1 rounded-lg text-xs font-semibold border cursor-pointer ${
                    codeTab === l.id
                      ? 'brand-bg text-white border-[var(--brand-primary)]'
                      : 'bg-[#FAF6F0] text-[#4E5E59] border-[#E5DED3]'
                  }`}
                >
                  {l.label}
                </button>
              ))}
            </div>

            <pre className="p-3.5 rounded-xl bg-[#122622] text-[#EEF6F4] text-xs overflow-x-auto leading-relaxed">
              <code>{codeSnippet}</code>
            </pre>
          </div>

          {/* Real Executed Response Panel */}
          <div className="card-surface p-5 border border-[#ECE5DA] space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-sm font-bold text-[#122622]">
                {tr('সার্ভার রেসপন্স', 'Server Response')}
              </span>
              {execResult && (
                <div className="flex items-center gap-2 text-xs font-bold tabular-nums">
                  <span
                    data-testid="playground-response-status"
                    className={`px-2 py-0.5 rounded ${
                      execResult.apiOk
                        ? 'bg-[#EEF6F4] text-[#0E6B5C]'
                        : 'bg-[#FDF2F2] text-[#9B1C1C]'
                    }`}
                  >
                    HTTP {execResult.apiHttpStatus}
                  </span>
                  <span className="text-[#5A6A65] inline-flex items-center gap-1">
                    <Clock className="w-3.5 h-3.5" />
                    {formatNumber(execResult.durationMs)} ms
                  </span>
                </div>
              )}
            </div>

            {!execResult ? (
              <div className="py-6 text-center text-xs text-[#5A6A65]">
                {tr(
                  'বাম পাশ থেকে রিকোয়েস্ট পাঠালে এখানে মাস্ক করা রিকোয়েস্ট ও লাইভ JSON রেসপন্স দেখা যাবে।',
                  'Submit a request to inspect the masked headers and raw JSON response here.'
                )}
              </div>
            ) : (
              <div className="space-y-3">
                <div className="space-y-1">
                  <div className="text-[11px] font-bold text-[#5A6A65]">
                    {tr('পাঠানো রিকোয়েস্ট (গোপন কী মাস্ক করা)', 'Dispatched Request (Key Masked)')}
                  </div>
                  <pre className="p-3 rounded-xl bg-[#FAF6F0] border border-[#E5DED3] text-[11px] text-[#2A3A35] overflow-x-auto">
                    <code>{JSON.stringify(execResult.displayedRequest, null, 2)}</code>
                  </pre>
                </div>

                <div className="space-y-1">
                  <div className="text-[11px] font-bold text-[#5A6A65]">
                    {tr('JSON রেসপন্স', 'JSON Response')}
                  </div>
                  <pre
                    data-testid="playground-response-json"
                    className="p-3.5 rounded-xl bg-[#122622] text-[#EEF6F4] text-xs overflow-x-auto leading-relaxed"
                  >
                    <code>{JSON.stringify(execResult.responseJson, null, 2)}</code>
                  </pre>
                </div>

                {execResult.apiOk ? (
                  <div className="rounded-xl bg-[#EEF6F4] border border-[#C6DFD9] px-3.5 py-2.5 text-xs text-[#0E6B5C] flex items-center gap-2">
                    <CheckCircle2 className="w-4 h-4 shrink-0" />
                    <span>
                      {execResult.mode === 'sandbox'
                        ? tr(
                            'স্যান্ডবক্স টেস্ট সফল — ১–৩ সেকেন্ডে ডেলিভারি স্ট্যাটাস ও টেস্ট Webhook ফায়ার হবে।',
                            'Sandbox call succeeded — status & webhook progression runs over the next few seconds.'
                          )
                        : tr('লাইভ রিকোয়েস্ট সফলভাবে কিউ হয়েছে।', 'Live API request succeeded.')}
                    </span>
                  </div>
                ) : matchedErrorDoc ? (
                  <div className="rounded-xl bg-[#FFF8EB] border border-[#F3D79B] p-3.5 space-y-1.5 text-xs text-[#7A4F00]">
                    <div className="font-bold flex items-center gap-1.5">
                      <AlertTriangle className="w-4 h-4 shrink-0" />
                      {language === 'en' ? matchedErrorDoc.titleEn : matchedErrorDoc.titleBn}
                    </div>
                    <p>{language === 'en' ? matchedErrorDoc.fixEn : matchedErrorDoc.fixBn}</p>
                    <button
                      type="button"
                      onClick={() => onOpenDocsAnchor(matchedErrorDoc.anchor)}
                      className="inline-flex items-center gap-1 font-bold underline cursor-pointer"
                    >
                      <BookOpen className="w-3.5 h-3.5" />
                      {tr('ডক্সে বিস্তারিত সমাধান দেখুন', 'View Troubleshooting in Docs')}
                    </button>
                  </div>
                ) : null}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Last-50 Redacted Playground History (Zero SMS text stored) */}
      <section className="card-surface p-5 sm:p-6 border border-[#ECE5DA] space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-lg font-bold text-[#122622]">
            {tr('সাম্প্রতিক প্লেগ্রাউন্ড ইতিহাস (সর্বশেষ ৫০টি)', 'Recent Playground History (Last 50)')}
          </h2>
          <span className="text-xs text-[#5A6A65]">
            {tr('গোপনীয়তার জন্য কোনো SMS বার্তা সংরক্ষিত হয় না', 'Message bodies are never saved')}
          </span>
        </div>

        {displayHistory.length === 0 ? (
          <p className="text-sm text-[#5A6A65] text-center py-6">
            {tr('এখনও কোনো প্লেগ্রাউন্ড কল চালানো হয়নি।', 'No playground requests executed yet.')}
          </p>
        ) : (
          <div className="overflow-x-auto border border-[#ECE5DA] rounded-xl">
            <table className="w-full text-left text-xs sm:text-sm">
              <thead className="bg-[#FAF6F0] text-[#4E5E59] border-b border-[#ECE5DA]">
                <tr>
                  <th className="px-4 py-2.5 font-semibold">{tr('মোড', 'Mode')}</th>
                  <th className="px-4 py-2.5 font-semibold">{tr('এন্ডপয়েন্ট', 'Endpoint')}</th>
                  <th className="px-4 py-2.5 font-semibold">{tr('মাস্কড লক্ষ্য', 'Masked Target')}</th>
                  <th className="px-4 py-2.5 font-semibold">HTTP</th>
                  <th className="px-4 py-2.5 font-semibold text-right">{tr('সময়', 'Latency')}</th>
                  <th className="px-4 py-2.5 font-semibold">{tr('ফলাফল', 'Summary')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#F0EAE1]">
                {displayHistory.map((item) => {
                  const statusOk = item.httpStatus >= 200 && item.httpStatus < 300;
                  const statusColor =
                    item.httpStatus <= 0
                      ? 'text-[#5A6A65]'
                      : statusOk
                        ? 'text-[#0E6B5C]'
                        : 'text-[#9B1C1C]';
                  return (
                    <tr key={item.id}>
                      <td className="px-4 py-2.5 whitespace-nowrap">
                        <span
                          className={`px-2 py-0.5 rounded text-[11px] font-bold ${
                            item.mode === 'sandbox'
                              ? 'bg-[#EEF6F4] text-[#0E6B5C]'
                              : 'bg-[#FFF3DC] text-[#8A5A00]'
                          }`}
                        >
                          {item.mode === 'sandbox' ? 'SANDBOX' : 'LIVE'}
                        </span>
                      </td>
                      <td className="px-4 py-2.5 font-mono text-xs text-[#122622] whitespace-nowrap">
                        {item.method} {item.endpoint}
                      </td>
                      <td className="px-4 py-2.5 font-mono text-xs text-[#5A6A65] whitespace-nowrap">
                        {item.maskedRecipient || '—'}
                      </td>
                      <td
                        className={`px-4 py-2.5 font-mono text-xs font-bold tabular-nums whitespace-nowrap ${statusColor}`}
                        data-testid="playground-history-http"
                      >
                        {item.httpStatus > 0 ? item.httpStatus : '—'}
                      </td>
                      <td
                        className="px-4 py-2.5 text-right text-xs text-[#5A6A65] tabular-nums whitespace-nowrap"
                        data-testid="playground-history-latency"
                      >
                        {formatNumber(item.durationMs)} ms
                      </td>
                      <td className="px-4 py-2.5 text-xs text-[#3B4B46]">
                        {language === 'en' ? item.summaryEn || item.summaryBn : item.summaryBn || item.summaryEn}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Typed LIVE Confirmation Modal */}
      <Modal
        open={liveConfirmOpen}
        title={tr('লাইভ API কল নিশ্চিত করুন', 'Confirm Live API Execution')}
        onClose={() => !running && setLiveConfirmOpen(false)}
      >
        <div className="space-y-4">
          <div className="rounded-xl bg-[#FDF2F2] border border-[#F5C6C6] p-4 text-xs sm:text-sm text-[#9B1C1C] flex items-start gap-2.5">
            <AlertTriangle className="w-5 h-5 shrink-0 mt-0.5" />
            <p className="leading-relaxed">
              {isSingleUserMode
                ? tr(
                    'এটি আপনার লাইভ API কী দিয়ে আসল SMS পাঠাবে। নিশ্চিত করতে নিচে "LIVE" বা "লাইভ" লিখুন।',
                    'This runs on LIVE endpoints and sends real SMS. Type "LIVE" below to confirm.'
                  )
                : tr(
                    'এটি আসল SMS পাঠাবে এবং আপনার লাইভ ব্যালেন্স থেকে ক্রেডিট কাটবে। নিশ্চিত করতে নিচে "LIVE" বা "লাইভ" লিখুন।',
                    'This sends real SMS and deducts live wallet balance. Type "LIVE" below to confirm.'
                  )}
            </p>
          </div>

          <input
            type="text"
            value={liveConfirmText}
            onChange={(e) => setLiveConfirmText(e.target.value)}
            placeholder='LIVE'
            data-testid="playground-live-confirm-input"
            className="w-full min-h-[44px] px-3.5 py-2 rounded-xl border border-[#D8D1C5] font-mono text-sm"
          />

          <div className="flex justify-end gap-2.5">
            <button
              type="button"
              disabled={running}
              onClick={() => setLiveConfirmOpen(false)}
              className="min-h-[42px] px-4 py-2 rounded-xl border border-[#D8D1C5] text-sm font-semibold text-[#4E5E59] cursor-pointer"
            >
              {tr('বাতিল', 'Cancel')}
            </button>
            <button
              type="button"
              disabled={
                running ||
                (liveConfirmText.trim().toUpperCase() !== 'LIVE' &&
                  liveConfirmText.trim() !== 'লাইভ')
              }
              onClick={() => void runExecute(liveConfirmText.trim())}
              data-testid="playground-live-confirm-submit"
              className="min-h-[42px] px-5 py-2 rounded-xl bg-[#9B1C1C] text-white text-sm font-semibold disabled:opacity-50 cursor-pointer"
            >
              {running ? tr('পাঠানো হচ্ছে...', 'Sending...') : tr('নিশ্চিত ও পাঠান', 'Confirm & Send')}
            </button>
          </div>
        </div>
      </Modal>
    </div>
  );
}
