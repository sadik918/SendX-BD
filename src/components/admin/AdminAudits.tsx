import React, { useMemo, useState } from 'react';
import { ClipboardList, Search } from 'lucide-react';
import type { AdminAuditCategory, AdminAuditRecord } from '../../types/models';
import { formatDateTime, formatNumber } from '../../utils/smsUtils';

interface AdminAuditsProps {
  audits: AdminAuditRecord[];
}

const CATEGORY_LABELS: Record<'all' | AdminAuditCategory, string> = {
  all: 'সব কার্যক্রম',
  money: 'অর্থ ও ওয়ালেট',
  customer: 'গ্রাহক',
  licence: 'লাইসেন্স',
  edition: 'এডিশন',
  branding: 'ব্র্যান্ডিং ও CMS',
  gateway: 'গেটওয়ে ফোন',
  abuse: 'সুরক্ষা ও অনুমোদন',
  support: 'সাপোর্ট',
};

export function AdminAudits({ audits }: AdminAuditsProps) {
  const [categoryFilter, setCategoryFilter] = useState<'all' | AdminAuditCategory>('all');
  const [searchTerm, setSearchTerm] = useState('');

  const filtered = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    return audits.filter((a) => {
      if (categoryFilter !== 'all' && a.category !== categoryFilter) return false;
      if (!q) return true;
      return (
        a.detailBn.toLowerCase().includes(q) ||
        a.adminName.toLowerCase().includes(q) ||
        (a.reason || '').toLowerCase().includes(q)
      );
    });
  }, [audits, categoryFilter, searchTerm]);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-2xl sm:text-3xl font-bold text-[#122622]">অডিট লগ</h1>
        <span className="text-xs font-medium text-[#5A6A65] tabular-nums">
          মোট রেকর্ড: {formatNumber(filtered.length)}টি
        </span>
      </div>

      {/* Filters */}
      <div className="card-surface p-4 border border-[#ECE5DA] space-y-3">
        <div className="relative">
          <Search className="w-4 h-4 text-[#5A6A65] absolute left-3.5 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            placeholder="বিবরণ, কারণ বা অ্যাডমিনের নাম দিয়ে খুঁজুন..."
            className="w-full min-h-[42px] pl-10 pr-4 py-2 rounded-xl border border-[#DFD8CC] bg-[#FAF6F0]/50 text-sm focus:outline-none focus:ring-2 focus:ring-[#0E6B5C]"
          />
        </div>

        <div className="flex flex-wrap gap-2">
          {(Object.keys(CATEGORY_LABELS) as Array<'all' | AdminAuditCategory>).map((cat) => (
            <button
              key={cat}
              type="button"
              onClick={() => setCategoryFilter(cat)}
              className={`min-h-[36px] px-3 py-1.5 rounded-xl text-xs font-semibold cursor-pointer ${
                categoryFilter === cat
                  ? 'brand-bg text-white'
                  : 'bg-[#FAF6F0] text-[#44544F] hover:bg-[#EFEAE0]'
              }`}
            >
              {CATEGORY_LABELS[cat]}
            </button>
          ))}
        </div>
      </div>

      {filtered.length === 0 ? (
        <div className="card-surface p-8 border border-[#ECE5DA] text-center space-y-2">
          <ClipboardList className="w-8 h-8 text-[#5A6A65] mx-auto" />
          <p className="text-base font-semibold text-[#122622]">কোনো অডিট রেকর্ড পাওয়া যায়নি</p>
          <p className="text-sm text-[#5A6A65]">
            অ্যাডমিন প্যানেলে গুরুত্বপূর্ণ পরিবর্তন করলে এখানে অপরিবর্তনীয় ইতিহাস জমা হবে।
          </p>
        </div>
      ) : (
        <>
          {/* Mobile Cards */}
          <div className="space-y-3 md:hidden">
            {filtered.map((a) => (
              <div key={a.id} className="card-surface p-4 border border-[#ECE5DA] space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="px-2.5 py-0.5 rounded-md brand-soft-bg brand-text text-[11px] font-bold">
                    {CATEGORY_LABELS[a.category] || a.category}
                  </span>
                  <span className="text-[11px] text-[#5A6A65] tabular-nums">
                    {formatDateTime(a.createdAt)}
                  </span>
                </div>
                <p className="text-sm font-medium text-[#122622]">{a.detailBn}</p>
                {a.reason && (
                  <div className="text-xs text-[#4E5E59] bg-[#FAF6F0] px-2.5 py-1.5 rounded-lg">
                    কারণ: {a.reason}
                  </div>
                )}
                <div className="text-xs text-[#5A6A65]">সম্পাদনকারী: {a.adminName}</div>
              </div>
            ))}
          </div>

          {/* Desktop Table */}
          <div className="hidden md:block card-surface border border-[#ECE5DA] overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="bg-[#FAF6F0] text-[#4E5E59] border-b border-[#ECE5DA]">
                  <tr>
                    <th className="px-4 py-3 font-semibold">সময়</th>
                    <th className="px-4 py-3 font-semibold">বিভাগ</th>
                    <th className="px-4 py-3 font-semibold">বিবরণ ও কারণ</th>
                    <th className="px-4 py-3 font-semibold">অ্যাডমিন</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#F0EAE1]">
                  {filtered.map((a) => (
                    <tr key={a.id} className="hover:bg-[#FAF6F0]/50 align-top">
                      <td className="px-4 py-3 text-xs text-[#5A6A65] whitespace-nowrap tabular-nums">
                        {formatDateTime(a.createdAt)}
                      </td>
                      <td className="px-4 py-3 whitespace-nowrap">
                        <span className="px-2.5 py-1 rounded-lg brand-soft-bg brand-text text-xs font-bold">
                          {CATEGORY_LABELS[a.category] || a.category}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-[#122622] space-y-1">
                        <div>{a.detailBn}</div>
                        {a.reason && (
                          <div className="text-xs text-[#5A6A65]">কারণ: {a.reason}</div>
                        )}
                      </td>
                      <td className="px-4 py-3 text-xs text-[#4E5E59] whitespace-nowrap">
                        <div className="font-semibold text-[#122622]">{a.adminName}</div>
                        <div>{a.adminEmail}</div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
