import React, { useEffect, useState } from 'react';
import { AlertTriangle, Check, Lock, Pencil, Plus, Smartphone, Trash2 } from 'lucide-react';
import { BD_OPERATORS, type BdOperator } from '../../config/appConfig';
import {
  addSimStockEntry,
  deleteSimStockEntry,
  saveSimAlertSettings,
} from '../../services/firestoreService';
import type { SimAlertSettings, SimStockEntry } from '../../types/models';
import { computeSimStockSummary, formatNumber } from '../../utils/smsUtils';
import { Modal } from '../Modal';

interface AdminSimStockProps {
  adminUid: string;
  entries: SimStockEntry[];
  alertSettings: SimAlertSettings;
  totalCreditsSold: number;
}

export function AdminSimStock({
  adminUid,
  entries,
  alertSettings,
  totalCreditsSold,
}: AdminSimStockProps) {
  const [addModalOpen, setAddModalOpen] = useState(false);
  const [simNumber, setSimNumber] = useState('');
  const [operator, setOperator] = useState<BdOperator>('Robi');
  const [totalSmsBought, setTotalSmsBought] = useState('');
  const [expiryDate, setExpiryDate] = useState('');
  const [adding, setAdding] = useState(false);
  const [addError, setAddError] = useState<string | null>(null);

  // Alert settings state
  const [editingSettings, setEditingSettings] = useState(false);
  const [thHigh, setThHigh] = useState(String(alertSettings.thresholdHigh));
  const [thMed, setThMed] = useState(String(alertSettings.thresholdMedium));
  const [thLow, setThLow] = useState(String(alertSettings.thresholdLow));
  const [hardStop, setHardStop] = useState(alertSettings.hardStopOnEmptyStock);
  const [savingSettings, setSavingSettings] = useState(false);
  const [settingsMsg, setSettingsMsg] = useState<string | null>(null);
  const [settingsErr, setSettingsErr] = useState<string | null>(null);

  useEffect(() => {
    if (!editingSettings) {
      setThHigh(String(alertSettings.thresholdHigh));
      setThMed(String(alertSettings.thresholdMedium));
      setThLow(String(alertSettings.thresholdLow));
      setHardStop(alertSettings.hardStopOnEmptyStock);
    }
  }, [alertSettings, editingSettings]);

  const summary = computeSimStockSummary(entries, totalCreditsSold, alertSettings);

  const handleAddBundle = async (e: React.FormEvent) => {
    e.preventDefault();
    setAddError(null);
    setAdding(true);
    try {
      await addSimStockEntry({
        adminUid,
        simNumber,
        operator,
        totalSmsBought: Number(totalSmsBought),
        expiryDate,
      });
      setSimNumber('');
      setTotalSmsBought('');
      setExpiryDate('');
      setAddModalOpen(false);
    } catch (err) {
      setAddError(err instanceof Error ? err.message : 'SIM স্টক যোগ করা যায়নি।');
    } finally {
      setAdding(false);
    }
  };

  const handleSaveThresholds = async (e: React.FormEvent) => {
    e.preventDefault();
    setSettingsErr(null);
    setSettingsMsg(null);
    setSavingSettings(true);
    try {
      await saveSimAlertSettings({
        thresholdHigh: Number(thHigh),
        thresholdMedium: Number(thMed),
        thresholdLow: Number(thLow),
        hardStopOnEmptyStock: hardStop,
      });
      setEditingSettings(false);
      setSettingsMsg('অ্যালার্ট সেটিংস সংরক্ষিত হয়েছে।');
    } catch (err) {
      setSettingsErr(err instanceof Error ? err.message : 'সেটিংস সংরক্ষণ করা যায়নি।');
    } finally {
      setSavingSettings(false);
    }
  };

  const handleToggleHardStop = async () => {
    const nextVal = !hardStop;
    setHardStop(nextVal);
    setSettingsErr(null);
    setSettingsMsg(null);
    setSavingSettings(true);
    try {
      await saveSimAlertSettings({
        thresholdHigh: Number(thHigh),
        thresholdMedium: Number(thMed),
        thresholdLow: Number(thLow),
        hardStopOnEmptyStock: nextVal,
      });
      setSettingsMsg(
        nextVal
          ? 'স্টক শেষ হলে পাঠানো বন্ধ চালু করা হয়েছে।'
          : 'স্টক শেষ হলে পাঠানো বন্ধ নিষ্ক্রিয় করা হয়েছে।'
      );
    } catch (err) {
      setHardStop(!nextVal);
      setSettingsErr(err instanceof Error ? err.message : 'সেটিংস আপডেট করা যায়নি।');
    } finally {
      setSavingSettings(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl sm:text-3xl font-bold text-[#122622]">SIM স্টক</h1>
        <button
          type="button"
          onClick={() => {
            setAddError(null);
            setAddModalOpen(true);
          }}
          className="min-h-[44px] px-4 py-2 rounded-xl bg-[#0E6B5C] text-white text-sm font-semibold inline-flex items-center gap-2 hover:bg-[#0B564A] transition-colors cursor-pointer"
        >
          <Plus className="w-4 h-4" />
          বান্ডেল যোগ করুন
        </button>
      </div>

      {/* Summary Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <div className="card-surface p-5 border border-[#ECE5DA] space-y-1">
          <div className="text-xs font-medium text-[#5A6A65]">মোট কেনা SMS</div>
          <div className="text-2xl font-bold text-[#122622] tabular-nums">
            {formatNumber(summary.totalBought)}
          </div>
        </div>
        <div className="card-surface p-5 border border-[#ECE5DA] space-y-1">
          <div className="text-xs font-medium text-[#5A6A65]">মোট পাঠানো পার্ট</div>
          <div className="text-2xl font-bold text-[#4E5E59] tabular-nums">
            {formatNumber(summary.totalSent)}
          </div>
        </div>
        <div className="card-surface p-5 border border-[#ECE5DA] space-y-1">
          <div className="text-xs font-medium text-[#5A6A65]">অবশিষ্ট SIM স্টক</div>
          <div
            data-testid="sim-stock-remaining"
            className={`text-2xl font-bold tabular-nums ${
              summary.alertLevel === 'ok' ? 'text-[#0E6B5C]' : 'text-[#A66E0A]'
            }`}
          >
            {formatNumber(summary.remaining)}
          </div>
        </div>
      </div>

      {summary.soldExceedsStock && (
        <div
          role="alert"
          className="rounded-[16px] bg-[#FFF8EB] border border-[#E9A426] p-4 flex items-start gap-3 text-sm text-[#7A4F00]"
        >
          <AlertTriangle className="w-5 h-5 text-[#E9A426] shrink-0 mt-0.5" />
          <p className="leading-relaxed">
            সতর্কতা: গ্রাহকদের বিক্রি করা ক্রেডিট ({formatNumber(totalCreditsSold)} SMS) বর্তমান SIM স্টকের ({formatNumber(summary.remaining)} SMS) চেয়ে{' '}
            <strong>{formatNumber(summary.deficit)} SMS বেশি</strong>। দ্রুত নতুন SIM বান্ডেল যোগ করুন।
          </p>
        </div>
      )}

      {/* Alert Thresholds & Hard-Stop Switch */}
      <div className="card-surface p-5 sm:p-6 border border-[#ECE5DA] space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-lg font-bold text-[#122622]">লো-স্টক অ্যালার্ট ও হার্ড-স্টপ</h2>
          {!editingSettings && (
            <button
              type="button"
              onClick={() => {
                setSettingsMsg(null);
                setSettingsErr(null);
                setEditingSettings(true);
              }}
              className="min-h-[40px] px-3.5 py-1.5 rounded-xl border border-[#0E6B5C]/25 text-[#0E6B5C] text-xs font-semibold inline-flex items-center gap-1.5 hover:bg-[#EEF6F4] cursor-pointer"
            >
              <Pencil className="w-3.5 h-3.5" />
              সম্পাদনা
            </button>
          )}
        </div>

        {/* Hard-stop toggle switch */}
        <div className="flex items-center justify-between gap-4 py-3 border-y border-[#F0EAE1]">
          <div className="space-y-0.5">
            <div className="text-sm font-semibold text-[#122622]">স্টক শেষ হলে পাঠানো বন্ধ</div>
            <div className="text-xs text-[#5A6A65]">
              অবশিষ্ট SIM স্টক ০ হলে গেটওয়ে থেকে পাঠানো স্বয়ংক্রিয়ভাবে বন্ধ থাকবে
            </div>
          </div>

          <button
            type="button"
            role="switch"
            aria-checked={hardStop}
            aria-label="স্টক শেষ হলে পাঠানো বন্ধ"
            disabled={savingSettings}
            onClick={handleToggleHardStop}
            className={`relative inline-flex h-7 w-12 shrink-0 items-center rounded-full transition-colors cursor-pointer ${
              hardStop ? 'bg-[#0E6B5C]' : 'bg-[#D2CBC0]'
            }`}
          >
            <span
              className={`inline-block h-5 w-5 transform rounded-full bg-white shadow transition-transform ${
                hardStop ? 'translate-x-6' : 'translate-x-1'
              }`}
            />
          </button>
        </div>

        {/* Thresholds Form */}
        <form onSubmit={handleSaveThresholds} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div className="space-y-1">
              <label htmlFor="th-high" className="block text-xs font-semibold text-[#4E5E59]">
                প্রথম সতর্কতা (SMS)
              </label>
              <input
                id="th-high"
                type="number"
                min={0}
                value={thHigh}
                disabled={!editingSettings}
                onChange={(e) => setThHigh(e.target.value)}
                className="w-full min-h-[44px] px-3.5 py-2 rounded-xl border font-mono text-sm font-semibold tabular-nums disabled:bg-[#FAF6F0] disabled:border-[#E5DED3] disabled:cursor-not-allowed bg-white border-[#0E6B5C]"
              />
            </div>

            <div className="space-y-1">
              <label htmlFor="th-med" className="block text-xs font-semibold text-[#4E5E59]">
                মাঝারি সতর্কতা (SMS)
              </label>
              <input
                id="th-med"
                type="number"
                min={0}
                value={thMed}
                disabled={!editingSettings}
                onChange={(e) => setThMed(e.target.value)}
                className="w-full min-h-[44px] px-3.5 py-2 rounded-xl border font-mono text-sm font-semibold tabular-nums disabled:bg-[#FAF6F0] disabled:border-[#E5DED3] disabled:cursor-not-allowed bg-white border-[#0E6B5C]"
              />
            </div>

            <div className="space-y-1">
              <label htmlFor="th-low" className="block text-xs font-semibold text-[#4E5E59]">
                জরুরি সতর্কতা (SMS)
              </label>
              <input
                id="th-low"
                type="number"
                min={0}
                value={thLow}
                disabled={!editingSettings}
                onChange={(e) => setThLow(e.target.value)}
                className="w-full min-h-[44px] px-3.5 py-2 rounded-xl border font-mono text-sm font-semibold tabular-nums disabled:bg-[#FAF6F0] disabled:border-[#E5DED3] disabled:cursor-not-allowed bg-white border-[#0E6B5C]"
              />
            </div>
          </div>

          {!editingSettings && (
            <div className="flex items-center gap-1.5 text-xs text-[#6B7A75]">
              <Lock className="w-3.5 h-3.5" />
              <span>বর্তমান সীমা: {alertSettings.thresholdHigh} / {alertSettings.thresholdMedium} / {alertSettings.thresholdLow} SMS</span>
            </div>
          )}

          {settingsErr && (
            <div role="alert" className="rounded-xl bg-[#FDF2F2] border border-[#F5C6C6] px-3.5 py-2.5 text-sm text-[#9B1C1C]">
              {settingsErr}
            </div>
          )}

          {settingsMsg && (
            <div role="status" className="rounded-xl bg-[#EEF6F4] border border-[#BBDAD3] px-3.5 py-2.5 text-sm text-[#0E6B5C]">
              {settingsMsg}
            </div>
          )}

          {editingSettings && (
            <div className="flex justify-end gap-2.5">
              <button
                type="button"
                disabled={savingSettings}
                onClick={() => setEditingSettings(false)}
                className="min-h-[42px] px-4 py-2 rounded-xl border border-[#D8D1C5] text-sm font-semibold text-[#4E5E59] cursor-pointer"
              >
                বাতিল
              </button>
              <button
                type="submit"
                disabled={savingSettings}
                className="min-h-[42px] px-5 py-2 rounded-xl bg-[#0E6B5C] text-white text-sm font-semibold inline-flex items-center gap-1.5 hover:bg-[#0B564A] disabled:opacity-60 cursor-pointer"
              >
                <Check className="w-4 h-4" />
                {savingSettings ? 'সংরক্ষণ হচ্ছে...' : 'সংরক্ষণ করুন'}
              </button>
            </div>
          )}
        </form>
      </div>

      {/* SIM Stock Entries List */}
      <div className="space-y-3">
        <h2 className="text-lg font-bold text-[#122622]">যুক্ত SIM বান্ডেলসমূহ</h2>

        {entries.length === 0 ? (
          <div className="card-surface p-8 border border-[#ECE5DA] text-center space-y-2">
            <div className="w-11 h-11 rounded-2xl bg-[#EEF6F4] text-[#0E6B5C] mx-auto flex items-center justify-center">
              <Smartphone className="w-5 h-5" />
            </div>
            <p className="text-base font-semibold text-[#122622]">কোনো SIM বান্ডেল যোগ করা হয়নি</p>
            <p className="text-sm text-[#5A6A65]">
              আপনার গেটওয়ে SIM-এ কেনা SMS বান্ডেলের হিসাব এখানে যুক্ত করুন।
            </p>
          </div>
        ) : (
          <div className="card-surface border border-[#ECE5DA] overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="bg-[#FAF6F0] text-[#4E5E59] border-b border-[#ECE5DA]">
                  <tr>
                    <th className="px-4 py-3 font-semibold">SIM নম্বর</th>
                    <th className="px-4 py-3 font-semibold">অপারেটর</th>
                    <th className="px-4 py-3 font-semibold text-right">কেনা SMS</th>
                    <th className="px-4 py-3 font-semibold text-right">পাঠানো</th>
                    <th className="px-4 py-3 font-semibold text-right">বাকি</th>
                    <th className="px-4 py-3 font-semibold">মেয়াদ</th>
                    <th className="px-4 py-3 font-semibold text-right">অ্যাকশন</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#F0EAE1]">
                  {entries.map((entry) => {
                    const remaining = Math.max(0, entry.totalSmsBought - entry.sentSmsCount);
                    return (
                      <tr key={entry.id} className="hover:bg-[#FAF6F0]/50">
                        <td className="px-4 py-3 font-mono text-xs sm:text-sm font-semibold text-[#122622] tabular-nums whitespace-nowrap">
                          {entry.simNumber}
                        </td>
                        <td className="px-4 py-3 text-[#2A3A35]">{entry.operator}</td>
                        <td className="px-4 py-3 text-right tabular-nums">{formatNumber(entry.totalSmsBought)}</td>
                        <td className="px-4 py-3 text-right tabular-nums text-[#5A6A65]">{formatNumber(entry.sentSmsCount)}</td>
                        <td className="px-4 py-3 text-right font-bold text-[#0E6B5C] tabular-nums">{formatNumber(remaining)}</td>
                        <td className="px-4 py-3 font-mono text-xs text-[#4E5E59] tabular-nums whitespace-nowrap">
                          {entry.expiryDate}
                        </td>
                        <td className="px-4 py-3 text-right">
                          <button
                            type="button"
                            onClick={() => void deleteSimStockEntry(entry.id)}
                            aria-label={`${entry.simNumber} মুছে ফেলুন`}
                            className="min-h-[36px] min-w-[36px] inline-flex items-center justify-center rounded-lg text-[#8A3A3A] hover:bg-[#FDF2F2] cursor-pointer"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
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

      {/* Add SIM Stock Popup */}
      <Modal
        open={addModalOpen}
        title="নতুন SIM বান্ডেল যোগ করুন"
        onClose={() => !adding && setAddModalOpen(false)}
      >
        <form onSubmit={handleAddBundle} className="space-y-4" noValidate>
          <div className="space-y-1.5">
            <label htmlFor="sim-number" className="block text-sm font-medium text-[#2A3A35]">
              SIM নম্বর
            </label>
            <input
              id="sim-number"
              type="tel"
              value={simNumber}
              onChange={(e) => setSimNumber(e.target.value)}
              placeholder="01812345678"
              required
              className="w-full min-h-[44px] px-3.5 py-2 rounded-xl border border-[#D8D1C5] font-mono text-sm focus:outline-none focus:border-[#0E6B5C]"
            />
          </div>

          <div className="space-y-1.5">
            <label htmlFor="sim-operator" className="block text-sm font-medium text-[#2A3A35]">
              অপারেটর
            </label>
            <select
              id="sim-operator"
              value={operator}
              onChange={(e) => setOperator(e.target.value as BdOperator)}
              className="w-full min-h-[44px] px-3.5 py-2 rounded-xl border border-[#D8D1C5] bg-white text-sm focus:outline-none focus:border-[#0E6B5C]"
            >
              {BD_OPERATORS.map((op) => (
                <option key={op} value={op}>
                  {op}
                </option>
              ))}
            </select>
          </div>

          <div className="space-y-1.5">
            <label htmlFor="sim-sms-bought" className="block text-sm font-medium text-[#2A3A35]">
              মোট কেনা SMS
            </label>
            <input
              id="sim-sms-bought"
              type="number"
              min={1}
              value={totalSmsBought}
              onChange={(e) => setTotalSmsBought(e.target.value)}
              placeholder="1000"
              required
              className="w-full min-h-[44px] px-3.5 py-2 rounded-xl border border-[#D8D1C5] font-mono text-sm tabular-nums focus:outline-none focus:border-[#0E6B5C]"
            />
          </div>

          <div className="space-y-1.5">
            <label htmlFor="sim-expiry" className="block text-sm font-medium text-[#2A3A35]">
              মেয়াদোত্তীর্ণের তারিখ
            </label>
            <input
              id="sim-expiry"
              type="date"
              value={expiryDate}
              onChange={(e) => setExpiryDate(e.target.value)}
              required
              className="w-full min-h-[44px] px-3.5 py-2 rounded-xl border border-[#D8D1C5] text-sm focus:outline-none focus:border-[#0E6B5C]"
            />
          </div>

          {addError && (
            <div role="alert" className="rounded-xl bg-[#FDF2F2] border border-[#F5C6C6] px-3.5 py-2.5 text-sm text-[#9B1C1C]">
              {addError}
            </div>
          )}

          <div className="flex justify-end gap-2.5 pt-2">
            <button
              type="button"
              disabled={adding}
              onClick={() => setAddModalOpen(false)}
              className="min-h-[44px] px-4 py-2 rounded-xl border border-[#D8D1C5] text-sm font-semibold text-[#4E5E59] cursor-pointer"
            >
              বাতিল
            </button>
            <button
              type="submit"
              disabled={adding}
              className="min-h-[44px] px-5 py-2 rounded-xl bg-[#0E6B5C] text-white text-sm font-semibold hover:bg-[#0B564A] disabled:opacity-60 cursor-pointer"
            >
              {adding ? 'যোগ হচ্ছে...' : 'সংরক্ষণ করুন'}
            </button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
