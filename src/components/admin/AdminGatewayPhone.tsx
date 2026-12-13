import React, { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import {
  AlertTriangle,
  Check,
  Clock,
  Copy,
  KeyRound,
  Lock,
  Pause,
  Play,
  Plus,
  Radio,
  RefreshCw,
  RotateCcw,
  Send,
  Smartphone,
  Trash2,
  Unplug,
  Wifi,
  WifiOff,
  X,
} from 'lucide-react';
import {
  adminDisconnectGatewayApi,
  adminDismissGatewayAlertApi,
  adminSetGatewayPausedApi,
  PairingApiError,
  requestPairingCode,
  resendGatewayRemoteCommand,
  sendGatewayRemoteCommand,
  type GeneratedPairingCodeResult,
} from '../../services/firestoreService';
import {
  buildPairingApiErrorPresentation,
  copyTextWithFallback,
  formatRelativeLastSeenBn,
  type PairingErrorPresentation,
} from '../../utils/adminTabHelpers';
import type {
  AdminActorSession,
  GatewayAlertRecord,
  GatewayDeviceRecord,
  GatewayRemoteCommandRecord,
  SimAlertSettings,
} from '../../types/models';
import { getTodayDateKey, isDeviceOnline } from '../../utils/gatewayRules';
import {
  getEffectiveRemoteCommandStatus,
  getLicenceStatusLabelBn,
  getRemoteCommandStatusLabelBn,
  getRemoteCommandTypeLabelBn,
  type RemoteCommandStatus,
  type RemoteCommandType,
} from '../../utils/prompt04Rules';
import {
  canActorPerformPermission,
  createOwnerActorSession,
} from '../../utils/prompt09Rules';
import { formatDateTime, formatNumber, validateBdPhone } from '../../utils/smsUtils';
import { Modal } from '../Modal';
import { useOffline } from '../OfflineContext';

interface AdminGatewayPhoneProps {
  adminUid: string;
  actorSession?: AdminActorSession;
  devices: GatewayDeviceRecord[];
  alerts: GatewayAlertRecord[];
  alertSettings: SimAlertSettings;
  commands: GatewayRemoteCommandRecord[];
  onShowToast?: (msg: string, type?: 'success' | 'error') => void;
}

function formatCountdown(remainingMs: number): string {
  const totalSec = Math.max(0, Math.ceil(remainingMs / 1000));
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

function statusColorClass(status: RemoteCommandStatus): string {
  switch (status) {
    case 'completed':
      return 'text-[#0E6B5C]';
    case 'sent':
      return 'text-[#1E3A5F]';
    case 'timed_out':
      return 'text-[#9B1C1C]';
    default:
      return 'text-[#A66E0A]';
  }
}

export function AdminGatewayPhone({
  adminUid,
  actorSession = createOwnerActorSession(),
  devices,
  alerts,
  alertSettings,
  commands,
  onShowToast,
}: AdminGatewayPhoneProps) {
  const { isOnline, getBlockedMessage } = useOffline();
  const canPairDisconnect = canActorPerformPermission(actorSession, 'pairDisconnectPhone');
  const canRemoteControl = canActorPerformPermission(actorSession, 'remotePhoneCommands');

  const [nowMs, setNowMs] = useState(() => Date.now());
  const [pairModalOpen, setPairModalOpen] = useState(false);
  const [pairingData, setPairingData] = useState<GeneratedPairingCodeResult | null>(null);
  const [qrImageUrl, setQrImageUrl] = useState<string | null>(null);
  const [generating, setGenerating] = useState(false);
  const [pairError, setPairError] = useState<PairingErrorPresentation | null>(null);
  const [copiedCode, setCopiedCode] = useState(false);
  const [copiedServerUrl, setCopiedServerUrl] = useState(false);

  const [busyDeviceId, setBusyDeviceId] = useState<string | null>(null);
  const [busyRemoteKey, setBusyRemoteKey] = useState<string | null>(null);
  const [disconnectTarget, setDisconnectTarget] = useState<GatewayDeviceRecord | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionSuccess, setActionSuccess] = useState<string | null>(null);

  // Test SMS popup (also reused when resending a timed-out test_sms command)
  const [testSmsTarget, setTestSmsTarget] = useState<{
    device: GatewayDeviceRecord;
    resendFromCommandId?: string;
  } | null>(null);
  const [testSmsPhone, setTestSmsPhone] = useState('');
  const [testSmsError, setTestSmsError] = useState<string | null>(null);
  const [testSmsSubmitting, setTestSmsSubmitting] = useState(false);

  // Render QR in the browser whenever qrPayload updates
  useEffect(() => {
    let active = true;
    if (!pairingData) {
      setQrImageUrl(null);
      return;
    }
    const payload = pairingData.qrPayload?.trim();
    if (!payload) {
      setQrImageUrl(pairingData.qrDataUrl ?? null);
      return;
    }
    void QRCode.toDataURL(payload, {
      width: 240,
      margin: 2,
      color: { dark: '#122622', light: '#FFFFFF' },
    })
      .then((dataUrl) => {
        if (active) setQrImageUrl(dataUrl);
      })
      .catch(() => {
        if (active) setQrImageUrl(pairingData.qrDataUrl ?? null);
      });
    return () => {
      active = false;
    };
  }, [pairingData]);

  // Tick every second while pairing modal is open, or every 30s for live online/offline & command timeout status
  useEffect(() => {
    const interval = setInterval(
      () => setNowMs(Date.now()),
      pairModalOpen && pairingData ? 1000 : 30000
    );
    return () => clearInterval(interval);
  }, [pairModalOpen, pairingData]);

  const handleGeneratePairingCode = async () => {
    if (generating) return;
    if (!isOnline) {
      const msg = getBlockedMessage();
      setActionError(msg);
      onShowToast?.(msg, 'error');
      return;
    }
    setPairModalOpen(true);
    setGenerating(true);
    setPairError(null);
    setCopiedCode(false);
    setCopiedServerUrl(false);
    try {
      const result = await requestPairingCode(adminUid);
      setPairingData(result);
      setNowMs(Date.now());
      onShowToast?.('পেয়ারিং কোড তৈরি হয়েছে (মেয়াদ ১০ মিনিট)।', 'success');
    } catch (err) {
      const pres =
        err instanceof PairingApiError
          ? err.presentation
          : buildPairingApiErrorPresentation({ fallbackError: err });
      setPairError(pres);
      onShowToast?.(pres.messageBn, 'error');
    } finally {
      setGenerating(false);
    }
  };

  const handleCopyCode = async () => {
    if (!pairingData) return;
    const ok = await copyTextWithFallback(pairingData.code);
    if (ok) {
      setCopiedCode(true);
      onShowToast?.('পেয়ারিং কোড কপি হয়েছে।', 'success');
      setTimeout(() => setCopiedCode(false), 2000);
    }
  };

  const handleCopyServerUrl = async () => {
    if (!pairingData?.serverUrl) return;
    const ok = await copyTextWithFallback(pairingData.serverUrl);
    if (ok) {
      setCopiedServerUrl(true);
      onShowToast?.('সার্ভার URL কপি হয়েছে।', 'success');
      setTimeout(() => setCopiedServerUrl(false), 2000);
    }
  };

  const handleTogglePause = async (device: GatewayDeviceRecord) => {
    if (!canRemoteControl || busyDeviceId) return;
    setActionError(null);
    setActionSuccess(null);
    if (!isOnline) {
      const msg = getBlockedMessage();
      setActionError(msg);
      onShowToast?.(msg, 'error');
      return;
    }
    setBusyDeviceId(device.uid);
    try {
      const res = await adminSetGatewayPausedApi(device.uid, !device.paused);
      setActionSuccess(res.message);
      onShowToast?.(res.message, 'success');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'ফোনের অবস্থা পরিবর্তন করা যায়নি।';
      setActionError(msg);
      onShowToast?.(msg, 'error');
    } finally {
      setBusyDeviceId(null);
    }
  };

  const handleConfirmDisconnect = async () => {
    if (!disconnectTarget || !canPairDisconnect) return;
    setActionError(null);
    setActionSuccess(null);
    if (!isOnline) {
      setActionError(getBlockedMessage());
      setDisconnectTarget(null);
      return;
    }
    setBusyDeviceId(disconnectTarget.uid);
    try {
      const res = await adminDisconnectGatewayApi(disconnectTarget.uid);
      setDisconnectTarget(null);
      setActionSuccess(res.message);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'ফোন সংযোগ বিচ্ছিন্ন করা যায়নি।');
    } finally {
      setBusyDeviceId(null);
    }
  };

  const handleSendRemoteCommand = async (
    device: GatewayDeviceRecord,
    command: Exclude<RemoteCommandType, 'test_sms'>
  ) => {
    setActionError(null);
    setActionSuccess(null);
    if (!isOnline) {
      setActionError(getBlockedMessage());
      return;
    }
    const key = `${device.uid}:${command}`;
    setBusyRemoteKey(key);
    try {
      const res = await sendGatewayRemoteCommand(device.uid, { command });
      setActionSuccess(
        `${device.deviceName}: ${getRemoteCommandTypeLabelBn(command)} — ${res.message}`
      );
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'রিমোট কমান্ড পাঠানো যায়নি।');
    } finally {
      setBusyRemoteKey(null);
    }
  };

  const handleResendCommand = async (
    device: GatewayDeviceRecord,
    cmd: GatewayRemoteCommandRecord
  ) => {
    setActionError(null);
    setActionSuccess(null);
    if (!isOnline) {
      setActionError(getBlockedMessage());
      return;
    }
    if (cmd.command === 'test_sms') {
      setTestSmsTarget({ device, resendFromCommandId: cmd.commandId });
      setTestSmsPhone('');
      setTestSmsError(null);
      return;
    }

    const key = `resend:${cmd.commandId}`;
    setBusyRemoteKey(key);
    try {
      const res = await resendGatewayRemoteCommand(device.uid, cmd.commandId);
      setActionSuccess(`${device.deviceName}: ${res.message}`);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'কমান্ড পুনরায় পাঠানো যায়নি।');
    } finally {
      setBusyRemoteKey(null);
    }
  };

  const handleSubmitTestSms = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!testSmsTarget) return;
    setTestSmsError(null);
    if (!isOnline) {
      setTestSmsError(getBlockedMessage());
      return;
    }
    const check = validateBdPhone(testSmsPhone);
    if (!check.valid) {
      setTestSmsError('সঠিক বাংলাদেশি মোবাইল নম্বর লিখুন (যেমন: 017XXXXXXXX)।');
      return;
    }

    setTestSmsSubmitting(true);
    setActionError(null);
    setActionSuccess(null);
    try {
      const res = testSmsTarget.resendFromCommandId
        ? await resendGatewayRemoteCommand(
            testSmsTarget.device.uid,
            testSmsTarget.resendFromCommandId,
            check.normalized
          )
        : await sendGatewayRemoteCommand(testSmsTarget.device.uid, {
            command: 'test_sms',
            testNumber: check.normalized,
          });
      setActionSuccess(`${testSmsTarget.device.deviceName}: ${res.message}`);
      setTestSmsTarget(null);
      setTestSmsPhone('');
    } catch (err) {
      setTestSmsError(err instanceof Error ? err.message : 'টেস্ট SMS কমান্ড পাঠানো যায়নি।');
    } finally {
      setTestSmsSubmitting(false);
    }
  };

  const remainingMs = pairingData ? Math.max(0, pairingData.expiresAtMs - nowMs) : 0;
  const isCodeExpired = pairingData !== null && remainingMs <= 0;

  const activeDevices = devices.filter((d) => d.status === 'active');
  const disconnectedDevices = devices.filter((d) => d.status === 'disconnected');
  const todayKey = getTodayDateKey();

  const lowBundleDevices = activeDevices.filter(
    (d) => d.lastAlertLevel && d.lastAlertLevel !== 'ok'
  );

  return (
    <div className="space-y-6">
      {/* Header Row */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl sm:text-3xl font-bold text-[#122622]">গেটওয়ে ফোন</h1>
        {canPairDisconnect && (
          <button
            type="button"
            data-testid="add-gateway-phone-btn"
            onClick={() => void handleGeneratePairingCode()}
            className="min-h-[44px] px-5 py-2.5 rounded-xl brand-bg text-white text-sm font-semibold inline-flex items-center gap-2 transition-colors cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            ফোন যোগ করুন
          </button>
        )}
      </div>

      {/* Low-Bundle / Hard-Stop Warning Banner */}
      {lowBundleDevices.length > 0 && (
        <div
          role="alert"
          data-testid="gateway-low-bundle-banner"
          className="card-surface p-5 border-2 border-[#E9A426] bg-[#FFFDF8] flex items-start gap-3.5"
        >
          <AlertTriangle className="w-6 h-6 text-[#E9A426] shrink-0 mt-0.5" />
          <div className="space-y-1.5 min-w-0">
            <div className="text-base font-bold text-[#7A4F00]">
              গেটওয়ে ফোনে SIM বান্ডেল কম বা শেষ!
            </div>
            <div className="space-y-1 text-sm text-[#6B4A0D]">
              {lowBundleDevices.map((dev) => {
                const rem = (dev.sims ?? []).reduce((s, sim) => s + (sim.bundleRemaining || 0), 0);
                return (
                  <p key={dev.uid} className="tabular-nums">
                    <strong>{dev.deviceName}</strong>: অবশিষ্ট <strong>{formatNumber(rem)} SMS</strong>
                    {rem <= 0 && alertSettings.hardStopOnEmptyStock
                      ? ' — হার্ড-স্টপ চালু থাকায় নতুন কাজ দেওয়া বন্ধ আছে।'
                      : ''}
                  </p>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {actionError && (
        <div
          role="alert"
          className="rounded-[16px] bg-[#FDF2F2] border border-[#F5C6C6] px-4 py-3 text-sm text-[#9B1C1C]"
        >
          {actionError}
        </div>
      )}

      {actionSuccess && (
        <div
          role="status"
          data-testid="gateway-remote-success"
          className="rounded-[16px] brand-soft-bg border border-[#CBE4DF] px-4 py-3 text-sm brand-text font-medium flex items-center justify-between gap-2"
        >
          <span>{actionSuccess}</span>
          <button
            type="button"
            onClick={() => setActionSuccess(null)}
            aria-label="বার্তা বন্ধ করুন"
            className="p-1 rounded-lg hover:bg-white/60 cursor-pointer shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Sender Identity Honesty Card */}
      <div className="card-surface p-4 border border-[#ECE5DA] text-sm text-[#3B4B46] leading-relaxed">
        সংযুক্ত অ্যান্ড্রয়েড গেটওয়ে ফোনের নিজস্ব SIM নম্বর থেকেই গ্রাহকদের SMS পাঠানো হয় — কোনো ব্র্যান্ড-নেম মাস্কিং নেই।
      </div>

      {/* Active Paired Devices */}
      {activeDevices.length === 0 ? (
        <div className="card-surface p-8 sm:p-10 border border-[#ECE5DA] text-center space-y-3">
          <div className="w-12 h-12 rounded-2xl brand-soft-bg brand-text mx-auto flex items-center justify-center">
            <Smartphone className="w-6 h-6" />
          </div>
          <p className="text-base font-bold text-[#122622]">কোনো গেটওয়ে ফোন যুক্ত করা হয়নি</p>
          <p className="text-sm text-[#5A6A65] max-w-md mx-auto">
            আপনার অ্যান্ড্রয়েড গেটওয়ে ফোন যুক্ত করতে উপরের &ldquo;ফোন যোগ করুন&rdquo; বাটনে ক্লিক করে ৬ সংখ্যার কোড বা QR কোড স্ক্যান করুন।
          </p>
        </div>
      ) : (
        <div className="space-y-4">
          {activeDevices.map((device) => {
            const lastSeenMs =
              device.lastSeenAt && typeof device.lastSeenAt.toMillis === 'function'
                ? device.lastSeenAt.toMillis()
                : null;
            const online = isDeviceOnline(device.status, lastSeenMs, nowMs);
            const todaySent = device.todayDate === todayKey ? device.todaySentCount || 0 : 0;
            const totalBundle = (device.sims ?? []).reduce(
              (sum, s) => sum + (s.bundleRemaining || 0),
              0
            );
            const isBusy = busyDeviceId === device.uid;
            const deviceCommands = commands
              .filter((c) => c.deviceUid === device.uid)
              .slice(0, 8);

            return (
              <div
                key={device.uid}
                data-testid={`gateway-device-card-${device.deviceId}`}
                className="card-surface p-5 sm:p-6 border border-[#ECE5DA] space-y-5"
              >
                {/* Top Device Summary Row */}
                <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-4">
                  <div className="space-y-2 min-w-0">
                    <div className="flex flex-wrap items-center gap-2.5">
                      <span
                        className={`w-2.5 h-2.5 rounded-full shrink-0 ${
                          online ? 'brand-bg' : 'bg-[#9AA8A3]'
                        }`}
                        aria-hidden="true"
                      />
                      <h2 className="text-lg font-bold text-[#122622] truncate">
                        {device.deviceName}
                      </h2>
                      <span
                        className={`inline-flex items-center gap-1 text-xs font-semibold ${
                          online ? 'brand-text' : 'text-[#5A6A65]'
                        }`}
                      >
                        {online ? <Wifi className="w-3.5 h-3.5" /> : <WifiOff className="w-3.5 h-3.5" />}
                        {online ? 'অনলাইন' : 'অফলাইন'}
                      </span>
                      {device.paused && (
                        <span
                          data-testid="badge-admin-paused"
                          className="text-xs font-bold text-[#A66E0A]"
                        >
                          · অ্যাডমিন বিরতিতে
                        </span>
                      )}
                      {device.remotePaused && (
                        <span
                          data-testid="badge-remote-paused"
                          className="text-xs font-bold text-[#7C3AED]"
                        >
                          · রিমোট বিরতিতে
                        </span>
                      )}
                      {device.queuePaused && (
                        <span
                          data-testid="badge-phone-paused"
                          className="text-xs font-bold text-[#9B1C1C]"
                        >
                          · ফোন থেকে বিরতি
                          {device.pauseReason ? ` (${device.pauseReason})` : ''}
                        </span>
                      )}
                    </div>

                    {/* Masked Device Key + Bound Licence Status */}
                    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-[#4E5E59]">
                      <span className="inline-flex items-center gap-1.5 font-mono text-[#122622]">
                        <Lock className="w-3.5 h-3.5 brand-text" />
                        <span data-testid="masked-device-key">{device.maskedKey}</span>
                        <span className="font-sans font-semibold brand-text">সংরক্ষিত</span>
                      </span>
                      {device.licenceId && (
                        <span className="inline-flex items-center gap-1 font-medium text-[#3B4B46]">
                          <KeyRound className="w-3.5 h-3.5 text-[#E9A426]" />
                          লাইসেন্স:{' '}
                          <strong
                            className={
                              device.licenceStatus === 'revoked' ||
                              device.licenceStatus === 'expired'
                                ? 'text-[#9B1C1C]'
                                : 'brand-text'
                            }
                          >
                            {getLicenceStatusLabelBn(device.licenceStatus || 'active')}
                          </strong>
                        </span>
                      )}
                    </div>
                  </div>

                  {/* Device Actions */}
                  {(canRemoteControl || canPairDisconnect) && (
                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      {canRemoteControl && (
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void handleTogglePause(device)}
                          className={`min-h-[42px] px-4 py-2 rounded-xl text-sm font-semibold inline-flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-60 ${
                            device.paused
                              ? 'brand-bg text-white'
                              : 'border border-[#D8D1C5] text-[#2A3A35] hover:bg-[#FAF6F0]'
                          }`}
                        >
                          {device.paused ? (
                            <>
                              <Play className="w-4 h-4" />
                              চালু করুন
                            </>
                          ) : (
                            <>
                              <Pause className="w-4 h-4" />
                              বিরতি দিন
                            </>
                          )}
                        </button>
                      )}

                      {canPairDisconnect && (
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => setDisconnectTarget(device)}
                          className="min-h-[42px] px-4 py-2 rounded-xl border border-[#F0C8C8] text-sm font-semibold text-[#9B1C1C] hover:bg-[#FDF2F2] inline-flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-60"
                        >
                          <Unplug className="w-4 h-4" />
                          সংযোগ বিচ্ছিন্ন
                        </button>
                      )}
                    </div>
                  )}
                </div>

                {/* Metadata Grid */}
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-1">
                  <div className="rounded-xl bg-[#FAF6F0] px-3.5 py-2.5">
                    <div className="text-[11px] font-medium text-[#5A6A65]">যুক্ত হওয়ার তারিখ</div>
                    <div className="text-xs sm:text-sm font-semibold text-[#122622] tabular-nums mt-0.5">
                      {formatDateTime(device.pairedAt)}
                    </div>
                  </div>
                  <div className="rounded-xl bg-[#FAF6F0] px-3.5 py-2.5">
                    <div className="text-[11px] font-medium text-[#5A6A65]">সর্বশেষ দেখা গেছে</div>
                    <div
                      data-testid="device-last-seen-relative"
                      className={`text-xs sm:text-sm font-semibold mt-0.5 ${
                        online ? 'brand-text' : 'text-[#122622]'
                      }`}
                    >
                      {formatRelativeLastSeenBn(lastSeenMs, nowMs)}
                    </div>
                    {lastSeenMs && (
                      <div className="text-[11px] text-[#6B7A75] tabular-nums mt-0.5">
                        {formatDateTime(device.lastSeenAt)}
                      </div>
                    )}
                  </div>
                  <div className="rounded-xl bg-[#FAF6F0] px-3.5 py-2.5">
                    <div className="text-[11px] font-medium text-[#5A6A65]">আজ পাঠানো হয়েছে</div>
                    <div
                      data-testid="device-today-sent"
                      className="text-base font-bold brand-text tabular-nums mt-0.5"
                    >
                      {formatNumber(todaySent)} SMS
                    </div>
                  </div>
                  <div className="rounded-xl bg-[#FAF6F0] px-3.5 py-2.5">
                    <div className="text-[11px] font-medium text-[#5A6A65]">ফোন SIM বান্ডেল বাকি</div>
                    <div
                      className={`text-base font-bold tabular-nums mt-0.5 ${
                        device.lastAlertLevel !== 'ok' ? 'text-[#9B1C1C]' : 'text-[#122622]'
                      }`}
                    >
                      {device.sims && device.sims.length > 0 ? `${formatNumber(totalBundle)} SMS` : 'রিপোর্ট নেই'}
                    </div>
                    {device.sims && device.sims.length > 0 && (
                      <div className="text-[11px] text-[#5A6A65] tabular-nums mt-0.5 truncate">
                        {device.sims
                          .map((s) => `SIM ${s.slot}: ${formatNumber(s.bundleRemaining)}`)
                          .join(' · ')}
                      </div>
                    )}
                  </div>
                </div>

                {/* Remote Control Actions (Prompt 04) */}
                <div className="space-y-3 pt-2 border-t border-[#F0EAE1]">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="text-xs font-semibold text-[#4E5E59] inline-flex items-center gap-1.5">
                      <Radio className="w-3.5 h-3.5 brand-text" />
                      রিমোট কন্ট্রোল (পরবর্তী হার্টবিটে ফোনে পৌঁছাবে)
                    </div>
                    {device.remotePaused ? (
                      <span className="text-xs font-semibold text-[#7C3AED]">
                        রিমোট কমান্ডে বিরতিতে আছে
                      </span>
                    ) : null}
                  </div>
                  {canRemoteControl ? (
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                      <button
                        type="button"
                        data-testid={`remote-pause-${device.deviceId}`}
                        disabled={busyRemoteKey !== null}
                        onClick={() => void handleSendRemoteCommand(device, 'pause')}
                        className="min-h-[42px] px-3 py-2 rounded-xl border border-[#D8D1C5] bg-white hover:bg-[#FAF6F0] text-xs sm:text-sm font-semibold text-[#2A3A35] inline-flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-60"
                      >
                        <Pause className="w-4 h-4 text-[#A66E0A]" />
                        বন্ধ করুন
                      </button>
                      <button
                        type="button"
                        data-testid={`remote-resume-${device.deviceId}`}
                        disabled={busyRemoteKey !== null}
                        onClick={() => void handleSendRemoteCommand(device, 'resume')}
                        className="min-h-[42px] px-3 py-2 rounded-xl border border-[#D8D1C5] bg-white hover:bg-[#FAF6F0] text-xs sm:text-sm font-semibold text-[#2A3A35] inline-flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-60"
                      >
                        <Play className="w-4 h-4 brand-text" />
                        চালু করুন
                      </button>
                      <button
                        type="button"
                        data-testid={`remote-sync-${device.deviceId}`}
                        disabled={busyRemoteKey !== null}
                        onClick={() => void handleSendRemoteCommand(device, 'sync_now')}
                        className="min-h-[42px] px-3 py-2 rounded-xl border border-[#D8D1C5] bg-white hover:bg-[#FAF6F0] text-xs sm:text-sm font-semibold text-[#2A3A35] inline-flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-60"
                      >
                        <RefreshCw className="w-4 h-4 brand-text" />
                        এখনই সিঙ্ক করুন
                      </button>
                      <button
                        type="button"
                        data-testid={`remote-test-sms-${device.deviceId}`}
                        disabled={busyRemoteKey !== null}
                        onClick={() => {
                          setTestSmsTarget({ device });
                          setTestSmsPhone('');
                          setTestSmsError(null);
                        }}
                        className="min-h-[42px] px-3 py-2 rounded-xl brand-soft-bg hover:opacity-90 text-xs sm:text-sm font-semibold brand-text inline-flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-60"
                      >
                        <Send className="w-4 h-4" />
                        টেস্ট SMS পাঠান
                      </button>
                    </div>
                  ) : (
                    <p className="text-xs text-[#6B7A75]">
                      রিমোট কমান্ড পাঠানোর অনুমতি আপনার অ্যাকাউন্টে নেই (শুধুমাত্র দেখার অনুমতি)।
                    </p>
                  )}

                  {/* Per-Phone Remote Command History */}
                  {deviceCommands.length > 0 && (
                    <div
                      data-testid={`remote-command-history-${device.deviceId}`}
                      className="rounded-xl bg-[#FAF6F0] border border-[#ECE5DA] p-3.5 space-y-2.5"
                    >
                      <div className="text-xs font-semibold text-[#4E5E59] flex items-center gap-1.5">
                        <Clock className="w-3.5 h-3.5" />
                        সাম্প্রতিক রিমোট কমান্ড
                      </div>
                      <div className="divide-y divide-[#EAE2D6]">
                        {deviceCommands.map((cmd) => {
                          const createdMs =
                            cmd.createdAt && typeof cmd.createdAt.toMillis === 'function'
                              ? cmd.createdAt.toMillis()
                              : null;
                          const sentMs =
                            cmd.sentAt && typeof cmd.sentAt.toMillis === 'function'
                              ? cmd.sentAt.toMillis()
                              : null;
                          const effectiveStatus = getEffectiveRemoteCommandStatus({
                            status: cmd.status,
                            createdAtMs: createdMs,
                            sentAtMs: sentMs,
                            nowMs,
                          });
                          return (
                            <div
                              key={cmd.id}
                              className="py-2 first:pt-0 last:pb-0 flex flex-wrap items-center justify-between gap-2 text-xs"
                            >
                              <div className="min-w-0 space-y-0.5">
                                <div className="font-semibold text-[#122622] flex flex-wrap items-center gap-x-2">
                                  <span>{getRemoteCommandTypeLabelBn(cmd.command)}</span>
                                  {cmd.testNumberMasked && (
                                    <span className="font-mono text-[#4E5E59]">
                                      ({cmd.testNumberMasked})
                                    </span>
                                  )}
                                </div>
                                <div className="text-[11px] text-[#5A6A65] tabular-nums">
                                  {formatDateTime(cmd.createdAt)}
                                  {cmd.resultNote ? ` · ${cmd.resultNote}` : ''}
                                </div>
                              </div>
                              <div className="flex items-center gap-2 shrink-0">
                                <span className={`font-bold ${statusColorClass(effectiveStatus)}`}>
                                  {getRemoteCommandStatusLabelBn(effectiveStatus)}
                                </span>
                                {effectiveStatus === 'timed_out' && canRemoteControl && (
                                  <button
                                    type="button"
                                    disabled={busyRemoteKey !== null}
                                    onClick={() => void handleResendCommand(device, cmd)}
                                    className="min-h-[32px] px-2.5 py-1 rounded-lg bg-white border border-[#D8D1C5] text-[11px] font-semibold text-[#122622] hover:bg-[#F3ECE1] inline-flex items-center gap-1 cursor-pointer disabled:opacity-60"
                                  >
                                    <RotateCcw className="w-3 h-3" />
                                    পুনরায় পাঠান
                                  </button>
                                )}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </div>

                {/* Reported SIMs */}
                <div className="space-y-2 pt-2 border-t border-[#F0EAE1]">
                  <div className="text-xs font-semibold text-[#4E5E59]">ফোন থেকে প্রাপ্ত SIM তথ্য</div>
                  {!device.sims || device.sims.length === 0 ? (
                    <p className="text-xs text-[#6B7A75]">
                      এই ফোন থেকে এখনও কোনো SIM তথ্য পাঠানো হয়নি।
                    </p>
                  ) : (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      {device.sims.map((sim, idx) => (
                        <div
                          key={`${sim.slot}-${idx}`}
                          className="rounded-xl border border-[#ECE5DA] px-4 py-3 flex items-center justify-between gap-3 bg-white"
                        >
                          <div className="min-w-0">
                            <div className="text-sm font-bold text-[#122622]">
                              SIM {sim.slot} · {sim.operator}
                            </div>
                            <div className="font-mono text-xs text-[#4E5E59] tabular-nums truncate">
                              {sim.number || 'নম্বর অজানা'}
                            </div>
                            {sim.bundleExpiry && (
                              <div className="text-[11px] text-[#6B7A75] tabular-nums mt-0.5">
                                মেয়াদ: {sim.bundleExpiry}
                              </div>
                            )}
                          </div>
                          <div className="text-right shrink-0">
                            <div
                              className={`text-base font-bold tabular-nums ${
                                sim.bundleRemaining <= alertSettings.thresholdLow
                                  ? 'text-[#9B1C1C]'
                                  : sim.bundleRemaining <= alertSettings.thresholdHigh
                                    ? 'text-[#A66E0A]'
                                    : 'brand-text'
                              }`}
                            >
                              {formatNumber(sim.bundleRemaining)}
                            </div>
                            <div className="text-[11px] text-[#5A6A65]">SMS বাকি</div>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Recent Gateway Alerts Log */}
      {alerts.length > 0 && (
        <div className="card-surface p-5 border border-[#ECE5DA] space-y-3">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-base font-bold text-[#122622]">বান্ডেল সতর্কতা লগ</h2>
            <span className="text-xs text-[#5A6A65] tabular-nums">{alerts.length}টি সতর্কতা</span>
          </div>
          <div className="divide-y divide-[#F0EAE1]">
            {alerts.slice(0, 10).map((alert) => (
              <div key={alert.id} className="py-3 flex items-start justify-between gap-3">
                <div className="space-y-0.5 min-w-0">
                  <div className="text-sm font-medium text-[#122622]">{alert.messageBn}</div>
                  <div className="text-xs text-[#5A6A65] tabular-nums">
                    {formatDateTime(alert.createdAt)}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => void adminDismissGatewayAlertApi(alert.id)}
                  aria-label="সতর্কতা মুছুন"
                  className="min-h-[36px] min-w-[36px] rounded-lg text-[#6B7A75] hover:text-[#9B1C1C] hover:bg-[#FDF2F2] flex items-center justify-center shrink-0 cursor-pointer"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Disconnected Phones History */}
      {disconnectedDevices.length > 0 && (
        <div className="card-surface p-5 border border-[#ECE5DA] space-y-3">
          <h2 className="text-base font-bold text-[#4E5E59]">বিচ্ছিন্ন ফোনসমূহ</h2>
          <div className="divide-y divide-[#F0EAE1]">
            {disconnectedDevices.map((dev) => (
              <div
                key={dev.uid}
                className="py-3 flex flex-wrap items-center justify-between gap-2 text-sm"
              >
                <div className="min-w-0">
                  <div className="font-semibold text-[#4E5E59]">{dev.deviceName}</div>
                  <div className="text-xs font-mono text-[#6B7A75]">
                    {dev.maskedKey} · যুক্ত: {formatDateTime(dev.pairedAt)}
                  </div>
                </div>
                <span className="text-xs font-semibold text-[#9B1C1C]">সংযোগ বিচ্ছিন্ন</span>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Pairing Code + QR Modal */}
      <Modal
        open={pairModalOpen}
        title="নতুন গেটওয়ে ফোন যুক্ত করুন"
        onClose={() => !generating && setPairModalOpen(false)}
      >
        <div className="space-y-5">
          {generating ? (
            <div className="py-8 text-center space-y-2">
              <div className="w-7 h-7 border-2 border-[#0E6B5C] border-t-transparent rounded-full animate-spin mx-auto" />
              <p className="text-sm text-[#4E5E59]">নিরাপদ পেয়ারিং কোড তৈরি হচ্ছে...</p>
            </div>
          ) : pairError ? (
            <div className="space-y-4">
              <div
                role="alert"
                data-testid="pairing-error-alert"
                className="rounded-xl bg-[#FDF2F2] border border-[#F5C6C6] px-4 py-3.5 space-y-2 text-sm text-[#9B1C1C]"
              >
                <div className="flex items-start gap-2.5">
                  <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                  <div className="space-y-1 min-w-0">
                    <p className="font-bold break-words">{pairError.messageBn}</p>
                    {pairError.codeHint && (
                      <p className="text-xs font-mono text-[#7F1D1D]/80">
                        ত্রুটি কোড: {pairError.codeHint}
                      </p>
                    )}
                  </div>
                </div>
                <p className="text-xs text-[#7F1D1D] leading-relaxed pl-6">
                  {pairError.guidanceBn}
                </p>
              </div>
              <button
                type="button"
                data-testid="retry-pairing-code-btn"
                onClick={() => void handleGeneratePairingCode()}
                className="w-full min-h-[44px] rounded-xl bg-[#0E6B5C] text-white text-sm font-semibold hover:bg-[#0B564A] inline-flex items-center justify-center gap-2 cursor-pointer"
              >
                <RefreshCw className="w-4 h-4" />
                আবার চেষ্টা করুন
              </button>
            </div>
          ) : pairingData ? (
            <div className="space-y-5">
              {/* Big 6-digit Code + Live 10-min Countdown */}
              <div className="rounded-2xl bg-[#FAF6F0] border border-[#E5DED3] p-5 text-center space-y-2">
                <div className="text-xs font-semibold text-[#5A6A65]">একবার ব্যবহারযোগ্য ৬ সংখ্যার পেয়ারিং কোড</div>
                <div
                  data-testid="pairing-code-display"
                  className={`text-4xl font-mono font-bold tracking-[0.22em] tabular-nums ${
                    isCodeExpired ? 'text-[#9B1C1C] line-through opacity-60' : 'text-[#0E6B5C]'
                  }`}
                >
                  {pairingData.code}
                </div>
                <div
                  data-testid="pairing-code-countdown"
                  className={`text-sm font-semibold tabular-nums ${
                    isCodeExpired ? 'text-[#9B1C1C]' : 'text-[#A66E0A]'
                  }`}
                >
                  {isCodeExpired
                    ? 'মেয়াদ শেষ — নতুন কোড তৈরি করুন'
                    : `মেয়াদ বাকি: ${formatCountdown(remainingMs)} (১০ মিনিট)`}
                </div>
              </div>

              {/* Scannable QR Code (Rendered in Browser from qrPayload) */}
              {!isCodeExpired && qrImageUrl && (
                <div className="flex flex-col items-center space-y-2">
                  <div className="p-3 bg-white rounded-2xl border border-[#ECE5DA] shadow-sm">
                    <img
                      src={qrImageUrl}
                      alt="গেটওয়ে ফোন পেয়ারিং QR কোড"
                      data-testid="pairing-qr-image"
                      className="w-[200px] h-[200px] block"
                    />
                  </div>
                </div>
              )}

              {/* Manual Entry Server URL */}
              {!isCodeExpired && pairingData.serverUrl && (
                <div className="rounded-xl bg-[#FAF6F0] border border-[#E5DED3] px-3.5 py-2.5 flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <div className="text-[11px] font-semibold text-[#5A6A65]">
                      ম্যানুয়াল এন্ট্রির জন্য সার্ভার URL
                    </div>
                    <div
                      data-testid="pairing-server-url"
                      className="text-xs font-mono font-semibold text-[#122622] break-all"
                    >
                      {pairingData.serverUrl}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleCopyServerUrl()}
                    className="min-h-[34px] px-2.5 rounded-lg border border-[#D8D1C5] bg-white text-xs font-semibold text-[#122622] hover:bg-[#FAF6F0] inline-flex items-center gap-1 shrink-0 cursor-pointer"
                  >
                    {copiedServerUrl ? (
                      <Check className="w-3.5 h-3.5 text-[#0E6B5C]" />
                    ) : (
                      <Copy className="w-3.5 h-3.5" />
                    )}
                    {copiedServerUrl ? 'কপি হয়েছে' : 'URL কপি'}
                  </button>
                </div>
              )}

              {/* Step-by-Step Bangla Android Pairing Instructions */}
              <div className="rounded-xl bg-[#EEF6F4]/70 border border-[#CBE4DF] p-3.5 space-y-2">
                <div className="text-xs font-bold text-[#0E6B5C]">
                  অ্যান্ড্রয়েড অ্যাপ থেকে পেয়ার করার ধাপসমূহ:
                </div>
                <ol className="text-xs text-[#2A3A35] space-y-1.5 list-decimal list-inside leading-relaxed">
                  <li>আপনার অ্যান্ড্রয়েড ফোনে <strong>SendX Gateway</strong> অ্যাপ খুলুন।</li>
                  <li>অ্যাপে <strong>&ldquo;QR স্ক্যান করুন&rdquo;</strong> চাপুন এবং উপরের QR কোডটি স্ক্যান করুন।</li>
                  <li>স্ক্যান সম্ভব না হলে ম্যানুয়াল অপশনে উপরের <strong>সার্ভার URL</strong> ও <strong>৬ সংখ্যার কোড</strong> বসান।</li>
                  <li>সংযুক্ত হলে কয়েক সেকেন্ডের মধ্যে এই পেজে ফোনটি <strong>অনলাইন</strong> দেখাবে।</li>
                </ol>
              </div>

              <p className="text-xs text-[#5A6A65] leading-relaxed">
                এই কোডটি ১০ মিনিট কার্যকর এবং শুধুমাত্র একবার ব্যবহার করা যাবে। নতুন কোড তৈরি করলে আগের কোড স্বয়ংক্রিয়ভাবে বাতিল হয়ে যাবে।
              </p>

              <div className="flex flex-wrap items-center gap-2.5 pt-1">
                {!isCodeExpired && (
                  <button
                    type="button"
                    onClick={() => void handleCopyCode()}
                    className="flex-1 min-h-[44px] px-4 py-2 rounded-xl border border-[#D8D1C5] text-sm font-semibold text-[#122622] hover:bg-[#FAF6F0] inline-flex items-center justify-center gap-2 cursor-pointer"
                  >
                    {copiedCode ? <Check className="w-4 h-4 text-[#0E6B5C]" /> : <Copy className="w-4 h-4" />}
                    {copiedCode ? 'কপি হয়েছে' : 'কোড কপি করুন'}
                  </button>
                )}

                <button
                  type="button"
                  data-testid="regenerate-pairing-code-btn"
                  onClick={() => void handleGeneratePairingCode()}
                  className="flex-1 min-h-[44px] px-4 py-2 rounded-xl brand-bg text-white text-sm font-semibold inline-flex items-center justify-center gap-2 cursor-pointer"
                >
                  <RefreshCw className="w-4 h-4" />
                  {isCodeExpired ? 'নতুন কোড তৈরি করুন' : 'কোড পুনরায় তৈরি করুন'}
                </button>
              </div>
            </div>
          ) : null}
        </div>
      </Modal>

      {/* Remote Test SMS Modal */}
      <Modal
        open={testSmsTarget !== null}
        title={
          testSmsTarget?.resendFromCommandId
            ? 'টেস্ট SMS পুনরায় পাঠান'
            : 'গেটওয়ে ফোন থেকে টেস্ট SMS পাঠান'
        }
        onClose={() => !testSmsSubmitting && setTestSmsTarget(null)}
      >
        {testSmsTarget && (
          <form onSubmit={(e) => void handleSubmitTestSms(e)} className="space-y-4">
            <p className="text-sm text-[#3B4B46] leading-relaxed">
              <strong>{testSmsTarget.device.deviceName}</strong> ফোনে পরবর্তী হার্টবিটে একটি টেস্ট SMS পাঠানোর নির্দেশ যাবে। ফোনের নিজস্ব SIM নম্বর থেকেই টেস্ট SMS যাবে।
            </p>
            <div className="space-y-1.5">
              <label
                htmlFor="remote-test-sms-phone"
                className="block text-sm font-semibold text-[#122622]"
              >
                প্রাপকের মোবাইল নম্বর
              </label>
              <input
                id="remote-test-sms-phone"
                data-testid="remote-test-sms-input"
                type="tel"
                required
                value={testSmsPhone}
                onChange={(e) => setTestSmsPhone(e.target.value)}
                placeholder="017XXXXXXXX"
                className="w-full min-h-[44px] rounded-xl border border-[#D8D1C5] bg-white px-3.5 py-2.5 text-sm font-mono text-[#122622] focus:outline-none focus:ring-2 focus:ring-[#0E6B5C]/30"
              />
              <p className="text-xs text-[#5A6A65]">
                নিরাপত্তার জন্য কমান্ড তালিকায় নম্বরটি মাস্ক করে রাখা হবে।
              </p>
            </div>

            {testSmsError && (
              <div
                role="alert"
                className="rounded-xl bg-[#FDF2F2] border border-[#F5C6C6] px-3.5 py-2.5 text-xs font-medium text-[#9B1C1C]"
              >
                {testSmsError}
              </div>
            )}

            <div className="flex justify-end gap-2.5 pt-1">
              <button
                type="button"
                disabled={testSmsSubmitting}
                onClick={() => setTestSmsTarget(null)}
                className="min-h-[44px] px-4 py-2 rounded-xl border border-[#D8D1C5] text-sm font-semibold text-[#4E5E59] cursor-pointer"
              >
                বাতিল
              </button>
              <button
                type="submit"
                data-testid="remote-test-sms-submit"
                disabled={testSmsSubmitting}
                className="min-h-[44px] px-5 py-2 rounded-xl brand-bg text-white text-sm font-semibold inline-flex items-center gap-1.5 disabled:opacity-60 cursor-pointer"
              >
                <Send className="w-4 h-4" />
                {testSmsSubmitting ? 'পাঠানো হচ্ছে...' : 'কমান্ড পাঠান'}
              </button>
            </div>
          </form>
        )}
      </Modal>

      {/* Disconnect Confirmation Modal */}
      <Modal
        open={disconnectTarget !== null}
        title="ফোন সংযোগ বিচ্ছিন্ন করবেন?"
        onClose={() => !busyDeviceId && setDisconnectTarget(null)}
      >
        {disconnectTarget && (
          <div className="space-y-4">
            <p className="text-sm text-[#3B4B46] leading-relaxed">
              <strong>{disconnectTarget.deviceName}</strong>-এর সংযোগ বিচ্ছিন্ন করলে এর ডিভাইস কী সাথে সাথে কাজ করা বন্ধ করবে এবং এটি আর কোনো SMS কিউ সংগ্রহ করতে পারবে না।
            </p>
            <div className="flex justify-end gap-2.5 pt-2">
              <button
                type="button"
                disabled={busyDeviceId !== null}
                onClick={() => setDisconnectTarget(null)}
                className="min-h-[44px] px-4 py-2 rounded-xl border border-[#D8D1C5] text-sm font-semibold text-[#4E5E59] cursor-pointer"
              >
                <X className="w-4 h-4 inline mr-1" />
                বাতিল
              </button>
              <button
                type="button"
                disabled={busyDeviceId !== null}
                data-testid="confirm-disconnect-btn"
                onClick={() => void handleConfirmDisconnect()}
                className="min-h-[44px] px-5 py-2 rounded-xl bg-[#9B1C1C] text-white text-sm font-semibold hover:bg-[#7F1616] disabled:opacity-60 cursor-pointer"
              >
                {busyDeviceId ? 'বিচ্ছিন্ন হচ্ছে...' : 'সংযোগ বিচ্ছিন্ন করুন'}
              </button>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}
