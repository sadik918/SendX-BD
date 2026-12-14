import React, { useCallback, useEffect, useState } from 'react';
import {
  CheckCircle2,
  Download,
  Edit3,
  ExternalLink,
  Info,
  Lock,
  RefreshCw,
  Save,
  ShieldAlert,
  Smartphone,
  X,
} from 'lucide-react';
import {
  fetchAdminAppVersionApi,
  saveAdminAppVersionApi,
} from '../../services/featureService';
import type { AppVersionConfigDto } from '../../types/models';
import { validateAppVersionPayload } from '../../utils/checkoutRecoveryRules';

interface AdminAppUpdateProps {
  onShowToast: (msg: string, type?: 'success' | 'error') => void;
}

export function AdminAppUpdate({ onShowToast }: AdminAppUpdateProps) {
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [editing, setEditing] = useState(false);
  const [config, setConfig] = useState<AppVersionConfigDto | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [latestVersion, setLatestVersion] = useState('');
  const [latestVersionCode, setLatestVersionCode] = useState('');
  const [apkUrl, setApkUrl] = useState('');
  const [releaseNotesBn, setReleaseNotesBn] = useState('');
  const [mandatory, setMandatory] = useState(false);

  const hydrateForm = (data: AppVersionConfigDto) => {
    setLatestVersion(data.latestVersion || '');
    setLatestVersionCode(data.latestVersionCode > 0 ? String(data.latestVersionCode) : '');
    setApkUrl(data.apkUrl || '');
    setReleaseNotesBn(data.releaseNotesBn || '');
    setMandatory(Boolean(data.mandatory));
  };

  const loadConfig = useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const data = await fetchAdminAppVersionApi();
      setConfig(data);
      hydrateForm(data);
      setEditing(false);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'অ্যাপ আপডেট তথ্য লোড করা যায়নি।');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadConfig();
  }, [loadConfig]);

  const handleCancelEdit = () => {
    if (config) {
      hydrateForm(config);
    }
    setEditing(false);
    setErrorMsg(null);
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving) return;
    setErrorMsg(null);

    const check = validateAppVersionPayload({
      latestVersion,
      latestVersionCode,
      apkUrl,
      releaseNotesBn,
      mandatory,
    });

    if (!check.valid || !check.data) {
      const msg = check.errorBn || 'সঠিক আপডেট তথ্য দিন।';
      setErrorMsg(msg);
      onShowToast(msg, 'error');
      return;
    }

    setSaving(true);
    try {
      const saved = await saveAdminAppVersionApi(check.data);
      setConfig(saved);
      hydrateForm(saved);
      setEditing(false);
      onShowToast(saved.message, 'success');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'অ্যাপ আপডেট তথ্য সংরক্ষণ করা যায়নি।';
      setErrorMsg(msg);
      onShowToast(msg, 'error');
    } finally {
      setSaving(false);
    }
  };

  const isLocked = !editing;

  return (
    <div className="space-y-6" data-testid="admin-app-update-page">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl sm:text-3xl font-bold text-[#122622]">অ্যাপ আপডেট</h1>
          <p className="text-sm text-[#5A6A65] mt-1">
            Android গেটওয়ে অ্যাপের নতুন ভার্সন, APK ডাউনলোড লিংক ও আপডেট নোট কনফিগার করুন।
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadConfig()}
          disabled={loading}
          className="min-h-[40px] px-3.5 py-2 rounded-xl border border-[#D8D1C5] bg-white text-xs sm:text-sm font-semibold text-[#122622] hover:bg-[#FAF6F0] inline-flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
        >
          <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
          রিফ্রেশ
        </button>
      </div>

      {/* Bangla help guidance banner */}
      <div className="rounded-[16px] bg-[#EAF4F2] border border-[#C6E2DC] px-4 py-3.5 flex items-start gap-3 text-sm text-[#0E564A]">
        <Info className="w-5 h-5 shrink-0 mt-0.5 text-[#0E6B5C]" />
        <div className="space-y-0.5">
          <p className="font-semibold">নতুন APK upload করে link বসালে ফোনে আপডেট দেখাবে।</p>
          <p className="text-xs text-[#2B6359]">
            সুরক্ষার জন্য শুধুমাত্র <span className="font-mono font-semibold">https://</span> ডাউনলোড লিংক গ্রহণ করা হয়। সংরক্ষণের পর মানগুলো লক থাকবে — পরিবর্তন করতে &quot;সম্পাদনা করুন&quot; চাপুন।
          </p>
        </div>
      </div>

      {loading ? (
        <div className="card-surface border border-[#ECE5DA] p-8 text-center text-sm text-[#5A6A65]">
          অ্যাপ আপডেট তথ্য লোড হচ্ছে...
        </div>
      ) : (
        <div className="card-surface border border-[#ECE5DA] overflow-hidden">
          {/* Status header */}
          <div className="px-5 py-4 bg-[#FAF6F0] border-b border-[#ECE5DA] flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="w-9 h-9 rounded-xl bg-white border border-[#E5DED3] flex items-center justify-center text-[#0E6B5C] shrink-0">
                <Smartphone className="w-5 h-5" />
              </div>
              <div className="min-w-0">
                <div className="text-sm font-bold text-[#122622] flex items-center gap-2">
                  <span>বর্তমান কনফিগারেশন অবস্থা</span>
                  {config?.configured ? (
                    <span className="inline-flex items-center gap-1 text-xs font-semibold text-[#0E6B5C]">
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      সেট করা আছে (v{config.latestVersion})
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1 text-xs font-semibold text-[#8F5B00]">
                      <ShieldAlert className="w-3.5 h-3.5" />
                      আপডেট তথ্য সেট করা হয়নি
                    </span>
                  )}
                </div>
                {config?.configured && config.updatedAtIso ? (
                  <p className="text-xs text-[#5A6A65] mt-0.5">
                    সর্বশেষ আপডেট: {new Date(config.updatedAtIso).toLocaleString('bn-BD')}
                    {config.updatedByName ? ` · ${config.updatedByName}` : ''}
                  </p>
                ) : (
                  <p className="text-xs text-[#5A6A65] mt-0.5">
                    এখনো কোনো APK ভার্সন প্রকাশ করা হয়নি। নিচের ফর্মে তথ্য দিয়ে সংরক্ষণ করুন।
                  </p>
                )}
              </div>
            </div>

            {isLocked ? (
              <button
                type="button"
                data-testid="app-update-edit-btn"
                onClick={() => {
                  setEditing(true);
                  setErrorMsg(null);
                }}
                className="min-h-[40px] px-4 py-2 rounded-xl bg-[#0E6B5C] text-white text-xs sm:text-sm font-semibold hover:bg-[#0A574B] inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Edit3 className="w-4 h-4" />
                {config?.configured ? 'সম্পাদনা করুন' : 'আপডেট সেট করুন'}
              </button>
            ) : (
              <button
                type="button"
                onClick={handleCancelEdit}
                className="min-h-[40px] px-3.5 py-2 rounded-xl border border-[#D8D1C5] bg-white text-xs sm:text-sm font-semibold text-[#4E5E59] hover:bg-[#FAF6F0] inline-flex items-center gap-1.5 cursor-pointer"
              >
                <X className="w-4 h-4" />
                বাতিল
              </button>
            )}
          </div>

          {/* Form body */}
          <form onSubmit={handleSave} className="p-5 sm:p-6 space-y-5">
            {isLocked && config?.configured && (
              <div className="flex items-center gap-2 text-xs text-[#5A6A65] bg-[#FAF6F0] border border-[#ECE5DA] rounded-xl px-3.5 py-2.5">
                <Lock className="w-3.5 h-3.5 text-[#0E6B5C] shrink-0" />
                <span>
                  তথ্যগুলো সুরক্ষিত অবস্থায় লক করা আছে। পরিবর্তন করতে উপরের &quot;সম্পাদনা করুন&quot; বাটনে ক্লিক করুন।
                </span>
              </div>
            )}

            {errorMsg && (
              <div
                role="alert"
                className="rounded-xl bg-[#FDF2F2] border border-[#F5C6C6] px-4 py-3 text-sm text-[#9B1C1C] font-medium"
              >
                {errorMsg}
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label
                  htmlFor="app-latest-version"
                  className="block text-xs sm:text-sm font-semibold text-[#122622] mb-1.5"
                >
                  নতুন ভার্সন (latestVersion) <span className="text-[#9B1C1C]">*</span>
                </label>
                <input
                  id="app-latest-version"
                  type="text"
                  disabled={isLocked}
                  value={latestVersion}
                  onChange={(e) => setLatestVersion(e.target.value)}
                  placeholder="যেমন: 1.2.0"
                  className="w-full min-h-[44px] px-3.5 py-2.5 rounded-xl border border-[#D8D1C5] bg-white text-sm font-mono text-[#122622] focus:outline-none focus:ring-2 focus:ring-[#0E6B5C]/30 disabled:bg-[#FAF6F0] disabled:text-[#4E5E59]"
                />
              </div>

              <div>
                <label
                  htmlFor="app-version-code"
                  className="block text-xs sm:text-sm font-semibold text-[#122622] mb-1.5"
                >
                  ভার্সন কোড (latestVersionCode) <span className="text-[#9B1C1C]">*</span>
                </label>
                <input
                  id="app-version-code"
                  type="number"
                  min={1}
                  step={1}
                  disabled={isLocked}
                  value={latestVersionCode}
                  onChange={(e) => setLatestVersionCode(e.target.value)}
                  placeholder="যেমন: 12"
                  className="w-full min-h-[44px] px-3.5 py-2.5 rounded-xl border border-[#D8D1C5] bg-white text-sm font-mono tabular-nums text-[#122622] focus:outline-none focus:ring-2 focus:ring-[#0E6B5C]/30 disabled:bg-[#FAF6F0] disabled:text-[#4E5E59]"
                />
              </div>
            </div>

            <div>
              <label
                htmlFor="app-apk-url"
                className="block text-xs sm:text-sm font-semibold text-[#122622] mb-1.5"
              >
                APK ডাউনলোড লিংক (apkUrl, https://) <span className="text-[#9B1C1C]">*</span>
              </label>
              <div className="flex flex-col sm:flex-row gap-2">
                <input
                  id="app-apk-url"
                  type="url"
                  disabled={isLocked}
                  value={apkUrl}
                  onChange={(e) => setApkUrl(e.target.value)}
                  placeholder="https://example.com/releases/sendx-gateway-v1.2.0.apk"
                  className="flex-1 min-h-[44px] px-3.5 py-2.5 rounded-xl border border-[#D8D1C5] bg-white text-sm font-mono text-[#122622] focus:outline-none focus:ring-2 focus:ring-[#0E6B5C]/30 disabled:bg-[#FAF6F0] disabled:text-[#4E5E59]"
                />
                {apkUrl.startsWith('https://') && (
                  <a
                    href={apkUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="min-h-[44px] px-3.5 py-2 rounded-xl border border-[#D8D1C5] bg-[#FAF6F0] hover:bg-[#F0E9DF] text-xs font-semibold text-[#0E6B5C] inline-flex items-center justify-center gap-1.5 shrink-0"
                  >
                    <Download className="w-4 h-4" />
                    লিংক দেখুন
                    <ExternalLink className="w-3.5 h-3.5" />
                  </a>
                )}
              </div>
            </div>

            <div>
              <label
                htmlFor="app-release-notes"
                className="block text-xs sm:text-sm font-semibold text-[#122622] mb-1.5"
              >
                আপডেট নোট (বাংলায় · releaseNotesBn)
              </label>
              <textarea
                id="app-release-notes"
                rows={3}
                disabled={isLocked}
                value={releaseNotesBn}
                onChange={(e) => setReleaseNotesBn(e.target.value)}
                placeholder="যেমন: ব্যাটারি সাশ্রয় উন্নতি, ডুয়াল সিম সিঙ্ক দ্রুত করা হয়েছে এবং বাগ ফিক্স।"
                className="w-full px-3.5 py-2.5 rounded-xl border border-[#D8D1C5] bg-white text-sm text-[#122622] focus:outline-none focus:ring-2 focus:ring-[#0E6B5C]/30 disabled:bg-[#FAF6F0] disabled:text-[#4E5E59]"
              />
            </div>

            <label
              className={`flex items-start gap-3 p-4 rounded-xl border transition-colors ${
                mandatory
                  ? 'bg-[#FFF8EB] border-[#F0D399]'
                  : 'bg-[#FAF6F0] border-[#ECE5DA]'
              } ${isLocked ? 'opacity-80 cursor-not-allowed' : 'cursor-pointer'}`}
            >
              <input
                type="checkbox"
                disabled={isLocked}
                checked={mandatory}
                onChange={(e) => setMandatory(e.target.checked)}
                className="w-4 h-4 mt-0.5 accent-[#0E6B5C]"
              />
              <div>
                <div className="text-sm font-bold text-[#122622]">
                  বাধ্যতামূলক আপডেট (Mandatory Update)
                </div>
                <p className="text-xs text-[#5A6A65] mt-0.5">
                  চালু থাকলে পুরোনো ভার্সনের Android অ্যাপ ব্যবহারকারীদের আপডেট না করা পর্যন্ত নতুন ভার্সন ইনস্টল করার নোটিশ দেখাবে।
                </p>
              </div>
            </label>

            {!isLocked && (
              <div className="flex flex-wrap items-center justify-end gap-3 pt-2 border-t border-[#F0EAE1]">
                <button
                  type="button"
                  onClick={handleCancelEdit}
                  disabled={saving}
                  className="min-h-[44px] px-4 py-2 rounded-xl border border-[#D8D1C5] bg-white text-sm font-semibold text-[#4E5E59] hover:bg-[#FAF6F0] cursor-pointer"
                >
                  বাতিল
                </button>
                <button
                  type="submit"
                  data-testid="app-update-save-btn"
                  disabled={saving}
                  className="min-h-[44px] px-5 py-2.5 rounded-xl bg-[#0E6B5C] text-white text-sm font-semibold hover:bg-[#0A574B] inline-flex items-center gap-2 disabled:opacity-60 cursor-pointer"
                >
                  <Save className="w-4 h-4" />
                  {saving ? 'সংরক্ষণ হচ্ছে...' : 'সংরক্ষণ করুন'}
                </button>
              </div>
            )}
          </form>
        </div>
      )}
    </div>
  );
}
