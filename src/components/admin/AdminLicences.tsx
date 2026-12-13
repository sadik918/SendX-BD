import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  Calendar,
  Check,
  Copy,
  Filter,
  KeyRound,
  Plus,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  Smartphone,
} from 'lucide-react';
import {
  createAdminLicence,
  extendAdminLicence,
  reactivateAdminLicence,
  resetAdminLicenceBinding,
  revokeAdminLicence,
  updateAdminLicenceNote,
  type CreatedLicenceResult,
} from '../../services/firestoreService';
import type { LicenceAuditRecord, LicenceRecord } from '../../types/models';
import {
  getEffectiveLicenceStatus,
  getLicenceEditionLabelBn,
  getLicenceStatusLabelBn,
  type LicenceEdition,
  type EffectiveLicenceStatus,
} from '../../utils/prompt04Rules';
import { formatDateOnly, formatDateTime, formatNumber } from '../../utils/smsUtils';
import { Modal } from '../Modal';
import { useOffline } from '../OfflineContext';

interface AdminLicencesProps {
  licences: LicenceRecord[];
  audits: LicenceAuditRecord[];
}

function getExpiryMs(lic: LicenceRecord): number | null {
  if (lic.isLifetime || !lic.expiresAt) return null;
  if (typeof lic.expiresAt.toMillis === 'function') return lic.expiresAt.toMillis();
  return null;
}

function toDateInputValue(ms: number | null): string {
  const base = ms ? new Date(ms) : new Date(Date.now() + 365 * 24 * 60 * 60 * 1000);
  const y = base.getUTCFullYear();
  const m = String(base.getUTCMonth() + 1).padStart(2, '0');
  const d = String(base.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function AdminLicences({ licences, audits }: AdminLicencesProps) {
  const { isOnline, getBlockedMessage } = useOffline();
  const [statusFilter, setStatusFilter] = useState<'all' | EffectiveLicenceStatus>('all');
  const [editionFilter, setEditionFilter] = useState<'all' | LicenceEdition>('all');
  const [mobileFilterOpen, setMobileFilterOpen] = useState(false);

  // Create popup state
  const [createOpen, setCreateOpen] = useState(false);
  const [buyerName, setBuyerName] = useState('');
  const [buyerContact, setBuyerContact] = useState('');
  const [edition, setEdition] = useState<LicenceEdition>('single_user');
  const [boundDomain, setBoundDomain] = useState('');
  const [isLifetime, setIsLifetime] = useState(false);
  const [expiryDate, setExpiryDate] = useState(() => toDateInputValue(null));
  const [allowedPhones, setAllowedPhones] = useState('1');
  const [pricePaidBdt, setPricePaidBdt] = useState('');
  const [note, setNote] = useState('');
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);

  // One-time full key modal
  const [createdResult, setCreatedResult] = useState<CreatedLicenceResult | null>(null);
  const [copiedNewKey, setCopiedNewKey] = useState(false);

  // Detail modal state
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const selectedLicence = useMemo(
    () => licences.find((l) => l.id === selectedId) ?? null,
    [licences, selectedId]
  );

  // Detail action states
  const [actionMode, setActionMode] = useState<
    null | 'extend' | 'revoke' | 'reactivate' | 'reset_binding' | 'note'
  >(null);
  const [actionReason, setActionReason] = useState('');
  const [actionExpiryDate, setActionExpiryDate] = useState('');
  const [actionLifetime, setActionLifetime] = useState(false);
  const [actionNote, setActionNote] = useState('');
  const [actionSaving, setActionSaving] = useState(false);
  const [actionFeedback, setActionFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(
    null
  );

  const enrichedLicences = useMemo(
    () =>
      licences.map((lic) => ({
        lic,
        effectiveStatus: getEffectiveLicenceStatus({
          status: lic.status,
          isLifetime: lic.isLifetime,
          expiresAtMs: getExpiryMs(lic),
        }),
      })),
    [licences]
  );

  const filteredLicences = useMemo(() => {
    return enrichedLicences.filter(({ lic, effectiveStatus }) => {
      if (statusFilter !== 'all' && effectiveStatus !== statusFilter) return false;
      if (editionFilter !== 'all' && lic.edition !== editionFilter) return false;
      return true;
    });
  }, [enrichedLicences, statusFilter, editionFilter]);

  const selectedAudits = useMemo(
    () => (selectedId ? audits.filter((a) => a.licenceId === selectedId) : []),
    [audits, selectedId]
  );

  const activeFilterCount =
    (statusFilter !== 'all' ? 1 : 0) + (editionFilter !== 'all' ? 1 : 0);

  const handleOpenCreate = () => {
    setBuyerName('');
    setBuyerContact('');
    setEdition('single_user');
    setBoundDomain('');
    setIsLifetime(false);
    setExpiryDate(toDateInputValue(null));
    setAllowedPhones('1');
    setPricePaidBdt('');
    setNote('');
    setCreateError(null);
    setCreateOpen(true);
  };

  const handleEditionChangeInCreate = (next: LicenceEdition) => {
    setEdition(next);
    setAllowedPhones(next === 'single_user' ? '1' : '2');
  };

  const handleCreateSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setCreateError(null);
    if (!isOnline) {
      setCreateError(getBlockedMessage());
      return;
    }
    setCreating(true);
    try {
      const res = await createAdminLicence({
        buyerName,
        buyerContact: buyerContact.trim() || undefined,
        edition,
        boundDomain,
        isLifetime,
        expiryDate: isLifetime ? undefined : expiryDate,
        allowedPhones: Math.max(1, Math.floor(Number(allowedPhones) || 1)),
        pricePaidBdt: pricePaidBdt.trim() ? Number(pricePaidBdt) : null,
        note: note.trim() || undefined,
      });
      setCreateOpen(false);
      setCopiedNewKey(false);
      setCreatedResult(res);
    } catch (err) {
      setCreateError(err instanceof Error ? err.message : 'লাইসেন্স তৈরি করা যায়নি।');
    } finally {
      setCreating(false);
    }
  };

  const handleCopyKey = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedNewKey(true);
      setTimeout(() => setCopiedNewKey(false), 2500);
    } catch {
      // Ignore clipboard error
    }
  };

  const openDetailAction = (
    mode: 'extend' | 'revoke' | 'reactivate' | 'reset_binding' | 'note'
  ) => {
    if (!selectedLicence) return;
    setActionMode(mode);
    setActionReason('');
    setActionFeedback(null);
    if (mode === 'extend') {
      setActionLifetime(selectedLicence.isLifetime);
      setActionExpiryDate(toDateInputValue(getExpiryMs(selectedLicence)));
    }
    if (mode === 'note') {
      setActionNote(selectedLicence.note || '');
    }
  };

  const handleConfirmAction = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedLicence || !actionMode) return;
    if (!isOnline) {
      setActionFeedback({ type: 'err', text: getBlockedMessage() });
      return;
    }
    setActionSaving(true);
    setActionFeedback(null);
    try {
      let res: { message: string };
      if (actionMode === 'extend') {
        res = await extendAdminLicence(selectedLicence.id, {
          isLifetime: actionLifetime,
          expiryDate: actionLifetime ? undefined : actionExpiryDate,
          reason: actionReason.trim() || undefined,
        });
      } else if (actionMode === 'revoke') {
        res = await revokeAdminLicence(selectedLicence.id, actionReason.trim());
      } else if (actionMode === 'reactivate') {
        res = await reactivateAdminLicence(selectedLicence.id, actionReason.trim() || undefined);
      } else if (actionMode === 'reset_binding') {
        res = await resetAdminLicenceBinding(selectedLicence.id, actionReason.trim());
      } else {
        res = await updateAdminLicenceNote(selectedLicence.id, actionNote);
      }
      setActionFeedback({ type: 'ok', text: res.message });
      setActionMode(null);
    } catch (err) {
      setActionFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'কাজটি সম্পন্ন করা যায়নি।',
      });
    } finally {
      setActionSaving(false);
    }
  };

  const statusTone = (st: EffectiveLicenceStatus) => {
    if (st === 'active') return 'brand-soft-bg brand-text';
    if (st === 'expired') return 'bg-[#FFF8EB] text-[#8A5A00]';
    return 'bg-[#FDF2F2] text-[#9B1C1C]';
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl sm:text-3xl font-bold text-[#122622]">লাইসেন্স</h1>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setMobileFilterOpen(true)}
            className="md:hidden min-h-[44px] px-3.5 py-2 rounded-xl border border-[#D8D1C5] bg-white text-sm font-semibold text-[#2A3A35] inline-flex items-center gap-1.5 cursor-pointer"
          >
            <Filter className="w-4 h-4" />
            ফিল্টার{activeFilterCount > 0 ? ` (${activeFilterCount})` : ''}
          </button>
          <button
            type="button"
            onClick={handleOpenCreate}
            data-testid="create-licence-btn"
            className="min-h-[44px] px-4 py-2 rounded-xl brand-bg text-white text-sm font-semibold inline-flex items-center gap-2 cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            নতুন লাইসেন্স
          </button>
        </div>
      </div>

      {/* Safety reassurance banner */}
      <div className="card-surface p-4 border border-[#ECE5DA] flex items-start gap-3 text-sm text-[#3B4B46]">
        <ShieldCheck className="w-5 h-5 brand-text shrink-0 mt-0.5" />
        <p className="leading-relaxed">
          কোনো লাইসেন্স তৈরি বা সক্রিয় না থাকলেও আপনার নিজস্ব প্ল্যাটফর্ম ও গেটওয়ে ফোন স্বাভাবিকভাবে চলতে থাকবে। লাইসেন্স শুধুমাত্র বিক্রিত কপির গেটওয়ে ফোন যাচাই করে।
        </p>
      </div>

      {/* Desktop Filter Bar */}
      <div className="hidden md:flex flex-wrap items-center justify-between gap-3 card-surface p-4 border border-[#ECE5DA]">
        <div className="flex items-center gap-2">
          <span className="text-xs font-semibold text-[#5A6A65]">অবস্থা:</span>
          {(
            [
              { id: 'all', label: 'সব' },
              { id: 'active', label: 'সক্রিয়' },
              { id: 'expired', label: 'মেয়াদ শেষ' },
              { id: 'revoked', label: 'বন্ধ করা' },
            ] as const
          ).map((f) => (
            <button
              key={f.id}
              type="button"
              onClick={() => setStatusFilter(f.id)}
              className={`min-h-[36px] px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer transition-colors ${
                statusFilter === f.id
                  ? 'brand-bg text-white'
                  : 'bg-[#FAF6F0] text-[#3B4B46] hover:bg-[#F0EAE1]'
              }`}
            >
              {f.label}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-2">
          <span className="text-xs font-semibold text-[#5A6A65]">এডিশন:</span>
          {(
            [
              { id: 'all', label: 'সব' },
              { id: 'single_user', label: 'Single-User' },
              { id: 'provider', label: 'Provider' },
            ] as const
          ).map((f) => (
            <button
              key={f.id}
              type="button"
              onClick={() => setEditionFilter(f.id)}
              className={`min-h-[36px] px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer transition-colors ${
                editionFilter === f.id
                  ? 'brand-bg text-white'
                  : 'bg-[#FAF6F0] text-[#3B4B46] hover:bg-[#F0EAE1]'
              }`}
            >
              {f.label}
            </button>
          ))}
        </div>
      </div>

      {/* Empty State or Licence List */}
      {filteredLicences.length === 0 ? (
        <div className="card-surface p-8 border border-[#ECE5DA] text-center space-y-2.5">
          <div className="w-12 h-12 rounded-2xl brand-soft-bg brand-text mx-auto flex items-center justify-center">
            <KeyRound className="w-6 h-6" />
          </div>
          <p className="text-base font-semibold text-[#122622]">
            {licences.length === 0
              ? 'এখনও কোনো লাইসেন্স তৈরি করা হয়নি'
              : 'নির্বাচিত ফিল্টারে কোনো লাইসেন্স পাওয়া যায়নি'}
          </p>
          <p className="text-sm text-[#5A6A65]">
            {licences.length === 0
              ? 'কোনো ক্রেতার জন্য কপি বিক্রি করলে "নতুন লাইসেন্স" বাটনে ক্লিক করে লাইসেন্স কী তৈরি করুন।'
              : 'ফিল্টার পরিবর্তন করে সব লাইসেন্স দেখুন।'}
          </p>
        </div>
      ) : (
        <>
          {/* Mobile Cards */}
          <div className="grid grid-cols-1 gap-3 md:hidden">
            {filteredLicences.map(({ lic, effectiveStatus }) => (
              <div
                key={lic.id}
                className="card-surface p-4 border border-[#ECE5DA] space-y-3"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="font-bold text-base text-[#122622] truncate">
                      {lic.buyerName}
                    </div>
                    <div className="font-mono text-xs brand-text truncate">{lic.boundDomain}</div>
                  </div>
                  <span
                    className={`px-2.5 py-1 rounded-lg text-xs font-semibold shrink-0 ${statusTone(effectiveStatus)}`}
                  >
                    {getLicenceStatusLabelBn(effectiveStatus)}
                  </span>
                </div>

                <div className="grid grid-cols-2 gap-2 text-xs text-[#4E5E59] tabular-nums">
                  <div>
                    <span className="text-[#6B7A75]">এডিশন: </span>
                    <span className="font-semibold text-[#122622]">
                      {lic.edition === 'single_user' ? 'Single-User' : 'Provider'}
                    </span>
                  </div>
                  <div>
                    <span className="text-[#6B7A75]">মেয়াদ: </span>
                    <span className="font-semibold text-[#122622]">
                      {lic.isLifetime ? 'আজীবন' : formatDateOnly(lic.expiresAt)}
                    </span>
                  </div>
                  <div>
                    <span className="text-[#6B7A75]">ফোন: </span>
                    <span className="font-semibold text-[#122622]">
                      {(lic.boundPhones ?? []).length}/{lic.allowedPhones}
                    </span>
                  </div>
                  <div>
                    <span className="text-[#6B7A75]">কী: </span>
                    <span className="font-mono font-semibold text-[#122622]">{lic.maskedKey}</span>
                  </div>
                </div>

                <div className="flex items-center justify-between pt-2 border-t border-[#F0EAE1]">
                  <span className="text-[11px] text-[#6B7A75] tabular-nums">
                    তৈরি: {formatDateOnly(lic.createdAt)} · সংরক্ষিত
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedId(lic.id);
                      setActionMode(null);
                      setActionFeedback(null);
                    }}
                    className="min-h-[38px] px-3.5 py-1.5 rounded-lg brand-soft-bg brand-text text-xs font-semibold cursor-pointer"
                  >
                    বিস্তারিত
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
                    <th className="px-4 py-3 font-semibold">ক্রেতা ও ডোমেইন</th>
                    <th className="px-4 py-3 font-semibold">এডিশন</th>
                    <th className="px-4 py-3 font-semibold">লাইসেন্স কী</th>
                    <th className="px-4 py-3 font-semibold">ফোন বাইন্ডিং</th>
                    <th className="px-4 py-3 font-semibold">মেয়াদ</th>
                    <th className="px-4 py-3 font-semibold">অবস্থা</th>
                    <th className="px-4 py-3 font-semibold text-right">ব্যবস্থাপনা</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#F0EAE1]">
                  {filteredLicences.map(({ lic, effectiveStatus }) => (
                    <tr key={lic.id} className="hover:bg-[#FAF6F0]/50">
                      <td className="px-4 py-3.5">
                        <div className="font-bold text-[#122622]">{lic.buyerName}</div>
                        <div className="font-mono text-xs brand-text">{lic.boundDomain}</div>
                        {lic.buyerContact && (
                          <div className="text-xs text-[#6B7A75]">{lic.buyerContact}</div>
                        )}
                      </td>
                      <td className="px-4 py-3.5 whitespace-nowrap">
                        <span className="text-xs font-semibold text-[#2A3A35]">
                          {getLicenceEditionLabelBn(lic.edition)}
                        </span>
                      </td>
                      <td className="px-4 py-3.5 whitespace-nowrap">
                        <div className="font-mono text-xs font-semibold text-[#122622]">
                          {lic.maskedKey}
                        </div>
                        <div className="text-[11px] text-[#6B7A75] tabular-nums">
                          সংরক্ষিত · {formatDateOnly(lic.createdAt)}
                        </div>
                      </td>
                      <td className="px-4 py-3.5 whitespace-nowrap tabular-nums">
                        {(lic.boundPhones ?? []).length === 0 ? (
                          <span className="text-xs text-[#6B7A75]">এখনো বাঁধা হয়নি</span>
                        ) : (
                          <div className="text-xs font-semibold text-[#122622]">
                            {(lic.boundPhones ?? []).length} / {lic.allowedPhones}টি ফোন
                            <div className="text-[11px] font-normal text-[#5A6A65] truncate max-w-[160px]">
                              {(lic.boundPhones ?? []).map((p) => p.deviceName).join(', ')}
                            </div>
                          </div>
                        )}
                      </td>
                      <td className="px-4 py-3.5 whitespace-nowrap text-xs text-[#2A3A35] tabular-nums">
                        {lic.isLifetime ? 'আজীবন' : formatDateOnly(lic.expiresAt)}
                      </td>
                      <td className="px-4 py-3.5 whitespace-nowrap">
                        <span
                          className={`px-2.5 py-1 rounded-lg text-xs font-semibold ${statusTone(effectiveStatus)}`}
                        >
                          {getLicenceStatusLabelBn(effectiveStatus)}
                        </span>
                      </td>
                      <td className="px-4 py-3.5 text-right whitespace-nowrap">
                        <button
                          type="button"
                          onClick={() => {
                            setSelectedId(lic.id);
                            setActionMode(null);
                            setActionFeedback(null);
                          }}
                          className="min-h-[36px] px-3 py-1.5 rounded-lg border border-[#D8D1C5] text-xs font-semibold text-[#122622] hover:bg-[#FAF6F0] cursor-pointer"
                        >
                          বিস্তারিত
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}

      {/* Mobile Filter Popup */}
      <Modal
        open={mobileFilterOpen}
        title="লাইসেন্স ফিল্টার"
        onClose={() => setMobileFilterOpen(false)}
      >
        <div className="space-y-5">
          <div className="space-y-2">
            <div className="text-sm font-semibold text-[#122622]">অবস্থা</div>
            <div className="grid grid-cols-2 gap-2">
              {(
                [
                  { id: 'all', label: 'সব' },
                  { id: 'active', label: 'সক্রিয়' },
                  { id: 'expired', label: 'মেয়াদ শেষ' },
                  { id: 'revoked', label: 'বন্ধ করা' },
                ] as const
              ).map((f) => (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => setStatusFilter(f.id)}
                  className={`min-h-[42px] px-3 py-2 rounded-xl text-sm font-semibold cursor-pointer ${
                    statusFilter === f.id
                      ? 'brand-bg text-white'
                      : 'bg-[#FAF6F0] text-[#2A3A35]'
                  }`}
                >
                  {f.label}
                </button>
              ))}
            </div>
          </div>

          <div className="space-y-2">
            <div className="text-sm font-semibold text-[#122622]">এডিশন</div>
            <div className="grid grid-cols-3 gap-2">
              {(
                [
                  { id: 'all', label: 'সব' },
                  { id: 'single_user', label: 'Single-User' },
                  { id: 'provider', label: 'Provider' },
                ] as const
              ).map((f) => (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => setEditionFilter(f.id)}
                  className={`min-h-[42px] px-3 py-2 rounded-xl text-xs font-semibold cursor-pointer ${
                    editionFilter === f.id
                      ? 'brand-bg text-white'
                      : 'bg-[#FAF6F0] text-[#2A3A35]'
                  }`}
                >
                  {f.label}
                </button>
              ))}
            </div>
          </div>

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => {
                setStatusFilter('all');
                setEditionFilter('all');
              }}
              className="min-h-[42px] px-4 py-2 rounded-xl border border-[#D8D1C5] text-sm font-semibold text-[#4E5E59] cursor-pointer"
            >
              রিসেট
            </button>
            <button
              type="button"
              onClick={() => setMobileFilterOpen(false)}
              className="min-h-[42px] px-5 py-2 rounded-xl brand-bg text-white text-sm font-semibold cursor-pointer"
            >
              প্রয়োগ করুন
            </button>
          </div>
        </div>
      </Modal>

      {/* Create Licence Popup */}
      <Modal
        open={createOpen}
        title="নতুন লাইসেন্স তৈরি করুন"
        onClose={() => !creating && setCreateOpen(false)}
      >
        <form onSubmit={handleCreateSubmit} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            <div className="space-y-1.5">
              <label htmlFor="lic-buyer-name" className="block text-sm font-medium text-[#2A3A35]">
                ক্রেতার নাম *
              </label>
              <input
                id="lic-buyer-name"
                type="text"
                required
                maxLength={100}
                value={buyerName}
                onChange={(e) => setBuyerName(e.target.value)}
                placeholder="যেমন: তানভীর ট্রেডার্স"
                className="w-full min-h-[44px] px-3.5 py-2 rounded-xl border border-[#D8D1C5] text-sm focus:outline-none focus:border-[var(--brand-primary)]"
              />
            </div>

            <div className="space-y-1.5">
              <label htmlFor="lic-buyer-contact" className="block text-sm font-medium text-[#2A3A35]">
                ফোন বা ইমেইল (ঐচ্ছিক)
              </label>
              <input
                id="lic-buyer-contact"
                type="text"
                maxLength={120}
                value={buyerContact}
                onChange={(e) => setBuyerContact(e.target.value)}
                placeholder="017XXXXXXXX / buyer@site.com"
                className="w-full min-h-[44px] px-3.5 py-2 rounded-xl border border-[#D8D1C5] text-sm focus:outline-none focus:border-[var(--brand-primary)]"
              />
            </div>
          </div>

          <div className="space-y-1.5">
            <span className="block text-sm font-medium text-[#2A3A35]">এডিশন</span>
            <div className="grid grid-cols-2 gap-2.5">
              {(
                [
                  { id: 'single_user', label: 'Single-User Edition' },
                  { id: 'provider', label: 'Provider Edition' },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => handleEditionChangeInCreate(opt.id)}
                  className={`min-h-[44px] px-3 py-2 rounded-xl border text-xs sm:text-sm font-semibold cursor-pointer transition-colors ${
                    edition === opt.id
                      ? 'brand-soft-bg brand-text border-[var(--brand-primary)]'
                      : 'bg-white border-[#D8D1C5] text-[#4E5E59]'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            <div className="space-y-1.5">
              <label htmlFor="lic-domain" className="block text-sm font-medium text-[#2A3A35]">
                নির্ধারিত ডোমেইন *
              </label>
              <input
                id="lic-domain"
                type="text"
                required
                maxLength={140}
                value={boundDomain}
                onChange={(e) => setBoundDomain(e.target.value)}
                placeholder="buyershop.com"
                className="w-full min-h-[44px] px-3.5 py-2 rounded-xl border border-[#D8D1C5] font-mono text-sm focus:outline-none focus:border-[var(--brand-primary)]"
              />
            </div>

            <div className="space-y-1.5">
              <label htmlFor="lic-phones" className="block text-sm font-medium text-[#2A3A35]">
                অনুমোদিত ফোন সংখ্যা
              </label>
              <input
                id="lic-phones"
                type="number"
                min={1}
                max={50}
                required
                value={allowedPhones}
                onChange={(e) => setAllowedPhones(e.target.value)}
                className="w-full min-h-[44px] px-3.5 py-2 rounded-xl border border-[#D8D1C5] text-sm tabular-nums focus:outline-none focus:border-[var(--brand-primary)]"
              />
            </div>
          </div>

          <div className="rounded-xl bg-[#FAF6F0] border border-[#E5DED3] p-3.5 space-y-3">
            <label className="flex items-center justify-between gap-3 cursor-pointer">
              <span className="text-sm font-semibold text-[#122622]">আজীবন মেয়াদ (Lifetime)</span>
              <input
                type="checkbox"
                checked={isLifetime}
                onChange={(e) => setIsLifetime(e.target.checked)}
                className="w-4 h-4 accent-[var(--brand-primary)]"
              />
            </label>

            {!isLifetime && (
              <div className="space-y-1">
                <label htmlFor="lic-expiry" className="block text-xs font-medium text-[#4E5E59]">
                  মেয়াদোত্তীর্ণের তারিখ
                </label>
                <input
                  id="lic-expiry"
                  type="date"
                  required
                  value={expiryDate}
                  onChange={(e) => setExpiryDate(e.target.value)}
                  className="w-full min-h-[42px] px-3 py-2 rounded-xl bg-white border border-[#D8D1C5] text-sm tabular-nums"
                />
              </div>
            )}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            <div className="space-y-1.5">
              <label htmlFor="lic-price" className="block text-sm font-medium text-[#2A3A35]">
                পরিশোধিত মূল্য ৳ (ঐচ্ছিক)
              </label>
              <input
                id="lic-price"
                type="number"
                min={0}
                value={pricePaidBdt}
                onChange={(e) => setPricePaidBdt(e.target.value)}
                placeholder="যেমন: 15000"
                className="w-full min-h-[44px] px-3.5 py-2 rounded-xl border border-[#D8D1C5] text-sm tabular-nums focus:outline-none focus:border-[var(--brand-primary)]"
              />
            </div>
            <div className="space-y-1.5">
              <label htmlFor="lic-note" className="block text-sm font-medium text-[#2A3A35]">
                নোট (ঐচ্ছিক)
              </label>
              <input
                id="lic-note"
                type="text"
                maxLength={400}
                value={note}
                onChange={(e) => setNote(e.target.value)}
                placeholder="ক্রেতা বা চুক্তির তথ্য"
                className="w-full min-h-[44px] px-3.5 py-2 rounded-xl border border-[#D8D1C5] text-sm focus:outline-none focus:border-[var(--brand-primary)]"
              />
            </div>
          </div>

          {createError && (
            <div role="alert" className="rounded-xl bg-[#FDF2F2] border border-[#F5C6C6] px-3.5 py-2.5 text-sm text-[#9B1C1C]">
              {createError}
            </div>
          )}

          <div className="flex justify-end gap-2.5 pt-2">
            <button
              type="button"
              disabled={creating}
              onClick={() => setCreateOpen(false)}
              className="min-h-[44px] px-4 py-2 rounded-xl border border-[#D8D1C5] text-sm font-semibold text-[#4E5E59] cursor-pointer"
            >
              বাতিল
            </button>
            <button
              type="submit"
              disabled={creating}
              className="min-h-[44px] px-5 py-2 rounded-xl brand-bg text-white text-sm font-semibold disabled:opacity-60 cursor-pointer"
            >
              {creating ? 'তৈরি হচ্ছে...' : 'লাইসেন্স তৈরি করুন'}
            </button>
          </div>
        </form>
      </Modal>

      {/* One-Time Plaintext Licence Key Modal */}
      <Modal
        open={Boolean(createdResult)}
        title="নতুন লাইসেন্স কী তৈরি হয়েছে"
        onClose={() => setCreatedResult(null)}
      >
        {createdResult && (
          <div className="space-y-4">
            <div className="rounded-xl bg-[#FFF8EB] border border-[#F3D79B] p-4 flex items-start gap-2.5 text-sm text-[#7A4F00]">
              <AlertTriangle className="w-5 h-5 shrink-0 mt-0.5" />
              <p className="leading-relaxed">
                এই পূর্ণ লাইসেন্স কী-টি শুধুমাত্র <strong>একবারই</strong> দেখানো হচ্ছে। এখনই কপি করে নিরাপদ স্থানে সংরক্ষণ করুন — পপআপ বন্ধ করলে আর পূর্ণ কী দেখা যাবে না।
              </p>
            </div>

            <div className="space-y-1.5">
              <div className="text-xs font-semibold text-[#5A6A65]">পূর্ণ লাইসেন্স কী</div>
              <div
                data-testid="one-time-licence-key"
                className="p-3.5 rounded-xl bg-[#122622] text-[#EEF6F4] font-mono text-xs sm:text-sm break-all select-all"
              >
                {createdResult.licenceKey}
              </div>
            </div>

            <div className="rounded-xl bg-[#FAF6F0] border border-[#E5DED3] p-3.5 text-xs space-y-1 text-[#3B4B46] tabular-nums">
              <div>
                <strong>ডোমেইন:</strong> <span className="font-mono">{createdResult.boundDomain}</span>
              </div>
              <div>
                <strong>এডিশন:</strong> {getLicenceEditionLabelBn(createdResult.edition)}
              </div>
              <div>
                <strong>অনুমোদিত ফোন:</strong> {formatNumber(createdResult.allowedPhones)}টি
              </div>
            </div>

            <div className="flex flex-wrap justify-end gap-2.5">
              <button
                type="button"
                onClick={() => void handleCopyKey(createdResult.licenceKey)}
                className="min-h-[44px] px-4 py-2 rounded-xl brand-bg text-white text-sm font-semibold inline-flex items-center gap-2 cursor-pointer"
              >
                {copiedNewKey ? <Check className="w-4 h-4" /> : <Copy className="w-4 h-4" />}
                {copiedNewKey ? 'কপি হয়েছে' : 'কী কপি করুন'}
              </button>
              <button
                type="button"
                onClick={() => setCreatedResult(null)}
                className="min-h-[44px] px-4 py-2 rounded-xl border border-[#D8D1C5] text-sm font-semibold text-[#4E5E59] cursor-pointer"
              >
                সংরক্ষণ করেছি, বন্ধ করুন
              </button>
            </div>
          </div>
        )}
      </Modal>

      {/* Licence Detail & Actions Modal */}
      <Modal
        open={Boolean(selectedLicence)}
        title={selectedLicence ? `লাইসেন্স বিস্তারিত — ${selectedLicence.buyerName}` : ''}
        onClose={() => !actionSaving && setSelectedId(null)}
      >
        {selectedLicence && (() => {
          const eff = getEffectiveLicenceStatus({
            status: selectedLicence.status,
            isLifetime: selectedLicence.isLifetime,
            expiresAtMs: getExpiryMs(selectedLicence),
          });
          const boundPhones = selectedLicence.boundPhones ?? [];

          return (
            <div className="space-y-5 max-h-[75vh] overflow-y-auto pr-1">
              {/* Summary Grid */}
              <div className="rounded-xl bg-[#FAF6F0] border border-[#E5DED3] p-4 space-y-2 text-sm">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-mono font-bold text-[#122622]">
                    {selectedLicence.maskedKey}{' '}
                    <span className="text-[11px] font-sans font-semibold brand-text">
                      (সংরক্ষিত)
                    </span>
                  </span>
                  <span className={`px-2.5 py-0.5 rounded-lg text-xs font-semibold ${statusTone(eff)}`}>
                    {getLicenceStatusLabelBn(eff)}
                  </span>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 text-xs text-[#3B4B46] tabular-nums pt-1">
                  <div>
                    <strong>এডিশন:</strong> {getLicenceEditionLabelBn(selectedLicence.edition)}
                  </div>
                  <div>
                    <strong>ডোমেইন:</strong>{' '}
                    <span className="font-mono">{selectedLicence.boundDomain}</span>
                  </div>
                  <div>
                    <strong>মেয়াদ:</strong>{' '}
                    {selectedLicence.isLifetime ? 'আজীবন' : formatDateOnly(selectedLicence.expiresAt)}
                  </div>
                  <div>
                    <strong>তৈরির তারিখ:</strong> {formatDateOnly(selectedLicence.createdAt)}
                  </div>
                  {selectedLicence.buyerContact && (
                    <div>
                      <strong>যোগাযোগ:</strong> {selectedLicence.buyerContact}
                    </div>
                  )}
                  {selectedLicence.pricePaidBdt !== null &&
                    selectedLicence.pricePaidBdt !== undefined && (
                      <div>
                        <strong>মূল্য:</strong> ৳{formatNumber(selectedLicence.pricePaidBdt)}
                      </div>
                    )}
                </div>
                {selectedLicence.note && (
                  <div className="text-xs text-[#4E5E59] pt-1.5 border-t border-[#E5DED3]">
                    <strong>নোট:</strong> {selectedLicence.note}
                  </div>
                )}
              </div>

              {/* Bound Phones */}
              <div className="space-y-2">
                <div className="flex items-center justify-between text-sm font-bold text-[#122622]">
                  <span className="inline-flex items-center gap-1.5">
                    <Smartphone className="w-4 h-4 brand-text" />
                    যুক্ত ফোনসমূহ ({boundPhones.length}/{selectedLicence.allowedPhones})
                  </span>
                </div>
                {boundPhones.length === 0 ? (
                  <div className="rounded-xl border border-[#ECE5DA] p-3 text-xs text-[#6B7A75]">
                    এখনো কোনো গেটওয়ে ফোন এই লাইসেন্সে যুক্ত হয়নি।
                  </div>
                ) : (
                  <div className="space-y-2">
                    {boundPhones.map((p) => (
                      <div
                        key={p.fingerprint}
                        className="rounded-xl border border-[#ECE5DA] p-3 flex flex-wrap items-center justify-between gap-2 text-xs"
                      >
                        <div>
                          <div className="font-bold text-[#122622]">{p.deviceName}</div>
                          <div className="font-mono text-[11px] text-[#6B7A75]">
                            ID: {p.fingerprint.slice(0, 12)}•••
                          </div>
                        </div>
                        <div className="text-[11px] text-[#5A6A65] tabular-nums">
                          যুক্ত: {p.boundAtIso ? new Date(p.boundAtIso).toLocaleDateString('bn-BD') : '—'}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {actionFeedback && (
                <div
                  role={actionFeedback.type === 'err' ? 'alert' : 'status'}
                  className={`rounded-xl px-3.5 py-2.5 text-xs font-medium ${
                    actionFeedback.type === 'err'
                      ? 'bg-[#FDF2F2] border border-[#F5C6C6] text-[#9B1C1C]'
                      : 'brand-soft-bg border border-[var(--brand-primary)]/20 brand-text'
                  }`}
                >
                  {actionFeedback.text}
                </div>
              )}

              {/* Action Buttons */}
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => openDetailAction('extend')}
                  className="min-h-[40px] px-3 py-1.5 rounded-xl border border-[#D8D1C5] text-xs font-semibold text-[#122622] hover:bg-[#FAF6F0] inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <Calendar className="w-3.5 h-3.5 brand-text" />
                  মেয়াদ বাড়ান
                </button>

                {selectedLicence.status === 'revoked' ? (
                  <button
                    type="button"
                    onClick={() => openDetailAction('reactivate')}
                    className="min-h-[40px] px-3 py-1.5 rounded-xl brand-bg text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    পুনরায় চালু করুন
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => openDetailAction('revoke')}
                    className="min-h-[40px] px-3 py-1.5 rounded-xl border border-[#F0C8C8] bg-[#FDF2F2] text-[#9B1C1C] text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <ShieldAlert className="w-3.5 h-3.5" />
                    বন্ধ করুন
                  </button>
                )}

                <button
                  type="button"
                  onClick={() => openDetailAction('reset_binding')}
                  className="min-h-[40px] px-3 py-1.5 rounded-xl border border-[#F3D79B] bg-[#FFF8EB] text-[#8A5A00] text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  ফোন বাইন্ডিং রিসেট
                </button>

                <button
                  type="button"
                  onClick={() => openDetailAction('note')}
                  className="min-h-[40px] px-3 py-1.5 rounded-xl border border-[#D8D1C5] text-xs font-semibold text-[#4E5E59] hover:bg-[#FAF6F0] cursor-pointer"
                >
                  নোট সম্পাদনা
                </button>
              </div>

              {/* Action Confirmation Inline Form */}
              {actionMode && (
                <form
                  onSubmit={handleConfirmAction}
                  className="rounded-xl bg-[#FAF6F0] border border-[#D8D1C5] p-4 space-y-3"
                >
                  <div className="text-sm font-bold text-[#122622]">
                    {actionMode === 'extend' && 'লাইসেন্সের মেয়াদ আপডেট করুন'}
                    {actionMode === 'revoke' && 'লাইসেন্স বন্ধ করার নিশ্চিতকরণ'}
                    {actionMode === 'reactivate' && 'লাইসেন্স পুনরায় চালু করুন'}
                    {actionMode === 'reset_binding' && 'ফোন বাইন্ডিং রিসেট নিশ্চিত করুন'}
                    {actionMode === 'note' && 'ক্রেতার নোট সম্পাদনা'}
                  </div>

                  {actionMode === 'revoke' && (
                    <p className="text-xs text-[#7A4F00]">
                      লাইসেন্স বন্ধ করলে যুক্ত গেটওয়ে ফোন নতুন SMS পাঠানো বন্ধ করবে, তবে কোনো গ্রাহক বা রিপোর্ট ডেটা মুছে যাবে না।
                    </p>
                  )}

                  {actionMode === 'reset_binding' && (
                    <p className="text-xs text-[#7A4F00]">
                      রিসেট করলে পুরোনো ফোনের অনুমোদন সাথে সাথে বন্ধ হবে এবং নতুন ফোন একই লাইসেন্স কী দিয়ে সক্রিয় করা যাবে।
                    </p>
                  )}

                  {actionMode === 'extend' && (
                    <div className="space-y-2.5">
                      <label className="flex items-center justify-between text-xs font-semibold text-[#122622] cursor-pointer">
                        <span>আজীবন মেয়াদ (Lifetime)</span>
                        <input
                          type="checkbox"
                          checked={actionLifetime}
                          onChange={(e) => setActionLifetime(e.target.checked)}
                          className="w-4 h-4 accent-[var(--brand-primary)]"
                        />
                      </label>
                      {!actionLifetime && (
                        <input
                          type="date"
                          required
                          value={actionExpiryDate}
                          onChange={(e) => setActionExpiryDate(e.target.value)}
                          className="w-full min-h-[42px] px-3 py-2 rounded-xl bg-white border border-[#D8D1C5] text-sm tabular-nums"
                        />
                      )}
                    </div>
                  )}

                  {actionMode === 'note' ? (
                    <textarea
                      rows={3}
                      maxLength={400}
                      value={actionNote}
                      onChange={(e) => setActionNote(e.target.value)}
                      placeholder="ক্রেতা সম্পর্কিত নোট লিখুন..."
                      className="w-full px-3 py-2 rounded-xl bg-white border border-[#D8D1C5] text-sm"
                    />
                  ) : (
                    <input
                      type="text"
                      required={actionMode === 'revoke' || actionMode === 'reset_binding'}
                      minLength={actionMode === 'revoke' || actionMode === 'reset_binding' ? 3 : 0}
                      maxLength={240}
                      value={actionReason}
                      onChange={(e) => setActionReason(e.target.value)}
                      placeholder={
                        actionMode === 'revoke' || actionMode === 'reset_binding'
                          ? 'কারণ লিখুন (বাধ্যতামূলক)...'
                          : 'মন্তব্য (ঐচ্ছিক)...'
                      }
                      className="w-full min-h-[42px] px-3 py-2 rounded-xl bg-white border border-[#D8D1C5] text-sm"
                    />
                  )}

                  <div className="flex justify-end gap-2">
                    <button
                      type="button"
                      disabled={actionSaving}
                      onClick={() => setActionMode(null)}
                      className="min-h-[38px] px-3.5 py-1.5 rounded-lg border border-[#D8D1C5] bg-white text-xs font-semibold text-[#4E5E59] cursor-pointer"
                    >
                      বাতিল
                    </button>
                    <button
                      type="submit"
                      disabled={actionSaving}
                      className="min-h-[38px] px-4 py-1.5 rounded-lg brand-bg text-white text-xs font-semibold disabled:opacity-60 cursor-pointer"
                    >
                      {actionSaving ? 'সংরক্ষণ হচ্ছে...' : 'নিশ্চিত করুন'}
                    </button>
                  </div>
                </form>
              )}

              {/* Activation & Audit Log */}
              <div className="space-y-2 pt-2 border-t border-[#F0EAE1]">
                <div className="text-sm font-bold text-[#122622]">অ্যাক্টিভেশন ও অডিট ইতিহাস</div>
                {selectedAudits.length === 0 ? (
                  <p className="text-xs text-[#6B7A75]">কোনো অডিট এন্ট্রি নেই।</p>
                ) : (
                  <div className="space-y-2">
                    {selectedAudits.map((a) => (
                      <div
                        key={a.id}
                        className="rounded-xl border border-[#ECE5DA] bg-white p-3 text-xs space-y-1"
                      >
                        <div className="text-[#122622] font-medium leading-relaxed">
                          {a.detailBn}
                        </div>
                        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#6B7A75] tabular-nums">
                          <span>
                            {a.actorType === 'device' ? 'ডিভাইস: ' : 'অ্যাডমিন: '}
                            {a.actorName}
                          </span>
                          <span>{formatDateTime(a.createdAt)}</span>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          );
        })()}
      </Modal>
    </div>
  );
}
