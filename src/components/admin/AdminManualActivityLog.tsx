import React, { useMemo } from 'react';
import { ShieldCheck } from 'lucide-react';
import type { AdminAuditRecord, PaymentAuditRecord } from '../../types/models';
import {
  buildManualActivityLogItems,
  type ManualActivityLogItem,
} from '../../utils/adminManualOrderRules';
import { formatBdtAmount } from '../../utils/paymentClientUtils';
import { formatDateTime, formatNumber } from '../../utils/smsUtils';

interface AdminManualActivityLogProps {
  paymentAudits: PaymentAuditRecord[];
  adminAudits?: AdminAuditRecord[];
  categoryFilter?: 'plan' | 'recharge' | 'all';
}

function getActionBadgeClass(action: ManualActivityLogItem['action']): string {
  switch (action) {
    case 'manual_order_created':
      return 'bg-[#EAF4F2] dark:bg-[#143B34] text-[#0E6B5C] dark:text-[#5EEAD4]';
    case 'manual_mark_paid':
      return 'bg-[#FEF3D9] dark:bg-[#362B14] text-[#8A5600] dark:text-[#FCD34D]';
    case 'manual_order_reversed':
      return 'bg-[#FDF2F2] dark:bg-[#3A1E1E] text-[#9B1C1C] dark:text-[#FCA5A5]';
  }
}

export function AdminManualActivityLog({
  paymentAudits,
  adminAudits = [],
  categoryFilter = 'all',
}: AdminManualActivityLogProps) {
  const items = useMemo(
    () =>
      buildManualActivityLogItems({
        paymentAudits,
        adminAudits,
        categoryFilter,
      }),
    [paymentAudits, adminAudits, categoryFilter]
  );

  return (
    <section
      data-testid="admin-manual-activity-log"
      className="card-surface overflow-hidden"
    >
      <div className="px-5 py-3.5 border-b border-[#EFE9DF] dark:border-[#24544B] flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <ShieldCheck className="w-4 h-4 text-[#0E6B5C] dark:text-[#5EEAD4] shrink-0" aria-hidden="true" />
          <h2 className="text-base font-bold text-[#122622] dark:text-[#F4F7F5]">
            ম্যানুয়াল কার্যক্রম লগ
          </h2>
        </div>
        <span className="text-xs font-semibold text-[#5C6B66] dark:text-[#9BB5AE] tabular-nums">
          {formatNumber(items.length)}টি রেকর্ড · অপরিবর্তনীয়
        </span>
      </div>

      {items.length === 0 ? (
        <div
          data-testid="manual-activity-log-empty"
          className="p-8 text-center text-sm font-semibold text-[#5C6B66] dark:text-[#9BB5AE]"
        >
          এখনো কোনো ম্যানুয়াল কার্যক্রম নেই।
        </div>
      ) : (
        <div className="divide-y divide-[#EFE9DF] dark:divide-[#24544B]">
          {items.slice(0, 40).map((item) => (
            <div
              key={item.id}
              data-testid={`manual-log-row-${item.id}`}
              className="px-5 py-3.5 flex flex-col sm:flex-row sm:items-start justify-between gap-2.5"
            >
              <div className="min-w-0 space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span
                    className={`px-2 py-0.5 rounded-md text-xs font-bold ${getActionBadgeClass(item.action)}`}
                  >
                    {item.actionLabelBn}
                  </span>
                  <span
                    data-no-translate="true"
                    className="text-sm font-bold text-[#1A2E2A] dark:text-[#F4F7F5]"
                  >
                    {item.merchantName}
                  </span>
                  {item.reference && (
                    <span className="text-xs font-mono text-[#5C6B66] dark:text-[#9BB5AE]">
                      {item.reference}
                    </span>
                  )}
                </div>

                {item.reason && (
                  <p className="text-xs text-[#3B4B46] dark:text-[#C8DBD5] break-words">
                    {item.reason}
                  </p>
                )}

                <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-[#5C6B66] dark:text-[#9BB5AE] tabular-nums">
                  <span data-no-translate="true" className="font-semibold text-[#1A2E2A] dark:text-[#E5EFEA]">
                    {item.actorName}
                  </span>
                  {item.paymentMethod && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span>{item.paymentMethod}</span>
                    </>
                  )}
                  {item.trxId && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono">TrxID: {item.trxId}</span>
                    </>
                  )}
                  <span aria-hidden="true">·</span>
                  <span>
                    {item.timestampMs ? formatDateTime(new Date(item.timestampMs)) : '—'}
                  </span>
                </div>
              </div>

              {(item.amountBdt !== null || item.smsCount !== null) && (
                <div className="sm:text-right shrink-0 tabular-nums space-y-0.5">
                  {item.amountBdt !== null && (
                    <div
                      className={`text-sm font-bold ${
                        item.amountBdt < 0
                          ? 'text-[#9B1C1C] dark:text-[#FCA5A5]'
                          : 'text-[#122622] dark:text-[#F4F7F5]'
                      }`}
                    >
                      {item.amountBdt < 0
                        ? `-৳${formatBdtAmount(Math.abs(item.amountBdt))}`
                        : `৳${formatBdtAmount(item.amountBdt)}`}
                    </div>
                  )}
                  {item.smsCount !== null && (
                    <div
                      className={`text-xs font-semibold ${
                        item.smsCount < 0
                          ? 'text-[#9B1C1C] dark:text-[#FCA5A5]'
                          : 'text-[#0E6B5C] dark:text-[#5EEAD4]'
                      }`}
                    >
                      {item.smsCount < 0
                        ? `-${formatNumber(Math.abs(item.smsCount))} SMS`
                        : `+${formatNumber(item.smsCount)} SMS`}
                    </div>
                  )}
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
