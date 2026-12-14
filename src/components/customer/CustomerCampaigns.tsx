import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  CalendarClock,
  CheckCircle2,
  Edit3,
  Plus,
  Rocket,
  Send,
  XCircle,
} from 'lucide-react';
import {
  cancelScheduledCampaignApi,
  confirmReducedCampaignApi,
  createCampaignApi,
  declineReducedCampaignApi,
  updateScheduledCampaignApi,
} from '../../services/firestoreService';
import type {
  CampaignRecord,
  ContactGroupRecord,
  ContactRecord,
  SmsTemplateRecord,
} from '../../types/models';
import {
  analyzeTemplatePreview,
  computeCampaignBalancePlan,
  DHAKA_UTC_OFFSET_MS,
  formatDhakaDateTimeBn,
  formatDhakaDateTimeEn,
  getCampaignStatusLabelBn,
  getCampaignStatusLabelEn,
  getDefaultDhakaScheduleInputs,
  parseDhakaDateTimeToUtcMs,
  prepareCampaignRecipients,
  validateScheduleFutureMs,
} from '../../utils/prompt05Rules';
import { getPortalAuth } from '../../lib/firebase';
import { formatDateTime, formatNumber } from '../../utils/smsUtils';
import { Modal } from '../Modal';
import { useOffline, useOfflineDraft } from '../OfflineContext';
import { usePreferences } from '../PreferencesContext';

interface CustomerCampaignsProps {
  userBalance: number;
  singleUserOwnerMode: boolean;
  campaigns: CampaignRecord[];
  contacts: ContactRecord[];
  groups: ContactGroupRecord[];
  templates: SmsTemplateRecord[];
  initialTemplate?: SmsTemplateRecord | null;
  onClearInitialTemplate?: () => void;
}

function dhakaInputsFromMs(utcMs: number | null | undefined): { dateStr: string; timeStr: string } {
  if (!utcMs || !Number.isFinite(utcMs)) return getDefaultDhakaScheduleInputs();
  const d = new Date(utcMs + DHAKA_UTC_OFFSET_MS);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  const hh = String(d.getUTCHours()).padStart(2, '0');
  const mm = String(d.getUTCMinutes()).padStart(2, '0');
  return { dateStr: `${y}-${m}-${day}`, timeStr: `${hh}:${mm}` };
}

export function CustomerCampaigns({
  userBalance,
  singleUserOwnerMode,
  campaigns,
  contacts,
  groups,
  templates,
  initialTemplate,
  onClearInitialTemplate,
}: CustomerCampaignsProps) {
  const { isOnline, getBlockedMessage } = useOffline();
  const { language, tr } = usePreferences();
  const {
    loadDraft,
    saveDraft,
    clearDraft,
    restoredFromDraft,
    setRestoredFromDraft,
  } = useOfflineDraft('merchant_campaign', getPortalAuth('merchant').currentUser?.uid, {
    name: '',
    messageBody: '',
    pastedNumbersText: '',
  });
  const [view, setView] = useState<'list' | 'builder'>('list');
  const [editingCampaign, setEditingCampaign] = useState<CampaignRecord | null>(null);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  useEffect(() => {
    if (feedback?.type !== 'ok') return;
    const t = window.setTimeout(() => setFeedback(null), 5000);
    return () => window.clearTimeout(t);
  }, [feedback]);

  // Builder state
  const [name, setName] = useState('');
  const [templateId, setTemplateId] = useState<string>('');
  const [messageBody, setMessageBody] = useState('');
  const [selectedGroupIds, setSelectedGroupIds] = useState<string[]>([]);
  const [selectedContactIds, setSelectedContactIds] = useState<string[]>([]);
  const [pastedNumbersText, setPastedNumbersText] = useState('');
  const [contactSearch, setContactSearch] = useState('');
  const [mode, setMode] = useState<'now' | 'scheduled'>('now');
  const [scheduleDate, setScheduleDate] = useState(() => getDefaultDhakaScheduleInputs().dateStr);
  const [scheduleTime, setScheduleTime] = useState(() => getDefaultDhakaScheduleInputs().timeStr);
  const [submitting, setSubmitting] = useState(false);

  // Cancel scheduled modal
  const [cancelTarget, setCancelTarget] = useState<CampaignRecord | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const [confirmingId, setConfirmingId] = useState<string | null>(null);

  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    if (view !== 'builder' || editingCampaign) return;
    saveDraft({ name, messageBody, pastedNumbersText });
  }, [view, editingCampaign, name, messageBody, pastedNumbersText, saveDraft]);

  useEffect(() => {
    if (initialTemplate) {
      setEditingCampaign(null);
      setName(
        language === 'en'
          ? `${initialTemplate.title} Campaign`
          : `${initialTemplate.title} ক্যাম্পেইন`
      );
      setTemplateId(initialTemplate.id);
      setMessageBody(initialTemplate.body);
      setSelectedGroupIds([]);
      setSelectedContactIds([]);
      setPastedNumbersText('');
      setMode('now');
      const def = getDefaultDhakaScheduleInputs();
      setScheduleDate(def.dateStr);
      setScheduleTime(def.timeStr);
      setView('builder');
      onClearInitialTemplate?.();
    }
  }, [initialTemplate, onClearInitialTemplate]);

  const openNewBuilder = () => {
    setEditingCampaign(null);
    const saved = loadDraft();
    if (saved && (saved.name || saved.messageBody || saved.pastedNumbersText)) {
      setName(saved.name);
      setMessageBody(saved.messageBody);
      setPastedNumbersText(saved.pastedNumbersText);
      setRestoredFromDraft(true);
    } else {
      setName('');
      setMessageBody('');
      setPastedNumbersText('');
      setRestoredFromDraft(false);
    }
    setTemplateId('');
    setSelectedGroupIds([]);
    setSelectedContactIds([]);
    setMode('now');
    const def = getDefaultDhakaScheduleInputs();
    setScheduleDate(def.dateStr);
    setScheduleTime(def.timeStr);
    setFeedback(null);
    setView('builder');
  };

  const openEditScheduledBuilder = (c: CampaignRecord) => {
    setEditingCampaign(c);
    setName(c.name);
    setTemplateId(c.templateId || '');
    setMessageBody(c.messageBody);
    setSelectedGroupIds(c.selectedGroupIds || []);
    setSelectedContactIds(c.selectedContactIds || []);
    setPastedNumbersText(c.pastedNumbersText || '');
    setMode('scheduled');
    const dt = dhakaInputsFromMs(c.scheduledAtMs);
    setScheduleDate(dt.dateStr);
    setScheduleTime(dt.timeStr);
    setFeedback(null);
    setView('builder');
  };

  const handleSelectTemplate = (id: string) => {
    setTemplateId(id);
    const tpl = templates.find((t) => t.id === id);
    if (tpl) {
      setMessageBody(tpl.body);
    }
  };

  const insertVariable = (token: string) => {
    const el = textareaRef.current;
    if (!el) {
      setMessageBody((prev) => `${prev}${token}`);
      return;
    }
    const start = el.selectionStart ?? messageBody.length;
    const end = el.selectionEnd ?? messageBody.length;
    setMessageBody(`${messageBody.slice(0, start)}${token}${messageBody.slice(end)}`);
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(start + token.length, start + token.length);
    });
  };

  const selectedContactsList = useMemo(() => {
    const grpSet = new Set(selectedGroupIds);
    const cntSet = new Set(selectedContactIds);
    return contacts.filter(
      (c) => cntSet.has(c.id) || (c.groupIds || []).some((gid) => grpSet.has(gid))
    );
  }, [contacts, selectedGroupIds, selectedContactIds]);

  const prepSummary = useMemo(
    () =>
      prepareCampaignRecipients({
        selectedContacts: selectedContactsList,
        pastedNumbersText,
        allAccountContacts: contacts,
        messageBody,
      }),
    [selectedContactsList, pastedNumbersText, contacts, messageBody]
  );

  const samplePreview = useMemo(() => {
    const first = prepSummary.perRecipient[0];
    return analyzeTemplatePreview(
      messageBody,
      first && first.name && first.name.trim()
        ? { name: first.name, number: first.phone }
        : undefined
    );
  }, [messageBody, prepSummary.perRecipient]);

  const balancePlan = useMemo(
    () =>
      computeCampaignBalancePlan({
        currentBalance: userBalance,
        previousReservedParts: editingCampaign?.reservedParts || 0,
        nextTotalParts: prepSummary.totalParts,
        singleUserMode: singleUserOwnerMode,
      }),
    [userBalance, editingCampaign, prepSummary.totalParts, singleUserOwnerMode]
  );

  const parsedScheduleUtcMs = useMemo(
    () => parseDhakaDateTimeToUtcMs(scheduleDate, scheduleTime),
    [scheduleDate, scheduleTime]
  );
  const scheduleCheck = useMemo(
    () => (mode === 'scheduled' ? validateScheduleFutureMs(parsedScheduleUtcMs) : { valid: true, reasonBn: null }),
    [mode, parsedScheduleUtcMs]
  );

  const filteredContactsPicker = useMemo(() => {
    const q = contactSearch.trim().toLowerCase();
    return contacts
      .filter((c) => !q || c.name.toLowerCase().includes(q) || c.phone.includes(q))
      .slice(0, 60);
  }, [contacts, contactSearch]);

  const handleSubmitCampaign = async (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback(null);

    if (!isOnline) {
      setFeedback({ type: 'err', text: getBlockedMessage() });
      return;
    }

    if (!name.trim()) {
      setFeedback({
        type: 'err',
        text: tr('ক্যাম্পেইনের একটি নাম দিন।', 'Please enter a campaign name.'),
      });
      return;
    }
    if (!prepSummary.valid) {
      setFeedback({
        type: 'err',
        text:
          prepSummary.errorBn ||
          tr('ক্যাম্পেইনের তথ্য যাচাই করুন।', 'Please verify your campaign details.'),
      });
      return;
    }
    if (!balancePlan.allowed) {
      setFeedback({
        type: 'err',
        text:
          balancePlan.reasonBn ||
          tr('পর্যাপ্ত SMS ব্যালেন্স নেই।', 'Insufficient SMS balance.'),
      });
      return;
    }
    if (mode === 'scheduled' && !scheduleCheck.valid) {
      setFeedback({
        type: 'err',
        text:
          scheduleCheck.reasonBn ||
          tr('সঠিক শিডিউল সময় দিন।', 'Please enter a valid schedule time.'),
      });
      return;
    }

    setSubmitting(true);
    try {
      if (editingCampaign) {
        const res = await updateScheduledCampaignApi(editingCampaign.id, {
          name: name.trim(),
          templateId: templateId || null,
          messageBody,
          selectedGroupIds,
          selectedContactIds,
          pastedNumbersText,
          scheduleDate,
          scheduleTime,
        });
        setFeedback({ type: 'ok', text: res.message });
      } else {
        const res = await createCampaignApi({
          name: name.trim(),
          templateId: templateId || null,
          messageBody,
          selectedGroupIds,
          selectedContactIds,
          pastedNumbersText,
          mode,
          scheduleDate: mode === 'scheduled' ? scheduleDate : undefined,
          scheduleTime: mode === 'scheduled' ? scheduleTime : undefined,
        });
        setFeedback({ type: 'ok', text: res.message });
        clearDraft();
      }
      setView('list');
      setEditingCampaign(null);
    } catch (err) {
      setFeedback({
        type: 'err',
        text:
          err instanceof Error
            ? err.message
            : tr('ক্যাম্পেইন সংরক্ষণ করা যায়নি।', 'Could not save campaign.'),
      });
    } finally {
      setSubmitting(false);
    }
  };

  const handleConfirmCancelScheduled = async () => {
    if (!cancelTarget) return;
    if (!isOnline) {
      setFeedback({ type: 'err', text: getBlockedMessage() });
      setCancelTarget(null);
      return;
    }
    setCancelling(true);
    try {
      const res = await cancelScheduledCampaignApi(cancelTarget.id);
      setFeedback({ type: 'ok', text: res.message });
      setCancelTarget(null);
    } catch (err) {
      setFeedback({
        type: 'err',
        text:
          err instanceof Error
            ? err.message
            : tr('ক্যাম্পেইন বাতিল করা যায়নি।', 'Could not cancel campaign.'),
      });
    } finally {
      setCancelling(false);
    }
  };

  const handleConfirmReduced = async (campaignId: string) => {
    if (!isOnline) {
      setFeedback({ type: 'err', text: getBlockedMessage() });
      return;
    }
    setConfirmingId(campaignId);
    setFeedback(null);
    try {
      const res = await confirmReducedCampaignApi(campaignId);
      setFeedback({ type: 'ok', text: res.message });
    } catch (err) {
      setFeedback({
        type: 'err',
        text:
          err instanceof Error
            ? err.message
            : tr('নিশ্চিত করা যায়নি।', 'Could not confirm reduced campaign.'),
      });
    } finally {
      setConfirmingId(null);
    }
  };

  const handleDeclineReduced = async (campaignId: string) => {
    if (!isOnline) {
      setFeedback({ type: 'err', text: getBlockedMessage() });
      return;
    }
    setConfirmingId(campaignId);
    setFeedback(null);
    try {
      const res = await declineReducedCampaignApi(campaignId);
      setFeedback({ type: 'ok', text: res.message });
    } catch (err) {
      setFeedback({
        type: 'err',
        text:
          err instanceof Error
            ? err.message
            : tr('বাতিল করা যায়নি।', 'Could not decline campaign.'),
      });
    } finally {
      setConfirmingId(null);
    }
  };

  if (view === 'builder') {
    return (
      <div className="space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <button
            type="button"
            onClick={() => setView('list')}
            className="min-h-[40px] px-3 py-1.5 rounded-xl border border-[#DFD8CC] bg-white text-sm font-semibold text-[#122622] inline-flex items-center gap-1.5 hover:bg-[#FAF6F0] cursor-pointer"
          >
            <ArrowLeft className="w-4 h-4" />
            {tr('ক্যাম্পেইন তালিকায় ফিরুন', 'Back to Campaigns')}
          </button>
          <h1 className="text-2xl sm:text-3xl font-bold text-[#122622]">
            {editingCampaign
              ? tr('শিডিউল ক্যাম্পেইন সম্পাদনা', 'Edit Scheduled Campaign')
              : tr('নতুন ক্যাম্পেইন তৈরি', 'Create New Campaign')}
          </h1>
        </div>

        {!editingCampaign &&
          (restoredFromDraft || (!isOnline && (name.trim() || messageBody.trim()))) && (
            <div
              role="status"
              className="rounded-[16px] bg-[#FFF8EB] border border-[#F3D79B] px-4 py-3 text-xs sm:text-sm text-[#8A5A00] flex flex-wrap items-center justify-between gap-2"
            >
              <span>
                {tr(
                  'অপ্রেরিত ক্যাম্পেইন খসড়া (ডিভাইসে সংরক্ষিত) — ইন্টারনেট ফিরলেও নিজে থেকে শুরু হবে না।',
                  'Unsent campaign draft (saved on device) — will not launch automatically on reconnect.'
                )}
              </span>
              <button
                type="button"
                onClick={() => {
                  setName('');
                  setMessageBody('');
                  setPastedNumbersText('');
                  clearDraft();
                }}
                className="font-semibold underline underline-offset-2 cursor-pointer"
              >
                {tr('খসড়া মুছুন', 'Discard draft')}
              </button>
            </div>
          )}

        {feedback && (
          <div
            role="alert"
            className={`rounded-[16px] p-4 text-sm font-medium border ${
              feedback.type === 'ok'
                ? 'bg-[#EEF6F4] border-[#C6E2DC] text-[#0E6B5C]'
                : 'bg-[#FDF2F2] border-[#F5C6C6] text-[#9B1C1C]'
            }`}
          >
            {feedback.text}
          </div>
        )}

        <form onSubmit={(e) => void handleSubmitCampaign(e)} className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          {/* Left 2 cols: Inputs */}
          <div className="lg:col-span-2 space-y-5">
            <div className="card-surface p-5 border border-[#ECE5DA] space-y-4">
              <div className="space-y-1.5">
                <label className="block text-sm font-semibold text-[#122622]">
                  {tr('ক্যাম্পেইনের নাম', 'Campaign Name')}
                </label>
                <input
                  type="text"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  required
                  maxLength={100}
                  placeholder={tr('উদা: শীতকালীন ক্লিয়ারেন্স সেল', 'e.g. Winter Clearance Sale')}
                  className="w-full min-h-[44px] px-3.5 py-2 rounded-xl border border-[#DFD8CC] text-sm focus:outline-none focus:ring-2 focus:ring-[#0E6B5C]"
                />
              </div>

              {templates.length > 0 && (
                <div className="space-y-1.5">
                  <label className="block text-sm font-semibold text-[#122622]">
                    {tr('টেমপ্লেট বাছাই (ঐচ্ছিক)', 'Choose Template (Optional)')}
                  </label>
                  <select
                    value={templateId}
                    onChange={(e) => handleSelectTemplate(e.target.value)}
                    className="w-full min-h-[44px] px-3.5 py-2 rounded-xl border border-[#DFD8CC] bg-white text-sm focus:outline-none focus:ring-2 focus:ring-[#0E6B5C]"
                  >
                    <option value="">
                      {tr('হাতে বার্তা লিখুন / কোনো টেমপ্লেট নয়', 'Write custom message / No template')}
                    </option>
                    {templates.map((t) => (
                      <option key={t.id} value={t.id} data-no-translate="true">
                        {t.title}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <div className="space-y-1.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label className="text-sm font-semibold text-[#122622]">
                    {tr('SMS বার্তা', 'SMS Message')}
                  </label>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => insertVariable('{name}')}
                      className="px-2.5 py-1 rounded-lg bg-[#EEF6F4] text-[#0E6B5C] font-mono text-xs font-bold cursor-pointer"
                    >
                      + {'{name}'}
                    </button>
                    <button
                      type="button"
                      onClick={() => insertVariable('{number}')}
                      className="px-2.5 py-1 rounded-lg bg-[#EEF6F4] text-[#0E6B5C] font-mono text-xs font-bold cursor-pointer"
                    >
                      + {'{number}'}
                    </button>
                  </div>
                </div>
                <textarea
                  ref={textareaRef}
                  rows={4}
                  value={messageBody}
                  onChange={(e) => setMessageBody(e.target.value)}
                  required
                  maxLength={1000}
                  placeholder={tr(
                    'প্রিয় {name}, আপনার জন্য বিশেষ ছাড় চলছে...',
                    'Hi {name}, your exclusive offer is live...'
                  )}
                  className="w-full px-3.5 py-2.5 rounded-xl border border-[#DFD8CC] text-sm focus:outline-none focus:ring-2 focus:ring-[#0E6B5C]"
                />
                <div className="flex flex-wrap justify-between text-xs text-[#5A6A65] tabular-nums">
                  <span>
                    {samplePreview.encoding === 'unicode'
                      ? tr('বাংলা (Unicode)', 'Bangla (Unicode)')
                      : tr('ইংরেজি (GSM)', 'English (GSM)')}{' '}
                    · {formatNumber(samplePreview.charCount)} {tr('অক্ষর', 'chars')} ·{' '}
                    {formatNumber(samplePreview.parts)} {tr('পার্ট/প্রাপক', 'parts/recipient')}
                  </span>
                  <span>
                    {tr('সাধারণ SIM নম্বর থেকে পাঠানো হবে', 'Sent via standard SIM numbers')}
                  </span>
                </div>
              </div>
            </div>

            {/* Recipients Selection */}
            <div className="card-surface p-5 border border-[#ECE5DA] space-y-4">
              <h2 className="text-lg font-bold text-[#122622]">
                {tr('প্রাপক নির্বাচন', 'Select Recipients')}
              </h2>

              {groups.length > 0 && (
                <div className="space-y-1.5">
                  <label className="block text-sm font-semibold text-[#122622]">
                    {tr('কনট্যাক্ট গ্রুপ', 'Contact Groups')}
                  </label>
                  <div className="flex flex-wrap gap-2">
                    {groups.map((g) => {
                      const active = selectedGroupIds.includes(g.id);
                      const count = contacts.filter((c) => (c.groupIds || []).includes(g.id)).length;
                      return (
                        <button
                          key={g.id}
                          type="button"
                          onClick={() =>
                            setSelectedGroupIds((prev) =>
                              prev.includes(g.id) ? prev.filter((id) => id !== g.id) : [...prev, g.id]
                            )
                          }
                          className={`px-3 py-1.5 rounded-xl text-xs font-semibold border cursor-pointer ${
                            active
                              ? 'brand-bg text-white border-transparent'
                              : 'bg-[#FAF6F0] text-[#44544F] border-[#DFD8CC]'
                          }`}
                        >
                          <span data-no-translate="true">{g.name}</span> ({formatNumber(count)})
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {contacts.length > 0 && (
                <div className="space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <label className="text-sm font-semibold text-[#122622]">
                      {tr(
                        `আলাদা কনট্যাক্ট বাছাই (${formatNumber(selectedContactIds.length)} নির্বাচিত)`,
                        `Individual Contacts (${formatNumber(selectedContactIds.length)} selected)`
                      )}
                    </label>
                    <input
                      type="text"
                      value={contactSearch}
                      onChange={(e) => setContactSearch(e.target.value)}
                      placeholder={tr('নাম বা নম্বর খুঁজুন...', 'Search name or phone...')}
                      className="min-h-[36px] px-3 py-1 rounded-lg border border-[#DFD8CC] text-xs"
                    />
                  </div>
                  <div className="max-h-40 overflow-y-auto grid grid-cols-1 sm:grid-cols-2 gap-1.5 p-2 rounded-xl bg-[#FAF6F0] border border-[#E8E2D9]">
                    {filteredContactsPicker.map((c) => {
                      const checked = selectedContactIds.includes(c.id);
                      return (
                        <label
                          key={c.id}
                          className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-white border border-[#ECE5DA] text-xs cursor-pointer"
                        >
                          <span className="flex items-center gap-2 min-w-0">
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() =>
                                setSelectedContactIds((prev) =>
                                  prev.includes(c.id)
                                    ? prev.filter((id) => id !== c.id)
                                    : [...prev, c.id]
                                )
                              }
                            />
                            <span className="truncate font-semibold text-[#122622]" data-no-translate="true">
                              {c.name}
                            </span>
                          </span>
                          <span className="font-mono text-[11px] text-[#5A6A65] shrink-0">
                            {c.optedOut ? tr('অব্যাহতি', 'Opted out') : c.phone}
                          </span>
                        </label>
                      );
                    })}
                  </div>
                </div>
              )}

              <div className="space-y-1.5">
                <label className="block text-sm font-semibold text-[#122622]">
                  {tr(
                    'অতিরিক্ত নম্বর পেস্ট করুন (প্রতি লাইনে বা কমা দিয়ে)',
                    'Paste extra numbers (one per line or comma-separated)'
                  )}
                </label>
                <textarea
                  rows={3}
                  value={pastedNumbersText}
                  onChange={(e) => setPastedNumbersText(e.target.value)}
                  placeholder={'01712345678\n01812345678'}
                  className="w-full px-3.5 py-2 rounded-xl border border-[#DFD8CC] font-mono text-xs focus:outline-none focus:ring-2 focus:ring-[#0E6B5C]"
                />
              </div>
            </div>

            {/* Timing Selection */}
            <div className="card-surface p-5 border border-[#ECE5DA] space-y-4">
              <h2 className="text-lg font-bold text-[#122622]">
                {tr('পাঠানোর সময়', 'Delivery Timing')}
              </h2>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {!editingCampaign && (
                  <button
                    type="button"
                    onClick={() => setMode('now')}
                    className={`p-3.5 rounded-xl border text-left cursor-pointer ${
                      mode === 'now'
                        ? 'brand-soft-bg brand-border border-2'
                        : 'bg-[#FAF6F0]/60 border-[#DFD8CC]'
                    }`}
                  >
                    <div className="text-sm font-bold text-[#122622] flex items-center gap-2">
                      <Send className="w-4 h-4 brand-text" />
                      {tr('এখনই পাঠান', 'Send Now')}
                    </div>
                  </button>
                )}

                <button
                  type="button"
                  onClick={() => setMode('scheduled')}
                  className={`p-3.5 rounded-xl border text-left cursor-pointer ${
                    mode === 'scheduled'
                      ? 'brand-soft-bg brand-border border-2'
                      : 'bg-[#FAF6F0]/60 border-[#DFD8CC]'
                  }`}
                >
                  <div className="text-sm font-bold text-[#122622] flex items-center gap-2">
                    <CalendarClock className="w-4 h-4 brand-text" />
                    {tr('সময় নির্ধারণ করুন (বাংলাদেশ সময়)', 'Schedule (Bangladesh Time)')}
                  </div>
                </button>
              </div>

              {mode === 'scheduled' && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                  <div className="space-y-1">
                    <label className="block text-xs font-semibold text-[#122622]">
                      {tr('তারিখ (Asia/Dhaka)', 'Date (Asia/Dhaka)')}
                    </label>
                    <input
                      type="date"
                      value={scheduleDate}
                      onChange={(e) => setScheduleDate(e.target.value)}
                      required
                      className="w-full min-h-[42px] px-3 py-2 rounded-xl border border-[#DFD8CC] text-sm"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="block text-xs font-semibold text-[#122622]">
                      {tr('সময় (UTC+6)', 'Time (UTC+6)')}
                    </label>
                    <input
                      type="time"
                      value={scheduleTime}
                      onChange={(e) => setScheduleTime(e.target.value)}
                      required
                      className="w-full min-h-[42px] px-3 py-2 rounded-xl border border-[#DFD8CC] text-sm"
                    />
                  </div>
                  <div className="sm:col-span-2 text-xs font-medium text-[#0E6B5C]">
                    {tr('নির্বাচিত সময়:', 'Selected time:')}{' '}
                    {language === 'en'
                      ? formatDhakaDateTimeEn(parsedScheduleUtcMs)
                      : formatDhakaDateTimeBn(parsedScheduleUtcMs)}
                    {!scheduleCheck.valid && scheduleCheck.reasonBn && (
                      <div className="text-[#9B1C1C] mt-1">{scheduleCheck.reasonBn}</div>
                    )}
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* Right Summary Card */}
          <div className="space-y-4">
            <div className="card-surface p-5 border border-[#ECE5DA] space-y-4 lg:sticky lg:top-6">
              <h2 className="text-lg font-bold text-[#122622]">
                {tr('ক্যাম্পেইন সারসংক্ষেপ', 'Campaign Summary')}
              </h2>

              <div className="space-y-2.5 text-sm">
                <div className="flex justify-between">
                  <span className="text-[#5A6A65]">{tr('বৈধ প্রাপক:', 'Valid recipients:')}</span>
                  <span className="font-bold text-[#122622] tabular-nums">
                    {language === 'en'
                      ? formatNumber(prepSummary.uniqueValidCount)
                      : `${formatNumber(prepSummary.uniqueValidCount)} জন`}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-[#5A6A65]">{tr('মোট SMS পার্ট:', 'Total SMS parts:')}</span>
                  <span className="font-bold brand-text tabular-nums">
                    {formatNumber(prepSummary.totalParts)} SMS
                  </span>
                </div>
                {prepSummary.duplicatesRemoved > 0 && (
                  <div className="flex justify-between text-xs text-[#A66E0A]">
                    <span>{tr('ডুপ্লিকেট বাদ:', 'Duplicates removed:')}</span>
                    <span className="font-bold tabular-nums">
                      {language === 'en'
                        ? formatNumber(prepSummary.duplicatesRemoved)
                        : `${formatNumber(prepSummary.duplicatesRemoved)}টি`}
                    </span>
                  </div>
                )}
                {prepSummary.optedOutExcludedCount > 0 && (
                  <div className="flex justify-between text-xs text-[#9B1C1C]">
                    <span>{tr('"SMS পাঠাবেন না" বাদ:', 'Opted-out excluded:')}</span>
                    <span className="font-bold tabular-nums">
                      {language === 'en'
                        ? formatNumber(prepSummary.optedOutExcludedCount)
                        : `${formatNumber(prepSummary.optedOutExcludedCount)} জন`}
                    </span>
                  </div>
                )}
                {prepSummary.invalidNumbers.length > 0 && (
                  <div className="rounded-lg bg-[#FFF8EB] border border-[#F3D79B] p-2.5 text-xs text-[#8A5A00]">
                    {tr(
                      `অবৈধ নম্বর বাদ পড়েছে (${formatNumber(prepSummary.invalidNumbers.length)}টি): `,
                      `Invalid numbers skipped (${formatNumber(prepSummary.invalidNumbers.length)}): `
                    )}
                    {prepSummary.invalidNumbers.slice(0, 5).join(', ')}
                  </div>
                )}
              </div>

              <div className="pt-3 border-t border-[#F0EAE1] space-y-2">
                {singleUserOwnerMode ? (
                  <div className="rounded-xl bg-[#EEF6F4] border border-[#C6E2DC] p-3 text-xs text-[#0E6B5C]">
                    {tr(
                      'Single-User মোড: আপনার নিজস্ব SIM স্টক থেকে পাঠানো হবে (ওয়ালেট কাটা হবে না)।',
                      'Single-User Mode: Sends from your own SIM stock (wallet is not deducted).'
                    )}
                  </div>
                ) : (
                  <>
                    <div className="flex justify-between text-xs">
                      <span className="text-[#5A6A65]">
                        {tr('আপনার বর্তমান ব্যালেন্স:', 'Current balance:')}
                      </span>
                      <span className="font-bold text-[#122622] tabular-nums">
                        {formatNumber(userBalance)} SMS
                      </span>
                    </div>
                    {!balancePlan.allowed && balancePlan.reasonBn && (
                      <div className="rounded-xl bg-[#FDF2F2] border border-[#F5C6C6] p-3 text-xs text-[#9B1C1C]">
                        {balancePlan.reasonBn}
                      </div>
                    )}
                  </>
                )}
              </div>

              <button
                type="submit"
                disabled={
                  !isOnline ||
                  submitting ||
                  !prepSummary.valid ||
                  !balancePlan.allowed ||
                  (mode === 'scheduled' && !scheduleCheck.valid)
                }
                className="w-full min-h-[48px] px-4 py-3 rounded-xl brand-bg text-white text-sm font-bold inline-flex items-center justify-center gap-2 disabled:opacity-50 cursor-pointer"
              >
                {!isOnline ? (
                  tr('অফলাইন — ক্যাম্পেইন পাঠানো বন্ধ', 'Offline — Campaign paused')
                ) : submitting ? (
                  tr('প্রক্রিয়াকরণ হচ্ছে...', 'Processing...')
                ) : editingCampaign ? (
                  tr('শিডিউল আপডেট করুন', 'Update Schedule')
                ) : mode === 'scheduled' ? (
                  <>
                    <CalendarClock className="w-4 h-4" />
                    {tr('ক্যাম্পেইন শিডিউল করুন', 'Schedule Campaign')}
                  </>
                ) : (
                  <>
                    <Rocket className="w-4 h-4" />
                    {tr('এখনই ক্যাম্পেইন শুরু করুন', 'Launch Campaign Now')}
                  </>
                )}
              </button>
            </div>
          </div>
        </form>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl sm:text-3xl font-bold text-[#122622]">
          {tr('ক্যাম্পেইন', 'Campaigns')}
        </h1>
        <button
          type="button"
          onClick={openNewBuilder}
          className="min-h-[44px] px-4 py-2 rounded-xl brand-bg text-white text-sm font-semibold inline-flex items-center gap-1.5 cursor-pointer"
        >
          <Plus className="w-4 h-4" />
          {tr('নতুন ক্যাম্পেইন', 'New Campaign')}
        </button>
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

      {campaigns.length === 0 ? (
        <div className="card-surface p-8 border border-[#ECE5DA] text-center space-y-2">
          <Rocket className="w-8 h-8 text-[#5A6A65] mx-auto" />
          <p className="text-base font-semibold text-[#122622]">
            {tr('এখনও কোনো ক্যাম্পেইন চালানো হয়নি', 'No campaigns launched yet')}
          </p>
          <p className="text-sm text-[#5A6A65]">
            {tr(
              'গ্রুপ বা কনট্যাক্ট তালিকা থেকে একসাথে বাল্ক SMS পাঠান অথবা বাংলাদেশ সময়ে শিডিউল করুন।',
              'Send bulk SMS to contact groups or schedule campaigns in Bangladesh time.'
            )}
          </p>
        </div>
      ) : (
        <div className="space-y-4">
          {campaigns.map((c) => {
            const total = Math.max(1, c.totalRecipients || 1);
            const processedCount = (c.sentCount || 0) + (c.failedCount || 0);
            const pct = Math.min(100, Math.round((processedCount / total) * 100));
            const statusTone =
              c.status === 'completed'
                ? 'bg-[#EEF6F4] text-[#0E6B5C]'
                : c.status === 'failed_to_queue' || c.status === 'cancelled' || c.status === 'rejected'
                  ? 'bg-[#FDF2F2] text-[#9B1C1C]'
                  : c.status === 'scheduled' ||
                      c.status === 'pending_approval' ||
                      c.status === 'reduced_pending_confirm'
                    ? 'bg-[#FFF8EB] text-[#8A5A00]'
                    : 'bg-[#E9F2FF] text-[#1D4ED8]';

            return (
              <div key={c.id} className="card-surface p-5 border border-[#ECE5DA] space-y-4">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="text-lg font-bold text-[#122622]" data-no-translate="true">
                        {c.name}
                      </h3>
                      <span className={`px-2.5 py-0.5 rounded-lg text-xs font-bold ${statusTone}`}>
                        {language === 'en'
                          ? getCampaignStatusLabelEn(c.status)
                          : getCampaignStatusLabelBn(c.status)}
                      </span>
                    </div>
                    <div className="text-xs text-[#5A6A65] tabular-nums">
                      {c.mode === 'scheduled' && c.scheduledAtMs
                        ? `${tr('নির্ধারিত সময়:', 'Scheduled for:')} ${
                            language === 'en'
                              ? formatDhakaDateTimeEn(c.scheduledAtMs)
                              : formatDhakaDateTimeBn(c.scheduledAtMs)
                          }`
                        : `${tr('তৈরি:', 'Created:')} ${formatDateTime(c.createdAt)}`}
                    </div>
                  </div>

                  {c.status === 'scheduled' && (
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => openEditScheduledBuilder(c)}
                        className="min-h-[38px] px-3 py-1.5 rounded-xl border border-[#DFD8CC] text-xs font-semibold text-[#122622] inline-flex items-center gap-1 cursor-pointer"
                      >
                        <Edit3 className="w-3.5 h-3.5" />
                        {tr('সম্পাদনা', 'Edit')}
                      </button>
                      <button
                        type="button"
                        onClick={() => setCancelTarget(c)}
                        className="min-h-[38px] px-3 py-1.5 rounded-xl border border-[#F5C6C6] text-xs font-semibold text-[#9B1C1C] inline-flex items-center gap-1 cursor-pointer"
                      >
                        <XCircle className="w-3.5 h-3.5" />
                        {tr('বাতিল করুন', 'Cancel')}
                      </button>
                    </div>
                  )}
                </div>

                <p
                  data-no-translate="true"
                  className="text-sm text-[#2A3A35] bg-[#FAF6F0]/60 p-3 rounded-xl border border-[#F0EAE1] break-words"
                >
                  {c.messageBody}
                </p>

                {c.status === 'failed_to_queue' && c.failureReason && (
                  <div className="rounded-xl bg-[#FDF2F2] border border-[#F5C6C6] p-3 text-xs text-[#9B1C1C] flex items-start gap-2">
                    <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                    <span>{c.failureReason}</span>
                  </div>
                )}

                {c.status === 'pending_approval' && (
                  <div className="rounded-xl bg-[#FFF8EB] border border-[#F3D79B] p-3 text-xs text-[#8A5A00]">
                    {c.approvalReasonBn ||
                      tr(
                        'ক্যাম্পেইনটি নিরাপত্তার স্বার্থে অ্যাডমিন অনুমোদনের অপেক্ষায় রয়েছে।',
                        'This campaign is awaiting admin approval for safety verification.'
                      )}
                  </div>
                )}

                {c.status === 'rejected' && (
                  <div className="rounded-xl bg-[#FDF2F2] border border-[#F5C6C6] p-3 text-xs text-[#9B1C1C] space-y-1">
                    <div className="font-bold">
                      {tr(
                        'ক্যাম্পেইনটি প্রত্যাখ্যাত হয়েছে (রিজার্ভ ব্যালেন্স ফেরত দেওয়া হয়েছে)',
                        'Campaign was rejected (reserved balance has been refunded)'
                      )}
                    </div>
                    {c.rejectionReasonBn && (
                      <div>
                        {tr('কারণ:', 'Reason:')} {c.rejectionReasonBn}
                      </div>
                    )}
                  </div>
                )}

                {c.status === 'reduced_pending_confirm' && c.proposedReducedCount && (
                  <div className="rounded-xl bg-[#FFF8EB] border border-[#F3D79B] p-4 space-y-2.5">
                    <div className="text-xs sm:text-sm font-semibold text-[#8A5A00]">
                      {tr(
                        `অ্যাডমিন এই ক্যাম্পেইনের প্রাপক সংখ্যা কমিয়ে ${formatNumber(c.proposedReducedCount)} জন করার প্রস্তাব দিয়েছেন। আপনি নিশ্চিত করলে কেবল প্রথম ${formatNumber(c.proposedReducedCount)}টি প্রাপকের কাছে SMS যাবে এবং বাকি ব্যালেন্স ফেরত দেওয়া হবে।`,
                        `Admin proposed reducing recipients to ${formatNumber(c.proposedReducedCount)}. If confirmed, only the first ${formatNumber(c.proposedReducedCount)} recipients will receive SMS and the remaining balance will be refunded.`
                      )}
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        disabled={confirmingId === c.id}
                        onClick={() => void handleConfirmReduced(c.id)}
                        className="min-h-[38px] px-4 py-1.5 rounded-xl bg-[#0E6B5C] text-white text-xs font-semibold cursor-pointer disabled:opacity-60"
                      >
                        {tr('নিশ্চিত করুন ও পাঠান', 'Confirm & Send')}
                      </button>
                      <button
                        type="button"
                        disabled={confirmingId === c.id}
                        onClick={() => void handleDeclineReduced(c.id)}
                        className="min-h-[38px] px-4 py-1.5 rounded-xl bg-white border border-[#F5C6C6] text-[#9B1C1C] text-xs font-semibold cursor-pointer disabled:opacity-60"
                      >
                        {tr('বাতিল ও ফেরত নিন', 'Cancel & Refund')}
                      </button>
                    </div>
                  </div>
                )}

                {/* Live Progress Bar & Metrics */}
                <div className="space-y-2">
                  {(c.status === 'running' || c.status === 'completed') && (
                    <div className="h-2 w-full rounded-full bg-[#EFEAE0] overflow-hidden">
                      <div
                        className="h-full brand-bg transition-all duration-300"
                        style={{ width: `${pct}%` }}
                      />
                    </div>
                  )}

                  <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 text-xs tabular-nums">
                    <div className="p-2.5 rounded-xl bg-[#FAF6F0]">
                      <div className="text-[#5A6A65]">{tr('মোট প্রাপক', 'Recipients')}</div>
                      <div className="font-bold text-[#122622] text-sm">
                        {language === 'en'
                          ? formatNumber(c.totalRecipients)
                          : `${formatNumber(c.totalRecipients)} জন`}
                      </div>
                    </div>
                    <div className="p-2.5 rounded-xl bg-[#FAF6F0]">
                      <div className="text-[#5A6A65]">{tr('অপেক্ষমাণ', 'Pending')}</div>
                      <div className="font-bold text-[#A66E0A] text-sm">
                        {formatNumber(c.pendingCount)}
                      </div>
                    </div>
                    <div className="p-2.5 rounded-xl bg-[#FAF6F0]">
                      <div className="text-[#5A6A65]">{tr('পাঠানো', 'Sent')}</div>
                      <div className="font-bold text-[#0E6B5C] text-sm">
                        {formatNumber(c.sentCount)}
                      </div>
                    </div>
                    <div className="p-2.5 rounded-xl bg-[#FAF6F0]">
                      <div className="text-[#5A6A65]">{tr('ডেলিভারি', 'Delivered')}</div>
                      <div className="font-bold text-[#0E6B5C] text-sm flex items-center gap-1">
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        {formatNumber(c.deliveredCount)}
                      </div>
                    </div>
                    <div className="p-2.5 rounded-xl bg-[#FAF6F0]">
                      <div className="text-[#5A6A65]">{tr('ব্যর্থ', 'Failed')}</div>
                      <div className="font-bold text-[#9B1C1C] text-sm">
                        {formatNumber(c.failedCount)}
                      </div>
                    </div>
                  </div>

                  {(c.optedOutExcludedCount > 0 ||
                    (c.globalOptOutExcludedCount ?? 0) > 0 ||
                    c.duplicatesRemoved > 0) && (
                    <div className="text-[11px] text-[#5A6A65] tabular-nums">
                      {tr(
                        `স্বয়ংক্রিয় ফিল্টার: অব্যাহতি প্রাপ্ত বাদ ${formatNumber(c.optedOutExcludedCount)} জন · গ্লোবাল Opt-Out বাদ ${formatNumber(c.globalOptOutExcludedCount ?? 0)} জন · ডুপ্লিকেট বাদ ${formatNumber(c.duplicatesRemoved)}টি · মোট পার্ট ${formatNumber(c.totalParts)} SMS`,
                        `Auto-filter: Opted-out excluded ${formatNumber(c.optedOutExcludedCount)} · Global opt-out ${formatNumber(c.globalOptOutExcludedCount ?? 0)} · Duplicates removed ${formatNumber(c.duplicatesRemoved)} · Total parts ${formatNumber(c.totalParts)} SMS`
                      )}
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Confirm Cancel Scheduled Campaign */}
      <Modal
        open={Boolean(cancelTarget)}
        title={tr('শিডিউল ক্যাম্পেইন বাতিল', 'Cancel Scheduled Campaign')}
        onClose={() => setCancelTarget(null)}
      >
        {cancelTarget && (
          <div className="space-y-4">
            <p className="text-sm text-[#2A3A35]">
              {tr('আপনি কি নিশ্চিতভাবে ', 'Are you sure you want to cancel the campaign ')}
              <strong data-no-translate="true">{cancelTarget.name}</strong>
              {tr(' ক্যাম্পেইনটি বাতিল করতে চান?', '?')}
              {!cancelTarget.singleUserMode && cancelTarget.reservedParts > 0
                ? tr(
                    ` রিজার্ভ থাকা ${formatNumber(cancelTarget.reservedParts)} SMS আপনার ওয়ালেটে ফেরত দেওয়া হবে।`,
                    ` ${formatNumber(cancelTarget.reservedParts)} reserved SMS will be refunded to your wallet.`
                  )
                : ''}
            </p>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setCancelTarget(null)}
                className="min-h-[42px] px-4 py-2 rounded-xl border border-[#DFD8CC] text-sm font-semibold text-[#5A6A65] cursor-pointer"
              >
                {tr('ফিরে যান', 'Go Back')}
              </button>
              <button
                type="button"
                disabled={cancelling}
                onClick={() => void handleConfirmCancelScheduled()}
                className="min-h-[42px] px-4 py-2 rounded-xl bg-[#9B1C1C] text-white text-sm font-semibold disabled:opacity-60 cursor-pointer"
              >
                {cancelling
                  ? tr('বাতিল হচ্ছে...', 'Cancelling...')
                  : tr('বাতিল নিশ্চিত করুন', 'Confirm Cancel')}
              </button>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}
