import React, { useMemo, useRef, useState } from 'react';
import { Edit3, FileText, Plus, Rocket, Trash2 } from 'lucide-react';
import {
  createTemplate,
  deleteTemplate,
  updateTemplate,
} from '../../services/firestoreService';
import type { SmsTemplateRecord } from '../../types/models';
import { analyzeTemplatePreview } from '../../utils/prompt05Rules';
import { formatDateTime, formatNumber } from '../../utils/smsUtils';
import { Modal } from '../Modal';

interface CustomerTemplatesProps {
  uid: string;
  templates: SmsTemplateRecord[];
  onStartCampaignWithTemplate?: (template: SmsTemplateRecord) => void;
}

export function CustomerTemplates({
  uid,
  templates,
  onStartCampaignWithTemplate,
}: CustomerTemplatesProps) {
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<SmsTemplateRecord | null>(null);
  const [name, setName] = useState('');
  const [body, setBody] = useState('');
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  const livePreview = useMemo(
    () => analyzeTemplatePreview(body, { name: 'রহিম উদ্দিন', number: '01712345678' }),
    [body]
  );

  const openCreateModal = () => {
    setEditing(null);
    setName('');
    setBody('');
    setModalOpen(true);
  };

  const openEditModal = (tpl: SmsTemplateRecord) => {
    setEditing(tpl);
    setName(tpl.title);
    setBody(tpl.body);
    setModalOpen(true);
  };

  const insertVariable = (token: string) => {
    const el = textareaRef.current;
    if (!el) {
      setBody((prev) => `${prev}${token}`);
      return;
    }
    const start = el.selectionStart ?? body.length;
    const end = el.selectionEnd ?? body.length;
    const next = `${body.slice(0, start)}${token}${body.slice(end)}`;
    setBody(next);
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(start + token.length, start + token.length);
    });
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setFeedback(null);
    try {
      if (editing) {
        await updateTemplate(editing.id, { title: name, body });
        setFeedback({ type: 'ok', text: 'টেমপ্লেট আপডেট হয়েছে।' });
      } else {
        await createTemplate(uid, { title: name, body });
        setFeedback({ type: 'ok', text: 'নতুন টেমপ্লেট সংরক্ষিত হয়েছে।' });
      }
      setModalOpen(false);
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'টেমপ্লেট সংরক্ষণ করা যায়নি।',
      });
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (tpl: SmsTemplateRecord) => {
    try {
      await deleteTemplate(tpl.id);
      setFeedback({ type: 'ok', text: `"${tpl.title}" টেমপ্লেট মুছে ফেলা হয়েছে।` });
    } catch {
      setFeedback({ type: 'err', text: 'টেমপ্লেট মুছে ফেলা যায়নি।' });
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl sm:text-3xl font-bold text-[#122622]">SMS টেমপ্লেট</h1>
        <button
          type="button"
          onClick={openCreateModal}
          className="min-h-[44px] px-4 py-2 rounded-xl brand-bg text-white text-sm font-semibold inline-flex items-center gap-1.5 cursor-pointer"
        >
          <Plus className="w-4 h-4" />
          নতুন টেমপ্লেট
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

      {templates.length === 0 ? (
        <div className="card-surface p-8 border border-[#ECE5DA] text-center space-y-2">
          <FileText className="w-8 h-8 text-[#5A6A65] mx-auto" />
          <p className="text-base font-semibold text-[#122622]">এখনও কোনো টেমপ্লেট তৈরি হয়নি</p>
          <p className="text-sm text-[#5A6A65]">
            {'প্রায়ই ব্যবহৃত বার্তায় {name} ও {number} ভ্যারিয়েবল দিয়ে টেমপ্লেট সেভ করে রাখুন।'}
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {templates.map((tpl) => {
            const info = analyzeTemplatePreview(tpl.body);
            return (
              <div
                key={tpl.id}
                className="card-surface p-5 border border-[#ECE5DA] flex flex-col justify-between gap-4"
              >
                <div className="space-y-2">
                  <div className="flex items-start justify-between gap-2">
                    <h3 className="text-base font-bold text-[#122622]">{tpl.title}</h3>
                    <span className="px-2 py-0.5 rounded-md bg-[#FAF6F0] border border-[#E8E2D9] text-[11px] font-semibold text-[#44544F] shrink-0 tabular-nums">
                      {info.encoding === 'unicode' ? 'বাংলা (Unicode)' : 'English (GSM)'} · {formatNumber(info.parts)} পার্ট
                    </span>
                  </div>
                  <p className="text-sm text-[#2A3A35] whitespace-pre-wrap break-words leading-relaxed bg-[#FAF6F0]/60 p-3 rounded-xl border border-[#F0EAE1]">
                    {tpl.body}
                  </p>
                  <div className="text-xs text-[#5A6A65] tabular-nums">
                    আপডেট: {formatDateTime(tpl.updatedAt || tpl.createdAt)}
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[#F0EAE1]">
                  {onStartCampaignWithTemplate ? (
                    <button
                      type="button"
                      onClick={() => onStartCampaignWithTemplate(tpl)}
                      className="min-h-[38px] px-3 py-1.5 rounded-xl bg-[#EEF6F4] text-[#0E6B5C] text-xs font-bold inline-flex items-center gap-1.5 hover:bg-[#DCECE9] cursor-pointer"
                    >
                      <Rocket className="w-3.5 h-3.5" />
                      ক্যাম্পেইন তৈরি করুন
                    </button>
                  ) : (
                    <span />
                  )}
                  <div className="inline-flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => openEditModal(tpl)}
                      className="min-h-[38px] px-3 py-1.5 rounded-xl border border-[#DFD8CC] text-xs font-semibold text-[#122622] inline-flex items-center gap-1 cursor-pointer"
                    >
                      <Edit3 className="w-3.5 h-3.5" />
                      সম্পাদনা
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleDelete(tpl)}
                      className="min-h-[38px] px-3 py-1.5 rounded-xl border border-[#F5C6C6] text-xs font-semibold text-[#9B1C1C] inline-flex items-center gap-1 cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      মুছুন
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Create / Edit Template Modal */}
      <Modal
        open={modalOpen}
        title={editing ? 'টেমপ্লেট সম্পাদনা' : 'নতুন SMS টেমপ্লেট'}
        onClose={() => setModalOpen(false)}
        maxWidthClass="max-w-lg"
      >
        <form onSubmit={(e) => void handleSave(e)} className="space-y-4">
          <div className="space-y-1.5">
            <label className="block text-sm font-semibold text-[#122622]">টেমপ্লেটের নাম</label>
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              required
              maxLength={80}
              placeholder="উদা: ঈদ শুভেচ্ছা অফার"
              className="w-full min-h-[44px] px-3.5 py-2 rounded-xl border border-[#DFD8CC] text-sm focus:outline-none focus:ring-2 focus:ring-[#0E6B5C]"
            />
          </div>

          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label className="text-sm font-semibold text-[#122622]">বার্তার বিষয়বস্তু</label>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => insertVariable('{name}')}
                  className="px-2.5 py-1 rounded-lg bg-[#EEF6F4] text-[#0E6B5C] font-mono text-xs font-bold hover:bg-[#DCECE9] cursor-pointer"
                >
                  + {'{name}'}
                </button>
                <button
                  type="button"
                  onClick={() => insertVariable('{number}')}
                  className="px-2.5 py-1 rounded-lg bg-[#EEF6F4] text-[#0E6B5C] font-mono text-xs font-bold hover:bg-[#DCECE9] cursor-pointer"
                >
                  + {'{number}'}
                </button>
              </div>
            </div>

            <textarea
              ref={textareaRef}
              rows={5}
              value={body}
              onChange={(e) => setBody(e.target.value)}
              required
              maxLength={1000}
              placeholder="প্রিয় {name}, আপনার অর্ডার কনফার্ম হয়েছে..."
              className="w-full px-3.5 py-2.5 rounded-xl border border-[#DFD8CC] text-sm focus:outline-none focus:ring-2 focus:ring-[#0E6B5C]"
            />
          </div>

          {/* Live Character / Part Preview */}
          <div className="rounded-xl bg-[#FAF6F0] border border-[#E8E2D9] p-3.5 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <span className="font-bold text-[#122622]">নমুনা প্রিভিউ (রহিম উদ্দিন)</span>
              <span className="font-semibold text-[#0E6B5C] tabular-nums">
                {livePreview.encoding === 'unicode' ? 'বাংলা / Unicode' : 'English GSM'} ·{' '}
                {formatNumber(livePreview.charCount)} অক্ষর · {formatNumber(livePreview.parts)} SMS পার্ট
              </span>
            </div>
            <p className="text-sm text-[#2A3A35] whitespace-pre-wrap break-words bg-white p-2.5 rounded-lg border border-[#ECE5DA]">
              {livePreview.rendered || 'বার্তা লিখলে এখানে প্রিভিউ দেখাবে...'}
            </p>
          </div>

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => setModalOpen(false)}
              className="min-h-[42px] px-4 py-2 rounded-xl border border-[#DFD8CC] text-sm font-semibold text-[#5A6A65] cursor-pointer"
            >
              বাতিল
            </button>
            <button
              type="submit"
              disabled={saving}
              className="min-h-[42px] px-5 py-2 rounded-xl brand-bg text-white text-sm font-semibold disabled:opacity-60 cursor-pointer"
            >
              {saving ? 'সংরক্ষণ হচ্ছে...' : 'সংরক্ষণ করুন'}
            </button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
