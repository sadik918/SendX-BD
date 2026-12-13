import React, { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  Clock,
  Info,
  Radio,
  RefreshCw,
  Server,
  Wrench,
} from 'lucide-react';
import {
  checkApiHealth,
  getFriendlyApiErrorMessage,
  type ApiHealthCheckResult,
} from '../config/apiConfig';
import { fetchPublicStatusApi } from '../services/prompt11Service';
import type { PublicStatusPayload } from '../types/models';
import { isStatusDataStale } from '../utils/prompt11Rules';
import { formatNumber } from '../utils/smsUtils';
import { useBrand } from './BrandContext';
import { BrandWordmark } from './BrandWordmark';
import { OfflineBanner, useOffline } from './OfflineContext';
import { QuickThemeLangControls } from './PreferenceControls';
import { usePreferences } from './PreferencesContext';

interface PublicStatusPageProps {
  onNavigateHome: () => void;
}

export function PublicStatusPage({ onNavigateHome }: PublicStatusPageProps) {
  const { branding } = useBrand();
  const { language, tr } = usePreferences();
  const { isOnline } = useOffline();

  const [status, setStatus] = useState<PublicStatusPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [healthCheck, setHealthCheck] = useState<ApiHealthCheckResult | null>(null);
  const [fetchError, setFetchError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const loadStatus = useCallback(async (isManual = false) => {
    if (isManual) setRefreshing(true);
    setFetchError(null);
    try {
      const health = await checkApiHealth(language);
      setHealthCheck(health);
      if (!health.ok) {
        setFetchError(health.errorMessage || getFriendlyApiErrorMessage(language));
        return;
      }
      const data = await fetchPublicStatusApi();
      setStatus(data);
    } catch {
      setHealthCheck({
        ok: false,
        time: null,
        httpStatus: null,
        errorMessage: getFriendlyApiErrorMessage(language),
      });
      setFetchError(getFriendlyApiErrorMessage(language));
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [language]);

  useEffect(() => {
    void loadStatus(false);
    const timer = setInterval(() => {
      if (navigator.onLine) {
        void loadStatus(false);
      }
    }, 60_000);
    return () => clearInterval(timer);
  }, [loadStatus]);

  const checkedAtMs = status?.checkedAtIso ? Date.parse(status.checkedAtIso) : null;
  const stale = !isOnline || isStatusDataStale(checkedAtMs, Date.now());

  const formatTimeLabel = (iso: string | null) => {
    if (!iso) return tr('এখনও কোনো তথ্য নেই', 'No activity yet');
    try {
      return new Date(iso).toLocaleString(language === 'en' ? 'en-US' : 'bn-BD', {
        dateStyle: 'medium',
        timeStyle: 'short',
      });
    } catch {
      return iso;
    }
  };

  const queueBandLabel = (band: PublicStatusPayload['queueWaitingBand']) => {
    if (band === '0') return tr('০ (কোনো অপেক্ষমাণ বার্তা নেই)', '0 (No queued messages)');
    if (band === '1–50') return tr('১–৫০ (স্বাভাবিক সারি)', '1–50 (Normal queue)');
    return tr('৫০+ (ব্যস্ত সারি)', '50+ (High queue)');
  };

  return (
    <div
      className="min-h-screen bg-[#FAF6F0] text-[#1A2421] flex flex-col"
      data-testid="public-status-page"
    >
      <header className="sticky top-0 z-20 h-16 bg-white/95 backdrop-blur-md border-b border-[#E8E2D9]">
        <div className="max-w-4xl mx-auto h-full px-4 sm:px-6 flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={onNavigateHome}
            className="inline-flex items-center gap-2 cursor-pointer"
            aria-label={tr('হোম পেজে ফিরুন', 'Return to home page')}
          >
            <BrandWordmark size="md" />
          </button>
          <div className="flex items-center gap-2">
            <QuickThemeLangControls compact />
            <button
              type="button"
              onClick={onNavigateHome}
              className="min-h-[40px] px-3 py-1.5 rounded-xl border border-[#D8D1C5] bg-white text-xs font-semibold text-[#122622] inline-flex items-center gap-1.5 cursor-pointer"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              {tr('হোম', 'Home')}
            </button>
          </div>
        </div>
      </header>

      <main className="flex-1 max-w-4xl w-full mx-auto px-4 sm:px-6 py-8 sm:py-10 space-y-6">
        <OfflineBanner />

        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="heading-bn text-2xl sm:text-3xl font-bold text-[#122622]">
              {tr('সিস্টেম স্ট্যাটাস', 'System Status')}
            </h1>
            {(status?.checkedAtIso || healthCheck?.time) && (
              <p className="text-xs text-[#5A6A65] mt-1 tabular-nums">
                {tr('সর্বশেষ যাচাই:', 'Last checked:')}{' '}
                {formatTimeLabel(status?.checkedAtIso || healthCheck?.time || null)}
              </p>
            )}
          </div>
          <button
            type="button"
            disabled={refreshing}
            onClick={() => void loadStatus(true)}
            className="min-h-[42px] px-4 py-2 rounded-xl border border-[#D8D1C5] bg-white text-sm font-semibold text-[#122622] inline-flex items-center gap-2 disabled:opacity-60 cursor-pointer"
          >
            <RefreshCw className={`w-4 h-4 ${refreshing ? 'animate-spin' : ''}`} />
            {tr('রিফ্রেশ করুন', 'Refresh')}
          </button>
        </div>

        {stale && !loading && (
          <div
            role="status"
            data-testid="status-stale-badge"
            className="rounded-[16px] bg-[#FFF8EB] border border-[#E9A426] px-4 py-3 flex items-center gap-2.5 text-sm text-[#7A4F00]"
          >
            <Clock className="w-4 h-4 shrink-0" />
            <span>
              {tr(
                'তথ্য পুরনো হতে পারে — সর্বশেষ অবস্থা জানতে রিফ্রেশ করুন।',
                'Data may be outdated — refresh to fetch the latest check.'
              )}
            </span>
          </div>
        )}

        {fetchError && (
          <div
            role="alert"
            className="rounded-[16px] bg-[#FDF2F2] border border-[#F5C6C6] px-4 py-3 text-sm text-[#9B1C1C]"
          >
            {fetchError}
          </div>
        )}

        {loading ? (
          <div className="card-surface p-8 border border-[#ECE5DA] text-center text-sm text-[#5A6A65] animate-pulse">
            {tr('স্ট্যাটাস যাচাই করা হচ্ছে...', 'Checking system status...')}
          </div>
        ) : status && !status.statusPagePublished ? (
          <div className="card-surface p-8 border border-[#ECE5DA] text-center space-y-3">
            <Info className="w-8 h-8 brand-text mx-auto" />
            <h2 className="text-lg font-bold text-[#122622]">
              {tr('পাবলিক স্ট্যাটাস পেজ সাময়িকভাবে বন্ধ আছে', 'Public Status Page Temporarily Hidden')}
            </h2>
            <p className="text-sm text-[#5A6A65]">
              {tr(
                'সিস্টেম মালিক বর্তমানে এই পেজটি পাবলিক প্রদর্শন থেকে বন্ধ রেখেছেন।',
                'The platform owner has temporarily disabled public display of this page.'
              )}
            </p>
          </div>
        ) : status ? (
          <>
            {/* Active Maintenance Banner */}
            {status.maintenance.enabled && (
              <div
                role="alert"
                data-testid="status-maintenance-active-banner"
                className="card-surface p-5 border-2 border-[#E9A426] bg-[#FFFDF8] flex items-start gap-3"
              >
                <Wrench className="w-6 h-6 text-[#C27803] shrink-0 mt-0.5" />
                <div className="space-y-1">
                  <div className="text-base font-bold text-[#7A4F00]">
                    {tr('সিস্টেম রক্ষণাবেক্ষণ চলছে', 'Maintenance In Progress')}
                  </div>
                  <p className="text-sm text-[#6B4A0D] leading-relaxed">
                    {language === 'en'
                      ? status.maintenance.messageEn
                      : status.maintenance.messageBn}
                  </p>
                  {status.maintenance.estimatedEndIso && (
                    <p className="text-xs text-[#7A4F00] font-semibold tabular-nums">
                      {tr('সম্ভাব্য সমাপ্তি:', 'Estimated completion:')}{' '}
                      {formatTimeLabel(status.maintenance.estimatedEndIso)}
                    </p>
                  )}
                </div>
              </div>
            )}

            {/* Planned Maintenance Banner */}
            {!status.maintenance.enabled &&
              status.plannedMaintenance.active &&
              (status.plannedMaintenance.bannerBn || status.plannedMaintenance.bannerEn) && (
                <div
                  role="status"
                  className="card-surface p-4 border border-[#CBE5DF] bg-[#EEF6F4] flex items-start gap-2.5 text-sm text-[#0A5247]"
                >
                  <Info className="w-5 h-5 shrink-0 mt-0.5" />
                  <p>
                    {language === 'en'
                      ? status.plannedMaintenance.bannerEn || status.plannedMaintenance.bannerBn
                      : status.plannedMaintenance.bannerBn || status.plannedMaintenance.bannerEn}
                  </p>
                </div>
              )}

            {/* Overall Health Summary Card */}
            <div
              className={`card-surface p-6 border-2 flex flex-wrap items-center justify-between gap-4 ${
                status.maintenance.enabled
                  ? 'border-[#E9A426]'
                  : status.websiteApiStatus === 'operational'
                    ? 'border-[#0E6B5C]/30'
                    : 'border-[#9B1C1C]/35'
              }`}
            >
              <div className="flex items-center gap-3.5">
                {status.maintenance.enabled ? (
                  <div className="w-12 h-12 rounded-2xl bg-[#FFF3DC] text-[#A66E0A] flex items-center justify-center shrink-0">
                    <Wrench className="w-6 h-6" />
                  </div>
                ) : status.websiteApiStatus === 'operational' ? (
                  <div className="w-12 h-12 rounded-2xl bg-[#EEF6F4] text-[#0E6B5C] flex items-center justify-center shrink-0">
                    <CheckCircle2 className="w-6 h-6" />
                  </div>
                ) : (
                  <div className="w-12 h-12 rounded-2xl bg-[#FDF2F2] text-[#9B1C1C] flex items-center justify-center shrink-0">
                    <AlertTriangle className="w-6 h-6" />
                  </div>
                )}
                <div>
                  <h2 className="text-lg sm:text-xl font-bold text-[#122622]">
                    {status.maintenance.enabled
                      ? tr('রক্ষণাবেক্ষণ মোড সক্রিয়', 'Maintenance Mode Active')
                      : status.websiteApiStatus === 'operational'
                        ? tr('ওয়েবসাইট ও API স্বাভাবিক আছে', 'Website & API Operational')
                        : tr('সার্ভিস আংশিক বিঘ্নিত', 'Service Partially Degraded')}
                  </h2>
                  <p className="text-xs text-[#5A6A65] mt-0.5">
                    {tr(
                      'বাস্তব সার্ভার ও ডেটাবেস যাচাই থেকে প্রাপ্ত সরাসরি অবস্থা',
                      'Live status derived from real server & database checks'
                    )}
                  </p>
                </div>
              </div>
              <span
                className={`px-3 py-1 rounded-full text-xs font-bold ${
                  status.maintenance.enabled
                    ? 'bg-[#FFF3DC] text-[#8A5A00]'
                    : status.websiteApiStatus === 'operational'
                      ? 'bg-[#EEF6F4] text-[#0E6B5C]'
                      : 'bg-[#FDF2F2] text-[#9B1C1C]'
                }`}
              >
                {status.maintenance.enabled
                  ? tr('রক্ষণাবেক্ষণ', 'Maintenance')
                  : status.websiteApiStatus === 'operational'
                    ? tr('সচল', 'Operational')
                    : tr('সমস্যা চিহ্নিত', 'Degraded')}
              </span>
            </div>

            {/* 3 Public Non-Sensitive Metrics */}
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              <div className="card-surface p-5 border border-[#ECE5DA] space-y-2">
                <div className="flex items-center gap-2 text-xs font-semibold text-[#5A6A65]">
                  <Server className="w-4 h-4 brand-text" />
                  <span>{tr('ওয়েবসাইট ও API', 'Website & API')}</span>
                </div>
                <div className="text-xl font-bold text-[#122622]">
                  {status.websiteApiStatus === 'operational'
                    ? tr('স্বাভাবিক', 'Operational')
                    : tr('বিঘ্নিত', 'Degraded')}
                </div>
              </div>

              <div className="card-surface p-5 border border-[#ECE5DA] space-y-2">
                <div className="flex items-center gap-2 text-xs font-semibold text-[#5A6A65]">
                  <Radio className="w-4 h-4 brand-text" />
                  <span>{tr('অনলাইন গেটওয়ে ফোন', 'Online Gateway Phones')}</span>
                </div>
                <div
                  data-testid="status-online-gateways"
                  className="text-2xl font-bold brand-text tabular-nums"
                >
                  {status.gatewayCountKnown === false ? '—' : formatNumber(status.onlineGatewayCount)}
                </div>
                <p className="text-xs text-[#5A6A65]">
                  {status.gatewayCountKnown === false
                    ? tr('লাইভ গেটওয়ে তথ্য এখনও যুক্ত হয়নি', 'Live gateway telemetry unavailable')
                    : status.onlineGatewayCount > 0
                      ? tr('সক্রিয় হার্টবিট রিপোর্ট করছে', 'Actively reporting heartbeat')
                      : tr('এই মুহূর্তে কোনো ফোন অনলাইন নেই', 'No gateway phone currently online')}
                </p>
              </div>

              <div className="card-surface p-5 border border-[#ECE5DA] space-y-2">
                <div className="flex items-center gap-2 text-xs font-semibold text-[#5A6A65]">
                  <Activity className="w-4 h-4 brand-text" />
                  <span>{tr('অপেক্ষমাণ SMS সারি', 'SMS Queue Band')}</span>
                </div>
                <div data-testid="status-queue-band" className="text-lg font-bold text-[#122622]">
                  {status.queueBandKnown === false
                    ? tr('তথ্য অনুপলব্ধ', 'Unavailable')
                    : queueBandLabel(status.queueWaitingBand)}
                </div>
                <p className="text-xs text-[#5A6A65] tabular-nums">
                  {tr('সর্বশেষ SMS পাঠানো:', 'Last SMS sent:')}{' '}
                  {formatTimeLabel(status.lastSmsSentAtIso)}
                </p>
              </div>
            </div>
          </>
        ) : null}
      </main>

      <footer className="border-t border-[#E8E2D9] bg-white py-5 px-4 text-center text-xs text-[#5A6A65]">
        <span data-no-translate="true">{branding.brandName}</span> ·{' '}
        {tr(
          'SMS গেটওয়ে ফোনের সাধারণ SIM নম্বর থেকে পাঠানো হয় — কোনো ব্র্যান্ড-নেম মাস্কিং নেই।',
          'SMS messages are delivered from the gateway phone’s regular SIM number — no brand-name masking.'
        )}
      </footer>
    </div>
  );
}
