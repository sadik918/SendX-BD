import React, { useEffect, useMemo, useState } from 'react';
import { ClipboardList, Download, RefreshCw, Search } from 'lucide-react';
import {
  fetchAdminAuditsApi,
  logAdminExportAuditApi,
  type SerializedAuditItem,
} from '../../services/firestoreService';
import type {
  AdminActorSession,
  AdminAuditCategory,
  AdminAuditRecord,
} from '../../types/models';
import {
  AUDIT_CATEGORY_LABELS_BN,
  canActorPerformPermission,
  canStaffViewAuditCategory,
  createOwnerActorSession,
  exportAuditsToMaskedCsv,
  formatDhakaDateTimeShort,
  getAuditEntryTimeMs,
  getDhakaYmd,
  maskEmailForAudit,
} from '../../utils/prompt09Rules';
import { formatNumber } from '../../utils/smsUtils';

interface AdminAuditsProps {
  audits: AdminAuditRecord[];
  actorSession?: AdminActorSession;
  onShowToast?: (msg: string, type?: 'success' | 'error') => void;
}

function toUnifiedAuditRecord(item: SerializedAuditItem): AdminAuditRecord {
  return {
    id: item.id,
    category: item.category,
    action: item.action,
    detailBn: item.detailBn,
    reason: item.reason,
    targetId: item.targetId,
    targetLabel: item.targetLabel,
    beforeValue: item.beforeValue,
    afterValue: item.afterValue,
    actorRole: item.actorRole === 'staff' ? 'staff' : 'owner',
    actorEmailMasked: item.adminEmailMasked,
    adminUid: item.adminUid,
    adminName: item.adminName,
    adminEmail: item.adminEmailMasked || '',
    createdAt: item.createdAtMs as unknown as AdminAuditRecord['createdAt'],
  };
}

export function AdminAudits({
  audits: fallbackAudits,
  actorSession = createOwnerActorSession(),
  onShowToast,
}: AdminAuditsProps) {
  const [serverAudits, setServerAudits] = useState<AdminAuditRecord[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [categoryFilter, setCategoryFilter] = useState<'all' | AdminAuditCategory>('all');
  const [actorRoleFilter, setActorRoleFilter] = useState<'all' | 'owner' | 'staff'>('all');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [searchTerm, setSearchTerm] = useState('');

  const canExport = canActorPerformPermission(actorSession, 'exportData');

  const loadAudits = async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const res = await fetchAdminAuditsApi();
      setServerAudits(res.audits.map(toUnifiedAuditRecord));
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'অডিট লগ লোড করা যায়নি।');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadAudits();
  }, []);

  const allVisibleCategories = useMemo(() => {
    const keys = Object.keys(AUDIT_CATEGORY_LABELS_BN) as AdminAuditCategory[];
    return actorSession.isOwner ? keys : keys.filter((k) => canStaffViewAuditCategory(k));
  }, [actorSession.isOwner]);

  const effectiveSource = useMemo(() => {
    const base = serverAudits ?? fallbackAudits;
    if (actorSession.isOwner) return base;
    return base.filter((e) => canStaffViewAuditCategory(e.category));
  }, [serverAudits, fallbackAudits, actorSession.isOwner]);

  const filtered = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    return effectiveSource.filter((a) => {
      if (categoryFilter !== 'all' && a.category !== categoryFilter) return false;
      const role = a.actorRole === 'staff' ? 'staff' : 'owner';
      if (actorRoleFilter !== 'all' && role !== actorRoleFilter) return false;

      if (fromDate || toDate) {
        const ms = getAuditEntryTimeMs(a);
        if (!ms) return false;
        const ymd = getDhakaYmd(ms);
        if (fromDate && ymd < fromDate) return false;
        if (toDate && ymd > toDate) return false;
      }

      if (!q) return true;
      return (
        a.detailBn.toLowerCase().includes(q) ||
        a.adminName.toLowerCase().includes(q) ||
        (a.reason || '').toLowerCase().includes(q) ||
        (a.targetLabel || '').toLowerCase().includes(q) ||
        (a.action || '').toLowerCase().includes(q)
      );
    });
  }, [effectiveSource, categoryFilter, actorRoleFilter, fromDate, toDate, searchTerm]);

  const handleExportCsv = async () => {
    if (!canExport) {
      onShowToast?.('CSV এক্সপোর্ট করার অনুমতি আপনার নেই।', 'error');
      return;
    }
    try {
      await logAdminExportAuditApi({
        exportType: 'audit_logs_csv',
        recordCount: filtered.length,
        filterSummary: `${categoryFilter} · ${actorRoleFilter}${fromDate ? ` · ${fromDate}` : ''}${toDate ? `-${toDate}` : ''}`,
      });
      const csv = exportAuditsToMaskedCsv(filtered);
      const blob = new Blob([`\uFEFF${csv}`], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `sendx-audits-${getDhakaYmd()}.csv`;
      a.click();
      URL.revokeObjectURL(url);
      onShowToast?.('মাস্কড অডিট CSV ডাউনলোড হয়েছে।', 'success');
      void loadAudits();
    } catch (err) {
      onShowToast?.(err instanceof Error ? err.message : 'এক্সপোর্ট করা যায়নি।', 'error');
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <h1 className="text-2xl sm:text-3xl font-bold text-[#122622]">অডিট লগ</h1>
          <span className="text-xs font-medium text-[#5A6A65] tabular-nums">
            ({formatNumber(filtered.length)}টি)
          </span>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <button
            type="button"
            disabled={loading}
            onClick={() => void loadAudits()}
            className="min-h-[38px] px-3 py-1.5 rounded-xl border border-[#DDD5C7] bg-white hover:bg-[#FAF6F0] text-xs font-semibold text-[#122622] inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            রিফ্রেশ
          </button>
          {canExport && filtered.length > 0 && (
            <button
              type="button"
              onClick={() => void handleExportCsv()}
              className="min-h-[38px] px-3.5 py-1.5 rounded-xl bg-[#0E6B5C] hover:bg-[#0A5448] text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              CSV ডাউনলোড
            </button>
          )}
        </div>
      </div>

      {loadError && (
        <div
          role="alert"
          className="rounded-xl bg-[#FDF2F2] border border-[#F5C6C6] px-4 py-3 text-sm text-[#9B1C1C]"
        >
          {loadError}
        </div>
      )}

      {/* Filters */}
      <div className="card-surface p-4 border border-[#ECE5DA] space-y-3">
        <div className="grid grid-cols-1 md:grid-cols-12 gap-2.5">
          <div className="relative md:col-span-6">
            <Search className="w-4 h-4 text-[#5A6A65] absolute left-3.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              placeholder="বিবরণ, কারণ, লক্ষ্য বা সম্পাদনকারীর নাম দিয়ে খুঁজুন..."
              className="w-full min-h-[42px] pl-10 pr-4 py-2 rounded-xl border border-[#DFD8CC] bg-[#FAF6F0]/50 text-sm focus:outline-none focus:ring-2 focus:ring-[#0E6B5C]"
            />
          </div>

          <div className="md:col-span-2">
            <select
              aria-label="ভূমিকা ফিল্টার"
              value={actorRoleFilter}
              onChange={(e) => setActorRoleFilter(e.target.value as 'all' | 'owner' | 'staff')}
              className="w-full min-h-[42px] px-3 py-2 rounded-xl border border-[#DFD8CC] bg-white text-xs font-semibold text-[#122622]"
            >
              <option value="all">সব সম্পাদনকারী</option>
              <option value="owner">শুধু মালিক</option>
              <option value="staff">শুধু স্টাফ</option>
            </select>
          </div>

          <div className="md:col-span-2">
            <input
              type="date"
              aria-label="শুরুর তারিখ"
              value={fromDate}
              onChange={(e) => setFromDate(e.target.value)}
              className="w-full min-h-[42px] px-3 py-2 rounded-xl border border-[#DFD8CC] bg-white text-xs"
            />
          </div>
          <div className="md:col-span-2">
            <input
              type="date"
              aria-label="শেষ তারিখ"
              value={toDate}
              onChange={(e) => setToDate(e.target.value)}
              className="w-full min-h-[42px] px-3 py-2 rounded-xl border border-[#DFD8CC] bg-white text-xs"
            />
          </div>
        </div>

        <div className="flex flex-wrap gap-1.5">
          <button
            type="button"
            onClick={() => setCategoryFilter('all')}
            className={`min-h-[34px] px-3 py-1 rounded-xl text-xs font-semibold cursor-pointer ${
              categoryFilter === 'all'
                ? 'brand-bg text-white'
                : 'bg-[#FAF6F0] text-[#44544F] hover:bg-[#EFEAE0]'
            }`}
          >
            সব কার্যক্রম
          </button>
          {allVisibleCategories.map((cat) => (
            <button
              key={cat}
              type="button"
              onClick={() => setCategoryFilter(cat)}
              className={`min-h-[34px] px-3 py-1 rounded-xl text-xs font-semibold cursor-pointer ${
                categoryFilter === cat
                  ? 'brand-bg text-white'
                  : 'bg-[#FAF6F0] text-[#44544F] hover:bg-[#EFEAE0]'
              }`}
            >
              {AUDIT_CATEGORY_LABELS_BN[cat]}
            </button>
          ))}
        </div>
      </div>

      {loading && serverAudits === null ? (
        <div className="card-surface p-8 border border-[#ECE5DA] text-center text-sm text-[#5A6A65]">
          অডিট লগ লোড হচ্ছে...
        </div>
      ) : filtered.length === 0 ? (
        <div className="card-surface p-8 border border-[#ECE5DA] text-center space-y-2">
          <ClipboardList className="w-8 h-8 text-[#5A6A65] mx-auto" />
          <p className="text-base font-semibold text-[#122622]">কোনো অডিট রেকর্ড পাওয়া যায়নি</p>
          <p className="text-sm text-[#5A6A65]">
            অ্যাডমিন বা স্টাফ গুরুত্বপূর্ণ পরিবর্তন করলে এখানে অপরিবর্তনীয় ইতিহাস জমা হবে।
          </p>
        </div>
      ) : (
        <>
          {/* Mobile Cards */}
          <div className="space-y-3 md:hidden">
            {filtered.map((a) => {
              const dt = formatDhakaDateTimeShort(getAuditEntryTimeMs(a));
              const isStaffActor = a.actorRole === 'staff';
              const maskedEmail = a.actorEmailMasked || maskEmailForAudit(a.adminEmail);
              return (
                <div key={a.id} className="card-surface p-4 border border-[#ECE5DA] space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="px-2.5 py-0.5 rounded-md brand-soft-bg brand-text text-[11px] font-bold">
                      {AUDIT_CATEGORY_LABELS_BN[a.category] || a.category}
                    </span>
                    <span className="text-[11px] text-[#5A6A65] tabular-nums">{dt}</span>
                  </div>
                  <p className="text-sm font-medium text-[#122622]">{a.detailBn}</p>
                  {(a.beforeValue || a.afterValue) && (
                    <div className="text-xs text-[#3B4B46] bg-[#FAF6F0] px-2.5 py-1.5 rounded-lg">
                      {a.beforeValue ? `আগে: ${a.beforeValue}` : ''}
                      {a.beforeValue && a.afterValue ? ' → ' : ''}
                      {a.afterValue ? `পরে: ${a.afterValue}` : ''}
                    </div>
                  )}
                  {a.reason && (
                    <div className="text-xs text-[#7A4F00] bg-[#FEF5E2] px-2.5 py-1.5 rounded-lg">
                      কারণ: {a.reason}
                    </div>
                  )}
                  <div className="text-xs text-[#5A6A65] flex flex-wrap items-center gap-1.5">
                    <span className="font-semibold text-[#122622]">{a.adminName}</span>
                    <span
                      className={`px-1.5 py-0.5 rounded text-[10px] font-bold ${
                        isStaffActor
                          ? 'bg-[#FEF5E2] text-[#8A5A00]'
                          : 'bg-[#E6F4F1] text-[#0E6B5C]'
                      }`}
                    >
                      {isStaffActor ? 'স্টাফ' : 'মালিক'}
                    </span>
                    <span className="font-mono text-[11px]">{maskedEmail}</span>
                  </div>
                </div>
              );
            })}
          </div>

          {/* Desktop Table */}
          <div className="hidden md:block card-surface border border-[#ECE5DA] overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="bg-[#FAF6F0] text-[#4E5E59] border-b border-[#ECE5DA]">
                  <tr>
                    <th className="px-4 py-3 font-semibold">সময় (ঢাকা)</th>
                    <th className="px-4 py-3 font-semibold">বিভাগ</th>
                    <th className="px-4 py-3 font-semibold">বিবরণ, পরিবর্তন ও কারণ</th>
                    <th className="px-4 py-3 font-semibold">সম্পাদনকারী</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#F0EAE1]">
                  {filtered.map((a) => {
                    const dt = formatDhakaDateTimeShort(getAuditEntryTimeMs(a));
                    const isStaffActor = a.actorRole === 'staff';
                    const maskedEmail = a.actorEmailMasked || maskEmailForAudit(a.adminEmail);
                    return (
                      <tr key={a.id} className="hover:bg-[#FAF6F0]/50 align-top">
                        <td className="px-4 py-3 text-xs text-[#5A6A65] whitespace-nowrap tabular-nums">
                          {dt}
                        </td>
                        <td className="px-4 py-3 whitespace-nowrap">
                          <span className="px-2.5 py-1 rounded-lg brand-soft-bg brand-text text-xs font-bold">
                            {AUDIT_CATEGORY_LABELS_BN[a.category] || a.category}
                          </span>
                        </td>
                        <td className="px-4 py-3 text-[#122622] space-y-1">
                          <div>{a.detailBn}</div>
                          {(a.beforeValue || a.afterValue) && (
                            <div className="text-xs text-[#4E5E59]">
                              {a.beforeValue ? `আগে: ${a.beforeValue}` : ''}
                              {a.beforeValue && a.afterValue ? ' → ' : ''}
                              {a.afterValue ? `পরে: ${a.afterValue}` : ''}
                            </div>
                          )}
                          {a.reason && (
                            <div className="text-xs text-[#7A4F00]">কারণ: {a.reason}</div>
                          )}
                        </td>
                        <td className="px-4 py-3 text-xs text-[#4E5E59] whitespace-nowrap">
                          <div className="flex items-center gap-1.5">
                            <span className="font-semibold text-[#122622]">{a.adminName}</span>
                            <span
                              className={`px-1.5 py-0.5 rounded text-[10px] font-bold ${
                                isStaffActor
                                  ? 'bg-[#FEF5E2] text-[#8A5A00]'
                                  : 'bg-[#E6F4F1] text-[#0E6B5C]'
                              }`}
                            >
                              {isStaffActor ? 'স্টাফ' : 'মালিক'}
                            </span>
                          </div>
                          <div className="font-mono text-[11px] text-[#5A6A65]">{maskedEmail}</div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
