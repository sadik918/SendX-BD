import React, { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Database,
  ExternalLink,
  HardDrive,
  Radio,
  RefreshCw,
  Server,
  Wrench,
} from 'lucide-react';
import {
  fetchAdminHealthApi,
  saveMaintenanceSettingsApi,
} from '../../services/prompt11Service';
import type { AdminHealthPayload, MaintenanceSettings } from '../../types/models';
import { buildTenantPrefixedPath } from '../../utils/portalRules';
import { formatNumber } from '../../utils/smsUtils';
import { useBrand } from '../BrandContext';
import { useOffline } from '../OfflineContext';
import { usePreferences } from '../PreferencesContext';

interface AdminHealthStatusProps {
  isOwner: boolean;
  onShowToast?: (msg: string, type?: 'success' | 'error') => void;
}

function formatUptime(sec: number): string {
  const days = Math.floor(sec / 86400);
  const hours = Math.floor((sec % 86400) / 3600);
  const mins = Math.floor((sec % 3600) / 60);
  if (days > 0) return `${days} দিন ${hours} ঘণ্টা ${mins} মি.`;
  if (hours > 0) return `${hours} ঘণ্টা ${mins} মি.`;
  return `${mins} মিনিট`;
}

export function AdminHealthStatus({ isOwner, onShowToast }: AdminHealthStatusProps) {
  const { tenantSlug } = useBrand();
  const { tr } = usePreferences();
  const { isOnline, getBlockedMessage } = useOffline();

  const [health, setHealth] = useState<AdminHealthPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Maintenance form (Owner only)
  const [maintDraft, setMaintDraft] = useState<MaintenanceSettings | null>(null);
  const [savingMaint, setSavingMaint] = useState(false);

  const loadHealth = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await fetchAdminHealthApi();
      setHealth(data);
      setMaintDraft(data.maintenance);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'সিস্টেম হেলথ লোড করা যায়নি।');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadHealth();
  }, [loadHealth]);

  const handleSaveMaintenance = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!maintDraft || !isOwner) return;
    if (!isOnline) {
      setError(getBlockedMessage());
      return;
    }
    setSavingMaint(true);
    setError(null);
    try {
      const res = await saveMaintenanceSettingsApi({
        enabled: maintDraft.enabled,
        messageBn: maintDraft.messageBn,
        messageEn: maintDraft.messageEn,
        estimatedEndIso: maintDraft.estimatedEndIso || null,
        plannedBannerActive: maintDraft.plannedBannerActive,
        plannedBannerBn: maintDraft.plannedBannerBn,
        plannedBannerEn: maintDraft.plannedBannerEn,
        statusPagePublished: maintDraft.statusPagePublished,
      });
      setMaintDraft(res.maintenance);
      onShowToast?.(res.message, 'success');
      await loadHealth();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'রক্ষণাবেক্ষণ সেটিংস সংরক্ষণ করা যায়নি।';
      setError(msg);
      onShowToast?.(msg, 'error');
    } finally {
      setSavingMaint(false);
    }
  };

  return (
    <div className="space-y-6" data-testid="admin-health-status-page">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl sm:text-3xl font-bold text-[#122622]">
          {tr('সিস্টেম হেলথ ও রক্ষণাবেক্ষণ', 'System Health & Maintenance')}
        </h1>
        <div className="flex items-center gap-2">
          <a
            href={buildTenantPrefixedPath('/status', tenantSlug)}
            target="_blank"
            rel="noopener noreferrer"
            className="min-h-[40px] px-3.5 py-2 rounded-xl border border-[#D8D1C5] bg-white text-xs font-semibold brand-text inline-flex items-center gap-1.5"
          >
            <span>{buildTenantPrefixedPath('/status', tenantSlug)}</span>
            <ExternalLink className="w-3.5 h-3.5" />
          </a>
          <button
            type="button"
            disabled={loading}
            onClick={() => void loadHealth()}
            className="min-h-[40px] px-3.5 py-2 rounded-xl border border-[#D8D1C5] bg-white text-xs font-semibold text-[#122622] inline-flex items-center gap-1.5 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            {tr('রিফ্রেশ', 'Refresh')}
          </button>
        </div>
      </div>

      {error && (
        <div
          role="alert"
          className="rounded-[16px] bg-[#FDF2F2] border border-[#F5C6C6] px-4 py-3 text-sm text-[#9B1C1C]"
        >
          {error}
        </div>
      )}

      {health && (
        <>
          {/* Live Health KPI Strip */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="card-surface p-4 border border-[#ECE5DA] space-y-1">
              <div className="flex items-center gap-1.5 text-xs text-[#5A6A65]">
                <Server className="w-4 h-4 brand-text" />
                <span>সার্ভার আপটাইম</span>
              </div>
              <div className="text-lg font-bold text-[#122622] tabular-nums">
                {formatUptime(health.uptimeSeconds)}
              </div>
            </div>

            <div className="card-surface p-4 border border-[#ECE5DA] space-y-1">
              <div className="flex items-center gap-1.5 text-xs text-[#5A6A65]">
                <Database className="w-4 h-4 brand-text" />
                <span>Firestore রিড / রাইট</span>
              </div>
              <div
                className={`text-lg font-bold tabular-nums ${
                  health.dbCheck.readOk && health.dbCheck.writeOk ? 'brand-text' : 'text-[#9B1C1C]'
                }`}
              >
                {health.dbCheck.readOk && health.dbCheck.writeOk
                  ? `সচল (${health.dbCheck.latencyMs ?? 0}ms)`
                  : 'সংযোগ ব্যর্থ'}
              </div>
            </div>

            <div className="card-surface p-4 border border-[#ECE5DA] space-y-1">
              <div className="flex items-center gap-1.5 text-xs text-[#5A6A65]">
                <Activity className="w-4 h-4 brand-text" />
                <span>কিউ ও সবচেয়ে পুরনো বার্তা</span>
              </div>
              <div className="text-lg font-bold text-[#122622] tabular-nums">
                {formatNumber(health.queueDepth)}টি
              </div>
              <div className="text-[11px] text-[#5A6A65] tabular-nums">
                {health.oldestWaitingAgeSec !== null
                  ? `সর্বোচ্চ অপেক্ষা: ${formatNumber(Math.floor(health.oldestWaitingAgeSec / 60))} মিনিট`
                  : 'অপেক্ষমাণ নেই'}
              </div>
            </div>

            <div className="card-surface p-4 border border-[#ECE5DA] space-y-1">
              <div className="flex items-center gap-1.5 text-xs text-[#5A6A65]">
                <AlertTriangle className="w-4 h-4 text-[#A66E0A]" />
                <span>আজ ব্যর্থতার হার / ওয়েবসুক</span>
              </div>
              <div className="text-lg font-bold text-[#122622] tabular-nums">
                {health.failedRateTodayPct ?? 0}% · {formatNumber(health.webhookFailuresToday)}
              </div>
              <div className="text-[11px] text-[#5A6A65] tabular-nums">
                আজ মোট: {formatNumber(health.totalTodayCount)} · ব্যর্থ:{' '}
                {formatNumber(health.failedTodayCount)}
              </div>
            </div>
          </div>

          {/* Gateway Phones Heartbeat Table */}
          <section className="card-surface p-5 border border-[#ECE5DA] space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Radio className="w-5 h-5 brand-text" />
                <h2 className="text-base font-bold text-[#122622]">
                  গেটওয়ে ফোন হার্টবিট অবস্থা
                </h2>
              </div>
              <span className="text-xs text-[#5A6A65] tabular-nums">
                মোট: {formatNumber(health.phones.length)}টি
              </span>
            </div>
            {health.phones.length === 0 ? (
              <p className="text-xs text-[#5A6A65]">কোনো গেটওয়ে ফোন যুক্ত নেই।</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-[#FAF6F0] text-[#4E5E59] border-b border-[#ECE5DA]">
                    <tr>
                      <th className="px-3 py-2 font-semibold">ডিভাইস</th>
                      <th className="px-3 py-2 font-semibold">অবস্থা</th>
                      <th className="px-3 py-2 font-semibold">সর্বশেষ হার্টবিট</th>
                      <th className="px-3 py-2 font-semibold text-right">বিরতি</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#F0EAE1]">
                    {health.phones.map((d) => (
                      <tr key={d.deviceId}>
                        <td data-no-translate="true" className="px-3 py-2.5 font-semibold text-[#122622]">
                          {d.deviceName}
                        </td>
                        <td className="px-3 py-2.5">
                          <span
                            className={`px-2 py-0.5 rounded-full font-bold ${
                              d.online
                                ? 'bg-[#EEF6F4] text-[#0E6B5C]'
                                : 'bg-[#F3EFE8] text-[#5A6A65]'
                            }`}
                          >
                            {d.online ? 'অনলাইন' : 'অফলাইন'}
                          </span>
                        </td>
                        <td className="px-3 py-2.5 text-[#5A6A65] tabular-nums">
                          {d.lastSeenIso ? new Date(d.lastSeenIso).toLocaleString('bn-BD') : 'কখনও নয়'}
                        </td>
                        <td className="px-3 py-2.5 text-right tabular-nums text-[#5A6A65]">
                          {d.paused ? 'বিরতিতে' : 'সক্রিয়'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          {/* Storage & Document Counts (Honest Unknown Bytes) + Backup Age */}
          <section className="card-surface p-5 border border-[#ECE5DA] space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <HardDrive className="w-5 h-5 brand-text" />
                <h2 className="text-base font-bold text-[#122622]">
                  স্টোরেজ ও ব্যাকআপ তথ্য
                </h2>
              </div>
              <span className="text-xs text-[#5A6A65] tabular-nums">
                ব্যাকআপ বয়স:{' '}
                <strong>
                  {health.backupAgeDays !== null
                    ? `${formatNumber(health.backupAgeDays)} দিন আগে`
                    : 'কখনও নেওয়া হয়নি'}
                </strong>
              </span>
            </div>

            <div className="rounded-xl bg-[#FAF6F0] border border-[#E8E2D9] px-4 py-3 text-xs text-[#4E5E59] flex flex-wrap items-center justify-between gap-2">
              <span>ডেটাবেস বাইট স্টোরেজ ব্যবহার (Firestore SDK থেকে সরাসরি জানা যায় না):</span>
              <strong className="text-[#122622]">{health.storageUsageEstimate}</strong>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
              {(
                [
                  ['users', 'ব্যবহারকারী'],
                  ['plans', 'প্ল্যান'],
                  ['messages', 'SMS রেকর্ড'],
                  ['contacts', 'কনট্যাক্ট'],
                ] as const
              ).map(([key, label]) => (
                <div
                  key={key}
                  className="rounded-xl bg-[#FAF6F0] border border-[#E8E2D9] p-3 text-center space-y-1"
                >
                  <div className="text-[#5A6A65]">{label}</div>
                  <div className="text-lg font-bold text-[#122622] tabular-nums">
                    {formatNumber(health.documentCounts[key] ?? 0)}
                  </div>
                </div>
              ))}
            </div>
          </section>
        </>
      )}

      {/* Owner-Only Maintenance Mode & Public Status Page Controls */}
      {isOwner && maintDraft && (
        <form
          onSubmit={handleSaveMaintenance}
          className="card-surface p-5 sm:p-6 border border-[#ECE5DA] space-y-5"
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <Wrench className="w-5 h-5 brand-text" />
              <h2 className="text-base sm:text-lg font-bold text-[#122622]">
                রক্ষণাবেক্ষণ মোড ও পাবলিক /status নিয়ন্ত্রণ
              </h2>
            </div>
            <label className="inline-flex items-center gap-2 text-sm font-bold text-[#9B1C1C] cursor-pointer">
              <input
                type="checkbox"
                checked={maintDraft.enabled}
                onChange={(e) =>
                  setMaintDraft((m) => (m ? { ...m, enabled: e.target.checked } : m))
                }
                data-testid="maintenance-mode-toggle"
                className="w-4 h-4 accent-[#9B1C1C]"
              />
              রক্ষণাবেক্ষণ মোড চালু
            </label>
          </div>

          <p className="text-xs text-[#5A6A65] leading-relaxed">
            রক্ষণাবেক্ষণ মোড চালু থাকলে নতুন পেমেন্ট, SMS পাঠানো ও নতুন ক্যাম্পেইন সাময়িকভাবে বন্ধ থাকবে, নির্ধারিত ক্যাম্পেইন বিরতিতে থাকবে এবং গেটওয়ে ফোন ও অ্যাডমিন প্যানেল সম্পূর্ণ সচল থাকবে।
          </p>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="space-y-1">
              <label className="block text-xs font-semibold text-[#3B4B46]">
                রক্ষণাবেক্ষণ বার্তা (বাংলা)
              </label>
              <textarea
                rows={2}
                value={maintDraft.messageBn}
                onChange={(e) =>
                  setMaintDraft((m) => (m ? { ...m, messageBn: e.target.value } : m))
                }
                className="w-full px-3 py-2 rounded-xl border border-[#D8D1C5] bg-white text-sm"
              />
            </div>

            <div className="space-y-1">
              <label className="block text-xs font-semibold text-[#3B4B46]">
                Maintenance Message (English)
              </label>
              <textarea
                rows={2}
                value={maintDraft.messageEn}
                onChange={(e) =>
                  setMaintDraft((m) => (m ? { ...m, messageEn: e.target.value } : m))
                }
                className="w-full px-3 py-2 rounded-xl border border-[#D8D1C5] bg-white text-sm"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 items-center">
            <div className="space-y-1">
              <label className="block text-xs font-semibold text-[#3B4B46]">
                সম্ভাব্য শেষ হওয়ার সময় (ঐচ্ছিক)
              </label>
              <input
                type="datetime-local"
                value={
                  maintDraft.estimatedEndIso
                    ? maintDraft.estimatedEndIso.slice(0, 16)
                    : ''
                }
                onChange={(e) =>
                  setMaintDraft((m) =>
                    m
                      ? {
                          ...m,
                          estimatedEndIso: e.target.value
                            ? new Date(e.target.value).toISOString()
                            : null,
                        }
                      : m
                  )
                }
                className="w-full min-h-[42px] px-3 rounded-xl border border-[#D8D1C5] bg-white text-sm"
              />
            </div>

            <label className="inline-flex items-center gap-2 text-sm font-semibold text-[#122622] pt-4 cursor-pointer">
              <input
                type="checkbox"
                checked={maintDraft.statusPagePublished}
                onChange={(e) =>
                  setMaintDraft((m) =>
                    m ? { ...m, statusPagePublished: e.target.checked } : m
                  )
                }
                className="w-4 h-4 accent-[#0E6B5C]"
              />
              পাবলিক /status পেজ প্রকাশিত রাখুন
            </label>
          </div>

          <div className="pt-3 border-t border-[#ECE5DA] space-y-3">
            <label className="inline-flex items-center gap-2 text-sm font-semibold text-[#122622] cursor-pointer">
              <input
                type="checkbox"
                checked={maintDraft.plannedBannerActive}
                onChange={(e) =>
                  setMaintDraft((m) =>
                    m ? { ...m, plannedBannerActive: e.target.checked } : m
                  )
                }
                className="w-4 h-4 accent-[#0E6B5C]"
              />
              আসন্ন পরিকল্পিত রক্ষণাবেক্ষণ ব্যানার দেখান
            </label>

            {maintDraft.plannedBannerActive && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <input
                  type="text"
                  value={maintDraft.plannedBannerBn}
                  onChange={(e) =>
                    setMaintDraft((m) => (m ? { ...m, plannedBannerBn: e.target.value } : m))
                  }
                  placeholder="বাংলা নোটিশ (যেমন: শুক্রবার রাত ২টায় ৩০ মিনিট আপডেট)"
                  className="w-full min-h-[42px] px-3 rounded-xl border border-[#D8D1C5] bg-white text-sm"
                />
                <input
                  type="text"
                  value={maintDraft.plannedBannerEn}
                  onChange={(e) =>
                    setMaintDraft((m) => (m ? { ...m, plannedBannerEn: e.target.value } : m))
                  }
                  placeholder="English notice (e.g. Scheduled 30-min update Friday 2 AM)"
                  className="w-full min-h-[42px] px-3 rounded-xl border border-[#D8D1C5] bg-white text-sm"
                />
              </div>
            )}
          </div>

          <div className="flex justify-end">
            <button
              type="submit"
              disabled={savingMaint || !isOnline}
              className="min-h-[44px] px-5 py-2 rounded-xl brand-bg text-white text-sm font-semibold inline-flex items-center gap-2 disabled:opacity-60 cursor-pointer"
            >
              <CheckCircle2 className="w-4 h-4" />
              {savingMaint ? 'সংরক্ষণ হচ্ছে...' : 'রক্ষণাবেক্ষণ সেটিংস সংরক্ষণ করুন'}
            </button>
          </div>
        </form>
      )}
    </div>
  );
}
