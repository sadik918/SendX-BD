import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  CalendarClock,
  CheckCircle2,
  ExternalLink,
  Info,
  Megaphone,
  Plus,
  Power,
  Trash2,
} from 'lucide-react';
import {
  adminCreateAnnouncement,
  adminDeleteAnnouncement,
  adminToggleAnnouncement,
} from '../../services/firestoreService';
import type { AnnouncementRecord, AnnouncementTone } from '../../types/models';
import {
  getAnnouncementLifecycleStatus,
  validateAnnouncementInput,
} from '../../utils/adminTabHelpers';
import { formatDateTime, formatNumber } from '../../utils/smsUtils';
import { Modal } from '../Modal';
import { useOffline } from '../OfflineContext';
import { usePreferences } from '../PreferencesContext';

interface AdminAnnouncementsProps {
  adminUid: string;
  tenantId?: string | null;
  announcements: AnnouncementRecord[];
  onShowToast?: (message: string, type?: 'success' | 'error') => void;
}

function parseDatetimeLocal(val: string): number | null {
  const trimmed = val.trim();
  if (!trimmed) return null;
  const ms = new Date(trimmed).getTime();
  return Number.isFinite(ms) ? ms : null;
}

function toneStyles(tone: AnnouncementTone): {
  box: string;
  icon: React.ComponentType<{ className?: string }>;
  iconColor: string;
  labelBn: string;
  labelEn: string;
} {
  if (tone === 'warning') {
    return {
      box: 'bg-[#FFF8EB] border-[#E9A426] text-[#7A4F00]',
      icon: AlertTriangle,
      iconColor: 'text-[#C27803]',
      labelBn: 'সতর্কতা',
      labelEn: 'Warning',
    };
  }
  if (tone === 'success') {
    return {
      box: 'bg-[#ECFDF5] border-[#0E6B5C]/40 text-[#0A4F43]',
      icon: CheckCircle2,
      iconColor: 'text-[#0E6B5C]',
      labelBn: 'সুখবর / আপডেট',
      labelEn: 'Update / Success',
    };
  }
  return {
    box: 'bg-[#EEF6F4] border-[#0E6B5C]/30 text-[#122622]',
    icon: Info,
    iconColor: 'text-[#0E6B5C]',
    labelBn: 'তথ্য',
    labelEn: 'Info',
  };
}

export function AdminAnnouncements({
  adminUid,
  tenantId = null,
  announcements,
  onShowToast,
}: AdminAnnouncementsProps) {
  const { tr } = usePreferences();
  const { isOnline, getBlockedMessage } = useOffline();

  const [title, setTitle] = useState('');
  const [message, setMessage] = useState('');
  const [tone, setTone] = useState<AnnouncementTone>('info');
  const [startsAtInput, setStartsAtInput] = useState('');
  const [endsAtInput, setEndsAtInput] = useState('');
  const [isActive, setIsActive] = useState(true);
  const [ctaLabel, setCtaLabel] = useState('');
  const [ctaUrl, setCtaUrl] = useState('');
  const [fieldErrors, setFieldErrors] = useState<
    Partial<Record<'title' | 'message' | 'schedule' | 'ctaUrl', string>>
  >({});
  const [saving, setSaving] = useState(false);

  const [togglingId, setTogglingId] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<AnnouncementRecord | null>(null);
  const [deleting, setDeleting] = useState(false);

  const nowMs = Date.now();
  const liveCount = useMemo(
    () => announcements.filter((a) => getAnnouncementLifecycleStatus(a, nowMs) === 'live').length,
    [announcements, nowMs]
  );

  const previewTone = toneStyles(tone);
  const PreviewIcon = previewTone.icon;

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving) return;
    setFieldErrors({});

    if (!isOnline) {
      onShowToast?.(getBlockedMessage(), 'error');
      return;
    }

    const startsAtMs = parseDatetimeLocal(startsAtInput);
    const endsAtMs = parseDatetimeLocal(endsAtInput);

    const check = validateAnnouncementInput({
      title,
      message,
      tone,
      startsAtMs,
      endsAtMs,
      ctaUrl,
    });
    if (!check.ok) {
      setFieldErrors(check.fieldErrors);
      const firstErr = Object.values(check.fieldErrors)[0];
      if (firstErr) onShowToast?.(firstErr, 'error');
      return;
    }

    setSaving(true);
    try {
      await adminCreateAnnouncement({
        title: title.trim(),
        message: message.trim(),
        tone,
        startsAtMs,
        endsAtMs,
        isActive,
        ctaLabel: ctaLabel.trim() || null,
        ctaUrl: ctaUrl.trim() || null,
        tenantId,
        adminUid,
      });
      setTitle('');
      setMessage('');
      setTone('info');
      setStartsAtInput('');
      setEndsAtInput('');
      setIsActive(true);
      setCtaLabel('');
      setCtaUrl('');
      onShowToast?.(
        tr('ঘোষণা ব্যানার তৈরি হয়েছে।', 'Announcement banner created.'),
        'success'
      );
    } catch (err) {
      onShowToast?.(
        err instanceof Error
          ? err.message
          : tr('ঘোষণা সংরক্ষণ করা যায়নি।', 'Failed to save announcement.'),
        'error'
      );
    } finally {
      setSaving(false);
    }
  };

  const handleToggle = async (item: AnnouncementRecord) => {
    if (togglingId) return;
    if (!isOnline) {
      onShowToast?.(getBlockedMessage(), 'error');
      return;
    }
    setTogglingId(item.id);
    try {
      await adminToggleAnnouncement(item.id, !item.isActive);
      onShowToast?.(
        !item.isActive
          ? tr('ঘোষণাটি চালু করা হয়েছে।', 'Announcement enabled.')
          : tr('ঘোষণাটি বন্ধ করা হয়েছে।', 'Announcement paused.'),
        'success'
      );
    } catch (err) {
      onShowToast?.(
        err instanceof Error
          ? err.message
          : tr('অবস্থা পরিবর্তন করা যায়নি।', 'Failed to update announcement status.'),
        'error'
      );
    } finally {
      setTogglingId(null);
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget || deleting) return;
    if (!isOnline) {
      onShowToast?.(getBlockedMessage(), 'error');
      return;
    }
    setDeleting(true);
    try {
      await adminDeleteAnnouncement(deleteTarget.id);
      setDeleteTarget(null);
      onShowToast?.(
        tr('ঘোষণা ব্যানার মুছে ফেলা হয়েছে।', 'Announcement banner deleted.'),
        'success'
      );
    } catch (err) {
      onShowToast?.(
        err instanceof Error
          ? err.message
          : tr('ঘোষণা মুছে ফেলা যায়নি।', 'Failed to delete announcement.'),
        'error'
      );
    } finally {
      setDeleting(false);
    }
  };

  return (
    <div className="space-y-6" data-testid="admin-announcements-tab">
      {/* Header */}
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl sm:text-3xl font-bold text-[#122622]">
            {tr('ঘোষণা ব্যানার', 'Announcement Banners')}
          </h1>
          <p className="text-xs sm:text-sm text-[#5A6A65] mt-1 tabular-nums">
            {tr('বর্তমানে লাইভ:', 'Currently live:')}{' '}
            <strong className="text-[#0E6B5C]">{formatNumber(liveCount)}</strong> ·{' '}
            {tr('মোট সংরক্ষিত:', 'Total saved:')}{' '}
            <strong className="text-[#122622]">{formatNumber(announcements.length)}</strong>
          </p>
        </div>
      </div>

      {/* Split Layout: Composer + Preview (Left) | Active & Scheduled List (Right) */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        {/* Left: Composer */}
        <section className="xl:col-span-5 card-surface border border-[#ECE5DA] p-5 space-y-4">
          <div className="flex items-center gap-2">
            <Megaphone className="w-4 h-4 text-[#0E6B5C]" />
            <h2 className="text-base font-bold text-[#122622]">
              {tr('নতুন ঘোষণা তৈরি করুন', 'Create Announcement')}
            </h2>
          </div>

          <form onSubmit={handleCreate} className="space-y-4" noValidate>
            <div className="space-y-1.5">
              <label htmlFor="ann-title" className="block text-xs font-semibold text-[#2A3A35]">
                {tr('শিরোনাম', 'Title')} <span className="text-[#9B1C1C]">*</span>
              </label>
              <input
                id="ann-title"
                type="text"
                value={title}
                onChange={(e) => {
                  setTitle(e.target.value);
                  if (fieldErrors.title) setFieldErrors((prev) => ({ ...prev, title: undefined }));
                }}
                maxLength={120}
                placeholder={tr('যেমন: ঈদ উপলক্ষে বিশেষ SMS প্যাক চালু হয়েছে', 'e.g. Scheduled carrier maintenance tonight')}
                className={`w-full min-h-[42px] px-3.5 py-2 rounded-xl border text-sm focus:outline-none ${
                  fieldErrors.title
                    ? 'border-[#9B1C1C] bg-[#FDF2F2]/40'
                    : 'border-[#D8D1C5] focus:border-[#0E6B5C]'
                }`}
              />
              {fieldErrors.title && (
                <p role="alert" className="text-xs text-[#9B1C1C]">
                  {fieldErrors.title}
                </p>
              )}
            </div>

            <div className="space-y-1.5">
              <label htmlFor="ann-message" className="block text-xs font-semibold text-[#2A3A35]">
                {tr('বার্তা', 'Message')} <span className="text-[#9B1C1C]">*</span>
              </label>
              <textarea
                id="ann-message"
                rows={3}
                value={message}
                onChange={(e) => {
                  setMessage(e.target.value);
                  if (fieldErrors.message)
                    setFieldErrors((prev) => ({ ...prev, message: undefined }));
                }}
                maxLength={500}
                placeholder={tr(
                  'মার্চেন্ট প্যানেলের ওপরে যে ঘোষণাটি দেখাতে চান তা লিখুন...',
                  'Write the banner notice merchants will see at the top of their panel...'
                )}
                className={`w-full px-3.5 py-2.5 rounded-xl border text-sm focus:outline-none ${
                  fieldErrors.message
                    ? 'border-[#9B1C1C] bg-[#FDF2F2]/40'
                    : 'border-[#D8D1C5] focus:border-[#0E6B5C]'
                }`}
              />
              <div className="flex items-center justify-between text-[11px] text-[#5A6A65]">
                {fieldErrors.message ? (
                  <span role="alert" className="text-[#9B1C1C]">
                    {fieldErrors.message}
                  </span>
                ) : (
                  <span />
                )}
                <span className="tabular-nums">{message.trim().length} / 500</span>
              </div>
            </div>

            {/* Tone Selector */}
            <div className="space-y-1.5">
              <span className="block text-xs font-semibold text-[#2A3A35]">
                {tr('ধরন / রঙ', 'Banner Tone')}
              </span>
              <div className="grid grid-cols-3 gap-2">
                {(['info', 'warning', 'success'] as const).map((t) => {
                  const cfg = toneStyles(t);
                  const active = tone === t;
                  return (
                    <button
                      key={t}
                      type="button"
                      onClick={() => setTone(t)}
                      className={`min-h-[38px] px-2.5 py-1.5 rounded-xl border text-xs font-semibold cursor-pointer transition-colors ${
                        active
                          ? 'bg-[#0E6B5C] text-white border-[#0E6B5C]'
                          : 'bg-white text-[#4E5E59] border-[#D8D1C5] hover:bg-[#FAF6F0]'
                      }`}
                    >
                      {tr(cfg.labelBn, cfg.labelEn)}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Schedule Window */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1">
                <label htmlFor="ann-start" className="block text-xs font-semibold text-[#2A3A35]">
                  {tr('শুরুর সময় (ঐচ্ছিক)', 'Start Time (Optional)')}
                </label>
                <input
                  id="ann-start"
                  type="datetime-local"
                  value={startsAtInput}
                  onChange={(e) => {
                    setStartsAtInput(e.target.value);
                    if (fieldErrors.schedule)
                      setFieldErrors((prev) => ({ ...prev, schedule: undefined }));
                  }}
                  className="w-full min-h-[40px] px-3 py-1.5 rounded-xl border border-[#D8D1C5] text-xs focus:outline-none focus:border-[#0E6B5C]"
                />
              </div>
              <div className="space-y-1">
                <label htmlFor="ann-end" className="block text-xs font-semibold text-[#2A3A35]">
                  {tr('শেষের সময় (ঐচ্ছিক)', 'End Time (Optional)')}
                </label>
                <input
                  id="ann-end"
                  type="datetime-local"
                  value={endsAtInput}
                  onChange={(e) => {
                    setEndsAtInput(e.target.value);
                    if (fieldErrors.schedule)
                      setFieldErrors((prev) => ({ ...prev, schedule: undefined }));
                  }}
                  className="w-full min-h-[40px] px-3 py-1.5 rounded-xl border border-[#D8D1C5] text-xs focus:outline-none focus:border-[#0E6B5C]"
                />
              </div>
            </div>
            {fieldErrors.schedule && (
              <p role="alert" className="text-xs text-[#9B1C1C]">
                {fieldErrors.schedule}
              </p>
            )}

            {/* Optional CTA */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1">
                <label htmlFor="ann-cta-label" className="block text-xs font-semibold text-[#2A3A35]">
                  {tr('বাটন টেক্সট (ঐচ্ছিক)', 'CTA Label (Optional)')}
                </label>
                <input
                  id="ann-cta-label"
                  type="text"
                  value={ctaLabel}
                  onChange={(e) => setCtaLabel(e.target.value)}
                  maxLength={60}
                  placeholder={tr('বিস্তারিত দেখুন', 'Learn more')}
                  className="w-full min-h-[40px] px-3 py-1.5 rounded-xl border border-[#D8D1C5] text-xs focus:outline-none focus:border-[#0E6B5C]"
                />
              </div>
              <div className="space-y-1">
                <label htmlFor="ann-cta-url" className="block text-xs font-semibold text-[#2A3A35]">
                  {tr('লিংক URL (ঐচ্ছিক)', 'CTA URL (Optional)')}
                </label>
                <input
                  id="ann-cta-url"
                  type="text"
                  value={ctaUrl}
                  onChange={(e) => {
                    setCtaUrl(e.target.value);
                    if (fieldErrors.ctaUrl)
                      setFieldErrors((prev) => ({ ...prev, ctaUrl: undefined }));
                  }}
                  maxLength={240}
                  placeholder="https://... বা /login/plans"
                  className={`w-full min-h-[40px] px-3 py-1.5 rounded-xl border text-xs focus:outline-none ${
                    fieldErrors.ctaUrl
                      ? 'border-[#9B1C1C] bg-[#FDF2F2]/40'
                      : 'border-[#D8D1C5] focus:border-[#0E6B5C]'
                  }`}
                />
              </div>
            </div>
            {fieldErrors.ctaUrl && (
              <p role="alert" className="text-xs text-[#9B1C1C]">
                {fieldErrors.ctaUrl}
              </p>
            )}

            <label className="flex items-center gap-2.5 text-xs font-semibold text-[#2A3A35] cursor-pointer select-none">
              <input
                type="checkbox"
                checked={isActive}
                onChange={(e) => setIsActive(e.target.checked)}
                className="w-4 h-4 accent-[#0E6B5C]"
              />
              <span>{tr('তৈরি করার সাথে সাথে সক্রিয় রাখুন', 'Publish active immediately')}</span>
            </label>

            {/* Live Merchant Preview */}
            <div className="space-y-1.5 pt-1">
              <div className="text-[11px] font-semibold text-[#5A6A65] uppercase tracking-wide">
                {tr('মার্চেন্ট প্যানেল প্রিভিউ', 'Merchant Banner Preview')}
              </div>
              <div
                className={`rounded-2xl border p-3.5 flex items-start justify-between gap-3 ${previewTone.box}`}
              >
                <div className="flex items-start gap-2.5 min-w-0">
                  <PreviewIcon className={`w-4 h-4 shrink-0 mt-0.5 ${previewTone.iconColor}`} />
                  <div className="min-w-0 space-y-0.5">
                    <div className="text-xs font-bold break-words">
                      {title.trim() || tr('ঘোষণার শিরোনাম এখানে দেখা যাবে', 'Announcement title preview')}
                    </div>
                    <p className="text-xs opacity-90 break-words">
                      {message.trim() ||
                        tr(
                          'আপনার লেখা ঘোষণার বার্তা মার্চেন্টদের ড্যাশবোর্ডের শীর্ষে এভাবে প্রদর্শিত হবে।',
                          'Your announcement message will appear like this at the top of the merchant panel.'
                        )}
                    </p>
                    {ctaLabel.trim() && ctaUrl.trim() && (
                      <div className="pt-1">
                        <span className="inline-flex items-center gap-1 text-xs font-bold underline">
                          {ctaLabel.trim()}
                          <ExternalLink className="w-3 h-3" />
                        </span>
                      </div>
                    )}
                  </div>
                </div>
              </div>
            </div>

            <button
              type="submit"
              disabled={saving || !isOnline}
              className="w-full min-h-[44px] px-4 py-2.5 rounded-xl bg-[#0E6B5C] hover:bg-[#0B564A] text-white text-sm font-semibold inline-flex items-center justify-center gap-2 disabled:opacity-60 cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              {saving
                ? tr('সংরক্ষণ হচ্ছে...', 'Publishing...')
                : tr('ঘোষণা যুক্ত করুন', 'Publish Announcement')}
            </button>
          </form>
        </section>

        {/* Right: Announcements List */}
        <section className="xl:col-span-7 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-base font-bold text-[#122622]">
              {tr('সংরক্ষিত ঘোষণা তালিকা', 'Saved Announcements')}
            </h2>
          </div>

          {announcements.length === 0 ? (
            <div className="card-surface border border-[#ECE5DA] p-8 text-center space-y-2">
              <div className="w-11 h-11 rounded-2xl bg-[#EEF6F4] text-[#0E6B5C] mx-auto flex items-center justify-center">
                <Megaphone className="w-5 h-5" />
              </div>
              <p className="text-base font-semibold text-[#122622]">
                {tr('কোনো ঘোষণা ব্যানার তৈরি করা হয়নি', 'No announcements created yet')}
              </p>
              <p className="text-xs sm:text-sm text-[#5A6A65] max-w-md mx-auto">
                {tr(
                  'রক্ষণাবেক্ষণ, নতুন প্যাক বা জরুরি নোটিশ মার্চেন্ট প্যানেলে দেখাতে বাম পাশের ফর্ম ব্যবহার করুন।',
                  'Use the form on the left to publish maintenance notices, promos, or urgent updates to merchants.'
                )}
              </p>
            </div>
          ) : (
            <div className="space-y-3">
              {announcements.map((item) => {
                const lifecycle = getAnnouncementLifecycleStatus(item, nowMs);
                const cfg = toneStyles(item.tone);
                const ToneIcon = cfg.icon;
                const statusText =
                  lifecycle === 'live'
                    ? tr('● চলমান', '● Live')
                    : lifecycle === 'scheduled'
                      ? tr('● নির্ধারিত', '● Scheduled')
                      : lifecycle === 'expired'
                        ? tr('● মেয়াদ শেষ', '● Expired')
                        : tr('● নিষ্ক্রিয়', '● Inactive');
                const statusColor =
                  lifecycle === 'live'
                    ? 'text-[#0E6B5C]'
                    : lifecycle === 'scheduled'
                      ? 'text-[#8A5A00]'
                      : 'text-[#5A6A65]';

                return (
                  <article
                    key={item.id}
                    className="card-surface border border-[#ECE5DA] p-4 space-y-3"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="flex items-start gap-2.5 min-w-0 flex-1">
                        <ToneIcon className={`w-4 h-4 shrink-0 mt-1 ${cfg.iconColor}`} />
                        <div className="min-w-0 space-y-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <h3
                              data-no-translate="true"
                              className="text-sm font-bold text-[#122622] break-words"
                            >
                              {item.title}
                            </h3>
                            <span className={`text-xs font-bold ${statusColor}`}>{statusText}</span>
                          </div>
                          <p
                            data-no-translate="true"
                            className="text-xs sm:text-sm text-[#3B4B46] break-words"
                          >
                            {item.message}
                          </p>
                          {item.ctaLabel && item.ctaUrl && (
                            <div className="text-xs text-[#0E6B5C] font-semibold">
                              CTA: <span data-no-translate="true">{item.ctaLabel}</span> →{' '}
                              <span data-no-translate="true" className="font-mono">
                                {item.ctaUrl}
                              </span>
                            </div>
                          )}
                        </div>
                      </div>

                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          disabled={togglingId === item.id || !isOnline}
                          onClick={() => void handleToggle(item)}
                          className={`min-h-[36px] px-3 py-1.5 rounded-lg border text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50 ${
                            item.isActive
                              ? 'border-[#D8D1C5] text-[#4E5E59] hover:bg-[#FAF6F0]'
                              : 'border-[#0E6B5C]/30 bg-[#EEF6F4] text-[#0E6B5C] hover:bg-[#DDF0EB]'
                          }`}
                        >
                          <Power className="w-3.5 h-3.5" />
                          {item.isActive ? tr('বন্ধ করুন', 'Pause') : tr('চালু করুন', 'Activate')}
                        </button>
                        <button
                          type="button"
                          onClick={() => setDeleteTarget(item)}
                          aria-label={tr('ঘোষণা মুছুন', 'Delete announcement')}
                          className="min-h-[36px] min-w-[36px] rounded-lg border border-[#F0C8C8] text-[#9B1C1C] hover:bg-[#FDF2F2] flex items-center justify-center cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>

                    <div className="pt-2 border-t border-[#F0EAE1] flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-[#5A6A65] tabular-nums">
                      <span className="inline-flex items-center gap-1">
                        <CalendarClock className="w-3.5 h-3.5" />
                        {item.startsAtMs
                          ? `${tr('শুরু:', 'Starts:')} ${new Date(item.startsAtMs).toLocaleString('bn-BD')}`
                          : tr('শুরু: তাৎক্ষণিক', 'Starts: Immediate')}
                      </span>
                      <span>
                        {item.endsAtMs
                          ? `${tr('শেষ:', 'Ends:')} ${new Date(item.endsAtMs).toLocaleString('bn-BD')}`
                          : tr('শেষ: অনির্দিষ্ট', 'Ends: No expiry')}
                      </span>
                      {item.createdAt && (
                        <span>
                          {tr('তৈরি:', 'Created:')} {formatDateTime(item.createdAt)}
                        </span>
                      )}
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </section>
      </div>

      {/* Delete Confirmation Modal */}
      <Modal
        open={Boolean(deleteTarget)}
        title={tr('ঘোষণা ব্যানার মুছে ফেলুন', 'Delete Announcement')}
        onClose={() => !deleting && setDeleteTarget(null)}
      >
        {deleteTarget && (
          <div className="space-y-4">
            <p className="text-sm text-[#2A3A35]">
              {tr(
                `আপনি কি নিশ্চিত "${deleteTarget.title}" ঘোষণাটি স্থায়ীভাবে মুছে ফেলতে চান?`,
                `Are you sure you want to permanently delete "${deleteTarget.title}"?`
              )}
            </p>
            <div className="flex justify-end gap-2.5">
              <button
                type="button"
                disabled={deleting}
                onClick={() => setDeleteTarget(null)}
                className="min-h-[42px] px-4 py-2 rounded-xl border border-[#D8D1C5] text-sm font-semibold text-[#4E5E59] cursor-pointer"
              >
                {tr('বাতিল', 'Cancel')}
              </button>
              <button
                type="button"
                disabled={deleting}
                onClick={() => void handleConfirmDelete()}
                className="min-h-[42px] px-4 py-2 rounded-xl bg-[#9B1C1C] hover:bg-[#7F1D1D] text-white text-sm font-semibold disabled:opacity-60 cursor-pointer"
              >
                {deleting ? tr('মুছে ফেলা হচ্ছে...', 'Deleting...') : tr('মুছে ফেলুন', 'Delete')}
              </button>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}
