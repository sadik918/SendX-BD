import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  RefreshCw,
  Send,
  Settings,
  Webhook,
  XCircle,
} from 'lucide-react';
import { sendCustomerTestWebhook } from '../../services/firestoreService';
import {
  resendCustomerWebhookLogApi,
  type CustomerSandboxUsageState,
} from '../../services/prompt12Service';
import type {
  CustomerWebhookConfig,
  CustomerWebhookLog,
  ExtendedCustomerWebhookConfig,
  ExtendedCustomerWebhookLog,
} from '../../types/models';
import { classifyWebhookFailure } from '../../utils/prompt12Rules';
import { formatDateTime, formatNumber } from '../../utils/smsUtils';
import { useOffline } from '../OfflineContext';
import { usePreferences } from '../PreferencesContext';

interface CustomerWebhookLogsProps {
  webhookConfig: CustomerWebhookConfig | null;
  webhookLogs: CustomerWebhookLog[];
  usageState: CustomerSandboxUsageState | null;
  onOpenWebhookSettings: () => void;
}

export function CustomerWebhookLogs({
  webhookConfig,
  webhookLogs,
  usageState,
  onOpenWebhookSettings,
}: CustomerWebhookLogsProps) {
  const { language, tr } = usePreferences();
  const { isOnline, getBlockedMessage } = useOffline();

  const [stateFilter, setStateFilter] = useState<'all' | 'delivered' | 'retrying' | 'failed'>('all');
  const [modeFilter, setModeFilter] = useState<'all' | 'live' | 'sandbox'>('all');
  const [dateFilter, setDateFilter] = useState('');

  const [resendingId, setResendingId] = useState<string | null>(null);
  const [resumingTest, setResumingTest] = useState(false);
  const [feedback, setFeedback] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    if (!feedback?.ok) return;
    const t = window.setTimeout(() => setFeedback(null), 5000);
    return () => window.clearTimeout(t);
  }, [feedback]);

  const extConfig = webhookConfig as ExtendedCustomerWebhookConfig | null;
  const isPaused = Boolean(usageState?.webhooksPaused || extConfig?.webhooksPaused);
  const pausedReason = usageState?.pausedReasonBn || extConfig?.webhooksPausedReasonBn;

  const logsWithMeta = useMemo(() => {
    return (webhookLogs as ExtendedCustomerWebhookLog[]).map((log) => {
      const derivedState: 'delivered' | 'retrying' | 'failed' =
        log.finalState === 'delivered' || log.finalState === 'retrying' || log.finalState === 'failed'
          ? log.finalState
          : log.ok
            ? 'delivered'
            : 'failed';
      const derivedMode: 'live' | 'sandbox' = log.mode === 'sandbox' ? 'sandbox' : 'live';
      const fallbackFailure =
        log.failureHintBn && log.failureHintEn
          ? { hintBn: log.failureHintBn, hintEn: log.failureHintEn }
          : classifyWebhookFailure({
              ok: Boolean(log.ok),
              httpStatus: log.httpStatus ?? null,
              errorMessage: log.errorMessage ?? null,
            });
      return {
        ...log,
        derivedState,
        derivedMode,
        hintText: language === 'en' ? fallbackFailure.hintEn : fallbackFailure.hintBn,
      };
    });
  }, [webhookLogs, language]);

  const filteredLogs = useMemo(() => {
    return logsWithMeta.filter((log) => {
      if (stateFilter !== 'all' && log.derivedState !== stateFilter) return false;
      if (modeFilter !== 'all' && log.derivedMode !== modeFilter) return false;
      if (dateFilter && log.createdAt && typeof log.createdAt.toDate === 'function') {
        const ymd = log.createdAt.toDate().toISOString().slice(0, 10);
        if (ymd !== dateFilter) return false;
      }
      return true;
    });
  }, [logsWithMeta, stateFilter, modeFilter, dateFilter]);

  const handleResend = async (logId: string) => {
    setFeedback(null);
    if (!isOnline) {
      setFeedback({ ok: false, text: getBlockedMessage() });
      return;
    }
    setResendingId(logId);
    try {
      const res = await resendCustomerWebhookLogApi(logId);
      setFeedback({ ok: res.delivered, text: res.messageBn });
    } catch (err) {
      setFeedback({
        ok: false,
        text:
          err instanceof Error
            ? err.message
            : tr('Webhook পুনরায় পাঠানো যায়নি।', 'Could not resend webhook.'),
      });
    } finally {
      setResendingId(null);
    }
  };

  const handleResumeByTest = async () => {
    setFeedback(null);
    if (!isOnline) {
      setFeedback({ ok: false, text: getBlockedMessage() });
      return;
    }
    setResumingTest(true);
    try {
      const res = await sendCustomerTestWebhook('live');
      setFeedback({ ok: res.delivered, text: res.messageBn });
    } catch (err) {
      setFeedback({
        ok: false,
        text:
          err instanceof Error
            ? err.message
            : tr('টেস্ট Webhook পাঠানো যায়নি।', 'Could not send test webhook.'),
      });
    } finally {
      setResumingTest(false);
    }
  };

  return (
    <div className="space-y-6" data-testid="customer-webhook-logs-page">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="space-y-0.5">
          <h1 className="text-2xl sm:text-3xl font-bold text-[#122622]">
            {tr('Webhook লগ', 'Webhook Delivery Logs')}
          </h1>
          <p className="text-xs sm:text-sm text-[#5A6A65]">
            {tr(
              'ব্যর্থ ডেলিভারি ইভেন্ট নিরাপদে পুনরায় পাঠান — এতে কোনো SMS পুনরায় যায় না বা ব্যালেন্স কাটে না।',
              'Safely resend failed webhook events — never re-sends SMS or deducts balance.'
            )}
          </p>
        </div>

        <button
          type="button"
          onClick={onOpenWebhookSettings}
          className="min-h-[42px] px-4 py-2 rounded-xl border border-[#D8D1C5] bg-white text-xs sm:text-sm font-semibold text-[#122622] inline-flex items-center gap-1.5 cursor-pointer"
        >
          <Settings className="w-4 h-4" />
          {tr('Webhook সেটিংস', 'Webhook Settings')}
        </button>
      </div>

      {isPaused && (
        <div
          role="alert"
          className="rounded-[16px] bg-[#FDF2F2] border border-[#F5C6C6] p-4 flex flex-wrap items-center justify-between gap-3 text-sm text-[#9B1C1C]"
        >
          <div className="flex items-start gap-2.5">
            <AlertTriangle className="w-5 h-5 shrink-0 mt-0.5" />
            <div>
              <div className="font-bold">
                {tr(
                  'আপনার লাইভ ডেলিভারি Webhook সাময়িকভাবে স্থগিত আছে',
                  'Your Live Delivery Webhooks Are Temporarily Paused'
                )}
              </div>
              {pausedReason && <p className="text-xs mt-0.5">{pausedReason}</p>}
            </div>
          </div>
          <button
            type="button"
            disabled={resumingTest}
            onClick={() => void handleResumeByTest()}
            className="min-h-[40px] px-3.5 py-2 rounded-xl bg-[#0E6B5C] text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
          >
            <Send className="w-3.5 h-3.5" />
            {resumingTest
              ? tr('পাঠানো হচ্ছে...', 'Sending...')
              : tr('টেস্ট Webhook পাঠিয়ে চালু করুন', 'Send Test Webhook to Resume')}
          </button>
        </div>
      )}

      {feedback && (
        <div
          role={feedback.ok ? 'status' : 'alert'}
          className={`rounded-xl px-4 py-3 text-sm border ${
            feedback.ok
              ? 'bg-[#EEF6F4] border-[#BBDAD3] text-[#0E6B5C]'
              : 'bg-[#FDF2F2] border-[#F5C6C6] text-[#9B1C1C]'
          }`}
        >
          {feedback.text}
        </div>
      )}

      {/* Filters */}
      <div className="card-surface p-4 border border-[#ECE5DA] flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap gap-1.5">
          {(
            [
              { id: 'all', label: tr('সব অবস্থা', 'All States') },
              { id: 'delivered', label: tr('সব ডেলিভার্ড', 'Delivered') },
              { id: 'retrying', label: tr('পুনঃচেষ্টায়', 'Retrying') },
              { id: 'failed', label: tr('ব্যর্থ হয়েছে', 'Failed') },
            ] as const
          ).map((f) => (
            <button
              key={f.id}
              type="button"
              onClick={() => setStateFilter(f.id)}
              className={`min-h-[36px] px-3 py-1 rounded-lg text-xs font-semibold border cursor-pointer ${
                stateFilter === f.id
                  ? 'brand-bg text-white border-[var(--brand-primary)]'
                  : 'bg-[#FAF6F0] text-[#4E5E59] border-[#E5DED3]'
              }`}
            >
              {f.label}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <select
            aria-label={tr('মোড ফিল্টার', 'Mode filter')}
            value={modeFilter}
            onChange={(e) => setModeFilter(e.target.value as 'all' | 'live' | 'sandbox')}
            className="min-h-[38px] px-3 rounded-lg border border-[#D8D1C5] bg-white text-xs font-semibold"
          >
            <option value="all">{tr('সব মোড', 'All Modes')}</option>
            <option value="live">{tr('লাইভ', 'Live')}</option>
            <option value="sandbox">{tr('স্যান্ডবক্স', 'Sandbox')}</option>
          </select>

          <input
            type="date"
            aria-label={tr('তারিখ ফিল্টার', 'Date filter')}
            value={dateFilter}
            onChange={(e) => setDateFilter(e.target.value)}
            className="min-h-[38px] px-3 rounded-lg border border-[#D8D1C5] bg-white text-xs tabular-nums"
          />
        </div>
      </div>

      {/* Log List */}
      {filteredLogs.length === 0 ? (
        <div className="card-surface p-8 border border-[#ECE5DA] text-center space-y-2">
          <Webhook className="w-8 h-8 text-[#5A6A65] mx-auto" />
          <p className="text-sm font-semibold text-[#122622]">
            {tr('কোনো Webhook লগ পাওয়া যায়নি', 'No matching webhook logs found')}
          </p>
        </div>
      ) : (
        <div className="space-y-3">
          {filteredLogs.map((log) => (
            <div
              key={log.id}
              data-testid={`webhook-log-card-${log.id}`}
              className="card-surface p-4 sm:p-5 border border-[#ECE5DA] space-y-3"
            >
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-xs sm:text-sm font-bold text-[#122622]">
                      {log.event}
                    </span>
                    <span
                      className={`px-2 py-0.5 rounded text-[10px] font-bold ${
                        log.derivedMode === 'sandbox'
                          ? 'bg-[#EEF6F4] text-[#0E6B5C]'
                          : 'bg-[#FFF3DC] text-[#8A5A00]'
                      }`}
                    >
                      {log.derivedMode === 'sandbox' ? 'SANDBOX' : 'LIVE'}
                    </span>
                    {log.isResend && (
                      <span className="px-2 py-0.5 rounded bg-[#FAF6F0] border border-[#D8D1C5] text-[10px] font-bold text-[#3B4B46]">
                        {tr('পুনরায় পাঠানো', 'Resent')}
                      </span>
                    )}
                    <span className="text-[11px] font-mono text-[#5A6A65] tabular-nums">
                      #{log.attempt}
                    </span>
                  </div>

                  <div className="flex flex-wrap gap-x-4 gap-y-1 text-[11px] font-mono text-[#5A6A65]">
                    <span>eventId: {log.eventId || log.id}</span>
                    {log.messageId && <span>msg: {log.messageId}</span>}
                    {typeof log.durationMs === 'number' && (
                      <span className="tabular-nums">{formatNumber(log.durationMs)} ms</span>
                    )}
                    <span className="tabular-nums">{formatDateTime(log.createdAt)}</span>
                  </div>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  {log.derivedState === 'delivered' ? (
                    <span className="inline-flex items-center gap-1 text-xs font-bold text-[#0E6B5C]">
                      <CheckCircle2 className="w-4 h-4" />
                      HTTP {log.httpStatus ?? 200}
                    </span>
                  ) : log.derivedState === 'retrying' ? (
                    <span className="inline-flex items-center gap-1 text-xs font-bold text-[#A66E0A]">
                      <Clock className="w-4 h-4" />
                      {tr('পুনঃচেষ্টায়', 'Retrying')}
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1 text-xs font-bold text-[#9B1C1C]">
                      <XCircle className="w-4 h-4" />
                      {log.httpStatus ? `HTTP ${log.httpStatus}` : tr('ব্যর্থ', 'Failed')}
                    </span>
                  )}

                  {log.derivedState === 'failed' && !log.ok && (
                    <button
                      type="button"
                      disabled={resendingId === log.id}
                      onClick={() => void handleResend(log.id)}
                      data-testid={`webhook-resend-btn-${log.id}`}
                      className="min-h-[38px] px-3 py-1.5 rounded-xl bg-[#0E6B5C] text-white text-xs font-semibold inline-flex items-center gap-1.5 hover:bg-[#0B564A] disabled:opacity-60 cursor-pointer"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 ${resendingId === log.id ? 'animate-spin' : ''}`} />
                      {resendingId === log.id
                        ? tr('পাঠানো হচ্ছে...', 'Resending...')
                        : tr('পুনরায় পাঠান', 'Resend')}
                    </button>
                  )}
                </div>
              </div>

              {log.hintText && !log.ok && (
                <div className="rounded-xl bg-[#FFF8EB] border border-[#F3D79B] px-3.5 py-2 text-xs text-[#7A4F00]">
                  <strong>{tr('কারণ ও সমাধান:', 'Cause & Fix:')} </strong>
                  {log.hintText}
                </div>
              )}

              {(log.maskedSignature || log.requestPreview || log.responsePreview) && (
                <div className="rounded-xl bg-[#FAF6F0] border border-[#E5DED3] px-3.5 py-2.5 space-y-1 text-[11px] font-mono text-[#4E5E59] overflow-x-auto">
                  {log.maskedSignature && (
                    <div>X-SendX-Signature: {log.maskedSignature}</div>
                  )}
                  {log.requestPreview && (
                    <div className="truncate">Payload: {log.requestPreview}</div>
                  )}
                  {log.responsePreview && <div>Response: {log.responsePreview}</div>}
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
