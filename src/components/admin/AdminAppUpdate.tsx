import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  CheckCircle2,
  Download,
  Edit3,
  ExternalLink,
  FileArchive,
  Info,
  Lock,
  RefreshCw,
  Save,
  ShieldAlert,
  Smartphone,
  Trash2,
  UploadCloud,
  X,
} from 'lucide-react';
import {
  fetchAdminAppVersionApi,
  saveAdminAppVersionApi,
  uploadApkToFirebaseStorage,
} from '../../services/featureService';
import type { AppVersionConfigDto } from '../../types/models';
import {
  formatApkFileSize,
  validateApkFileSelection,
  validateAppVersionPayload,
} from '../../utils/checkoutRecoveryRules';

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

  // APK Upload State
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const cancelUploadRef = useRef<(() => void) | null>(null);
  const [selectedApkFile, setSelectedApkFile] = useState<File | null>(null);
  const [apkDragActive, setApkDragActive] = useState(false);
  const [uploadingApk, setUploadingApk] = useState(false);
  const [uploadProgress, setUploadProgress] = useState(0);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [uploadedApkUrl, setUploadedApkUrl] = useState<string | null>(null);

  const resetUploadState = useCallback(() => {
    if (cancelUploadRef.current) {
      cancelUploadRef.current();
      cancelUploadRef.current = null;
    }
    setSelectedApkFile(null);
    setApkDragActive(false);
    setUploadingApk(false);
    setUploadProgress(0);
    setUploadError(null);
    setUploadedApkUrl(null);
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
    }
  }, []);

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
      resetUploadState();
      setEditing(false);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'অ্যাপ আপডেট তথ্য লোড করা যায়নি।');
    } finally {
      setLoading(false);
    }
  }, [resetUploadState]);

  useEffect(() => {
    void loadConfig();
  }, [loadConfig]);

  useEffect(() => {
    return () => {
      if (cancelUploadRef.current) {
        cancelUploadRef.current();
        cancelUploadRef.current = null;
      }
    };
  }, []);

  const handleCancelEdit = () => {
    resetUploadState();
    if (config) {
      hydrateForm(config);
    }
    setEditing(false);
    setErrorMsg(null);
  };

  const handlePickApkFile = (file: File | null) => {
    setUploadError(null);
    setErrorMsg(null);
    if (!file) return;

    const validation = validateApkFileSelection(file);
    if (!validation.valid) {
      const msg = validation.errorBn || 'শুধুমাত্র .apk ফাইল আপলোড করা যাবে।';
      setUploadError(msg);
      onShowToast(msg, 'error');
      if (fileInputRef.current) {
        fileInputRef.current.value = '';
      }
      return;
    }

    if (cancelUploadRef.current) {
      cancelUploadRef.current();
      cancelUploadRef.current = null;
    }
    setSelectedApkFile(file);
    setUploadingApk(false);
    setUploadProgress(0);
    setUploadedApkUrl(null);
  };

  const handleRemoveSelectedApk = () => {
    const prevUploadedUrl = uploadedApkUrl;
    resetUploadState();
    if (prevUploadedUrl && apkUrl === prevUploadedUrl) {
      setApkUrl(config?.apkUrl || '');
    }
  };

  const runApkUpload = async (file: File): Promise<string | null> => {
    setUploadError(null);
    setErrorMsg(null);
    setUploadingApk(true);
    setUploadProgress(0);

    try {
      const res = await uploadApkToFirebaseStorage({
        file,
        version: latestVersion,
        onProgress: (pct) => setUploadProgress(pct),
        onTaskReady: (cancelFn) => {
          cancelUploadRef.current = cancelFn;
        },
      });
      cancelUploadRef.current = null;
      setUploadProgress(100);
      setUploadedApkUrl(res.downloadUrl);
      setApkUrl(res.downloadUrl);
      onShowToast('APK ফাইল সফলভাবে আপলোড হয়েছে ও ডাউনলোড লিংক যুক্ত হয়েছে।', 'success');
      return res.downloadUrl;
    } catch (err) {
      cancelUploadRef.current = null;
      const msg = err instanceof Error ? err.message : 'APK ফাইল আপলোড করা যায়নি।';
      setUploadError(msg);
      onShowToast(msg, 'error');
      return null;
    } finally {
      setUploadingApk(false);
    }
  };

  const handleUploadSelectedApk = async () => {
    if (!selectedApkFile || uploadingApk || saving) return;
    await runApkUpload(selectedApkFile);
  };

  const handleCancelUpload = () => {
    if (cancelUploadRef.current) {
      cancelUploadRef.current();
      cancelUploadRef.current = null;
    }
    setUploadingApk(false);
    setUploadProgress(0);
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving || uploadingApk) return;
    setErrorMsg(null);
    setUploadError(null);

    let effectiveApkUrl = apkUrl;

    // If an APK file is chosen and not yet uploaded (or replaced after prior upload), upload it first
    if (selectedApkFile && !uploadedApkUrl) {
      const uploadedUrl = await runApkUpload(selectedApkFile);
      if (!uploadedUrl) return;
      effectiveApkUrl = uploadedUrl;
    }

    const check = validateAppVersionPayload({
      latestVersion,
      latestVersionCode,
      apkUrl: effectiveApkUrl,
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
      resetUploadState();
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
        <div className="min-w-0">
          <h1 className="text-2xl sm:text-3xl font-bold text-[#122622]">অ্যাপ আপডেট</h1>
          <p className="text-sm text-[#5C6B66] mt-1">
            Android গেটওয়ে অ্যাপের নতুন ভার্সন, APK ফাইল আপলোড বা ডাউনলোড লিংক ও আপডেট নোট কনফিগার করুন।
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadConfig()}
          disabled={loading || uploadingApk}
          className="btn-secondary-teal min-h-[40px] px-3.5 py-2 rounded-xl text-xs sm:text-sm font-semibold inline-flex items-center gap-1.5 disabled:opacity-50 cursor-pointer shrink-0"
        >
          <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
          রিফ্রেশ
        </button>
      </div>

      {/* Bangla help guidance banner */}
      <div className="rounded-[16px] bg-[#EAF4F2] border border-[#C6E2DC] px-4 py-3.5 flex items-start gap-3 text-sm text-[#0E564A]">
        <Info className="w-5 h-5 shrink-0 mt-0.5 text-[#0E6B5C]" />
        <div className="space-y-0.5 min-w-0">
          <p className="font-semibold">নতুন APK upload করে link বসালে ফোনে আপডেট দেখাবে।</p>
          <p className="text-xs text-[#2B6359]">
            আপনি সরাসরি <span className="font-mono font-semibold">.apk</span> ফাইল আপলোড করতে পারেন অথবা{' '}
            <span className="font-mono font-semibold">https://</span> ডাউনলোড লিংক বসাতে পারেন। সংরক্ষণের পর মানগুলো লক থাকবে — পরিবর্তন করতে &quot;সম্পাদনা করুন&quot; চাপুন।
          </p>
        </div>
      </div>

      {loading ? (
        <div className="card-surface border border-[#ECE5DA] p-8 text-center text-sm text-[#5C6B66]">
          অ্যাপ আপডেট তথ্য লোড হচ্ছে...
        </div>
      ) : (
        <div className="card-surface border border-[#ECE5DA] overflow-hidden">
          {/* Status header */}
          <div className="card-header-teal px-5 sm:px-6 py-4 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-3 min-w-0 flex-1">
              <div className="w-9 h-9 rounded-xl icon-tile-teal flex items-center justify-center shrink-0">
                <Smartphone className="w-5 h-5" />
              </div>
              <div className="min-w-0">
                <div className="text-sm font-bold text-[#122622] flex flex-wrap items-center gap-2">
                  <span>বর্তমান কনফিগারেশন অবস্থা</span>
                  {config?.configured ? (
                    <span className="status-pill-success">
                      <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                      সেট করা আছে (v{config.latestVersion})
                    </span>
                  ) : (
                    <span className="status-pill-warning">
                      <ShieldAlert className="w-3.5 h-3.5 shrink-0" />
                      আপডেট তথ্য সেট করা হয়নি
                    </span>
                  )}
                </div>
                {config?.configured && config.updatedAtIso ? (
                  <p className="text-xs text-[#5C6B66] mt-0.5 tabular-nums">
                    সর্বশেষ আপডেট: {new Date(config.updatedAtIso).toLocaleString('bn-BD')}
                    {config.updatedByName ? ` · ${config.updatedByName}` : ''}
                  </p>
                ) : (
                  <p className="text-xs text-[#5C6B66] mt-0.5">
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
                  setUploadError(null);
                }}
                className="min-h-[40px] px-4 py-2 rounded-xl bg-[#0E6B5C] text-white text-xs sm:text-sm font-semibold hover:bg-[#0A574B] inline-flex items-center gap-1.5 cursor-pointer shrink-0"
              >
                <Edit3 className="w-4 h-4" />
                {config?.configured ? 'সম্পাদনা করুন' : 'আপডেট সেট করুন'}
              </button>
            ) : (
              <button
                type="button"
                disabled={saving || uploadingApk}
                onClick={handleCancelEdit}
                className="btn-secondary-teal min-h-[40px] px-3.5 py-2 rounded-xl text-xs sm:text-sm font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50 shrink-0"
              >
                <X className="w-4 h-4" />
                বাতিল
              </button>
            )}
          </div>

          {/* Form body */}
          <form onSubmit={handleSave} className="p-5 sm:p-6 space-y-5">
            {isLocked && config?.configured && (
              <div className="flex items-center gap-2 text-xs text-[#5C6B66] bg-[#FAF6F0] border border-[#ECE5DA] rounded-xl px-3.5 py-2.5">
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
              <div className="min-w-0">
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
                  className="w-full min-w-0 min-h-[44px] px-3.5 py-2.5 rounded-xl border border-[#D8D1C5] bg-white text-sm font-mono text-[#122622] focus:outline-none focus:ring-2 focus:ring-[#0E6B5C]/30 disabled:bg-[#FAF6F0] disabled:text-[#4E5E59]"
                />
              </div>

              <div className="min-w-0">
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
                  className="w-full min-w-0 min-h-[44px] px-3.5 py-2.5 rounded-xl border border-[#D8D1C5] bg-white text-sm font-mono tabular-nums text-[#122622] focus:outline-none focus:ring-2 focus:ring-[#0E6B5C]/30 disabled:bg-[#FAF6F0] disabled:text-[#4E5E59]"
                />
              </div>
            </div>

            {/* APK File Upload Box */}
            <div className="space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label
                  htmlFor="app-apk-file-input"
                  className="block text-xs sm:text-sm font-semibold text-[#122622]"
                >
                  APK ফাইল আপলোড করুন
                </label>
                <span className="text-[11px] font-medium text-[#5C6B66]">
                  শুধুমাত্র <span className="font-mono">.apk</span> ফাইল (সর্বোচ্চ ২০০ MB)
                </span>
              </div>

              <input
                ref={fileInputRef}
                id="app-apk-file-input"
                data-testid="apk-file-input"
                type="file"
                accept=".apk,application/vnd.android.package-archive"
                disabled={isLocked || uploadingApk || saving}
                onChange={(e) => handlePickApkFile(e.target.files?.[0] ?? null)}
                className="sr-only"
              />

              <div
                onDragOver={(e) => {
                  if (isLocked || uploadingApk) return;
                  e.preventDefault();
                  setApkDragActive(true);
                }}
                onDragLeave={() => setApkDragActive(false)}
                onDrop={(e) => {
                  if (isLocked || uploadingApk) return;
                  e.preventDefault();
                  setApkDragActive(false);
                  handlePickApkFile(e.dataTransfer.files?.[0] ?? null);
                }}
                data-testid="apk-upload-box"
                className={`rounded-2xl border-2 border-dashed p-4 sm:p-5 transition-colors ${
                  isLocked
                    ? 'border-[#DFD7C8] bg-[#FAF6F0] opacity-85'
                    : apkDragActive
                      ? 'border-[#0E6B5C] bg-[#EAF4F2]'
                      : 'border-[#C7DFD9] bg-[#FAF6F0]/75 hover:border-[#0E6B5C]'
                }`}
              >
                {!selectedApkFile ? (
                  <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
                    <div className="flex items-start gap-3 min-w-0">
                      <div className="w-10 h-10 rounded-xl icon-tile-teal flex items-center justify-center shrink-0">
                        <UploadCloud className="w-5 h-5" />
                      </div>
                      <div className="min-w-0 space-y-0.5">
                        <p className="text-sm font-bold text-[#122622]">
                          {isLocked
                            ? 'ফাইল আপলোড করতে সম্পাদনা মোড চালু করুন'
                            : 'নতুন Android .apk ফাইল বেছে নিন বা এখানে ড্রপ করুন'}
                        </p>
                        <p className="text-xs text-[#5C6B66]">
                          আপলোড সম্পন্ন হলে নিচের ডাউনলোড লিংক ঘরে স্বয়ংক্রিয়ভাবে স্থায়ী HTTPS লিংক বসে যাবে।
                        </p>
                      </div>
                    </div>

                    {isLocked ? (
                      <button
                        type="button"
                        onClick={() => {
                          setEditing(true);
                          setErrorMsg(null);
                          setUploadError(null);
                        }}
                        className="btn-secondary-teal min-h-[40px] px-3.5 py-2 rounded-xl text-xs font-semibold shrink-0 cursor-pointer"
                      >
                        সম্পাদনা ও আপলোড
                      </button>
                    ) : (
                      <button
                        type="button"
                        data-testid="apk-choose-file-btn"
                        onClick={() => fileInputRef.current?.click()}
                        className="btn-secondary-teal min-h-[42px] px-4 py-2 rounded-xl text-xs sm:text-sm font-semibold inline-flex items-center gap-1.5 shrink-0 cursor-pointer"
                      >
                        <UploadCloud className="w-4 h-4" />
                        APK ফাইল বেছে নিন
                      </button>
                    )}
                  </div>
                ) : (
                  <div className="space-y-3" data-testid="apk-selected-card">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div className="flex items-center gap-3 min-w-0 flex-1">
                        <div className="w-10 h-10 rounded-xl icon-tile-marigold flex items-center justify-center shrink-0">
                          <FileArchive className="w-5 h-5" />
                        </div>
                        <div className="min-w-0">
                          <div
                            data-testid="apk-selected-file-name"
                            className="text-sm font-bold text-[#122622] font-mono truncate"
                          >
                            {selectedApkFile.name}
                          </div>
                          <div className="flex flex-wrap items-center gap-2 text-xs text-[#5C6B66] tabular-nums">
                            <span data-testid="apk-selected-file-size">
                              আকার: {formatApkFileSize(selectedApkFile.size)}
                            </span>
                            {uploadedApkUrl && (
                              <span className="status-pill-success">
                                <CheckCircle2 className="w-3 h-3 shrink-0" />
                                আপলোড সম্পন্ন
                              </span>
                            )}
                          </div>
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-2 shrink-0">
                        {uploadingApk ? (
                          <button
                            type="button"
                            onClick={handleCancelUpload}
                            className="min-h-[38px] px-3 py-1.5 rounded-xl border border-[#F2BDBD] bg-[#FDF2F2] text-xs font-semibold text-[#9B1C1C] inline-flex items-center gap-1 cursor-pointer"
                          >
                            <X className="w-3.5 h-3.5" />
                            আপলোড বাতিল
                          </button>
                        ) : (
                          <>
                            {!uploadedApkUrl && (
                              <button
                                type="button"
                                data-testid="apk-start-upload-btn"
                                disabled={saving}
                                onClick={() => void handleUploadSelectedApk()}
                                className="min-h-[38px] px-3.5 py-1.5 rounded-xl bg-[#0E6B5C] text-white text-xs font-semibold hover:bg-[#0B564A] inline-flex items-center gap-1.5 disabled:opacity-60 cursor-pointer"
                              >
                                <UploadCloud className="w-3.5 h-3.5" />
                                আপলোড শুরু করুন
                              </button>
                            )}
                            <button
                              type="button"
                              disabled={saving}
                              onClick={() => fileInputRef.current?.click()}
                              className="btn-secondary-teal min-h-[38px] px-3 py-1.5 rounded-xl text-xs font-semibold cursor-pointer disabled:opacity-60"
                            >
                              ফাইল বদলান
                            </button>
                            <button
                              type="button"
                              data-testid="apk-remove-file-btn"
                              disabled={saving}
                              onClick={handleRemoveSelectedApk}
                              className="min-h-[38px] px-3 py-1.5 rounded-xl border border-[#F2BDBD] bg-white text-xs font-semibold text-[#9B1C1C] hover:bg-[#FDF2F2] inline-flex items-center gap-1 cursor-pointer disabled:opacity-60"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                              সরান
                            </button>
                          </>
                        )}
                      </div>
                    </div>

                    {(uploadingApk || uploadProgress > 0) && (
                      <div className="space-y-1.5">
                        <div className="flex items-center justify-between text-xs font-semibold text-[#0E6B5C] tabular-nums">
                          <span>
                            {uploadingApk
                              ? 'APK ফাইল আপলোড হচ্ছে...'
                              : uploadedApkUrl
                                ? 'আপলোড সম্পন্ন হয়েছে — নিচের লিংক সংরক্ষণের জন্য প্রস্তুত'
                                : 'আপলোড'}
                          </span>
                          <span>{uploadProgress}%</span>
                        </div>
                        <div
                          role="progressbar"
                          aria-valuemin={0}
                          aria-valuemax={100}
                          aria-valuenow={uploadProgress}
                          className="w-full h-2.5 rounded-full bg-[#E6EFEA] overflow-hidden"
                        >
                          <div
                            className="h-full rounded-full bg-[#0E6B5C] transition-all duration-200"
                            style={{ width: `${uploadProgress}%` }}
                          />
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </div>

              {uploadError && (
                <div
                  role="alert"
                  data-testid="apk-upload-error"
                  className="rounded-xl bg-[#FDF2F2] border border-[#F5C6C6] px-4 py-3 text-xs sm:text-sm text-[#9B1C1C] font-medium"
                >
                  {uploadError}
                </div>
              )}
            </div>

            <div className="min-w-0">
              <label
                htmlFor="app-apk-url"
                className="block text-xs sm:text-sm font-semibold text-[#122622] mb-1.5"
              >
                APK ডাউনলোড লিংক (apkUrl, https://) <span className="text-[#9B1C1C]">*</span>
              </label>
              <div className="flex flex-col sm:flex-row gap-2 min-w-0">
                <input
                  id="app-apk-url"
                  type="url"
                  disabled={isLocked || uploadingApk}
                  value={apkUrl}
                  onChange={(e) => setApkUrl(e.target.value)}
                  placeholder="https://example.com/releases/sendx-gateway-v1.2.0.apk"
                  className="min-w-0 flex-1 min-h-[44px] px-3.5 py-2.5 rounded-xl border border-[#D8D1C5] bg-white text-sm font-mono text-[#122622] focus:outline-none focus:ring-2 focus:ring-[#0E6B5C]/30 disabled:bg-[#FAF6F0] disabled:text-[#4E5E59]"
                />
                {apkUrl.startsWith('https://') && (
                  <a
                    href={apkUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="btn-secondary-teal min-h-[44px] px-3.5 py-2 rounded-xl text-xs font-semibold inline-flex items-center justify-center gap-1.5 shrink-0 whitespace-nowrap"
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
                <p className="text-xs text-[#5C6B66] mt-0.5">
                  চালু থাকলে পুরোনো ভার্সনের Android অ্যাপ ব্যবহারকারীদের আপডেট না করা পর্যন্ত নতুন ভার্সন ইনস্টল করার নোটিশ দেখাবে।
                </p>
              </div>
            </label>

            {!isLocked && (
              <div className="flex flex-wrap items-center justify-end gap-3 pt-2 border-t border-[#F0EAE1]">
                <button
                  type="button"
                  onClick={handleCancelEdit}
                  disabled={saving || uploadingApk}
                  className="btn-secondary-teal min-h-[44px] px-4 py-2 rounded-xl text-sm font-semibold cursor-pointer disabled:opacity-50"
                >
                  বাতিল
                </button>
                <button
                  type="submit"
                  data-testid="app-update-save-btn"
                  disabled={saving || uploadingApk}
                  className="min-h-[44px] px-5 py-2.5 rounded-xl bg-[#0E6B5C] text-white text-sm font-semibold hover:bg-[#0A574B] inline-flex items-center gap-2 disabled:opacity-60 cursor-pointer"
                >
                  <Save className="w-4 h-4" />
                  {uploadingApk
                    ? `আপলোড হচ্ছে (${uploadProgress}%)...`
                    : saving
                      ? 'সংরক্ষণ হচ্ছে...'
                      : 'সংরক্ষণ করুন'}
                </button>
              </div>
            )}
          </form>
        </div>
      )}
    </div>
  );
}
