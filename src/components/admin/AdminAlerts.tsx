import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  Bell,
  CheckCheck,
  CheckCircle2,
  RefreshCw,
  SlidersHorizontal,
} from 'lucide-react';
import {
  evaluateOwnerAlertsApi,
  markAllOwnerAlertsReadApi,
  markOwnerAlertReadApi,
  saveOwnerAlertRulesApi,
} from '../../services/firestoreService';
import type {
  AdminActorSession,
  GatewayDeviceRecord,
  OwnerAlertRecord,
  OwnerAlertRuleSettings,
  OwnerAlertTargetTab,
} from '../../types/models';
import {
  buildLiveGatewayOfflineAlert,
  LIVE_GATEWAY_OFFLINE_ALERT_ID,
} from '../../utils/adminTabHelpers';
import { formatDateTime, formatNumber } from '../../utils/smsUtils';

interface AdminAlertsProps {
  actorSession?: AdminActorSession;
  alerts: OwnerAlertRecord[];
  rules: OwnerAlertRuleSettings;
  gatewayDevices?: GatewayDeviceRecord[];
  onNavigateTab: (tab: OwnerAlertTargetTab) => void;
  onShowToast?: (msg: string, type?: 'success' | 'error') => void;
}

const TARGET_TAB_LABELS: Record<OwnerAlertTargetTab, string> = {
  gateway: 'গেটওয়ে ফোন দেখুন',
  simstock: 'SIM স্টক দেখুন',
  reports: 'রিপোর্ট দেখুন',
  payments: 'পেমেন্ট দেখুন',
  licences: 'লাইসেন্স দেখুন',
  providers: 'প্রোভাইডার দেখুন',
  owner_campaigns: 'ক্যাম্পেইন দেখুন',
  abuse: 'অপব্যবহার সুরক্ষা দেখুন',
  support: 'সাপোর্ট টিকিট দেখুন',
  customers: 'গ্রাহক তালিকা দেখুন',
};

export function AdminAlerts({
  actorSession,
  alerts,
  rules,
  gatewayDevices = [],
  onNavigateTab,
  onShowToast,
}: AdminAlertsProps) {
  const isOwner = actorSession ? actorSession.isOwner : true;
  const [subTab, setSubTab] = useState<'active' | 'resolved' | 'rules'>('active');
  const [evaluating, setEvaluating] = useState(false);
  const [markingAll, setMarkingAll] = useState(false);
  const [savingRules, setSavingRules] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const [offlineMinutes, setOfflineMinutes] = useState(String(rules.offlineMinutesThreshold));
  const [failureThreshold, setFailureThreshold] = useState(String(rules.failureSpikePerHourThreshold));
  const [licenceDays, setLicenceDays] = useState(String(rules.licenceExpiryWarningDays));

  useEffect(() => {
    setOfflineMinutes(String(rules.offlineMinutesThreshold));
    setFailureThreshold(String(rules.failureSpikePerHourThreshold));
    setLicenceDays(String(rules.licenceExpiryWarningDays));
  }, [rules]);

  const liveGatewayAlert = buildLiveGatewayOfflineAlert(gatewayDevices, alerts);
  const activeAlerts = [
    ...(liveGatewayAlert ? [liveGatewayAlert] : []),
    ...alerts.filter((a) => a.status === 'active'),
  ];
  const resolvedAlerts = alerts.filter((a) => a.status === 'resolved');
  const persistableUnreadCount = alerts.filter((a) => a.status === 'active' && !a.isRead).length;

  const handleEvaluateNow = async () => {
    if (evaluating) return;
    setEvaluating(true);
    setFeedback(null);
    try {
      await evaluateOwnerAlertsApi();
      const okMsg = 'সর্বশেষ সিস্টেম অবস্থা যাচাই সম্পন্ন হয়েছে।';
      setFeedback({ type: 'ok', text: okMsg });
      onShowToast?.(okMsg, 'success');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'অ্যালার্ট যাচাই করতে সমস্যা হয়েছে।';
      setFeedback({ type: 'err', text: msg });
      onShowToast?.(msg, 'error');
    } finally {
      setEvaluating(false);
    }
  };

  const handleMarkAllRead = async () => {
    if (markingAll) return;
    setMarkingAll(true);
    try {
      await markAllOwnerAlertsReadApi();
      onShowToast?.('সব অ্যালার্ট পঠিত হিসেবে চিহ্নিত হয়েছে।', 'success');
    } catch (err) {
      onShowToast?.(
        err instanceof Error ? err.message : 'অ্যালার্ট আপডেট করা যায়নি।',
        'error'
      );
    } finally {
      setMarkingAll(false);
    }
  };

  const handleOpenAlertTarget = async (alert: OwnerAlertRecord) => {
    if (!alert.isRead && alert.id !== LIVE_GATEWAY_OFFLINE_ALERT_ID) {
      void markOwnerAlertReadApi(alert.id).catch(() => {});
    }
    onNavigateTab(alert.targetTab);
  };

  const handleSaveRules = async (e: React.FormEvent) => {
    e.preventDefault();
    if (savingRules) return;
    setSavingRules(true);
    setFeedback(null);
    try {
      const res = await saveOwnerAlertRulesApi({
        offlineMinutesThreshold: Math.max(1, Math.floor(Number(offlineMinutes) || 15)),
        failureSpikePerHourThreshold: Math.max(1, Math.floor(Number(failureThreshold) || 20)),
        licenceExpiryWarningDays: Math.max(1, Math.floor(Number(licenceDays) || 7)),
      });
      setFeedback({ type: 'ok', text: res.message });
      onShowToast?.(res.message, 'success');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'নিয়ম সংরক্ষণ করা যায়নি।';
      setFeedback({ type: 'err', text: msg });
      onShowToast?.(msg, 'error');
    } finally {
      setSavingRules(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl sm:text-3xl font-bold text-[#122622]">সিস্টেম অ্যালার্ট</h1>

        <div className="flex flex-wrap items-center gap-2">
          {persistableUnreadCount > 0 && (
            <button
              type="button"
              disabled={markingAll}
              onClick={() => void handleMarkAllRead()}
              className="min-h-[40px] px-3.5 py-2 rounded-xl border border-[#DFD8CC] bg-white text-xs font-semibold text-[#122622] inline-flex items-center gap-1.5 cursor-pointer"
            >
              <CheckCheck className="w-4 h-4 brand-text" />
              সব পঠিত ({formatNumber(persistableUnreadCount)})
            </button>
          )}
          <button
            type="button"
            disabled={evaluating}
            onClick={() => void handleEvaluateNow()}
            className="min-h-[40px] px-4 py-2 rounded-xl brand-bg text-white text-xs sm:text-sm font-semibold inline-flex items-center gap-1.5 disabled:opacity-60 cursor-pointer"
          >
            <RefreshCw className={`w-4 h-4 ${evaluating ? 'animate-spin' : ''}`} />
            {evaluating ? 'যাচাই হচ্ছে...' : 'এখনই যাচাই করুন'}
          </button>
        </div>
      </div>

      {feedback && (
        <div
          role="status"
          className={`rounded-[16px] p-4 text-sm font-medium border ${
            feedback.type === 'ok'
              ? 'bg-[#EEF6F4] border-[#C6E2DC] text-[#0E6B5C]'
              : 'bg-[#FDF2F2] border-[#F5C6C6] text-[#9B1C1C]'
          }`}
        >
          {feedback.text}
        </div>
      )}

      {/* Sub-navigation tabs */}
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          onClick={() => setSubTab('active')}
          className={`min-h-[40px] px-4 py-2 rounded-xl text-sm font-semibold cursor-pointer ${
            subTab === 'active'
              ? 'brand-bg text-white'
              : 'bg-white border border-[#ECE5DA] text-[#44544F]'
          }`}
        >
          সক্রিয় অ্যালার্ট ({formatNumber(activeAlerts.length)})
        </button>
        <button
          type="button"
          onClick={() => setSubTab('resolved')}
          className={`min-h-[40px] px-4 py-2 rounded-xl text-sm font-semibold cursor-pointer ${
            subTab === 'resolved'
              ? 'brand-bg text-white'
              : 'bg-white border border-[#ECE5DA] text-[#44544F]'
          }`}
        >
          সমাধান হওয়া ({formatNumber(resolvedAlerts.length)})
        </button>
        {isOwner && (
          <button
            type="button"
            onClick={() => setSubTab('rules')}
            className={`min-h-[40px] px-4 py-2 rounded-xl text-sm font-semibold inline-flex items-center gap-1.5 cursor-pointer ${
              subTab === 'rules'
                ? 'brand-bg text-white'
                : 'bg-white border border-[#ECE5DA] text-[#44544F]'
            }`}
          >
            <SlidersHorizontal className="w-4 h-4" />
            সতর্কতা নিয়ম
          </button>
        )}
      </div>

      {subTab === 'active' && (
        <>
          {activeAlerts.length === 0 ? (
            <div className="card-surface p-8 border border-[#ECE5DA] text-center space-y-2">
              <CheckCircle2 className="w-9 h-9 text-[#0E6B5C] mx-auto" />
              <p className="text-base font-bold text-[#122622]">সবকিছু স্বাভাবিক আছে</p>
              <p className="text-sm text-[#5A6A65]">
                এই মুহূর্তে কোনো সতর্কতা বা জরুরি অ্যালার্ট নেই।
              </p>
            </div>
          ) : (
            <div className="space-y-3">
              {activeAlerts.map((alert) => {
                const isCritical = alert.severity === 'critical';
                return (
                  <div
                    key={alert.id}
                    className={`card-surface p-4 sm:p-5 border-2 flex flex-col sm:flex-row sm:items-center justify-between gap-4 ${
                      isCritical
                        ? 'border-[#F5C6C6] bg-[#FFFBFB]'
                        : 'border-[#E9A426] bg-[#FFFDF7]'
                    }`}
                  >
                    <div className="flex items-start gap-3 min-w-0">
                      <AlertTriangle
                        className={`w-5 h-5 shrink-0 mt-0.5 ${
                          isCritical ? 'text-[#9B1C1C]' : 'text-[#A66E0A]'
                        }`}
                      />
                      <div className="space-y-1 min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-base font-bold text-[#122622]">
                            {alert.titleBn}
                          </span>
                          {!alert.isRead && (
                            <span className="px-2 py-0.5 rounded-md bg-[#9B1C1C] text-white text-[10px] font-bold">
                              নতুন
                            </span>
                          )}
                          <span
                            className={`px-2 py-0.5 rounded-md text-[11px] font-bold ${
                              isCritical
                                ? 'bg-[#FDF2F2] text-[#9B1C1C]'
                                : 'bg-[#FFF8EB] text-[#8A5A00]'
                            }`}
                          >
                            {isCritical ? 'জরুরি' : 'সতর্কতা'}
                          </span>
                        </div>
                        <p className="text-sm text-[#2A3A35] leading-relaxed">{alert.messageBn}</p>
                        <div className="text-xs text-[#6B7A75] tabular-nums">
                          {alert.id === LIVE_GATEWAY_OFFLINE_ALERT_ID
                            ? 'লাইভ অবস্থা · গেটওয়ে ফোন অনলাইন হলে স্বয়ংক্রিয়ভাবে সমাধান হবে'
                            : `সর্বশেষ আপডেট: ${formatDateTime(alert.updatedAt || alert.createdAt)}`}
                        </div>
                      </div>
                    </div>

                    <button
                      type="button"
                      onClick={() => void handleOpenAlertTarget(alert)}
                      className="min-h-[42px] px-4 py-2 rounded-xl bg-white border border-[#DFD8CC] text-xs font-bold brand-text hover:bg-[#FAF6F0] inline-flex items-center justify-center gap-1.5 shrink-0 cursor-pointer"
                    >
                      {TARGET_TAB_LABELS[alert.targetTab] || 'দেখুন'}
                      <ArrowRight className="w-3.5 h-3.5" />
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </>
      )}

      {subTab === 'resolved' && (
        <>
          {resolvedAlerts.length === 0 ? (
            <div className="card-surface p-8 border border-[#ECE5DA] text-center space-y-2">
              <Bell className="w-8 h-8 text-[#5A6A65] mx-auto" />
              <p className="text-base font-semibold text-[#122622]">সমাধান হওয়া কোনো অ্যালার্ট নেই</p>
            </div>
          ) : (
            <div className="space-y-3">
              {resolvedAlerts.map((alert) => (
                <div
                  key={alert.id}
                  className="card-surface p-4 border border-[#ECE5DA] flex flex-wrap items-center justify-between gap-3 opacity-80"
                >
                  <div className="space-y-1">
                    <div className="flex items-center gap-2">
                      <CheckCircle2 className="w-4 h-4 text-[#0E6B5C]" />
                      <span className="text-sm font-bold text-[#122622]">{alert.titleBn}</span>
                    </div>
                    <p className="text-xs text-[#4E5E59]">{alert.messageBn}</p>
                  </div>
                  <div className="text-xs text-[#5A6A65] tabular-nums">
                    সমাধান: {formatDateTime(alert.resolvedAt || alert.updatedAt)}
                  </div>
                </div>
              ))}
            </div>
          )}
        </>
      )}

      {isOwner && subTab === 'rules' && (
        <form
          onSubmit={(e) => void handleSaveRules(e)}
          className="card-surface p-5 sm:p-6 border border-[#ECE5DA] max-w-2xl space-y-5"
        >
          <h2 className="text-lg font-bold text-[#122622]">অ্যালার্ট ট্রিগার সীমা</h2>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div className="space-y-1.5">
              <label className="block text-sm font-semibold text-[#122622]">
                ফোন অফলাইন সীমা (মিনিট)
              </label>
              <input
                type="number"
                min={1}
                max={1440}
                value={offlineMinutes}
                onChange={(e) => setOfflineMinutes(e.target.value)}
                required
                className="w-full min-h-[44px] px-3.5 py-2 rounded-xl border border-[#DFD8CC] text-sm tabular-nums"
              />
            </div>

            <div className="space-y-1.5">
              <label className="block text-sm font-semibold text-[#122622]">
                ১ ঘণ্টায় ব্যর্থ SMS সীমা
              </label>
              <input
                type="number"
                min={1}
                max={10000}
                value={failureThreshold}
                onChange={(e) => setFailureThreshold(e.target.value)}
                required
                className="w-full min-h-[44px] px-3.5 py-2 rounded-xl border border-[#DFD8CC] text-sm tabular-nums"
              />
            </div>

            <div className="space-y-1.5">
              <label className="block text-sm font-semibold text-[#122622]">
                লাইসেন্স মেয়াদ সতর্কতা (দিন আগে)
              </label>
              <input
                type="number"
                min={1}
                max={90}
                value={licenceDays}
                onChange={(e) => setLicenceDays(e.target.value)}
                required
                className="w-full min-h-[44px] px-3.5 py-2 rounded-xl border border-[#DFD8CC] text-sm tabular-nums"
              />
            </div>
          </div>

          <div className="flex justify-end">
            <button
              type="submit"
              disabled={savingRules}
              className="min-h-[44px] px-5 py-2 rounded-xl brand-bg text-white text-sm font-semibold disabled:opacity-60 cursor-pointer"
            >
              {savingRules ? 'সংরক্ষণ হচ্ছে...' : 'নিয়ম সংরক্ষণ করুন'}
            </button>
          </div>
        </form>
      )}
    </div>
  );
}
