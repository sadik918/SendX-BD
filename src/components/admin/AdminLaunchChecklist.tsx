import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Circle,
  RefreshCw,
  Rocket,
} from 'lucide-react';
import {
  fetchLaunchChecklistApi,
  type LaunchChecklistApiResponse,
} from '../../services/prompt11Service';
import { checkPaymentConfiguredFromFirestore } from '../../services/firestoreService';
import type {
  GatewayDeviceRecord,
  PlanRecord,
  PublicSettings,
  SimStockEntry,
  SmsMessageRecord,
} from '../../types/models';
import { buildClientLaunchChecklist } from '../../utils/adminTabHelpers';
import type { AdminTabId } from '../../utils/portalRules';
import { formatNumber } from '../../utils/smsUtils';

interface AdminLaunchChecklistProps {
  onNavigateTab: (tab: AdminTabId) => void;
  plans: PlanRecord[];
  gatewayDevices: GatewayDeviceRecord[];
  simStockEntries: SimStockEntry[];
  messages: SmsMessageRecord[];
  publicSettings: PublicSettings;
  isSingleUser?: boolean;
}

export function AdminLaunchChecklist({
  onNavigateTab,
  plans,
  gatewayDevices,
  simStockEntries,
  messages,
  publicSettings,
  isSingleUser = false,
}: AdminLaunchChecklistProps) {
  const [serverData, setServerData] = useState<LaunchChecklistApiResponse | null>(null);
  const [paymentConfigured, setPaymentConfigured] = useState<boolean | null>(null);
  const [loading, setLoading] = useState(true);
  const [serverError, setServerError] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const load = useCallback(async () => {
    setLoading(true);
    setServerError(null);
    setNowMs(Date.now());

    const [firestorePayCheck, apiResult] = await Promise.allSettled([
      checkPaymentConfiguredFromFirestore(),
      fetchLaunchChecklistApi(),
    ]);

    if (firestorePayCheck.status === 'fulfilled') {
      setPaymentConfigured(firestorePayCheck.value);
    }

    if (
      apiResult.status === 'fulfilled' &&
      apiResult.value &&
      apiResult.value.checklist &&
      Array.isArray(apiResult.value.checklist.items)
    ) {
      setServerData(apiResult.value);
      setServerError(null);
    } else {
      setServerData(null);
      const reason = apiResult.status === 'rejected' ? apiResult.reason : null;
      const msg =
        reason instanceof Error && reason.message.trim()
          ? reason.message
          : 'সার্ভার থেকে অতিরিক্ত চেকলিস্ট যাচাই করা যায়নি।';
      setServerError(msg);
    }
    setLoading(false);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const clientChecklist = useMemo(
    () =>
      buildClientLaunchChecklist({
        plans,
        gatewayDevices,
        paymentConfigured,
        simStockEntries,
        messages,
        publicSettings,
        isSingleUser,
        nowMs,
      }),
    [plans, gatewayDevices, paymentConfigured, simStockEntries, messages, publicSettings, isSingleUser, nowMs]
  );

  // Use server checks if available; otherwise always render real Firestore-derived checklist (NEVER return null)
  const useServer = Boolean(serverData && serverData.checklist.items.length > 0);
  const totalCount = useServer ? serverData!.checklist.totalCount : clientChecklist.totalCount;
  const completedCount = useServer
    ? serverData!.checklist.completedCount
    : clientChecklist.completedCount;
  const percentComplete =
    totalCount > 0 ? Math.round((completedCount / totalCount) * 100) : 0;
  const allReady = totalCount > 0 && completedCount === totalCount;

  return (
    <section
      data-testid="admin-launch-checklist"
      className="card-surface p-5 sm:p-6 border border-[#ECE5DA] space-y-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <div className="w-9 h-9 rounded-xl brand-soft-bg brand-text flex items-center justify-center shrink-0">
            <Rocket className="w-5 h-5" />
          </div>
          <div>
            <h2 className="text-base sm:text-lg font-bold text-[#122622]">
              লঞ্চ চেকলিস্ট
            </h2>
            <p className="text-xs text-[#5A6A65] tabular-nums">
              {allReady
                ? 'সব গুরুত্বপূর্ণ ধাপ সম্পন্ন হয়েছে — সিস্টেম লাইভ চালানোর জন্য প্রস্তুত।'
                : `${formatNumber(completedCount)} / ${formatNumber(totalCount)} টি ধাপ সম্পন্ন (${formatNumber(percentComplete)}%)`}
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={() => void load()}
          disabled={loading}
          className="min-h-[38px] px-3 py-1.5 rounded-xl border border-[#DDD5C7] bg-white hover:bg-[#FAF6F0] text-xs font-semibold text-[#2A3A35] inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          রিফ্রেশ
        </button>
      </div>

      {/* Progress Bar */}
      <div className="w-full h-2 rounded-full bg-[#EFE9DF] overflow-hidden">
        <div
          className={`h-full rounded-full transition-all duration-300 ${
            allReady ? 'brand-bg' : 'bg-[#E9A426]'
          }`}
          style={{ width: `${Math.min(100, Math.max(0, percentComplete))}%` }}
        />
      </div>

      {/* Honest Server Sync Notice with Retry (still renders live Firestore checklist below) */}
      {serverError && !useServer && (
        <div
          role="status"
          data-testid="launch-checklist-sync-notice"
          className="rounded-xl bg-[#FFF8EB] border border-[#F3D79B] px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs text-[#7A4F00]"
        >
          <div className="flex items-start gap-2 min-w-0">
            <AlertTriangle className="w-4 h-4 text-[#E9A426] shrink-0 mt-0.5" />
            <span className="leading-relaxed">
              সার্ভার চেকলিস্ট API উপলব্ধ না থাকায় লাইভ Firestore ডেটা থেকে অবস্থা দেখানো হচ্ছে ({serverError})।
            </span>
          </div>
          <button
            type="button"
            onClick={() => void load()}
            disabled={loading}
            className="text-xs font-bold underline underline-offset-2 shrink-0 cursor-pointer"
          >
            আবার চেষ্টা করুন
          </button>
        </div>
      )}

      {/* Checklist Items */}
      {useServer && serverData ? (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          {serverData.checklist.items.map((item) => (
            <div
              key={item.id}
              data-testid={`launch-check-${item.id}`}
              className={`rounded-xl border p-3.5 flex items-start justify-between gap-3 ${
                item.done
                  ? 'bg-[#FAF6F0]/70 border-[#E5DED3]'
                  : 'bg-white border-[#E9A426]/50'
              }`}
            >
              <div className="flex items-start gap-2.5 min-w-0">
                {item.done ? (
                  <CheckCircle2 className="w-4 h-4 brand-text shrink-0 mt-0.5" />
                ) : (
                  <Circle className="w-4 h-4 text-[#E9A426] shrink-0 mt-0.5" />
                )}
                <div className="min-w-0 space-y-0.5">
                  <div className="text-sm font-bold text-[#122622]">{item.labelBn}</div>
                  <div className="text-xs text-[#5A6A65] leading-relaxed">
                    {item.done ? 'সম্পন্ন হয়েছে' : 'বাকি আছে — নিচের বাটনে গিয়ে সেটআপ করুন'}
                  </div>
                </div>
              </div>
              {item.targetTab && (
                <button
                  type="button"
                  onClick={() => onNavigateTab(item.targetTab as AdminTabId)}
                  className={`min-h-[34px] px-2.5 py-1 rounded-lg text-xs font-semibold inline-flex items-center gap-1 shrink-0 cursor-pointer ${
                    item.done
                      ? 'border border-[#D8D1C5] text-[#4E5E59] hover:bg-[#FAF6F0]'
                      : 'brand-bg text-white hover:opacity-95'
                  }`}
                >
                  <span>{item.done ? 'দেখুন' : 'ঠিক করুন'}</span>
                  <ArrowRight className="w-3 h-3" />
                </button>
              )}
            </div>
          ))}
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          {clientChecklist.items.map((item) => (
            <div
              key={item.id}
              data-testid={`launch-check-${item.id}`}
              className={`rounded-xl border p-3.5 flex items-start justify-between gap-3 ${
                item.done
                  ? 'bg-[#FAF6F0]/70 border-[#E5DED3]'
                  : 'bg-white border-[#E9A426]/50'
              }`}
            >
              <div className="flex items-start gap-2.5 min-w-0">
                {item.done ? (
                  <CheckCircle2 className="w-4 h-4 brand-text shrink-0 mt-0.5" />
                ) : (
                  <Circle className="w-4 h-4 text-[#E9A426] shrink-0 mt-0.5" />
                )}
                <div className="min-w-0 space-y-0.5">
                  <div className="text-sm font-bold text-[#122622]">{item.titleBn}</div>
                  <div className="text-xs text-[#5A6A65] leading-relaxed">{item.detailBn}</div>
                </div>
              </div>
              <button
                type="button"
                onClick={() => onNavigateTab(item.actionTab)}
                className={`min-h-[34px] px-2.5 py-1 rounded-lg text-xs font-semibold inline-flex items-center gap-1 shrink-0 cursor-pointer ${
                  item.done
                    ? 'border border-[#D8D1C5] text-[#4E5E59] hover:bg-[#FAF6F0]'
                    : 'brand-bg text-white hover:opacity-95'
                }`}
              >
                <span>{item.actionLabelBn}</span>
                <ArrowRight className="w-3 h-3" />
              </button>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
