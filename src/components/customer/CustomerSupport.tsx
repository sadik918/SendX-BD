import React, { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  LifeBuoy,
  Mail,
  MessageSquarePlus,
  Phone,
  Send,
  X,
} from 'lucide-react';
import {
  createSupportTicketApi,
  markSupportTicketCustomerReadApi,
  replySupportTicketCustomerApi,
  subscribeTicketMessages,
} from '../../services/firestoreService';
import { botCheckApi } from '../../services/prompt11Service';
import type {
  SupportTicketCategory,
  SupportTicketMessageRecord,
  SupportTicketRecord,
  SupportTicketStatus,
} from '../../types/models';
import {
  canReopenClosedTicket,
  SUPPORT_CATEGORY_LABELS_BN,
  SUPPORT_STATUS_LABELS_BN,
} from '../../utils/prompt08Rules';
import { auth } from '../../lib/firebase';
import { formatDateTime } from '../../utils/smsUtils';
import { useBrand } from '../BrandContext';
import { useOffline, useOfflineDraft } from '../OfflineContext';
import { usePreferences } from '../PreferencesContext';

interface CustomerSupportProps {
  tickets: SupportTicketRecord[];
  sendingSuspended?: boolean;
}

export function CustomerSupport({ tickets, sendingSuspended = false }: CustomerSupportProps) {
  const { branding } = useBrand();
  const { isOnline, getBlockedMessage } = useOffline();
  const { tr } = usePreferences();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [statusFilter, setStatusFilter] = useState<'all' | SupportTicketStatus>('all');
  const [messages, setMessages] = useState<SupportTicketMessageRecord[]>([]);
  const [replyText, setReplyText] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  // Create ticket modal
  const [createOpen, setCreateOpen] = useState(false);
  const [category, setCategory] = useState<SupportTicketCategory>('delivery');
  const [subject, setSubject] = useState('');
  const [body, setBody] = useState('');
  const [relatedTicketId, setRelatedTicketId] = useState<string | null>(null);
  const [honeypot, setHoneypot] = useState('');
  const ticketFormLoadedAtRef = useRef<number>(Date.now());

  const selectedTicket = tickets.find((t) => t.id === selectedId) ?? tickets[0] ?? null;

  const replyDraft = useOfflineDraft(
    `merchant_support_reply_${selectedTicket?.id || 'none'}`,
    auth.currentUser?.uid,
    { replyText: '' }
  );
  const newTicketDraft = useOfflineDraft('merchant_support_new', auth.currentUser?.uid, {
    subject: '',
    body: '',
  });

  useEffect(() => {
    const saved = replyDraft.loadDraft();
    if (saved?.replyText) {
      setReplyText(saved.replyText);
      replyDraft.setRestoredFromDraft(true);
    } else {
      setReplyText('');
      replyDraft.setRestoredFromDraft(false);
    }
  }, [selectedTicket?.id, replyDraft.loadDraft, replyDraft.setRestoredFromDraft]);

  useEffect(() => {
    if (!selectedTicket) return;
    replyDraft.saveDraft({ replyText });
  }, [replyText, selectedTicket?.id, replyDraft.saveDraft]);

  useEffect(() => {
    if (!createOpen) return;
    newTicketDraft.saveDraft({ subject, body });
  }, [createOpen, subject, body, newTicketDraft.saveDraft]);

  useEffect(() => {
    if (!selectedTicket) {
      setMessages([]);
      return;
    }
    if (selectedTicket.unreadByCustomer) {
      void markSupportTicketCustomerReadApi(selectedTicket.id).catch(() => {});
    }
    const unsub = subscribeTicketMessages(selectedTicket.id, setMessages);
    return () => unsub();
  }, [selectedTicket?.id, selectedTicket?.unreadByCustomer]);

  const filteredTickets = tickets.filter((t) =>
    statusFilter === 'all' ? true : t.status === statusFilter
  );

  const openNewTicketModal = (opts?: {
    cat?: SupportTicketCategory;
    subj?: string;
    relatedId?: string | null;
  }) => {
    setCategory(opts?.cat ?? (sendingSuspended ? 'account' : 'delivery'));
    const saved = !opts?.subj ? newTicketDraft.loadDraft() : null;
    setSubject(opts?.subj ?? saved?.subject ?? '');
    setBody(opts?.subj ? '' : saved?.body ?? '');
    if (saved && (saved.subject || saved.body)) {
      newTicketDraft.setRestoredFromDraft(true);
    }
    setRelatedTicketId(opts?.relatedId ?? null);
    setHoneypot('');
    ticketFormLoadedAtRef.current = Date.now();
    setCreateOpen(true);
  };

  const handleCreateTicket = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isOnline) {
      setFeedback({ type: 'err', text: getBlockedMessage() });
      return;
    }
    setSubmitting(true);
    setFeedback(null);
    try {
      await botCheckApi({
        website: honeypot,
        formLoadedAtMs: ticketFormLoadedAtRef.current,
      });
      const res = await createSupportTicketApi({
        category,
        subject: subject.trim(),
        message: body.trim(),
        relatedTicketId,
      });
      newTicketDraft.clearDraft();
      setCreateOpen(false);
      setSelectedId(res.ticketId);
      setFeedback({ type: 'ok', text: res.message });
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'টিকিট খোলা যায়নি।',
      });
    } finally {
      setSubmitting(false);
    }
  };

  const handleSendReply = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedTicket || !replyText.trim()) return;
    if (!isOnline) {
      setFeedback({ type: 'err', text: getBlockedMessage() });
      return;
    }
    setSubmitting(true);
    setFeedback(null);
    try {
      const res = await replySupportTicketCustomerApi(selectedTicket.id, replyText.trim());
      setReplyText('');
      replyDraft.clearDraft();
      setFeedback({ type: 'ok', text: res.message });
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'উত্তর পাঠানো যায়নি।',
      });
    } finally {
      setSubmitting(false);
    }
  };

  const closedMs = selectedTicket?.closedAt ? selectedTicket.closedAt.toMillis() : null;
  const reopenState = selectedTicket
    ? canReopenClosedTicket(selectedTicket.status, closedMs)
    : { canReplyDirectly: true, expired: false, daysSinceClosed: 0 };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl sm:text-3xl font-bold text-[#122622]">সাপোর্ট</h1>
        <button
          type="button"
          onClick={() => openNewTicketModal()}
          className="min-h-[42px] px-4 py-2 rounded-xl brand-bg text-white text-sm font-semibold inline-flex items-center gap-2 cursor-pointer"
        >
          <MessageSquarePlus className="w-4 h-4" /> নতুন টিকিট খুলুন
        </button>
      </div>

      {/* Honest attachment note + Branding support contacts */}
      <div className="card-surface p-4 border border-[#ECE5DA] flex flex-wrap items-center justify-between gap-3 text-xs sm:text-sm text-[#4E5E59]">
        <span>
          বর্তমানে ফাইল বা স্ক্রিনশট সংযুক্তির সুবিধা নেই — অনুগ্রহ করে বিস্তারিত তথ্য ও রেফারেন্স লিখে জানান।
        </span>
        {(branding.supportPhone || branding.supportEmail) && (
          <div className="flex flex-wrap items-center gap-3 text-xs font-semibold text-[#0E6B5C]">
            {branding.supportPhone && (
              <span className="inline-flex items-center gap-1" data-no-translate="true">
                <Phone className="w-3.5 h-3.5" /> {branding.supportPhone}
              </span>
            )}
            {branding.supportEmail && (
              <span className="inline-flex items-center gap-1" data-no-translate="true">
                <Mail className="w-3.5 h-3.5" /> {branding.supportEmail}
              </span>
            )}
          </div>
        )}
      </div>

      {feedback && (
        <div
          className={`rounded-xl px-4 py-3 text-sm border flex items-center gap-2 ${
            feedback.type === 'ok'
              ? 'bg-[#EEF6F4] border-[#BBDAD3] text-[#0E6B5C]'
              : 'bg-[#FDF2F2] border-[#F5C6C6] text-[#9B1C1C]'
          }`}
        >
          {feedback.type === 'ok' ? (
            <CheckCircle2 className="w-4 h-4 shrink-0" />
          ) : (
            <AlertCircle className="w-4 h-4 shrink-0" />
          )}
          <span>{feedback.text}</span>
        </div>
      )}

      {/* Status filters */}
      <div className="flex flex-wrap gap-2">
        {(['all', 'open', 'replied', 'closed'] as const).map((st) => (
          <button
            key={st}
            type="button"
            onClick={() => setStatusFilter(st)}
            className={`min-h-[36px] px-3.5 py-1.5 rounded-xl text-xs font-semibold cursor-pointer ${
              statusFilter === st
                ? 'bg-[#0E6B5C] text-white'
                : 'bg-white border border-[#E5DED3] text-[#3B4B46]'
            }`}
          >
            {st === 'all' ? 'সব টিকিট' : SUPPORT_STATUS_LABELS_BN[st]}
          </button>
        ))}
      </div>

      {tickets.length === 0 ? (
        <div className="card-surface p-8 text-center border border-[#ECE5DA] space-y-3">
          <LifeBuoy className="w-10 h-10 text-[#0E6B5C] mx-auto" />
          <p className="text-sm font-semibold text-[#122622]">
            আপনি এখনও কোনো সাপোর্ট টিকিট খোলেননি
          </p>
          <button
            type="button"
            onClick={() => openNewTicketModal()}
            className="min-h-[42px] px-5 py-2 rounded-xl brand-bg text-white text-sm font-semibold cursor-pointer"
          >
            প্রথম টিকিট খুলুন
          </button>
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          {/* Ticket list */}
          <div className="lg:col-span-5 space-y-2.5">
            {filteredTickets.length === 0 ? (
              <div className="card-surface p-6 text-center text-sm text-[#5A6A65] border border-[#ECE5DA]">
                এই ফিল্টারে কোনো টিকিট নেই।
              </div>
            ) : (
              filteredTickets.map((t) => {
                const isSelected = selectedTicket?.id === t.id;
                return (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => setSelectedId(t.id)}
                    className={`w-full text-left card-surface p-4 border transition-all cursor-pointer space-y-1.5 ${
                      isSelected
                        ? 'border-[#0E6B5C] ring-2 ring-[#0E6B5C]/15 bg-white'
                        : 'border-[#ECE5DA] hover:border-[#C8DFDA]'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <span className="font-bold text-sm text-[#122622] line-clamp-1 flex items-center gap-1.5">
                        {t.unreadByCustomer && (
                          <span className="w-2 h-2 rounded-full bg-[#E9A426] shrink-0" />
                        )}
                        <span data-no-translate="true">{t.subject}</span>
                      </span>
                      <span
                        className={`px-2 py-0.5 rounded-full text-[11px] font-semibold shrink-0 ${
                          t.status === 'open'
                            ? 'bg-[#FFF3DC] text-[#8A5A00]'
                            : t.status === 'replied'
                              ? 'bg-[#EEF6F4] text-[#0E6B5C]'
                              : 'bg-[#F0ECE4] text-[#5A6A65]'
                        }`}
                      >
                        {SUPPORT_STATUS_LABELS_BN[t.status]}
                      </span>
                    </div>
                    <p className="text-xs text-[#5A6A65] line-clamp-1" data-no-translate="true">
                      {t.lastMessagePreview}
                    </p>
                    <div className="flex items-center justify-between text-[11px] text-[#6B7A75]">
                      <span>{SUPPORT_CATEGORY_LABELS_BN[t.category]}</span>
                      <span>{formatDateTime(t.updatedAt)}</span>
                    </div>
                  </button>
                );
              })
            )}
          </div>

          {/* Conversation Thread */}
          <div className="lg:col-span-7">
            {selectedTicket ? (
              <div className="card-surface p-5 border border-[#ECE5DA] space-y-4">
                <div className="border-b border-[#ECE5DA] pb-3 flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <h2 className="font-bold text-base text-[#122622]" data-no-translate="true">
                      {selectedTicket.subject}
                    </h2>
                    <p className="text-xs text-[#5A6A65] mt-0.5">
                      বিভাগ: {SUPPORT_CATEGORY_LABELS_BN[selectedTicket.category]} · অবস্থা:{' '}
                      <span className="font-semibold text-[#122622]">
                        {SUPPORT_STATUS_LABELS_BN[selectedTicket.status]}
                      </span>
                    </p>
                    {selectedTicket.relatedTicketId && (
                      <p className="text-[11px] text-[#0E6B5C] mt-0.5">
                        পূর্ববর্তী টিকিট সূত্র: {selectedTicket.relatedTicketId}
                      </p>
                    )}
                  </div>
                </div>

                <div className="space-y-3 max-h-[420px] overflow-y-auto pr-1">
                  {messages.map((m) => {
                    const isCustomer = m.senderRole === 'customer';
                    return (
                      <div
                        key={m.id}
                        className={`rounded-xl p-3.5 text-sm border ${
                          isCustomer
                            ? 'bg-[#FAF6F0] border-[#E8E2D9] ml-0 sm:mr-6'
                            : 'bg-[#EEF6F4] border-[#C8DFDA] mr-0 sm:ml-6'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2 mb-1">
                          <span className="text-xs font-bold text-[#122622]">
                            {isCustomer ? (
                              'আপনি'
                            ) : (
                              <>
                                সাপোর্ট টিম (<span data-no-translate="true">{m.senderName}</span>)
                              </>
                            )}
                          </span>
                          <span className="text-[11px] text-[#6B7A75]">
                            {formatDateTime(m.createdAt)}
                          </span>
                        </div>
                        <p
                          data-no-translate="true"
                          className="text-sm text-[#1A2421] whitespace-pre-wrap leading-relaxed"
                        >
                          {m.body}
                        </p>
                      </div>
                    );
                  })}
                </div>

                {!reopenState.canReplyDirectly ? (
                  <div className="rounded-xl bg-[#FFF8EB] border border-[#F3D79B] p-4 space-y-2.5">
                    <p className="text-xs sm:text-sm text-[#8A5A00] font-medium">
                      এই টিকিটটি বন্ধ হওয়ার {reopenState.daysSinceClosed} দিন পার হয়ে গেছে (১৪ দিনের সীমা অতিক্রান্ত)। সরাসরি উত্তর দেওয়া যাবে না — অনুগ্রহ করে সংশ্লিষ্ট নতুন টিকিট খুলুন।
                    </p>
                    <button
                      type="button"
                      onClick={() =>
                        openNewTicketModal({
                          cat: selectedTicket.category,
                          subj: `পূর্ববর্তী: ${selectedTicket.subject}`.slice(0, 120),
                          relatedId: selectedTicket.id,
                        })
                      }
                      className="min-h-[40px] px-4 py-2 rounded-xl bg-[#0E6B5C] text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                    >
                      <MessageSquarePlus className="w-4 h-4" /> নতুন টিকিট খুলুন
                    </button>
                  </div>
                ) : (
                  <form onSubmit={handleSendReply} className="space-y-2.5 pt-2 border-t border-[#ECE5DA]">
                    {selectedTicket.status === 'closed' && (
                      <p className="text-xs text-[#5A6A65]">
                        এই টিকিটটি বন্ধ রয়েছে (১৪ দিনের মধ্যে উত্তর দিলে টিকিট পুনরায় খোলা হবে)।
                      </p>
                    )}
                    {(replyDraft.restoredFromDraft || (!isOnline && replyText.trim())) && (
                      <p className="text-xs text-[#8A5A00]">
                        {tr(
                          'অপ্রেরিত উত্তর খসড়া ডিভাইসে সংরক্ষিত আছে (নিজে থেকে পাঠানো হবে না)।',
                          'Unsent reply draft saved on this device (will not auto-send).'
                        )}
                      </p>
                    )}
                    <textarea
                      rows={3}
                      required
                      value={replyText}
                      onChange={(e) => setReplyText(e.target.value)}
                      placeholder="আপনার উত্তর লিখুন..."
                      className="w-full px-3.5 py-2.5 rounded-xl border border-[#D8D1C5] bg-white text-sm"
                    />
                    <div className="flex justify-end">
                      <button
                        type="submit"
                        disabled={submitting || !replyText.trim() || !isOnline}
                        className="min-h-[42px] px-5 py-2 rounded-xl brand-bg text-white text-sm font-semibold inline-flex items-center gap-2 cursor-pointer disabled:opacity-60"
                      >
                        <Send className="w-4 h-4" />{' '}
                        {!isOnline ? tr('অফলাইন', 'Offline') : 'উত্তর পাঠান'}
                      </button>
                    </div>
                  </form>
                )}
              </div>
            ) : null}
          </div>
        </div>
      )}

      {/* Create Ticket Popup Modal */}
      {createOpen && (
        <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4">
          <form
            onSubmit={handleCreateTicket}
            className="bg-white rounded-[16px] max-w-lg w-full p-5 sm:p-6 space-y-4 shadow-xl"
          >
            <input
              type="text"
              name="website"
              tabIndex={-1}
              autoComplete="off"
              aria-hidden="true"
              value={honeypot}
              onChange={(e) => setHoneypot(e.target.value)}
              className="sr-only"
            />
            <div className="flex items-center justify-between">
              <h3 className="text-lg font-bold text-[#122622]">নতুন সাপোর্ট টিকিট খুলুন</h3>
              <button
                type="button"
                onClick={() => setCreateOpen(false)}
                className="p-1 text-[#5A6A65] cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {relatedTicketId && (
              <div className="rounded-lg bg-[#EEF6F4] px-3 py-2 text-xs text-[#0E6B5C]">
                পূর্ববর্তী টিকিট ({relatedTicketId})-এর সাথে সংযুক্ত নতুন টিকিট
              </div>
            )}

            <div className="space-y-1.5">
              <label className="block text-xs font-semibold text-[#3B4B46]">সমস্যার বিভাগ</label>
              <select
                value={category}
                onChange={(e) => setCategory(e.target.value as SupportTicketCategory)}
                className="w-full min-h-[42px] px-3 rounded-xl border border-[#D8D1C5] bg-white text-sm"
              >
                <option value="payment">{SUPPORT_CATEGORY_LABELS_BN.payment}</option>
                <option value="delivery">{SUPPORT_CATEGORY_LABELS_BN.delivery}</option>
                <option value="api">{SUPPORT_CATEGORY_LABELS_BN.api}</option>
                <option value="account">{SUPPORT_CATEGORY_LABELS_BN.account}</option>
                <option value="other">{SUPPORT_CATEGORY_LABELS_BN.other}</option>
              </select>
            </div>

            <div className="space-y-1.5">
              <label className="block text-xs font-semibold text-[#3B4B46]">বিষয়</label>
              <input
                type="text"
                required
                maxLength={140}
                value={subject}
                onChange={(e) => setSubject(e.target.value)}
                placeholder="সংক্ষেপে আপনার সমস্যার বিষয় লিখুন"
                className="w-full min-h-[42px] px-3.5 rounded-xl border border-[#D8D1C5] text-sm"
              />
            </div>

            <div className="space-y-1.5">
              <label className="block text-xs font-semibold text-[#3B4B46]">বিস্তারিত বিবরণ</label>
              <textarea
                rows={4}
                required
                maxLength={4000}
                value={body}
                onChange={(e) => setBody(e.target.value)}
                placeholder="বিস্তারিত লিখুন..."
                className="w-full px-3.5 py-2.5 rounded-xl border border-[#D8D1C5] text-sm"
              />
            </div>

            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setCreateOpen(false)}
                className="min-h-[42px] px-4 rounded-xl border border-[#D8D1C5] text-sm font-semibold cursor-pointer"
              >
                বাতিল
              </button>
              <button
                type="submit"
                disabled={submitting || !isOnline}
                className="min-h-[42px] px-5 rounded-xl brand-bg text-white text-sm font-semibold cursor-pointer disabled:opacity-60"
              >
                {!isOnline
                  ? tr('অফলাইন — জমা দেওয়া বন্ধ', 'Offline — Paused')
                  : submitting
                    ? 'পাঠানো হচ্ছে...'
                    : 'টিকিট জমা দিন'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
