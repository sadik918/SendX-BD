import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  Check,
  Clock,
  Copy,
  MessageCircle,
  Phone,
  ReceiptText,
  RefreshCw,
  Search,
  X,
} from 'lucide-react';
import {
  buildWhatsappUrl,
  copyTextWithFallback,
  validateBdContactPhone,
} from '../../utils/adminTabHelpers';
import {
  buildUnclaimedContactCopyTextBn,
  filterAndSearchUnclaimedRows,
  type UnclaimedPaymentDateFilter,
  type UnclaimedPaymentRow,
} from '../../utils/checkoutRecoveryRules';
import type { AdminActorSession } from '../../types/models';
import { formatBdtAmount } from '../../utils/paymentClientUtils';
import type { AdminTabId } from '../../utils/portalRules';
import { formatDateTime, formatNumber } from '../../utils/smsUtils';
import { AdminActionButton, AdminSegmentedControl } from './AdminActionUI';
import { AdminBillingNavStrip } from './AdminBillingNavStrip';

interface AdminUnclaimedPaymentsProps {
  items: readonly UnclaimedPaymentRow[];
  loading: boolean;
  errorMsg: string | null;
  onRetry: () => Promise<void> | void;
  onShowToast: (msg: string, type?: 'success' | 'error') => void;
  actorSession?: AdminActorSession;
  onNavigateTab?: (tab: AdminTabId) => void;
  nowMs?: number;
}

const DATE_FILTER_OPTIONS: Array<{
  id: UnclaimedPaymentDateFilter;
  label: string;
}> = [
  { id: 'all', label: 'সব' },
  { id: 'today', label: 'আজকের' },
  { id: 'older_7d', label: '৭ দিনের বেশি পুরনো' },
];

export function AdminUnclaimedPayments({
  items,
  loading,
  errorMsg,
  onRetry,
  onShowToast,
  actorSession,
  onNavigateTab,
  nowMs,
}: AdminUnclaimedPaymentsProps) {
  const [searchQuery, setSearchQuery] = useState('');
  const [dateFilter, setDateFilter] = useState<UnclaimedPaymentDateFilter>('all');
  const [retrying, setRetrying] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const effectiveNowMs = nowMs ?? Date.now();

  const counts = useMemo(() => {
    const allCount = filterAndSearchUnclaimedRows(items, {
      query: '',
      dateFilter: 'all',
      nowMs: effectiveNowMs,
    }).length;
    const todayCount = filterAndSearchUnclaimedRows(items, {
      query: '',
      dateFilter: 'today',
      nowMs: effectiveNowMs,
    }).length;
    const older7dCount = filterAndSearchUnclaimedRows(items, {
      query: '',
      dateFilter: 'older_7d',
      nowMs: effectiveNowMs,
    }).length;
    return {
      all: allCount,
      today: todayCount,
      older_7d: older7dCount,
    };
  }, [items, effectiveNowMs]);

  const filteredItems = useMemo(
    () =>
      filterAndSearchUnclaimedRows(items, {
        query: searchQuery,
        dateFilter,
        nowMs: effectiveNowMs,
      }),
    [items, searchQuery, dateFilter, effectiveNowMs]
  );

  const handleRefresh = async () => {
    if (retrying) return;
    setRetrying(true);
    try {
      await onRetry();
    } finally {
      setRetrying(false);
    }
  };

  const handleCopyInfo = async (row: UnclaimedPaymentRow) => {
    const text = buildUnclaimedContactCopyTextBn(row);
    const ok = await copyTextWithFallback(text);
    if (ok) {
      setCopiedId(row.id);
      onShowToast('ক্রেতার তথ্য কপি হয়েছে।', 'success');
      window.setTimeout(() => {
        setCopiedId((prev) => (prev === row.id ? null : prev));
      }, 2200);
    } else {
      onShowToast('তথ্য কপি করা যায়নি। আবার চেষ্টা করুন।', 'error');
    }
  };

  return (
    <div className="space-y-5" data-testid="admin-unclaimed-payments">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <div className="w-10 h-10 rounded-xl bg-[#FEF5E3] dark:bg-[#362B14] border border-[#F0DCBA] dark:border-[#7C5C1E] flex items-center justify-center text-[#9A5E06] dark:text-[#FCD34D] shrink-0">
            <ReceiptText className="w-5 h-5" />
          </div>
          <div className="flex items-center gap-2.5">
            <h2 className="text-xl sm:text-2xl font-bold text-[#1A2E2A] dark:text-[#F4F7F5]">
              অদাবিকৃত পেমেন্ট
            </h2>
            {items.length > 0 && (
              <span className="px-2.5 py-0.5 rounded-full bg-[#E9A426] text-[#1A2E2A] text-xs font-bold tabular-nums">
                {formatNumber(items.length)}
              </span>
            )}
          </div>
        </div>

        <AdminActionButton
          variant="secondary"
          icon={<RefreshCw className={retrying || loading ? 'animate-spin' : ''} />}
          loading={retrying || loading}
          onClick={handleRefresh}
        >
          রিফ্রেশ
        </AdminActionButton>
      </div>

      {/* Cross-Navigation Strip */}
      <AdminBillingNavStrip
        activeTab="unclaimed_payments"
        actorSession={actorSession}
        onNavigateTab={onNavigateTab}
      />

      {/* Real Firestore Error Banner */}
      {errorMsg && (
        <div
          role="alert"
          className="card-surface p-4 sm:p-5 border border-[#F2BDBD] dark:border-[#863838] bg-[#FDF2F2] dark:!bg-[#331B1B] flex flex-wrap items-center justify-between gap-3"
        >
          <div className="flex items-start gap-3 min-w-0">
            <AlertTriangle className="w-5 h-5 text-[#9B1C1C] dark:text-[#FCA5A5] shrink-0 mt-0.5" />
            <p className="text-sm font-semibold text-[#7F1D1D] dark:text-[#FECACA] break-words">
              {errorMsg}
            </p>
          </div>
          <AdminActionButton
            variant="danger"
            icon={<RefreshCw />}
            loading={retrying}
            onClick={handleRefresh}
          >
            আবার চেষ্টা করুন
          </AdminActionButton>
        </div>
      )}

      {/* Search & Date Filters */}
      <div className="card-surface p-4 space-y-3">
        <div className="flex flex-col md:flex-row md:items-center gap-3">
          <div className="relative flex-1">
            <Search className="w-4 h-4 text-[#5C6B66] dark:text-[#9BB5AE] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="মোবাইল, ইমেইল, রেফারেন্স বা TrxID খুঁজুন..."
              aria-label="অদাবিকৃত পেমেন্ট খুঁজুন"
              className="w-full min-h-[44px] pl-10 pr-10 py-2 rounded-xl border border-[#DFD7C8] dark:border-[#24544B] bg-[#FAF6F0] dark:bg-[#0F2723] text-sm text-[#1A2E2A] dark:text-[#F4F7F5] placeholder:text-[#5C6B66] dark:placeholder:text-[#84A39B]"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                aria-label="খোঁজা মুছুন"
                className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1.5 rounded-lg text-[#5C6B66] dark:text-[#9BB5AE] hover:bg-[#EFE8DC] dark:hover:bg-[#1A3B35] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            )}
          </div>

          <AdminSegmentedControl<UnclaimedPaymentDateFilter>
            ariaLabel="তারিখ ফিল্টার"
            value={dateFilter}
            onChange={setDateFilter}
            options={DATE_FILTER_OPTIONS.map((opt) => ({
              value: opt.id,
              label: opt.label,
              badge: formatNumber(counts[opt.id]),
            }))}
          />
        </div>
      </div>

      {/* Loading / Honest Empty / List */}
      {loading && items.length === 0 && !errorMsg ? (
        <div className="card-surface p-8 text-center text-sm font-semibold text-[#5C6B66] dark:text-[#9BB5AE]">
          লোড হচ্ছে...
        </div>
      ) : !errorMsg && items.length === 0 ? (
        <div className="card-surface p-8 text-center space-y-2">
          <p className="text-base font-bold text-[#1A2E2A] dark:text-[#F4F7F5]">
            কোনো অদাবিকৃত পেমেন্ট নেই।
          </p>
        </div>
      ) : filteredItems.length === 0 ? (
        <div className="card-surface p-8 text-center space-y-3">
          <p className="text-sm font-semibold text-[#5C6B66] dark:text-[#B9CFC8]">
            খোঁজা বা ফিল্টারের সাথে কোনো অদাবিকৃত পেমেন্ট মেলেনি।
          </p>
          <div className="flex justify-center">
            <AdminActionButton
              variant="secondary"
              onClick={() => {
                setSearchQuery('');
                setDateFilter('all');
              }}
            >
              সব দেখান
            </AdminActionButton>
          </div>
        </div>
      ) : (
        <div className="space-y-4">
          {filteredItems.map((row) => {
            const phoneCheck = validateBdContactPhone(row.buyerPhone);
            const normalizedPhone = phoneCheck.ok && phoneCheck.normalized ? phoneCheck.normalized : '';
            const whatsappUrl = buildWhatsappUrl(row.buyerPhone);
            const paidDateLabel = row.paidAtMs
              ? formatDateTime(new Date(row.paidAtMs))
              : row.createdAtMs
                ? formatDateTime(new Date(row.createdAtMs))
                : '—';
            const isCopied = copiedId === row.id;

            return (
              <article
                key={row.id}
                data-testid={`unclaimed-payment-card-${row.id}`}
                className="card-surface overflow-hidden"
              >
                {/* Card Header */}
                <div className="card-header-marigold px-4 sm:px-5 py-3 flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2.5 min-w-0">
                    <span className="text-base font-bold text-[#1A2E2A] dark:text-[#F4F7F5]">
                      {row.planName}
                    </span>
                    <span className="text-sm font-bold text-[#0E6B5C] dark:text-[#2FBF9B] tabular-nums">
                      ৳{formatBdtAmount(row.amountBdt)}
                    </span>
                  </div>

                  <span className="status-pill-warning inline-flex items-center gap-1.5">
                    <Clock className="w-3.5 h-3.5 shrink-0" />
                    <span>{row.waitingDurationBn}</span>
                  </span>
                </div>

                {/* Label + Value Grid */}
                <div className="p-4 sm:p-5 space-y-4">
                  <dl className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                    <div className="rounded-xl bg-[#FAF6F0] dark:bg-[#0F2723] border border-[#EDE5D8] dark:border-[#24544B] px-3.5 py-2.5">
                      <dt className="text-[11px] font-semibold text-[#5C6B66] dark:text-[#9BB5AE]">
                        ক্রেতার নাম
                      </dt>
                      <dd className="mt-0.5 text-sm font-bold text-[#1A2E2A] dark:text-[#F4F7F5] break-words">
                        {row.buyerName}
                      </dd>
                    </div>

                    <div className="rounded-xl bg-[#FAF6F0] dark:bg-[#0F2723] border border-[#EDE5D8] dark:border-[#24544B] px-3.5 py-2.5">
                      <dt className="text-[11px] font-semibold text-[#5C6B66] dark:text-[#9BB5AE]">
                        মোবাইল
                      </dt>
                      <dd className="mt-0.5 text-sm font-bold font-mono text-[#1A2E2A] dark:text-[#F4F7F5] tabular-nums">
                        {row.buyerPhone}
                      </dd>
                    </div>

                    <div className="rounded-xl bg-[#FAF6F0] dark:bg-[#0F2723] border border-[#EDE5D8] dark:border-[#24544B] px-3.5 py-2.5">
                      <dt className="text-[11px] font-semibold text-[#5C6B66] dark:text-[#9BB5AE]">
                        ইমেইল
                      </dt>
                      <dd className="mt-0.5 text-sm font-semibold text-[#1A2E2A] dark:text-[#F4F7F5] break-all">
                        {row.buyerEmail}
                      </dd>
                    </div>

                    <div className="rounded-xl bg-[#FAF6F0] dark:bg-[#0F2723] border border-[#EDE5D8] dark:border-[#24544B] px-3.5 py-2.5">
                      <dt className="text-[11px] font-semibold text-[#5C6B66] dark:text-[#9BB5AE]">
                        প্ল্যান
                      </dt>
                      <dd className="mt-0.5 text-sm font-bold text-[#1A2E2A] dark:text-[#F4F7F5]">
                        {row.planName}
                      </dd>
                    </div>

                    <div className="rounded-xl bg-[#FAF6F0] dark:bg-[#0F2723] border border-[#EDE5D8] dark:border-[#24544B] px-3.5 py-2.5">
                      <dt className="text-[11px] font-semibold text-[#5C6B66] dark:text-[#9BB5AE]">
                        SMS সংখ্যা
                      </dt>
                      <dd className="mt-0.5 text-sm font-bold text-[#1A2E2A] dark:text-[#F4F7F5] tabular-nums">
                        {formatNumber(row.smsCount)} SMS
                      </dd>
                    </div>

                    <div className="rounded-xl bg-[#FAF6F0] dark:bg-[#0F2723] border border-[#EDE5D8] dark:border-[#24544B] px-3.5 py-2.5">
                      <dt className="text-[11px] font-semibold text-[#5C6B66] dark:text-[#9BB5AE]">
                        পরিমাণ
                      </dt>
                      <dd className="mt-0.5 text-sm font-bold text-[#0E6B5C] dark:text-[#2FBF9B] tabular-nums">
                        ৳{formatBdtAmount(row.amountBdt)}
                      </dd>
                    </div>

                    <div className="rounded-xl bg-[#FAF6F0] dark:bg-[#0F2723] border border-[#EDE5D8] dark:border-[#24544B] px-3.5 py-2.5">
                      <dt className="text-[11px] font-semibold text-[#5C6B66] dark:text-[#9BB5AE]">
                        TrxID
                      </dt>
                      <dd className="mt-0.5 text-sm font-bold font-mono text-[#1A2E2A] dark:text-[#F4F7F5] break-all">
                        {row.trxId}
                      </dd>
                    </div>

                    <div className="rounded-xl bg-[#FAF6F0] dark:bg-[#0F2723] border border-[#EDE5D8] dark:border-[#24544B] px-3.5 py-2.5">
                      <dt className="text-[11px] font-semibold text-[#5C6B66] dark:text-[#9BB5AE]">
                        পেমেন্ট মাধ্যম
                      </dt>
                      <dd className="mt-0.5 text-sm font-bold text-[#1A2E2A] dark:text-[#F4F7F5]">
                        {row.paymentMethod}
                      </dd>
                    </div>

                    <div className="rounded-xl bg-[#FAF6F0] dark:bg-[#0F2723] border border-[#EDE5D8] dark:border-[#24544B] px-3.5 py-2.5">
                      <dt className="text-[11px] font-semibold text-[#5C6B66] dark:text-[#9BB5AE]">
                        রেফারেন্স
                      </dt>
                      <dd className="mt-0.5 text-sm font-bold font-mono text-[#1A2E2A] dark:text-[#F4F7F5] break-all">
                        {row.reference}
                      </dd>
                    </div>

                    <div className="rounded-xl bg-[#FAF6F0] dark:bg-[#0F2723] border border-[#EDE5D8] dark:border-[#24544B] px-3.5 py-2.5">
                      <dt className="text-[11px] font-semibold text-[#5C6B66] dark:text-[#9BB5AE]">
                        পেমেন্টের সময়
                      </dt>
                      <dd className="mt-0.5 text-sm font-semibold text-[#1A2E2A] dark:text-[#F4F7F5] tabular-nums">
                        {paidDateLabel}
                      </dd>
                    </div>

                    <div className="rounded-xl bg-[#FAF6F0] dark:bg-[#0F2723] border border-[#EDE5D8] dark:border-[#24544B] px-3.5 py-2.5">
                      <dt className="text-[11px] font-semibold text-[#5C6B66] dark:text-[#9BB5AE]">
                        অপেক্ষমাণ সময়
                      </dt>
                      <dd className="mt-0.5 text-sm font-bold text-[#9A5E06] dark:text-[#FCD34D]">
                        {row.waitingDurationBn}
                      </dd>
                    </div>
                  </dl>

                  {/* Actions: Copy Info, Call (tel:), WhatsApp — NO Delete */}
                  <div className="pt-3 border-t border-[#EDE5D8] dark:border-[#24544B] flex flex-wrap items-center gap-2.5">
                    <AdminActionButton
                      variant="primary"
                      icon={isCopied ? <Check /> : <Copy />}
                      onClick={() => handleCopyInfo(row)}
                    >
                      {isCopied ? 'কপি হয়েছে' : 'তথ্য কপি করুন'}
                    </AdminActionButton>

                    {normalizedPhone && (
                      <a
                        href={`tel:${normalizedPhone}`}
                        className="admin-btn admin-btn-secondary"
                      >
                        <Phone className="w-4 h-4 shrink-0" />
                        <span>কল করুন</span>
                      </a>
                    )}

                    {whatsappUrl && (
                      <a
                        href={whatsappUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="admin-btn admin-btn-secondary"
                      >
                        <MessageCircle className="w-4 h-4 shrink-0" />
                        <span>WhatsApp</span>
                      </a>
                    )}
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}
