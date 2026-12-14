import React, { useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, CheckCircle2, Clock, FlaskConical, Play, XCircle } from 'lucide-react';
import type { CustomerSandboxUsageState } from '../../services/prompt12Service';
import type { SandboxMessageRecord } from '../../types/models';
import {
  resolveEffectiveSandboxStatus,
  SANDBOX_TEST_NUMBERS,
} from '../../utils/prompt12Rules';
import { formatDateTime, formatNumber } from '../../utils/smsUtils';
import { usePreferences } from '../PreferencesContext';

interface CustomerSandboxLogProps {
  messages: SandboxMessageRecord[];
  loading?: boolean;
  usageState: CustomerSandboxUsageState | null;
  onOpenPlayground: () => void;
}

function parseTimestampMs(raw: unknown): number | null {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) return raw;
  if (typeof raw === 'string' && raw.trim()) {
    const parsed = Date.parse(raw);
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }
  if (raw && typeof raw === 'object') {
    const obj = raw as { toMillis?: () => number; seconds?: number; _seconds?: number };
    if (typeof obj.toMillis === 'function') {
      const ms = obj.toMillis();
      if (Number.isFinite(ms) && ms > 0) return ms;
    }
    const secs = typeof obj.seconds === 'number' ? obj.seconds : obj._seconds;
    if (typeof secs === 'number' && Number.isFinite(secs) && secs > 0) {
      return secs * 1000;
    }
  }
  return null;
}

function getSandboxCreatedMs(
  msg: SandboxMessageRecord,
  firstSeenMap: Map<string, number>
): number {
  const explicit =
    parseTimestampMs(msg.createdAtMs) ?? parseTimestampMs(msg.createdAt);
  if (explicit !== null) return explicit;
  const cached = firstSeenMap.get(msg.id);
  if (cached !== undefined) return cached;
  const anchored = Date.now();
  firstSeenMap.set(msg.id, anchored);
  return anchored;
}

export function CustomerSandboxLog({
  messages,
  loading = false,
  usageState,
  onOpenPlayground,
}: CustomerSandboxLogProps) {
  const { language, tr } = usePreferences();
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const firstSeenAtMapRef = useRef<Map<string, number>>(new Map());

  const resolvedMessages = useMemo(() => {
    return messages.map((msg) => {
      const createdAtMs = getSandboxCreatedMs(msg, firstSeenAtMapRef.current);
      const effective = resolveEffectiveSandboxStatus({
        storedStatus: msg.status,
        testScenario: msg.testScenario,
        recipient: msg.recipient,
        createdAtMs,
        nowMs,
      });
      const failureReason =
        effective.status === 'failed'
          ? language === 'en'
            ? 'Simulated gateway failure (test number 01700000002)'
            : msg.failureReason || effective.failureReason
          : msg.failureReason;

      return {
        msg,
        createdAtMs,
        effectiveStatus: effective.status,
        effectiveFailureReason: failureReason,
      };
    });
  }, [messages, nowMs, language]);

  const hasInFlight = resolvedMessages.some(
    (row) => row.effectiveStatus === 'pending' || row.effectiveStatus === 'sent'
  );

  // Smoothly progress Pending -> Sent (~0.9s) -> Delivered / Failed (~2.2s) without reload
  useEffect(() => {
    if (!hasInFlight) return;
    const timer = window.setInterval(() => {
      setNowMs(Date.now());
    }, 450);
    return () => window.clearInterval(timer);
  }, [hasInFlight]);

  return (
    <div className="space-y-6" data-testid="customer-sandbox-log-page">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="space-y-0.5">
          <h1 className="text-2xl sm:text-3xl font-bold text-[#122622]">
            {tr('স্যান্ডবক্স লগ', 'Sandbox Logs')}
          </h1>
          <p className="text-xs sm:text-sm text-[#5A6A65]">
            {tr(
              'এই লগ সম্পূর্ণ বিচ্ছিন্ন — কোনো আসল SMS যায়নি এবং কোনো ব্যালেন্স কাটেনি।',
              'Isolated sandbox simulation logs — zero real SMS sent, zero live balance charged.'
            )}
          </p>
        </div>

        <button
          type="button"
          onClick={onOpenPlayground}
          className="min-h-[44px] px-4 py-2 rounded-xl brand-bg text-white text-sm font-semibold inline-flex items-center gap-2 cursor-pointer"
        >
          <Play className="w-4 h-4" />
          {tr('API টেস্ট করুন', 'Test in Playground')}
        </button>
      </div>

      {usageState?.sandboxDisabledByAdmin && (
        <div
          role="alert"
          className="rounded-[16px] bg-[#FDF2F2] border border-[#F5C6C6] p-4 flex items-start gap-3 text-sm text-[#9B1C1C]"
        >
          <AlertTriangle className="w-5 h-5 shrink-0 mt-0.5" />
          <div>
            <div className="font-bold">
              {tr('স্যান্ডবক্স টেস্ট সুবিধা সাময়িকভাবে বন্ধ আছে', 'Sandbox Access Temporarily Disabled')}
            </div>
            {usageState.sandboxDisabledReasonBn && (
              <p className="text-xs mt-1">{usageState.sandboxDisabledReasonBn}</p>
            )}
          </div>
        </div>
      )}

      {/* Documented Sandbox Test Numbers Quick Card */}
      <section className="card-surface p-5 border border-[#ECE5DA] space-y-3">
        <div className="flex items-center gap-2 text-sm font-bold text-[#122622]">
          <FlaskConical className="w-4 h-4 brand-text" />
          <span>{tr('ডকুমেন্টেড স্যান্ডবক্স টেস্ট নম্বরসমূহ', 'Documented Sandbox Test Numbers')}</span>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
          {SANDBOX_TEST_NUMBERS.map((t) => (
            <div key={t.number} className="rounded-xl bg-[#FAF6F0] border border-[#E5DED3] p-3.5 space-y-1">
              <div className="font-mono text-sm font-bold text-[#122622] tabular-nums">{t.number}</div>
              <div className="text-xs font-bold brand-text">
                {language === 'en' ? t.labelEn : t.labelBn}
              </div>
              <p className="text-xs text-[#4E5E59]">
                {language === 'en' ? t.outcomeEn : t.outcomeBn}
              </p>
            </div>
          ))}
        </div>
      </section>

      {/* Sandbox Messages List */}
      <section className="card-surface border border-[#ECE5DA] overflow-hidden">
        <div className="px-5 py-3.5 border-b border-[#ECE5DA] flex items-center justify-between gap-2 bg-[#FAF6F0]">
          <span className="text-sm font-bold text-[#122622]">
            {tr('স্যান্ডবক্স টেস্ট SMS ইতিহাস', 'Sandbox Test SMS History')}
          </span>
          <span className="text-xs font-semibold text-[#5A6A65] tabular-nums">
            {loading && messages.length === 0
              ? tr('লোড হচ্ছে...', 'Loading...')
              : language === 'en'
                ? `${formatNumber(messages.length)} entries`
                : `${formatNumber(messages.length)}টি`}
          </span>
        </div>

        {loading && messages.length === 0 ? (
          <div className="p-5 space-y-3" data-testid="sandbox-log-loading-skeleton">
            {[0, 1, 2].map((i) => (
              <div
                key={i}
                className="grid grid-cols-12 gap-3 items-center py-2.5 border-b border-[#F0EAE1] last:border-b-0"
              >
                <div className="col-span-3 h-4 rounded bg-[#ECE5DA] animate-pulse" />
                <div className="col-span-4 h-4 rounded bg-[#F0EAE1] animate-pulse" />
                <div className="col-span-1 h-4 rounded bg-[#ECE5DA] animate-pulse" />
                <div className="col-span-2 h-4 rounded bg-[#ECE5DA] animate-pulse" />
                <div className="col-span-2 h-4 rounded bg-[#F0EAE1] animate-pulse" />
              </div>
            ))}
          </div>
        ) : resolvedMessages.length === 0 ? (
          <div className="p-8 text-center text-sm text-[#5A6A65]">
            {tr(
              'এখনও কোনো স্যান্ডবক্স টেস্ট SMS পাঠানো হয়নি।',
              'No sandbox test SMS recorded yet.'
            )}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs sm:text-sm">
              <thead className="bg-[#FAF6F0] text-[#4E5E59] border-b border-[#ECE5DA]">
                <tr>
                  <th className="px-4 py-3 font-semibold">{tr('নম্বর', 'Recipient')}</th>
                  <th className="px-4 py-3 font-semibold">{tr('বার্তা', 'Message')}</th>
                  <th className="px-4 py-3 font-semibold text-right">{tr('পার্ট', 'Parts')}</th>
                  <th className="px-4 py-3 font-semibold">{tr('অবস্থা', 'Status')}</th>
                  <th className="px-4 py-3 font-semibold">{tr('সময়', 'Time')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#F0EAE1]">
                {resolvedMessages.map(({ msg, createdAtMs, effectiveStatus, effectiveFailureReason }) => (
                  <tr key={msg.id} className="align-top">
                    <td className="px-4 py-3 whitespace-nowrap">
                      <div className="font-mono text-xs font-bold text-[#122622] tabular-nums">
                        {msg.recipient}
                      </div>
                      <div className="font-mono text-[10px] text-[#6B7A75]">{msg.id}</div>
                    </td>
                    <td className="px-4 py-3 max-w-xs break-words">
                      <div data-no-translate="true" className="text-xs text-[#2A3A35]">
                        {msg.text}
                      </div>
                      {effectiveFailureReason && (
                        <div className="text-[11px] text-[#9B1C1C] mt-1">
                          {effectiveFailureReason}
                        </div>
                      )}
                    </td>
                    <td className="px-4 py-3 text-right font-semibold tabular-nums">
                      {formatNumber(msg.parts)}
                    </td>
                    <td className="px-4 py-3 whitespace-nowrap">
                      {effectiveStatus === 'delivered' ? (
                        <span className="inline-flex items-center gap-1 text-xs font-bold text-[#0E6B5C]">
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          {tr('ডেলিভার্ড (টেস্ট)', 'Delivered (Test)')}
                        </span>
                      ) : effectiveStatus === 'failed' ? (
                        <span className="inline-flex items-center gap-1 text-xs font-bold text-[#9B1C1C]">
                          <XCircle className="w-3.5 h-3.5" />
                          {tr('ব্যর্থ (টেস্ট)', 'Failed (Test)')}
                        </span>
                      ) : effectiveStatus === 'sent' ? (
                        <span className="inline-flex items-center gap-1 text-xs font-bold text-[#0E6B5C]">
                          <Clock className="w-3.5 h-3.5" />
                          {tr('পাঠানো (টেস্ট)', 'Sent (Test)')}
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 text-xs font-bold text-[#A66E0A]">
                          <Clock className="w-3.5 h-3.5" />
                          {tr('অপেক্ষমাণ', 'Pending')}
                        </span>
                      )}
                    </td>
                    <td className="px-4 py-3 text-xs text-[#5A6A65] tabular-nums whitespace-nowrap">
                      {formatDateTime(
                        msg.deliveredAtMs
                          ? new Date(msg.deliveredAtMs)
                          : msg.failedAtMs
                            ? new Date(msg.failedAtMs)
                            : msg.sentAtMs
                              ? new Date(msg.sentAtMs)
                              : msg.createdAt || new Date(createdAtMs)
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
