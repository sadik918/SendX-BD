import React, { useMemo, useState } from 'react';
import {
  Ban,
  CheckCircle2,
  Download,
  Edit3,
  FolderPlus,
  Plus,
  Search,
  Trash2,
  Upload,
  UserPlus,
  Users,
} from 'lucide-react';
import {
  batchImportContacts,
  createContact,
  createContactGroup,
  deleteContact,
  deleteContactGroup,
  renameContactGroup,
  toggleContactOptOut,
  updateContact,
} from '../../services/firestoreService';
import type { ContactGroupRecord, ContactRecord } from '../../types/models';
import {
  buildContactsCsvTemplate,
  checkContactDuplicate,
  exportContactsToCsv,
  normalizeContactPhone,
  parseContactsCsv,
} from '../../utils/prompt05Rules';
import { formatNumber } from '../../utils/smsUtils';
import { Modal } from '../Modal';

interface CustomerContactsProps {
  uid: string;
  contacts: ContactRecord[];
  groups: ContactGroupRecord[];
}

function downloadTextFile(filename: string, content: string, mimeType: string) {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

export function CustomerContacts({ uid, contacts, groups }: CustomerContactsProps) {
  const [searchTerm, setSearchTerm] = useState('');
  const [selectedGroupFilter, setSelectedGroupFilter] = useState<string>('all');
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  // Add / Edit Contact Modal
  const [contactModalOpen, setContactModalOpen] = useState(false);
  const [editingContact, setEditingContact] = useState<ContactRecord | null>(null);
  const [cName, setCName] = useState('');
  const [cPhone, setCPhone] = useState('');
  const [cGroupIds, setCGroupIds] = useState<string[]>([]);
  const [cOptedOut, setCOptedOut] = useState(false);
  const [savingContact, setSavingContact] = useState(false);

  // Group Manager Modal
  const [groupModalOpen, setGroupModalOpen] = useState(false);
  const [newGroupName, setNewGroupName] = useState('');
  const [editingGroupId, setEditingGroupId] = useState<string | null>(null);
  const [editingGroupName, setEditingGroupName] = useState('');
  const [savingGroup, setSavingGroup] = useState(false);

  // CSV Import Modal
  const [importModalOpen, setImportModalOpen] = useState(false);
  const [csvRawText, setCsvRawText] = useState('');
  const [importGroupIds, setImportGroupIds] = useState<string[]>([]);
  const [importingCsv, setImportingCsv] = useState(false);

  const groupMap = useMemo(() => new Map(groups.map((g) => [g.id, g.name])), [groups]);

  const groupCountMap = useMemo(() => {
    const map = new Map<string, number>();
    for (const c of contacts) {
      for (const gid of c.groupIds || []) {
        map.set(gid, (map.get(gid) || 0) + 1);
      }
    }
    return map;
  }, [contacts]);

  const optedOutCount = useMemo(() => contacts.filter((c) => c.optedOut).length, [contacts]);

  const filteredContacts = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    return contacts.filter((c) => {
      if (selectedGroupFilter === 'opted_out' && !c.optedOut) return false;
      if (
        selectedGroupFilter !== 'all' &&
        selectedGroupFilter !== 'opted_out' &&
        !(c.groupIds || []).includes(selectedGroupFilter)
      ) {
        return false;
      }
      if (!q) return true;
      return c.name.toLowerCase().includes(q) || c.phone.includes(q);
    });
  }, [contacts, searchTerm, selectedGroupFilter]);

  const csvPreview = useMemo(() => {
    if (!csvRawText.trim()) return null;
    return parseContactsCsv(csvRawText, contacts, 1000);
  }, [csvRawText, contacts]);

  const openAddContactModal = () => {
    setEditingContact(null);
    setCName('');
    setCPhone('');
    setCGroupIds(
      selectedGroupFilter !== 'all' && selectedGroupFilter !== 'opted_out'
        ? [selectedGroupFilter]
        : []
    );
    setCOptedOut(false);
    setContactModalOpen(true);
  };

  const openEditContactModal = (c: ContactRecord) => {
    setEditingContact(c);
    setCName(c.name);
    setCPhone(c.phone);
    setCGroupIds(c.groupIds || []);
    setCOptedOut(Boolean(c.optedOut));
    setContactModalOpen(true);
  };

  const handleSaveContact = async (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback(null);

    const norm = normalizeContactPhone(cPhone);
    if (!norm.valid) {
      setFeedback({ type: 'err', text: 'সঠিক ১১ সংখ্যার বাংলাদেশী মোবাইল নম্বর দিন (01XXXXXXXXX)।' });
      return;
    }

    const dup = checkContactDuplicate(contacts, norm.normalized, editingContact?.id);
    if (dup.duplicate) {
      setFeedback({
        type: 'err',
        text: `এই নম্বরটি ইতিমধ্যেই "${dup.existingContact?.name}" নামে সংরক্ষিত আছে।`,
      });
      return;
    }

    setSavingContact(true);
    try {
      if (editingContact) {
        await updateContact(editingContact.id, {
          name: cName,
          phone: norm.normalized,
          groupIds: cGroupIds,
          optedOut: cOptedOut,
        });
        setFeedback({ type: 'ok', text: 'কনট্যাক্ট তথ্য আপডেট হয়েছে।' });
      } else {
        await createContact(uid, {
          name: cName,
          phone: norm.normalized,
          groupIds: cGroupIds,
          optedOut: cOptedOut,
        });
        setFeedback({ type: 'ok', text: 'নতুন কনট্যাক্ট সংরক্ষিত হয়েছে।' });
      }
      setContactModalOpen(false);
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'কনট্যাক্ট সংরক্ষণ করা যায়নি।',
      });
    } finally {
      setSavingContact(false);
    }
  };

  const handleDeleteContact = async (c: ContactRecord) => {
    try {
      await deleteContact(c.id);
      setFeedback({ type: 'ok', text: `${c.name} কনট্যাক্ট তালিকা থেকে মুছে ফেলা হয়েছে।` });
    } catch {
      setFeedback({ type: 'err', text: 'কনট্যাক্ট মুছে ফেলা যায়নি।' });
    }
  };

  const handleToggleOptOut = async (c: ContactRecord) => {
    try {
      await toggleContactOptOut(c.id, !c.optedOut);
      setFeedback({
        type: 'ok',
        text: !c.optedOut
          ? `${c.name}-কে "SMS পাঠাবেন না" তালিকায় যুক্ত করা হয়েছে।`
          : `${c.name} পুনরায় ক্যাম্পেইন SMS পাবেন।`,
      });
    } catch {
      setFeedback({ type: 'err', text: 'অবস্থা পরিবর্তন করা যায়নি।' });
    }
  };

  const handleCreateGroup = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newGroupName.trim()) return;
    setSavingGroup(true);
    try {
      await createContactGroup(uid, newGroupName);
      setNewGroupName('');
      setFeedback({ type: 'ok', text: 'নতুন গ্রুপ তৈরি হয়েছে।' });
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'গ্রুপ তৈরি করা যায়নি।',
      });
    } finally {
      setSavingGroup(false);
    }
  };

  const handleRenameGroup = async (groupId: string) => {
    if (!editingGroupName.trim()) return;
    setSavingGroup(true);
    try {
      await renameContactGroup(groupId, editingGroupName);
      setEditingGroupId(null);
      setEditingGroupName('');
    } catch {
      setFeedback({ type: 'err', text: 'গ্রুপের নাম পরিবর্তন করা যায়নি।' });
    } finally {
      setSavingGroup(false);
    }
  };

  const handleDeleteGroup = async (groupId: string) => {
    try {
      await deleteContactGroup(groupId);
      if (selectedGroupFilter === groupId) setSelectedGroupFilter('all');
    } catch {
      setFeedback({ type: 'err', text: 'গ্রুপ মুছে ফেলা যায়নি।' });
    }
  };

  const handleCsvFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        setCsvRawText(reader.result);
      }
    };
    reader.readAsText(file, 'utf-8');
  };

  const handleConfirmCsvImport = async () => {
    if (!csvPreview || csvPreview.validRows.length === 0) return;
    setImportingCsv(true);
    try {
      const count = await batchImportContacts(
        uid,
        csvPreview.validRows.map((r) => ({
          name: r.name,
          phone: r.phone,
          groupIds: importGroupIds,
        }))
      );
      setImportModalOpen(false);
      setCsvRawText('');
      setImportGroupIds([]);
      setFeedback({
        type: 'ok',
        text: `${formatNumber(count)}টি নতুন কনট্যাক্ট সফলভাবে ইমপোর্ট হয়েছে।`,
      });
    } catch {
      setFeedback({ type: 'err', text: 'CSV ইমপোর্ট করতে সমস্যা হয়েছে।' });
    } finally {
      setImportingCsv(false);
    }
  };

  const handleExportCsv = () => {
    const csv = exportContactsToCsv(contacts, groups);
    downloadTextFile('sendx-contacts.csv', csv, 'text/csv;charset=utf-8');
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl sm:text-3xl font-bold text-[#122622]">কনট্যাক্ট তালিকা</h1>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setGroupModalOpen(true)}
            className="min-h-[42px] px-3.5 py-2 rounded-xl border border-[#DFD8CC] bg-white text-sm font-semibold text-[#122622] hover:bg-[#FAF6F0] inline-flex items-center gap-1.5 cursor-pointer"
          >
            <FolderPlus className="w-4 h-4 brand-text" />
            গ্রুপ ({formatNumber(groups.length)})
          </button>

          <button
            type="button"
            onClick={() => setImportModalOpen(true)}
            className="min-h-[42px] px-3.5 py-2 rounded-xl border border-[#DFD8CC] bg-white text-sm font-semibold text-[#122622] hover:bg-[#FAF6F0] inline-flex items-center gap-1.5 cursor-pointer"
          >
            <Upload className="w-4 h-4 brand-text" />
            CSV ইমপোর্ট
          </button>

          {contacts.length > 0 && (
            <button
              type="button"
              onClick={handleExportCsv}
              className="min-h-[42px] px-3.5 py-2 rounded-xl border border-[#DFD8CC] bg-white text-sm font-semibold text-[#122622] hover:bg-[#FAF6F0] inline-flex items-center gap-1.5 cursor-pointer"
            >
              <Download className="w-4 h-4 brand-text" />
              CSV ডাউনলোড
            </button>
          )}

          <button
            type="button"
            onClick={openAddContactModal}
            className="min-h-[42px] px-4 py-2 rounded-xl brand-bg text-white text-sm font-semibold inline-flex items-center gap-1.5 transition-colors cursor-pointer"
          >
            <UserPlus className="w-4 h-4" />
            কনট্যাক্ট যোগ করুন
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

      {/* Search & Group Filter Bar */}
      <div className="card-surface p-4 border border-[#ECE5DA] space-y-3">
        <div className="relative">
          <Search className="w-4 h-4 text-[#5A6A65] absolute left-3.5 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            placeholder="নাম অথবা মোবাইল নম্বর দিয়ে খুঁজুন..."
            className="w-full min-h-[44px] pl-10 pr-4 py-2 rounded-xl border border-[#DFD8CC] bg-[#FAF6F0]/50 text-sm focus:outline-none focus:ring-2 focus:ring-[#0E6B5C]"
          />
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setSelectedGroupFilter('all')}
            className={`min-h-[36px] px-3 py-1.5 rounded-xl text-xs font-semibold cursor-pointer ${
              selectedGroupFilter === 'all'
                ? 'brand-bg text-white'
                : 'bg-[#FAF6F0] text-[#44544F] hover:bg-[#EFEAE0]'
            }`}
          >
            সব কনট্যাক্ট ({formatNumber(contacts.length)})
          </button>

          {groups.map((g) => (
            <button
              key={g.id}
              type="button"
              onClick={() => setSelectedGroupFilter(g.id)}
              className={`min-h-[36px] px-3 py-1.5 rounded-xl text-xs font-semibold cursor-pointer ${
                selectedGroupFilter === g.id
                  ? 'brand-bg text-white'
                  : 'bg-[#FAF6F0] text-[#44544F] hover:bg-[#EFEAE0]'
              }`}
            >
              {g.name} ({formatNumber(groupCountMap.get(g.id) || 0)})
            </button>
          ))}

          <button
            type="button"
            onClick={() => setSelectedGroupFilter('opted_out')}
            className={`min-h-[36px] px-3 py-1.5 rounded-xl text-xs font-semibold cursor-pointer ${
              selectedGroupFilter === 'opted_out'
                ? 'bg-[#9B1C1C] text-white'
                : 'bg-[#FDF2F2] text-[#9B1C1C] hover:bg-[#FCE6E6]'
            }`}
          >
            SMS পাঠাবেন না ({formatNumber(optedOutCount)})
          </button>
        </div>
      </div>

      {/* Empty State or Contacts List */}
      {filteredContacts.length === 0 ? (
        <div className="card-surface p-8 border border-[#ECE5DA] text-center space-y-2">
          <Users className="w-8 h-8 text-[#5A6A65] mx-auto" />
          <p className="text-base font-semibold text-[#122622]">
            {contacts.length === 0 ? 'এখনও কোনো কনট্যাক্ট সংরক্ষিত নেই' : 'এই ফিল্টারে কোনো কনট্যাক্ট পাওয়া যায়নি'}
          </p>
          <p className="text-sm text-[#5A6A65]">
            হাতে লিখে কনট্যাক্ট যোগ করুন অথবা একসাথে CSV ফাইল ইমপোর্ট করুন।
          </p>
        </div>
      ) : (
        <>
          {/* Mobile Cards */}
          <div className="space-y-3 md:hidden">
            {filteredContacts.map((c) => (
              <div key={c.id} className="card-surface p-4 border border-[#ECE5DA] space-y-3">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="text-base font-bold text-[#122622]">{c.name}</div>
                    <div className="font-mono text-sm text-[#4E5E59] tabular-nums">{c.phone}</div>
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleToggleOptOut(c)}
                    className={`px-2.5 py-1 rounded-lg text-[11px] font-bold inline-flex items-center gap-1 cursor-pointer ${
                      c.optedOut
                        ? 'bg-[#FDF2F2] text-[#9B1C1C] border border-[#F5C6C6]'
                        : 'bg-[#EEF6F4] text-[#0E6B5C] border border-[#C6E2DC]'
                    }`}
                  >
                    {c.optedOut ? (
                      <>
                        <Ban className="w-3 h-3" />
                        SMS পাঠাবেন না
                      </>
                    ) : (
                      <>
                        <CheckCircle2 className="w-3 h-3" />
                        সক্রিয়
                      </>
                    )}
                  </button>
                </div>

                {c.groupIds?.length > 0 && (
                  <div className="flex flex-wrap gap-1.5">
                    {c.groupIds.map((gid) => {
                      const gName = groupMap.get(gid);
                      if (!gName) return null;
                      return (
                        <span
                          key={gid}
                          className="px-2 py-0.5 rounded-md bg-[#FAF6F0] border border-[#E8E2D9] text-xs text-[#44544F]"
                        >
                          {gName}
                        </span>
                      );
                    })}
                  </div>
                )}

                <div className="flex items-center justify-end gap-2 pt-2 border-t border-[#F0EAE1]">
                  <button
                    type="button"
                    onClick={() => openEditContactModal(c)}
                    className="min-h-[38px] px-3 py-1.5 rounded-lg border border-[#E5DED3] text-xs font-semibold text-[#122622] inline-flex items-center gap-1 cursor-pointer"
                  >
                    <Edit3 className="w-3.5 h-3.5" />
                    সম্পাদনা
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleDeleteContact(c)}
                    className="min-h-[38px] px-3 py-1.5 rounded-lg border border-[#F5C6C6] text-xs font-semibold text-[#9B1C1C] inline-flex items-center gap-1 cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    মুছুন
                  </button>
                </div>
              </div>
            ))}
          </div>

          {/* Desktop Table */}
          <div className="hidden md:block card-surface border border-[#ECE5DA] overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="bg-[#FAF6F0] text-[#4E5E59] border-b border-[#ECE5DA]">
                  <tr>
                    <th className="px-4 py-3 font-semibold">নাম</th>
                    <th className="px-4 py-3 font-semibold">মোবাইল নম্বর</th>
                    <th className="px-4 py-3 font-semibold">গ্রুপ</th>
                    <th className="px-4 py-3 font-semibold">অবস্থা</th>
                    <th className="px-4 py-3 font-semibold text-right">পদক্ষেপ</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#F0EAE1]">
                  {filteredContacts.map((c) => (
                    <tr key={c.id} className="hover:bg-[#FAF6F0]/50">
                      <td className="px-4 py-3 font-semibold text-[#122622]">{c.name}</td>
                      <td className="px-4 py-3 font-mono tabular-nums text-[#2A3A35]">{c.phone}</td>
                      <td className="px-4 py-3">
                        <div className="flex flex-wrap gap-1.5">
                          {(c.groupIds || []).map((gid) => {
                            const gName = groupMap.get(gid);
                            if (!gName) return null;
                            return (
                              <span
                                key={gid}
                                className="px-2 py-0.5 rounded-md bg-[#FAF6F0] border border-[#E8E2D9] text-xs text-[#44544F]"
                              >
                                {gName}
                              </span>
                            );
                          })}
                          {(!c.groupIds || c.groupIds.length === 0) && (
                            <span className="text-xs text-[#8A9792]">—</span>
                          )}
                        </div>
                      </td>
                      <td className="px-4 py-3">
                        <button
                          type="button"
                          onClick={() => void handleToggleOptOut(c)}
                          className={`px-2.5 py-1 rounded-lg text-xs font-bold inline-flex items-center gap-1 cursor-pointer ${
                            c.optedOut
                              ? 'bg-[#FDF2F2] text-[#9B1C1C] border border-[#F5C6C6]'
                              : 'bg-[#EEF6F4] text-[#0E6B5C] border border-[#C6E2DC]'
                          }`}
                        >
                          {c.optedOut ? (
                            <>
                              <Ban className="w-3.5 h-3.5" />
                              SMS পাঠাবেন না
                            </>
                          ) : (
                            <>
                              <CheckCircle2 className="w-3.5 h-3.5" />
                              সক্রিয়
                            </>
                          )}
                        </button>
                      </td>
                      <td className="px-4 py-3 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => openEditContactModal(c)}
                            className="min-h-[34px] px-2.5 py-1 rounded-lg border border-[#E5DED3] text-xs font-semibold text-[#122622] hover:bg-[#FAF6F0] cursor-pointer"
                          >
                            সম্পাদনা
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleDeleteContact(c)}
                            className="min-h-[34px] px-2.5 py-1 rounded-lg border border-[#F5C6C6] text-xs font-semibold text-[#9B1C1C] hover:bg-[#FDF2F2] cursor-pointer"
                          >
                            মুছুন
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}

      {/* Add / Edit Contact Modal */}
      <Modal
        open={contactModalOpen}
        title={editingContact ? 'কনট্যাক্ট সম্পাদনা' : 'নতুন কনট্যাক্ট যোগ করুন'}
        onClose={() => setContactModalOpen(false)}
      >
        <form onSubmit={(e) => void handleSaveContact(e)} className="space-y-4">
          <div className="space-y-1.5">
            <label className="block text-sm font-semibold text-[#122622]">নাম</label>
            <input
              type="text"
              value={cName}
              onChange={(e) => setCName(e.target.value)}
              required
              maxLength={80}
              placeholder="উদা: রহিম উদ্দিন"
              className="w-full min-h-[44px] px-3.5 py-2 rounded-xl border border-[#DFD8CC] text-sm focus:outline-none focus:ring-2 focus:ring-[#0E6B5C]"
            />
          </div>

          <div className="space-y-1.5">
            <label className="block text-sm font-semibold text-[#122622]">মোবাইল নম্বর</label>
            <input
              type="tel"
              value={cPhone}
              onChange={(e) => setCPhone(e.target.value)}
              required
              placeholder="017XXXXXXXX"
              className="w-full min-h-[44px] px-3.5 py-2 rounded-xl border border-[#DFD8CC] font-mono text-sm focus:outline-none focus:ring-2 focus:ring-[#0E6B5C]"
            />
          </div>

          {groups.length > 0 && (
            <div className="space-y-1.5">
              <label className="block text-sm font-semibold text-[#122622]">গ্রুপ (ঐচ্ছিক)</label>
              <div className="flex flex-wrap gap-2">
                {groups.map((g) => {
                  const checked = cGroupIds.includes(g.id);
                  return (
                    <button
                      key={g.id}
                      type="button"
                      onClick={() =>
                        setCGroupIds((prev) =>
                          prev.includes(g.id) ? prev.filter((id) => id !== g.id) : [...prev, g.id]
                        )
                      }
                      className={`px-3 py-1.5 rounded-xl text-xs font-semibold border cursor-pointer ${
                        checked
                          ? 'brand-bg text-white border-transparent'
                          : 'bg-[#FAF6F0] text-[#44544F] border-[#DFD8CC]'
                      }`}
                    >
                      {g.name}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          <label className="flex items-center gap-2.5 p-3 rounded-xl bg-[#FDF2F2]/70 border border-[#F5C6C6] cursor-pointer">
            <input
              type="checkbox"
              checked={cOptedOut}
              onChange={(e) => setCOptedOut(e.target.checked)}
              className="w-4 h-4 accent-[#9B1C1C]"
            />
            <span className="text-sm font-semibold text-[#9B1C1C]">
              SMS পাঠাবেন না (ক্যাম্পেইন থেকে স্বয়ংক্রিয়ভাবে বাদ থাকবে)
            </span>
          </label>

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => setContactModalOpen(false)}
              className="min-h-[42px] px-4 py-2 rounded-xl border border-[#DFD8CC] text-sm font-semibold text-[#5A6A65] cursor-pointer"
            >
              বাতিল
            </button>
            <button
              type="submit"
              disabled={savingContact}
              className="min-h-[42px] px-5 py-2 rounded-xl brand-bg text-white text-sm font-semibold disabled:opacity-60 cursor-pointer"
            >
              {savingContact ? 'সংরক্ষণ হচ্ছে...' : 'সংরক্ষণ করুন'}
            </button>
          </div>
        </form>
      </Modal>

      {/* Group Manager Modal */}
      <Modal
        open={groupModalOpen}
        title="কনট্যাক্ট গ্রুপ পরিচালনা"
        onClose={() => setGroupModalOpen(false)}
      >
        <div className="space-y-4">
          <form onSubmit={(e) => void handleCreateGroup(e)} className="flex gap-2">
            <input
              type="text"
              value={newGroupName}
              onChange={(e) => setNewGroupName(e.target.value)}
              maxLength={60}
              placeholder="নতুন গ্রুপের নাম লিখুন..."
              className="flex-1 min-h-[44px] px-3.5 py-2 rounded-xl border border-[#DFD8CC] text-sm focus:outline-none focus:ring-2 focus:ring-[#0E6B5C]"
            />
            <button
              type="submit"
              disabled={savingGroup || !newGroupName.trim()}
              className="min-h-[44px] px-4 py-2 rounded-xl brand-bg text-white text-sm font-semibold inline-flex items-center gap-1 disabled:opacity-50 cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              তৈরি করুন
            </button>
          </form>

          {groups.length === 0 ? (
            <p className="text-sm text-[#5A6A65] text-center py-4">এখনও কোনো গ্রুপ তৈরি হয়নি।</p>
          ) : (
            <div className="space-y-2">
              {groups.map((g) => (
                <div
                  key={g.id}
                  className="flex items-center justify-between gap-2 p-3 rounded-xl bg-[#FAF6F0] border border-[#E8E2D9]"
                >
                  {editingGroupId === g.id ? (
                    <div className="flex-1 flex items-center gap-2">
                      <input
                        type="text"
                        value={editingGroupName}
                        onChange={(e) => setEditingGroupName(e.target.value)}
                        className="flex-1 min-h-[36px] px-2.5 py-1 rounded-lg border border-[#DFD8CC] bg-white text-sm"
                      />
                      <button
                        type="button"
                        onClick={() => void handleRenameGroup(g.id)}
                        className="px-3 py-1.5 rounded-lg brand-bg text-white text-xs font-semibold cursor-pointer"
                      >
                        সেভ
                      </button>
                    </div>
                  ) : (
                    <>
                      <div>
                        <div className="text-sm font-bold text-[#122622]">{g.name}</div>
                        <div className="text-xs text-[#5A6A65] tabular-nums">
                          {formatNumber(groupCountMap.get(g.id) || 0)} জন কনট্যাক্ট
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => {
                            setEditingGroupId(g.id);
                            setEditingGroupName(g.name);
                          }}
                          className="p-2 rounded-lg text-[#4E5E59] hover:bg-white cursor-pointer"
                          aria-label="নাম পরিবর্তন"
                        >
                          <Edit3 className="w-4 h-4" />
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleDeleteGroup(g.id)}
                          className="p-2 rounded-lg text-[#9B1C1C] hover:bg-white cursor-pointer"
                          aria-label="গ্রুপ মুছুন"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    </>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      </Modal>

      {/* CSV Import Modal */}
      <Modal
        open={importModalOpen}
        title="CSV থেকে কনট্যাক্ট ইমপোর্ট"
        onClose={() => setImportModalOpen(false)}
        maxWidthClass="max-w-2xl"
      >
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2 p-3 rounded-xl bg-[#FAF6F0] border border-[#E8E2D9]">
            <span className="text-xs text-[#44544F]">
              ফরম্যাট: <code className="font-mono font-bold">name,number</code> (সর্বোচ্চ ১,০০০ সারি)
            </span>
            <button
              type="button"
              onClick={() =>
                downloadTextFile(
                  'sendx-contacts-template.csv',
                  buildContactsCsvTemplate(),
                  'text/csv;charset=utf-8'
                )
              }
              className="px-3 py-1.5 rounded-lg bg-white border border-[#DFD8CC] text-xs font-semibold brand-text inline-flex items-center gap-1 cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              নমুনা CSV ডাউনলোড
            </button>
          </div>

          <div className="space-y-1.5">
            <label className="block text-sm font-semibold text-[#122622]">CSV ফাইল নির্বাচন করুন</label>
            <input
              type="file"
              accept=".csv,text/csv"
              onChange={handleCsvFileChange}
              className="block w-full text-sm text-[#44544F] file:mr-3 file:py-2 file:px-4 file:rounded-xl file:border-0 file:text-xs file:font-semibold file:bg-[#EEF6F4] file:text-[#0E6B5C] hover:file:bg-[#DCECE9]"
            />
          </div>

          <div className="space-y-1.5">
            <label className="block text-sm font-semibold text-[#122622]">
              অথবা CSV টেক্সট পেস্ট করুন
            </label>
            <textarea
              rows={4}
              value={csvRawText}
              onChange={(e) => setCsvRawText(e.target.value)}
              placeholder={'name,number\nRahim Uddin,01712345678\nKarim Hossain,01812345678'}
              className="w-full px-3.5 py-2.5 rounded-xl border border-[#DFD8CC] font-mono text-xs focus:outline-none focus:ring-2 focus:ring-[#0E6B5C]"
            />
          </div>

          {groups.length > 0 && (
            <div className="space-y-1.5">
              <label className="block text-sm font-semibold text-[#122622]">
                ইমপোর্ট করা কনট্যাক্ট কোন গ্রুপে যুক্ত হবে (ঐচ্ছিক)
              </label>
              <div className="flex flex-wrap gap-2">
                {groups.map((g) => {
                  const checked = importGroupIds.includes(g.id);
                  return (
                    <button
                      key={g.id}
                      type="button"
                      onClick={() =>
                        setImportGroupIds((prev) =>
                          prev.includes(g.id) ? prev.filter((id) => id !== g.id) : [...prev, g.id]
                        )
                      }
                      className={`px-3 py-1.5 rounded-xl text-xs font-semibold border cursor-pointer ${
                        checked
                          ? 'brand-bg text-white border-transparent'
                          : 'bg-[#FAF6F0] text-[#44544F] border-[#DFD8CC]'
                      }`}
                    >
                      {g.name}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {csvPreview && (
            <div className="space-y-3 p-4 rounded-xl bg-[#FAF6F0] border border-[#E8E2D9]">
              <div className="grid grid-cols-3 gap-2 text-center">
                <div className="p-2 rounded-lg bg-white border border-[#C6E2DC]">
                  <div className="text-[11px] text-[#5A6A65]">বৈধ নতুন</div>
                  <div className="text-lg font-bold text-[#0E6B5C] tabular-nums">
                    {formatNumber(csvPreview.validRows.length)}
                  </div>
                </div>
                <div className="p-2 rounded-lg bg-white border border-[#F3D79B]">
                  <div className="text-[11px] text-[#5A6A65]">ডুপ্লিকেট বাদ</div>
                  <div className="text-lg font-bold text-[#A66E0A] tabular-nums">
                    {formatNumber(csvPreview.duplicateRows.length)}
                  </div>
                </div>
                <div className="p-2 rounded-lg bg-white border border-[#F5C6C6]">
                  <div className="text-[11px] text-[#5A6A65]">ভুল ফরম্যাট</div>
                  <div className="text-lg font-bold text-[#9B1C1C] tabular-nums">
                    {formatNumber(csvPreview.invalidRows.length)}
                  </div>
                </div>
              </div>

              {(csvPreview.duplicateRows.length > 0 || csvPreview.invalidRows.length > 0) && (
                <div className="max-h-32 overflow-y-auto space-y-1 text-xs">
                  {csvPreview.invalidRows.slice(0, 8).map((r) => (
                    <div key={`inv-${r.rowNumber}`} className="text-[#9B1C1C]">
                      সারি {r.rowNumber} ({r.rawPhone}): {r.reasonBn}
                    </div>
                  ))}
                  {csvPreview.duplicateRows.slice(0, 8).map((r) => (
                    <div key={`dup-${r.rowNumber}`} className="text-[#A66E0A]">
                      সারি {r.rowNumber} ({r.rawPhone}): {r.reasonBn}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => setImportModalOpen(false)}
              className="min-h-[42px] px-4 py-2 rounded-xl border border-[#DFD8CC] text-sm font-semibold text-[#5A6A65] cursor-pointer"
            >
              বাতিল
            </button>
            <button
              type="button"
              disabled={importingCsv || !csvPreview || csvPreview.validRows.length === 0}
              onClick={() => void handleConfirmCsvImport()}
              className="min-h-[42px] px-5 py-2 rounded-xl brand-bg text-white text-sm font-semibold disabled:opacity-50 cursor-pointer"
            >
              {importingCsv
                ? 'ইমপোর্ট হচ্ছে...'
                : `${formatNumber(csvPreview?.validRows.length || 0)}টি ইমপোর্ট নিশ্চিত করুন`}
            </button>
          </div>
        </div>
      </Modal>
    </div>
  );
}
