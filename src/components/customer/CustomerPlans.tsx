import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Clock,
  ExternalLink,
  Info,
  RefreshCw,
  Wallet,
} from 'lucide-react';
import {
  createCustomerCheckout,
  fetchPublicPurchaseStatus,
  type CheckoutCreateResult,
  type PublicPurchaseStatus,
} from '../../services/firestoreService';
import type {
  PaymentPublicSettings,
  PlanRecord,
  PurchaseRecord,
  PurchaseRequest,
  UserProfile,
} from '../../types/models';
import {
  calculateTopUpAmountBdt,
  formatBdtAmount,
  getPurchaseStatusLabelBn,
  isPurchaseExpired,
} from '../../utils/paymentClientUtils';
import { formatDateTime, formatNumber } from '../../utils/smsUtils';
import { Modal } from '../Modal';
import { useOffline } from '../OfflineContext';

interface CustomerPlansProps {
  user: UserProfile;
  plans: PlanRecord[];
  plansLoading: boolean;
  paymentSettings: PaymentPublicSettings;
  purchases: PurchaseRecord[];
  legacyRequests: PurchaseRequest[];
  returnReference?: string | null;
  onClearReturnRef?: () => void;
}

export function CustomerPlans({
  user,
  plans,
  plansLoading,
  paymentSettings,
  purchases,
  legacyRequests,
  returnReference,
  onClearReturnRef,
}: CustomerPlansProps) {
  const { isOnline, getBlockedMessage } = useOffline();
  const [submittingPlanId, setSubmittingPlanId] = useState<string | null>(null);
  const [topUpSmsInput, setTopUpSmsInput] = useState(String(paymentSettings.minTopUpSms));
  const [submittingTopUp, setSubmittingTopUp] = useState(false);

  const [checkoutModal, setCheckoutModal] = useState<CheckoutCreateResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  // PayVerify return status check
  const [returnStatus, setReturnStatus] = useState<PublicPurchaseStatus | null>(null);
  const [checkingReturn, setCheckingReturn] = useState(false);

  useEffect(() => {
    setTopUpSmsInput((prev) => {
      const n = Number(prev);
      if (!Number.isFinite(n) || n < paymentSettings.minTopUpSms) {
        return String(paymentSettings.minTopUpSms);
      }
      return prev;
    });
  }, [paymentSettings.minTopUpSms]);

  const refreshReturnStatus = async (ref: string) => {
    setCheckingReturn(true);
    try {
      const status = await fetchPublicPurchaseStatus(ref);
      setReturnStatus(status);
    } catch {
      // Ignore transient lookup error
    } finally {
      setCheckingReturn(false);
    }
  };

  useEffect(() => {
    if (returnReference) {
      void refreshReturnStatus(returnReference);
    }
  }, [returnReference]);

  const parsedTopUpSms = Math.floor(Number(topUpSmsInput) || 0);
  const topUpAmountBdt = calculateTopUpAmountBdt(parsedTopUpSms, paymentSettings.topUpRateBdt);
  const topUpBelowMin = parsedTopUpSms < paymentSettings.minTopUpSms;

  const handleBuyPlan = async (plan: PlanRecord) => {
    setError(null);
    if (!isOnline) {
      setError(getBlockedMessage());
      return;
    }
    setSubmittingPlanId(plan.id);
    try {
      const res = await createCustomerCheckout({ type: 'plan', planId: plan.id });
      setCheckoutModal(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'পেমেন্ট অর্ডার তৈরি করা যায়নি।');
    } finally {
      setSubmittingPlanId(null);
    }
  };

  const handleBuyTopUp = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!isOnline) {
      setError(getBlockedMessage());
      return;
    }
    if (topUpBelowMin) {
      setError(`সর্বনিম্ন ${formatNumber(paymentSettings.minTopUpSms)} SMS টপ-আপ করতে হবে।`);
      return;
    }
    setSubmittingTopUp(true);
    try {
      const res = await createCustomerCheckout({ type: 'topup', smsCount: parsedTopUpSms });
      setCheckoutModal(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'টপ-আপ অর্ডার তৈরি করা যায়নি।');
    } finally {
      setSubmittingTopUp(false);
    }
  };

  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl sm:text-3xl font-bold text-[#122622]">প্ল্যান ও রিচার্জ</h1>
        <div className="text-sm text-[#4E5E59] tabular-nums">
          বর্তমান প্ল্যান:{' '}
          <strong className="text-[#122622]" data-no-translate={user.planName ? 'true' : undefined}>
            {user.planName ?? 'কোনো প্ল্যান নেই'}
          </strong>
        </div>
      </div>

      {/* PayVerify Return Status Banner */}
      {returnReference && (
        <div
          role="status"
          data-testid="payment-return-banner"
          className={`card-surface p-5 border-2 space-y-3 ${
            returnStatus?.status === 'paid'
              ? 'border-[#0E6B5C] bg-[#EEF6F4]/60'
              : returnStatus?.status === 'amount_mismatch'
                ? 'border-[#D9534F] bg-[#FDF2F2]'
                : 'border-[#E9A426] bg-[#FFFDF8]'
          }`}
        >
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="space-y-1">
              <div className="text-sm font-bold text-[#122622]">
                পেমেন্ট অবস্থা — <span className="font-mono">{returnReference}</span>
              </div>
              {returnStatus ? (
                <p className="text-sm text-[#3B4B46] leading-relaxed tabular-nums">
                  অবস্থা: <strong>{getPurchaseStatusLabelBn(returnStatus.status)}</strong> ·{' '}
                  {formatNumber(returnStatus.smsCount)} SMS · ৳
                  {formatBdtAmount(returnStatus.amountBdt)}
                  {returnStatus.status === 'payment_pending'
                    ? ' — PayVerify থেকে যাচাই নিশ্চিত হলেই আপনার ওয়ালেটে SMS যোগ হবে।'
                    : returnStatus.status === 'paid'
                      ? ' — আপনার ওয়ালেটে SMS সফলভাবে যোগ হয়েছে।'
                      : ''}
                </p>
              ) : (
                <p className="text-sm text-[#5A6A65]">অর্ডারের অবস্থা যাচাই করা হচ্ছে...</p>
              )}
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={checkingReturn}
                onClick={() => void refreshReturnStatus(returnReference)}
                className="min-h-[38px] px-3 py-1.5 rounded-lg border border-[#D8D1C5] bg-white text-xs font-semibold text-[#122622] inline-flex items-center gap-1.5 cursor-pointer"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${checkingReturn ? 'animate-spin' : ''}`} />
                রিফ্রেশ
              </button>
              {onClearReturnRef && (
                <button
                  type="button"
                  onClick={onClearReturnRef}
                  className="min-h-[38px] px-3 py-1.5 rounded-lg text-xs font-semibold text-[#5A6A65] hover:text-[#122622] cursor-pointer"
                >
                  বন্ধ করুন
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {error && (
        <div
          role="alert"
          className="rounded-[16px] bg-[#FDF2F2] border border-[#F5C6C6] p-4 text-sm text-[#9B1C1C]"
        >
          {error}
        </div>
      )}

      {/* 3 Paid Plans */}
      {plansLoading ? (
        <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
          {[1, 2, 3].map((n) => (
            <div key={n} className="card-surface p-6 h-60 animate-pulse space-y-4">
              <div className="h-5 w-24 bg-[#ECE5DA] rounded" />
              <div className="h-10 w-32 bg-[#ECE5DA] rounded" />
              <div className="h-11 w-full bg-[#ECE5DA] rounded-xl mt-6" />
            </div>
          ))}
        </div>
      ) : plans.filter((p) => p.isActive !== false).length === 0 ? (
        <div className="card-surface p-8 text-center text-sm text-[#5A6A65]">
          এখনও কোনো প্ল্যান যুক্ত করা হয়নি।
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-3 gap-5 items-stretch">
          {plans.filter((p) => p.isActive !== false).map((plan) => {
            const perSms = (plan.priceBdt / Math.max(1, plan.smsCount)).toFixed(2);
            const busy = submittingPlanId === plan.id;
            return (
              <div
                key={plan.id}
                className={`card-surface p-6 flex flex-col justify-between ${
                  plan.isPopular ? 'ring-2 ring-[#E9A426]' : 'border border-[#ECE5DA]'
                }`}
              >
                <div className="space-y-4">
                  <div className="flex items-center justify-between gap-2">
                    <h2 className="text-xl font-bold text-[#122622]" data-no-translate="true">
                      {plan.name}
                    </h2>
                    {plan.isPopular && (
                      <span className="text-xs font-bold text-[#A66E0A]">জনপ্রিয়</span>
                    )}
                  </div>

                  <div className="space-y-1">
                    <div className="text-3xl font-bold text-[#0E6B5C] tabular-nums">
                      ৳{formatNumber(plan.priceBdt)}
                    </div>
                    <div className="text-sm text-[#4E5E59] tabular-nums">
                      {formatNumber(plan.smsCount)} SMS · প্রতি SMS ৳{perSms}
                    </div>
                  </div>

                  <ul className="space-y-2 pt-3 border-t border-[#F0EAE1] text-sm text-[#3B4B46]">
                    <li className="flex items-center gap-2">
                      <Check className="w-4 h-4 text-[#0E6B5C] shrink-0" />
                      <span className="tabular-nums">{formatNumber(plan.smsCount)} SMS ব্যালেন্স</span>
                    </li>
                    <li className="flex items-center gap-2">
                      <Check className="w-4 h-4 text-[#0E6B5C] shrink-0" />
                      <span>বাংলা ও ইংরেজি SMS</span>
                    </li>
                    <li className="flex items-center gap-2">
                      <Check className="w-4 h-4 text-[#0E6B5C] shrink-0" />
                      <span>PayVerify পেমেন্ট যাচাইয়ের পর সাথে সাথে ক্রেডিট</span>
                    </li>
                  </ul>
                </div>

                <button
                  type="button"
                  disabled={busy || !user.isActive || !isOnline}
                  onClick={() => void handleBuyPlan(plan)}
                  className={`mt-6 w-full min-h-[46px] px-4 py-2.5 rounded-xl font-semibold text-sm transition-colors disabled:opacity-60 cursor-pointer ${
                    plan.isPopular
                      ? 'bg-[#0E6B5C] text-white hover:bg-[#0B564A]'
                      : 'bg-[#FAF6F0] text-[#0E6B5C] border border-[#0E6B5C]/25 hover:bg-[#EEF6F4]'
                  }`}
                >
                  {busy ? 'অপেক্ষা করুন...' : 'PayVerify দিয়ে কিনুন'}
                </button>
              </div>
            );
          })}
        </div>
      )}

      {/* Custom SMS Top-Up Card */}
      <div className="card-surface p-5 sm:p-6 border border-[#ECE5DA] space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Wallet className="w-5 h-5 text-[#0E6B5C]" />
            <h2 className="text-xl font-bold text-[#122622]">কাস্টম SMS টপ-আপ</h2>
          </div>
          <span className="text-xs font-semibold text-[#5A6A65] tabular-nums">
            প্রতি SMS ৳{formatBdtAmount(paymentSettings.topUpRateBdt)} · সর্বনিম্ন{' '}
            {formatNumber(paymentSettings.minTopUpSms)} SMS
          </span>
        </div>

        <form onSubmit={handleBuyTopUp} className="grid grid-cols-1 sm:grid-cols-3 gap-4 items-end">
          <div className="space-y-1.5">
            <label htmlFor="custom-topup-sms" className="block text-sm font-medium text-[#2A3A35]">
              SMS সংখ্যা লিখুন
            </label>
            <input
              id="custom-topup-sms"
              type="number"
              min={paymentSettings.minTopUpSms}
              max={1000000}
              step={1}
              required
              value={topUpSmsInput}
              onChange={(e) => setTopUpSmsInput(e.target.value)}
              className="w-full min-h-[46px] px-3.5 py-2.5 rounded-xl bg-[#FAF6F0]/60 border border-[#D8D1C5] text-[15px] font-semibold tabular-nums focus:outline-none focus:bg-white focus:border-[#0E6B5C]"
            />
          </div>

          <div className="rounded-xl bg-[#FAF6F0] border border-[#ECE5DA] px-4 py-2.5 min-h-[46px] flex flex-col justify-center">
            <div className="text-[11px] text-[#5A6A65]">মোট মূল্য</div>
            <div
              data-testid="custom-topup-total"
              className="text-xl font-bold text-[#0E6B5C] tabular-nums"
            >
              ৳{formatBdtAmount(topUpAmountBdt)}
            </div>
          </div>

          <button
            type="submit"
            disabled={submittingTopUp || !user.isActive || topUpBelowMin || !isOnline}
            className="min-h-[46px] px-5 py-2.5 rounded-xl bg-[#0E6B5C] text-white font-semibold text-sm hover:bg-[#0B564A] disabled:opacity-60 transition-colors cursor-pointer"
          >
            {submittingTopUp ? 'তৈরি হচ্ছে...' : 'টপ-আপ করুন'}
          </button>
        </form>
      </div>

      {/* Unified Purchases History */}
      <div className="space-y-4">
        <h2 className="text-xl font-bold text-[#122622]">পেমেন্ট ইতিহাস</h2>

        {purchases.length === 0 ? (
          <div className="card-surface p-6 text-center text-sm text-[#5A6A65] border border-[#ECE5DA]">
            এখনও কোনো পেমেন্ট অর্ডার তৈরি হয়নি।
          </div>
        ) : (
          <div className="card-surface border border-[#ECE5DA] overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="bg-[#FAF6F0] text-[#4E5E59] border-b border-[#ECE5DA]">
                  <tr>
                    <th className="px-4 py-3 font-semibold">রেফারেন্স</th>
                    <th className="px-4 py-3 font-semibold">বিবরণ</th>
                    <th className="px-4 py-3 font-semibold text-right">SMS</th>
                    <th className="px-4 py-3 font-semibold text-right">মূল্য</th>
                    <th className="px-4 py-3 font-semibold">অবস্থা</th>
                    <th className="px-4 py-3 font-semibold">তারিখ</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#F0EAE1]">
                  {purchases.map((p) => {
                    const expMs =
                      p.expiresAt && typeof p.expiresAt.toMillis === 'function'
                        ? p.expiresAt.toMillis()
                        : 0;
                    const effectiveStatus =
                      p.status === 'payment_pending' && expMs > 0 && isPurchaseExpired(expMs)
                        ? 'expired'
                        : p.status;
                    const statusColor =
                      effectiveStatus === 'paid'
                        ? 'text-[#0E6B5C]'
                        : effectiveStatus === 'amount_mismatch'
                          ? 'text-[#9B1C1C]'
                          : effectiveStatus === 'expired'
                            ? 'text-[#6B7A75]'
                            : 'text-[#A66E0A]';

                    return (
                      <tr key={p.id} className="hover:bg-[#FAF6F0]/50">
                        <td className="px-4 py-3 font-mono text-xs font-bold text-[#122622] whitespace-nowrap">
                          {p.reference}
                        </td>
                        <td className="px-4 py-3">
                          <div
                            className="font-semibold text-[#122622]"
                            data-no-translate={p.type === 'plan' && p.planName ? 'true' : undefined}
                          >
                            {p.type === 'plan' ? p.planName || 'প্ল্যান' : 'কাস্টম টপ-আপ'}
                          </div>
                          {p.websiteName && (
                            <div className="text-xs text-[#5A6A65]" data-no-translate="true">
                              {p.websiteName}
                            </div>
                          )}
                        </td>
                        <td className="px-4 py-3 text-right tabular-nums">
                          {formatNumber(p.smsCount)}
                        </td>
                        <td className="px-4 py-3 text-right tabular-nums font-semibold">
                          ৳{formatBdtAmount(p.amountBdt)}
                        </td>
                        <td className="px-4 py-3 whitespace-nowrap">
                          <div className={`inline-flex items-center gap-1 text-xs font-semibold ${statusColor}`}>
                            {effectiveStatus === 'payment_pending' && <Clock className="w-3.5 h-3.5" />}
                            {effectiveStatus === 'paid' && <CheckCircle2 className="w-3.5 h-3.5" />}
                            {effectiveStatus === 'amount_mismatch' && (
                              <AlertTriangle className="w-3.5 h-3.5" />
                            )}
                            {getPurchaseStatusLabelBn(effectiveStatus)}
                          </div>
                          {effectiveStatus === 'payment_pending' && p.checkoutUrl && (
                            <div className="mt-1">
                              <a
                                href={p.checkoutUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center gap-1 text-xs font-semibold text-[#0E6B5C] underline underline-offset-2"
                              >
                                পেমেন্ট করুন
                                <ExternalLink className="w-3 h-3" />
                              </a>
                            </div>
                          )}
                        </td>
                        <td className="px-4 py-3 text-xs text-[#5A6A65] tabular-nums whitespace-nowrap">
                          {formatDateTime(p.createdAt)}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>

      {/* Legacy Prompt 01 Requests (shown only if customer already has historical records) */}
      {legacyRequests.length > 0 && (
        <div className="space-y-3">
          <h2 className="text-base font-bold text-[#4E5E59]">পূর্ববর্তী ক্রয়ের অনুরোধ</h2>
          <div className="card-surface border border-[#ECE5DA] overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="bg-[#FAF6F0] text-[#4E5E59] border-b border-[#ECE5DA]">
                  <tr>
                    <th className="px-4 py-3 font-semibold">প্ল্যান</th>
                    <th className="px-4 py-3 font-semibold text-right">SMS</th>
                    <th className="px-4 py-3 font-semibold text-right">মূল্য</th>
                    <th className="px-4 py-3 font-semibold">অবস্থা</th>
                    <th className="px-4 py-3 font-semibold">তারিখ</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#F0EAE1]">
                  {legacyRequests.map((req) => (
                    <tr key={req.id}>
                      <td className="px-4 py-3 font-semibold text-[#122622]" data-no-translate="true">
                        {req.planName}
                      </td>
                      <td className="px-4 py-3 text-right tabular-nums">{formatNumber(req.smsCount)}</td>
                      <td className="px-4 py-3 text-right tabular-nums">৳{formatNumber(req.priceBdt)}</td>
                      <td className="px-4 py-3 text-xs font-semibold text-[#A66E0A]">
                        {req.status === 'payment_pending'
                          ? 'পেমেন্ট বাকি'
                          : req.status === 'approved'
                            ? 'অনুমোদিত'
                            : 'বাতিল'}
                      </td>
                      <td className="px-4 py-3 text-xs text-[#5A6A65] tabular-nums">
                        {formatDateTime(req.createdAt)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* Checkout Created Modal */}
      <Modal
        open={Boolean(checkoutModal)}
        title="পেমেন্ট অর্ডার তৈরি হয়েছে"
        onClose={() => setCheckoutModal(null)}
      >
        {checkoutModal && (
          <div className="space-y-4">
            <div className="rounded-xl bg-[#FAF6F0] border border-[#E5DED3] p-4 space-y-1.5 text-sm tabular-nums">
              <div className="flex justify-between">
                <span className="text-[#5A6A65]">রেফারেন্স</span>
                <span className="font-mono font-bold text-[#122622]">{checkoutModal.reference}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-[#5A6A65]">প্যাকেজ</span>
                <span
                  className="font-semibold text-[#122622]"
                  data-no-translate={checkoutModal.type === 'plan' ? 'true' : undefined}
                >
                  {checkoutModal.type === 'plan'
                    ? checkoutModal.planName
                    : 'কাস্টম SMS টপ-আপ'}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-[#5A6A65]">SMS পরিমাণ</span>
                <span className="font-bold text-[#0E6B5C]">
                  {formatNumber(checkoutModal.smsCount)} SMS
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-[#5A6A65]">মোট মূল্য</span>
                <span className="font-bold text-[#122622]">
                  ৳{formatBdtAmount(checkoutModal.amountBdt)}
                </span>
              </div>
            </div>

            {checkoutModal.warningBn ? (
              <div className="rounded-xl bg-[#FFF8EB] border border-[#F3D79B] p-4 flex items-start gap-2.5 text-sm text-[#7A4F00]">
                <Info className="w-5 h-5 shrink-0 mt-0.5" />
                <p className="leading-relaxed">{checkoutModal.warningBn}</p>
              </div>
            ) : (
              <div className="rounded-xl bg-[#EEF6F4] border border-[#C6E0DA] p-4 flex items-start gap-2.5 text-sm text-[#122622]">
                <Info className="w-5 h-5 text-[#0E6B5C] shrink-0 mt-0.5" />
                <p className="leading-relaxed">
                  নিচের বাটনে ক্লিক করে ৩০ মিনিটের মধ্যে PayVerify-তে পেমেন্ট সম্পন্ন করুন। পেমেন্ট যাচাই হলেই আপনার ওয়ালেটে SMS যোগ হয়ে যাবে।
                </p>
              </div>
            )}

            <div className="flex flex-wrap justify-end gap-2.5 pt-1">
              <button
                type="button"
                onClick={() => setCheckoutModal(null)}
                className="min-h-[44px] px-4 py-2 rounded-xl border border-[#D8D1C5] text-sm font-semibold text-[#4E5E59] cursor-pointer"
              >
                বন্ধ করুন
              </button>
              {checkoutModal.checkoutUrl && (
                <a
                  href={checkoutModal.checkoutUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="min-h-[44px] px-5 py-2 rounded-xl bg-[#0E6B5C] text-white text-sm font-semibold inline-flex items-center gap-2 hover:bg-[#0B564A]"
                >
                  PayVerify-তে পেমেন্ট করুন
                  <ExternalLink className="w-4 h-4" />
                </a>
              )}
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}
