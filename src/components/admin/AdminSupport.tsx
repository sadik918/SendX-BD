import React, { useEffect, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Clock,
  Lock,
  Save,
  Search,
  Send,
} from 'lucide-react';
import {
  addTicketInternalNoteAdminApi,
  markSupportTicketAdminReadApi,
  replySupportTicketAdminApi,
  subscribeTicketInternalNotes,
  subscribeTicketMessages,
  updateSupportTicketStatusAdminApi,
} from '../../services/firestoreService';
import type {
  SupportInternalNoteRecord,
  SupportTicketCategory,
  SupportTicketMessageRecord,
  SupportTicketRecord,
  SupportTicketStatus,
} from '../../types/models';
import {
  formatWaitingDurationBn,
  SUPPORT_CATEGORY_LABELS_BN,
  SUPPORT_STATUS_LABELS_BN,
} from '../../utils/prompt08Rules';
import { getPortalAuth } from '../../lib/firebase';
import { formatDateTime } from '../../utils/smsUtils';
import { useOffline, useOfflineDraft } from '../OfflineContext';
import { usePreferences } from '../PreferencesContext';
import { AdminActionButton, AdminSegmentedControl } from './AdminActionUI';

interface AdminSupportProps {
  tickets: SupportTicketRecord[];
  onShowToast?: (msg: string, type?: 'success' | 'error') => void;
}

export function AdminSupport({ tickets, onShowToast }: AdminSupportProps) {
  const { isOnline, getBlockedMessage } = useOffline();
  const { tr } = usePreferences();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [statusFilter, setStatusFilter] = useState<'all' | SupportTicketStatus>('all');
  const [categoryFilter, setCategoryFilter] = useState<'all' | SupportTicketCategory>('all');
  const [search, setSearch] = useState('');

  const [messages, setMessages] = useState<SupportTicketMessageRecord[]>([]);
  const [internalNotes, setInternalNotes] = useState<SupportInternalNoteRecord[]>([]);

  const [replyText, setReplyText] = useState('');
  const [replyNextStatus, setReplyNextStatus] = useState<SupportTicketStatus>('replied');
  const [noteText, setNoteText] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const filteredTickets = tickets.filter((t) => {
    if (statusFilter !== 'all' && t.status !== statusFilter) return false;
    if (categoryFilter !== 'all' && t.category !== categoryFilter) return false;
    if (search.trim()) {
      const q = search.trim().toLowerCase();
      return (
        t.subject.toLowerCase().includes(q) ||
        t.userName.toLowerCase().includes(q) ||
        t.userEmail.toLowerCase().includes(q)
      );
    }
    return true;
  });

  const selectedTicket =
    filteredTickets.find((t) => t.id === selectedId) ?? filteredTickets[0] ?? null;

  const replyDraft = useOfflineDraft(
    `admin_support_reply_${selectedTicket?.id || 'none'}`,
    getPortalAuth('admin').currentUser?.uid,
    { replyText: '' }
  );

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
    if (!selectedTicket) {
      setMessages([]);
      setInternalNotes([]);
      return;
    }
    if (selectedTicket.unreadByAdmin && isOnline) {
      void markSupportTicketAdminReadApi(selectedTicket.id).catch(() => {});
    }
    const unsubMsg = subscribeTicketMessages(selectedTicket.id, setMessages);
    const unsubNote = subscribeTicketInternalNotes(selectedTicket.id, setInternalNotes);
    return () => {
      unsubMsg();
      unsubNote();
    };
  }, [selectedTicket?.id, selectedTicket?.unreadByAdmin, isOnline]);

  const handleAdminReply = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting || !selectedTicket || !replyText.trim()) return;
    if (!isOnline) {
      const msg = getBlockedMessage();
      setFeedback({ type: 'err', text: msg });
      onShowToast?.(msg, 'error');
      return;
    }
    setSubmitting(true);
    setFeedback(null);
    try {
      const res = await replySupportTicketAdminApi(
        selectedTicket.id,
        replyText.trim(),
        replyNextStatus
      );
      setReplyText('');
      replyDraft.clearDraft();
      setFeedback({ type: 'ok', text: res.message });
      onShowToast?.(res.message, 'success');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'উত্তর পাঠানো যায়নি।';
      setFeedback({ type: 'err', text: msg });
      onShowToast?.(msg, 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const handleStatusChange = async (st: SupportTicketStatus) => {
    if (submitting || !selectedTicket) return;
    if (!isOnline) {
      const msg = getBlockedMessage();
      setFeedback({ type: 'err', text: msg });
      onShowToast?.(msg, 'error');
      return;
    }
    setSubmitting(true);
    setFeedback(null);
    try {
      const res = await updateSupportTicketStatusAdminApi(selectedTicket.id, st);
      setFeedback({ type: 'ok', text: res.message });
      onShowToast?.(res.message, 'success');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'অবস্থা আপডেট করা যায়নি।';
      setFeedback({ type: 'err', text: msg });
      onShowToast?.(msg, 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const handleAddInternalNote = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting || !selectedTicket || !noteText.trim()) return;
    if (!isOnline) {
      const msg = getBlockedMessage();
      setFeedback({ type: 'err', text: msg });
      onShowToast?.(msg, 'error');
      return;
    }
    setSubmitting(true);
    setFeedback(null);
    try {
      const res = await addTicketInternalNoteAdminApi(selectedTicket.id, noteText.trim());
      setNoteText('');
      setFeedback({ type: 'ok', text: res.message });
      onShowToast?.(res.message, 'success');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'নোট সংরক্ষণ করা যায়নি।';
      setFeedback({ type: 'err', text: msg });
      onShowToast?.(msg, 'error');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl sm:text-3xl font-bold text-[#122622]">সাপোর্ট টিকিট</h1>
      </div>

      {/* Filters */}
      <div className="card-surface p-4 border border-[#ECE5DA] flex flex-wrap items-center gap-3">
        <div className="relative flex-1 min-w-[200px]">
          <Search className="w-4 h-4 text-[#6B7A75] absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="গ্রাহকের নাম, ইমেইল বা বিষয়..."
            className="w-full min-h-[40px] pl-9 pr-3 rounded-xl border border-[#D8D1C5] bg-white text-sm"
          />
        </div>

        <select
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value as 'all' | SupportTicketStatus)}
          className="min-h-[40px] px-3 rounded-xl border border-[#D8D1C5] bg-white text-xs sm:text-sm"
        >
          <option value="all">সব অবস্থা</option>
          <option value="open">{SUPPORT_STATUS_LABELS_BN.open}</option>
          <option value="replied">{SUPPORT_STATUS_LABELS_BN.replied}</option>
          <option value="closed">{SUPPORT_STATUS_LABELS_BN.closed}</option>
        </select>

        <select
          value={categoryFilter}
          onChange={(e) => setCategoryFilter(e.target.value as 'all' | SupportTicketCategory)}
          className="min-h-[40px] px-3 rounded-xl border border-[#D8D1C5] bg-white text-xs sm:text-sm"
        >
          <option value="all">সব বিভাগ</option>
          <option value="payment">{SUPPORT_CATEGORY_LABELS_BN.payment}</option>
          <option value="delivery">{SUPPORT_CATEGORY_LABELS_BN.delivery}</option>
          <option value="api">{SUPPORT_CATEGORY_LABELS_BN.api}</option>
          <option value="account">{SUPPORT_CATEGORY_LABELS_BN.account}</option>
          <option value="other">{SUPPORT_CATEGORY_LABELS_BN.other}</option>
        </select>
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

      {filteredTickets.length === 0 ? (
        <div className="card-surface p-8 text-center text-sm text-[#5A6A65] border border-[#ECE5DA]">
          এই ফিল্টারে কোনো সাপোর্ট টিকিট পাওয়া যায়নি।
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          {/* Ticket list */}
          <div className="lg:col-span-5 space-y-2.5">
            {filteredTickets.map((t) => {
              const isSelected = selectedTicket?.id === t.id;
              const waitingMs = t.updatedAt ? t.updatedAt.toMillis() : null;
              return (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setSelectedId(t.id)}
                  className={`w-full text-left card-surface p-4 border cursor-pointer space-y-1.5 ${
                    isSelected
                      ? 'border-[#0E6B5C] ring-2 ring-[#0E6B5C]/15 bg-white'
                      : 'border-[#ECE5DA] hover:border-[#C8DFDA]'
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <span className="font-bold text-sm text-[#122622] line-clamp-1 flex items-center gap-1.5">
                      {t.unreadByAdmin && (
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
                  <p className="text-xs font-medium text-[#3B4B46]" data-no-translate="true">
                    {t.userName} ({t.userEmail})
                  </p>
                  <p className="text-xs text-[#5A6A65] line-clamp-1" data-no-translate="true">
                    {t.lastMessagePreview}
                  </p>
                  <div className="flex items-center justify-between text-[11px] text-[#6B7A75]">
                    <span>{SUPPORT_CATEGORY_LABELS_BN[t.category]}</span>
                    <span className="inline-flex items-center gap-1">
                      <Clock className="w-3 h-3" /> {formatWaitingDurationBn(waitingMs)}
                    </span>
                  </div>
                </button>
              );
            })}
          </div>

          {/* Detail Thread + Admin Reply + Isolated Internal Notes */}
          <div className="lg:col-span-7 space-y-4">
            {selectedTicket && (
              <>
                <div className="card-surface p-5 border border-[#ECE5DA] space-y-4">
                  <div className="border-b border-[#ECE5DA] pb-3 flex flex-wrap items-start justify-between gap-3">
                    <div>
                      <h2 className="font-bold text-base text-[#122622]" data-no-translate="true">
                        {selectedTicket.subject}
                      </h2>
                      <p className="text-xs text-[#5A6A65] mt-0.5">
                        গ্রাহক:{' '}
                        <span className="font-semibold text-[#122622]" data-no-translate="true">
                          {selectedTicket.userName}
                        </span>{' '}
                        (<span data-no-translate="true">{selectedTicket.userEmail}</span>) · বিভাগ:{' '}
                        {SUPPORT_CATEGORY_LABELS_BN[selectedTicket.category]}
                      </p>
                    </div>
                    <AdminSegmentedControl
                      ariaLabel="টিকিটের অবস্থা"
                      value={selectedTicket.status}
                      onChange={(st) => {
                        if (!submitting && isOnline && st !== selectedTicket.status) {
                          void handleStatusChange(st);
                        }
                      }}
                      options={[
                        { value: 'open', label: SUPPORT_STATUS_LABELS_BN.open },
                        { value: 'replied', label: SUPPORT_STATUS_LABELS_BN.replied },
                        { value: 'closed', label: SUPPORT_STATUS_LABELS_BN.closed },
                      ]}
                    />
                  </div>

                  <div className="space-y-3 max-h-[380px] overflow-y-auto pr-1">
                    {messages.map((m) => {
                      const isCust = m.senderRole === 'customer';
                      return (
                        <div
                          key={m.id}
                          className={`rounded-xl p-3.5 text-sm border ${
                            isCust
                              ? 'bg-[#FAF6F0] border-[#E8E2D9] mr-0 sm:mr-6'
                              : 'bg-[#EEF6F4] border-[#C8DFDA] ml-0 sm:ml-6'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2 mb-1">
                            <span className="text-xs font-bold text-[#122622]">
                              {isCust ? (
                                <span data-no-translate="true">{selectedTicket.userName}</span>
                              ) : (
                                <>
                                  অ্যাডমিন (<span data-no-translate="true">{m.senderName}</span>)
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

                  <form onSubmit={handleAdminReply} className="space-y-2.5 pt-2 border-t border-[#ECE5DA]">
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
                      placeholder="গ্রাহকের জন্য উত্তর লিখুন..."
                      className="w-full px-3.5 py-2.5 rounded-xl border border-[#D8D1C5] bg-white text-sm"
                    />
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <select
                        value={replyNextStatus}
                        onChange={(e) => setReplyNextStatus(e.target.value as SupportTicketStatus)}
                        className="min-h-[40px] px-3 rounded-xl border border-[#D8D1C5] bg-white text-xs"
                      >
                        <option value="replied">উত্তরের পর অবস্থা: {SUPPORT_STATUS_LABELS_BN.replied}</option>
                        <option value="closed">উত্তরের পর অবস্থা: {SUPPORT_STATUS_LABELS_BN.closed}</option>
                        <option value="open">উত্তরের পর অবস্থা: {SUPPORT_STATUS_LABELS_BN.open}</option>
                      </select>

                      <AdminActionButton
                        type="submit"
                        variant="primary"
                        icon={<Send />}
                        loading={submitting}
                        loadingLabel="পাঠানো হচ্ছে..."
                        disabled={!replyText.trim() || !isOnline}
                        disabledReason={!isOnline ? 'ইন্টারনেট সংযোগ নেই' : 'আগে উত্তর লিখুন'}
                      >
                        {!isOnline ? tr('অফলাইন', 'Offline') : 'উত্তর পাঠান'}
                      </AdminActionButton>
                    </div>
                  </form>
                </div>

                {/* Isolated Internal Admin Notes */}
                <div className="card-surface p-5 border border-[#F3D79B] bg-[#FFFDF8] space-y-3">
                  <div className="flex items-center gap-2 text-xs font-bold text-[#8A5A00]">
                    <Lock className="w-4 h-4" />
                    <span>অভ্যন্তরীণ অ্যাডমিন নোট (গ্রাহক কখনো দেখতে পাবেন না)</span>
                  </div>

                  {internalNotes.length > 0 && (
                    <div className="space-y-2">
                      {internalNotes.map((n) => (
                        <div
                          key={n.id}
                          className="rounded-xl bg-white border border-[#F3D79B]/60 p-3 text-xs space-y-1"
                        >
                          <div className="flex items-center justify-between text-[#6B7A75]">
                            <span className="font-semibold text-[#122622]" data-no-translate="true">
                              {n.adminName}
                            </span>
                            <span>{formatDateTime(n.createdAt)}</span>
                          </div>
                          <p className="text-[#1A2421] whitespace-pre-wrap" data-no-translate="true">
                            {n.note}
                          </p>
                        </div>
                      ))}
                    </div>
                  )}

                  <form onSubmit={handleAddInternalNote} className="flex flex-wrap gap-2">
                    <input
                      type="text"
                      value={noteText}
                      onChange={(e) => setNoteText(e.target.value)}
                      placeholder="টিমের জন্য গোপন অভ্যন্তরীণ নোট লিখুন..."
                      className="flex-1 min-w-[200px] min-h-[40px] px-3 rounded-xl border border-[#D8D1C5] bg-white text-xs sm:text-sm"
                    />
                    <AdminActionButton
                      type="submit"
                      variant="warning"
                      icon={<Save />}
                      loading={submitting}
                      loadingLabel="সংরক্ষণ হচ্ছে..."
                      disabled={!noteText.trim() || !isOnline}
                      disabledReason={!isOnline ? 'ইন্টারনেট সংযোগ নেই' : 'আগে নোট লিখুন'}
                    >
                      নোট সংরক্ষণ
                    </AdminActionButton>
                  </form>
                </div>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
