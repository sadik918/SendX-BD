import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Edit3,
  ExternalLink,
  FileArchive,
  History,
  Link2,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  ShieldAlert,
  Smartphone,
  Trash2,
  UploadCloud,
  User,
  X,
} from 'lucide-react';
import {
  fetchAdminAppVersionApi,
  fetchAppUpdateLogsApi,
  saveAdminAppVersionApi,
  uploadApkToFirebaseStorage,
} from '../../services/featureService';
import type { AppUpdateLogEntry, AppVersionConfigDto } from '../../types/models';
import {
  MISSING_APK_SOURCE_ERROR_BN,
  extractFileNameFromApkUrl,
  formatApkFileSize,
  getAppUpdateSourceLabelBn,
  inferAppUpdateSourceFields,
  mergeAppUpdateLogsWithCurrent,
  validateApkFileSelection,
  validateAppVersionPayload,
} from '../../utils/checkoutRecoveryRules';
import { Modal } from '../Modal';

interface AdminAppUpdateProps {
  onShowToast: (msg: string, type?: 'success' | 'error') => void;
  publisherName?: string | null;
  publisherEmail?: string | null;
}

function formatDateTimeBn(iso: string | null | undefined): string {
  if (!iso) return 'তথ্য নেই';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 'তথ্য নেই';
  return d.toLocaleString('bn-BD', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function AdminAppUpdate({
  onShowToast,
  publisherName,
  publisherEmail,
}: AdminAppUpdateProps) {
  const [loading, setLoading] = useState(true);
  const [logsLoading, setLogsLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [editing, setEditing] = useState(false);

  const [config, setConfig] = useState<AppVersionConfigDto | null>(null);
  const [logs, setLogs] = useState<AppUpdateLogEntry[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [logsError, setLogsError] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);

  // Form fields (closed by default; hydrated pre-filled when editing opens)
  const [latestVersion, setLatestVersion] = useState('');
  const [latestVersionCode, setLatestVersionCode] = useState('');
  const [manualApkUrl, setManualApkUrl] = useState('');
  const [uploadedApkUrl, setUploadedApkUrl] = useState<string | null>(null);
  const [uploadedFileName, setUploadedFileName] = useState<string | null>(null);
  const [uploadedFileSize, setUploadedFileSize] = useState<number | null>(null);
  const [releaseNotesBn, setReleaseNotesBn] = useState('');
  const [mandatory, setMandatory] = useState(false);

  // APK Upload UI State
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const cancelUploadRef = useRef<(() => void) | null>(null);
  const [selectedApkFile, setSelectedApkFile] = useState<File | null>(null);
  const [apkDragActive, setApkDragActive] = useState(false);
  const [uploadingApk, setUploadingApk] = useState(false);
  const [uploadProgress, setUploadProgress] = useState(0);
  const [uploadError, setUploadError] = useState<string | null>(null);

  // Rollback / Re-publish confirmation state
  const [republishTarget, setRepublishTarget] = useState<AppUpdateLogEntry | null>(null);
  const [republishing, setRepublishing] = useState(false);

  const resetPendingUpload = useCallback(() => {
    if (cancelUploadRef.current) {
      cancelUploadRef.current();
      cancelUploadRef.current = null;
    }
    setSelectedApkFile(null);
    setApkDragActive(false);
    setUploadingApk(false);
    setUploadProgress(0);
    setUploadError(null);
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
    }
  }, []);

  const hydrateFormFromConfig = useCallback(
    (data: AppVersionConfigDto | null) => {
      resetPendingUpload();
      setFormError(null);
      if (!data || !data.configured) {
        setLatestVersion('');
        setLatestVersionCode('');
        setManualApkUrl('');
        setUploadedApkUrl(null);
        setUploadedFileName(null);
        setUploadedFileSize(null);
        setReleaseNotesBn('');
        setMandatory(false);
        return;
      }

      const inferred = inferAppUpdateSourceFields({
        apkUrl: data.apkUrl,
        uploadedApkUrl: data.uploadedApkUrl ?? null,
        backupApkUrl: data.backupApkUrl ?? null,
        downloadSource: data.downloadSource ?? null,
      });

      setLatestVersion(data.latestVersion || '');
      setLatestVersionCode(data.latestVersionCode > 0 ? String(data.latestVersionCode) : '');
      setUploadedApkUrl(inferred.uploadedApkUrl);
      setUploadedFileName(
        data.apkFileName ||
          (inferred.uploadedApkUrl ? extractFileNameFromApkUrl(inferred.uploadedApkUrl) : null)
      );
      setUploadedFileSize(
        typeof data.apkFileSize === 'number' && data.apkFileSize > 0 ? data.apkFileSize : null
      );
      setManualApkUrl(
        inferred.uploadedApkUrl ? inferred.backupApkUrl || '' : inferred.apkUrl || ''
      );
      setReleaseNotesBn(data.releaseNotesBn || '');
      setMandatory(Boolean(data.mandatory));
    },
    [resetPendingUpload]
  );

  const loadConfig = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const data = await fetchAdminAppVersionApi();
      setConfig(data);
    } catch (err) {
      setLoadError(
        err instanceof Error && err.message
          ? err.message
          : 'অ্যাপ আপডেট তথ্য লোড করা যায়নি।'
      );
    } finally {
      setLoading(false);
    }
  }, []);

  const loadLogs = useCallback(async () => {
    setLogsLoading(true);
    setLogsError(null);
    try {
      const items = await fetchAppUpdateLogsApi();
      setLogs(items);
    } catch (err) {
      setLogsError(
        err instanceof Error && err.message
          ? err.message
          : 'আপডেট প্রকাশের ইতিহাস লোড করা যায়নি।'
      );
    } finally {
      setLogsLoading(false);
    }
  }, []);

  const loadAll = useCallback(async () => {
    await Promise.all([loadConfig(), loadLogs()]);
  }, [loadConfig, loadLogs]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  useEffect(() => {
    return () => {
      if (cancelUploadRef.current) {
        cancelUploadRef.current();
        cancelUploadRef.current = null;
      }
    };
  }, []);

  const mergedLogs = useMemo(
    () => mergeAppUpdateLogsWithCurrent(logs, config),
    [logs, config]
  );

  const handleOpenEditor = () => {
    hydrateFormFromConfig(config);
    setEditing(true);
  };

  const handleCancelEdit = () => {
    resetPendingUpload();
    setFormError(null);
    setEditing(false);
  };

  const handlePickApkFile = (file: File | null) => {
    setUploadError(null);
    setFormError(null);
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
  };

  const handleFileInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0] ?? null;
    handlePickApkFile(file);
  };

  const handleDropApk = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    setApkDragActive(false);
    if (uploadingApk || saving) return;
    const file = e.dataTransfer.files?.[0] ?? null;
    handlePickApkFile(file);
  };

  const handleUploadSelectedFile = async (
    fileToUpload: File
  ): Promise<{ downloadUrl: string; fileName: string; fileSize: number } | null> => {
    setUploadError(null);
    setFormError(null);
    setUploadingApk(true);
    setUploadProgress(2);

    try {
      const result = await uploadApkToFirebaseStorage({
        file: fileToUpload,
        version: latestVersion.trim() || undefined,
        onProgress: (pct) => setUploadProgress(pct),
        onTaskReady: (cancelFn) => {
          cancelUploadRef.current = cancelFn;
        },
      });
      cancelUploadRef.current = null;
      setUploadedApkUrl(result.downloadUrl);
      setUploadedFileName(fileToUpload.name);
      setUploadedFileSize(fileToUpload.size);
      setSelectedApkFile(null);
      setUploadProgress(100);
      if (fileInputRef.current) {
        fileInputRef.current.value = '';
      }
      onShowToast('APK ফাইল সফলভাবে আপলোড হয়েছে।', 'success');
      return {
        downloadUrl: result.downloadUrl,
        fileName: fileToUpload.name,
        fileSize: fileToUpload.size,
      };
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

  const handleStartManualUpload = async () => {
    if (!selectedApkFile || uploadingApk) return;
    await handleUploadSelectedFile(selectedApkFile);
  };

  const handleRemoveUploadedApk = () => {
    if (cancelUploadRef.current) {
      cancelUploadRef.current();
      cancelUploadRef.current = null;
    }
    setSelectedApkFile(null);
    setUploadedApkUrl(null);
    setUploadedFileName(null);
    setUploadedFileSize(null);
    setUploadingApk(false);
    setUploadProgress(0);
    setUploadError(null);
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
    }
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);

    if (uploadingApk) {
      setFormError('APK ফাইল আপলোড শেষ হওয়া পর্যন্ত অপেক্ষা করুন।');
      return;
    }

    const trimmedManualLink = manualApkUrl.trim();
    const hasUploadedOrSelected = Boolean(uploadedApkUrl || selectedApkFile);

    if (!trimmedManualLink && !hasUploadedOrSelected) {
      setFormError(MISSING_APK_SOURCE_ERROR_BN);
      return;
    }

    let finalUploadedUrl = uploadedApkUrl;
    let finalFileName = uploadedFileName;
    let finalFileSize = uploadedFileSize;

    // Validate version + manual link first before triggering a large APK upload
    const preCheck = validateAppVersionPayload({
      latestVersion,
      latestVersionCode,
      manualApkUrl: trimmedManualLink,
      uploadedApkUrl: finalUploadedUrl || (selectedApkFile ? 'https://pending-upload.sendxbd.com/app.apk' : null),
      apkFileName: selectedApkFile?.name || finalFileName,
      apkFileSize: selectedApkFile?.size || finalFileSize,
      releaseNotesBn,
      mandatory,
    });

    if (!preCheck.valid) {
      setFormError(preCheck.errorBn || 'সঠিক তথ্য দিন।');
      return;
    }

    if (selectedApkFile) {
      const uploaded = await handleUploadSelectedFile(selectedApkFile);
      if (!uploaded) return;
      finalUploadedUrl = uploaded.downloadUrl;
      finalFileName = uploaded.fileName;
      finalFileSize = uploaded.fileSize;
    }

    const validation = validateAppVersionPayload({
      latestVersion,
      latestVersionCode,
      manualApkUrl: trimmedManualLink,
      uploadedApkUrl: finalUploadedUrl,
      apkFileName: finalFileName,
      apkFileSize: finalFileSize,
      releaseNotesBn,
      mandatory,
    });

    if (!validation.valid || !validation.data) {
      setFormError(validation.errorBn || 'সঠিক তথ্য দিন।');
      return;
    }

    setSaving(true);
    try {
      const saved = await saveAdminAppVersionApi({
        latestVersion: validation.data.latestVersion,
        latestVersionCode: validation.data.latestVersionCode,
        apkUrl: validation.data.apkUrl,
        manualApkUrl: trimmedManualLink,
        uploadedApkUrl: validation.data.uploadedApkUrl,
        backupApkUrl: validation.data.backupApkUrl,
        apkFileName: validation.data.apkFileName,
        apkFileSize: validation.data.apkFileSize,
        downloadSource: validation.data.downloadSource,
        releaseNotesBn: validation.data.releaseNotesBn,
        mandatory: validation.data.mandatory,
        isRollback: false,
        publisherName,
        publisherEmail,
      });
      setConfig(saved);
      if (saved.logEntry) {
        setLogs((prev) => [
          saved.logEntry!,
          ...prev.filter((item) => item.id !== saved.logEntry!.id),
        ]);
      } else {
        void loadLogs();
      }
      resetPendingUpload();
      setEditing(false);
      onShowToast(saved.message || 'অ্যাপ আপডেট সফলভাবে প্রকাশ করা হয়েছে।', 'success');
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'অ্যাপ আপডেট সংরক্ষণ করা যায়নি।';
      setFormError(msg);
      onShowToast(msg, 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleConfirmRepublish = async () => {
    if (!republishTarget || republishing) return;
    setRepublishing(true);
    try {
      const saved = await saveAdminAppVersionApi({
        latestVersion: republishTarget.latestVersion,
        latestVersionCode: republishTarget.latestVersionCode,
        apkUrl: republishTarget.apkUrl,
        manualApkUrl: republishTarget.uploadedApkUrl
          ? republishTarget.backupApkUrl || ''
          : republishTarget.apkUrl,
        uploadedApkUrl: republishTarget.uploadedApkUrl,
        backupApkUrl: republishTarget.backupApkUrl,
        apkFileName: republishTarget.apkFileName,
        apkFileSize: republishTarget.apkFileSize,
        downloadSource: republishTarget.downloadSource,
        releaseNotesBn: republishTarget.releaseNotesBn,
        mandatory: republishTarget.mandatory,
        isRollback: true,
        publisherName,
        publisherEmail,
      });
      setConfig(saved);
      if (saved.logEntry) {
        setLogs((prev) => [
          saved.logEntry!,
          ...prev.filter((item) => item.id !== saved.logEntry!.id),
        ]);
      } else {
        void loadLogs();
      }
      setRepublishTarget(null);
      setEditing(false);
      onShowToast(
        saved.message || `v${republishTarget.latestVersion} সফলভাবে আবার প্রকাশ করা হয়েছে।`,
        'success'
      );
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'এই ভার্সনটি আবার প্রকাশ করা যায়নি।';
      onShowToast(msg, 'error');
    } finally {
      setRepublishing(false);
    }
  };

  const hasBothInForm = Boolean(
    (uploadedApkUrl || selectedApkFile) && manualApkUrl.trim().length > 0
  );

  const currentSource = config?.configured
    ? inferAppUpdateSourceFields({
        apkUrl: config.apkUrl,
        uploadedApkUrl: config.uploadedApkUrl ?? null,
        backupApkUrl: config.backupApkUrl ?? null,
        downloadSource: config.downloadSource ?? null,
      })
    : null;

  return (
    <div className="space-y-6 max-w-4xl">
      {/* Page Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-[#EAF4F2] dark:bg-[#1E4740] border border-[#0E6B5C]/20 dark:border-[#2FBF9B]/25 flex items-center justify-center shrink-0">
            <Smartphone className="w-5 h-5 text-[#0E6B5C] dark:text-[#2FBF9B]" />
          </div>
          <h2 className="text-xl font-bold text-[#1A2E2A] dark:text-[#E8F4F1]">
            Android অ্যাপ আপডেট
          </h2>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void loadAll()}
            disabled={loading || saving || uploadingApk}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-[#D8CFC2] dark:border-[#24544B] bg-white dark:bg-[#14302B] text-sm font-semibold text-[#1A2E2A] dark:text-[#E8F4F1] hover:bg-[#FAF6F0] dark:hover:bg-[#1A3B35] disabled:opacity-60 transition-colors cursor-pointer"
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
            রিফ্রেশ
          </button>

          {!editing && !loading && (
            <button
              type="button"
              onClick={handleOpenEditor}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#0E6B5C] hover:bg-[#0B574B] text-white text-sm font-semibold shadow-sm transition-colors cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              নতুন আপডেট প্রকাশ করুন
            </button>
          )}
        </div>
      </div>

      {/* Real Load Error with Retry */}
      {loadError && !loading && (
        <div className="p-4 rounded-2xl border border-[#FCA5A5] dark:border-[#7F1D1D] bg-[#FEF2F2] dark:bg-[#3A1919]/70 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-start gap-2.5 text-sm text-[#991B1B] dark:text-[#FECACA]">
            <ShieldAlert className="w-5 h-5 shrink-0 mt-0.5" />
            <span>{loadError}</span>
          </div>
          <button
            type="button"
            onClick={() => void loadAll()}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-white dark:bg-[#1A3B35] border border-[#FCA5A5] dark:border-[#7F1D1D] text-xs font-semibold text-[#991B1B] dark:text-[#FECACA] hover:bg-[#FEE2E2] dark:hover:bg-[#4A2020] cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            আবার চেষ্টা করুন
          </button>
        </div>
      )}

      {/* Loading Skeleton */}
      {loading && (
        <div className="p-6 rounded-2xl border border-[#E6DDD0] dark:border-[#24544B] bg-white dark:bg-[#14302B] text-sm text-[#5C6B66] dark:text-[#9AB5AE] flex items-center gap-2.5">
          <RefreshCw className="w-4 h-4 animate-spin text-[#0E6B5C] dark:text-[#2FBF9B]" />
          অ্যাপ আপডেট তথ্য লোড হচ্ছে...
        </div>
      )}

      {/* Closed-by-default Read-Only Current Update Card */}
      {!loading && !editing && (
        <section className="rounded-2xl border border-[#E6DDD0] dark:border-[#24544B] bg-white dark:bg-[#14302B] shadow-[0_2px_12px_-4px_rgba(14,107,92,0.08)] overflow-hidden">
          {config?.configured && currentSource ? (
            <>
              <div className="card-header-ivory px-5 py-4 border-b border-[#EFE8DC] dark:border-[#214B43] flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-2.5">
                  <CheckCircle2 className="w-5 h-5 text-[#0E6B5C] dark:text-[#2FBF9B] shrink-0" />
                  <h3 className="text-base font-bold text-[#1A2E2A] dark:text-[#E8F4F1]">
                    বর্তমান প্রকাশিত আপডেট
                  </h3>
                  <span
                    className={`px-2.5 py-0.5 rounded-md text-xs font-semibold ${
                      config.mandatory
                        ? 'bg-[#FEF3C7] dark:bg-[#4D3410] text-[#92400E] dark:text-[#FCD34D] border border-[#F59E0B]/30'
                        : 'bg-[#EAF4F2] dark:bg-[#1A3B35] text-[#0E6B5C] dark:text-[#2FBF9B] border border-[#0E6B5C]/20 dark:border-[#2FBF9B]/25'
                    }`}
                  >
                    {config.mandatory ? 'বাধ্যতামূলক' : 'ঐচ্ছিক'}
                  </span>
                </div>

                <button
                  type="button"
                  onClick={handleOpenEditor}
                  className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl border border-[#0E6B5C]/30 dark:border-[#2FBF9B]/35 bg-white dark:bg-[#1A3B35] text-xs font-semibold text-[#0E6B5C] dark:text-[#2FBF9B] hover:bg-[#EAF4F2] dark:hover:bg-[#234D45] transition-colors cursor-pointer"
                >
                  <Edit3 className="w-3.5 h-3.5" />
                  সম্পাদনা
                </button>
              </div>

              <div className="p-5 space-y-5">
                {/* Key Metadata Grid */}
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-4">
                  <div className="p-3.5 rounded-xl bg-[#FAF6F0] dark:bg-[#1A3B35] border border-[#EFE8DC] dark:border-[#24544B]">
                    <div className="text-xs font-medium text-[#5C6B66] dark:text-[#9AB5AE]">
                      ভার্সন
                    </div>
                    <div className="mt-1 text-base font-bold font-mono text-[#1A2E2A] dark:text-[#E8F4F1]">
                      v{config.latestVersion}
                    </div>
                  </div>

                  <div className="p-3.5 rounded-xl bg-[#FAF6F0] dark:bg-[#1A3B35] border border-[#EFE8DC] dark:border-[#24544B]">
                    <div className="text-xs font-medium text-[#5C6B66] dark:text-[#9AB5AE]">
                      ভার্সন কোড
                    </div>
                    <div className="mt-1 text-base font-bold font-mono text-[#1A2E2A] dark:text-[#E8F4F1]">
                      {config.latestVersionCode}
                    </div>
                  </div>

                  <div className="p-3.5 rounded-xl bg-[#FAF6F0] dark:bg-[#1A3B35] border border-[#EFE8DC] dark:border-[#24544B]">
                    <div className="text-xs font-medium text-[#5C6B66] dark:text-[#9AB5AE]">
                      ডাউনলোড উৎস
                    </div>
                    <div className="mt-1 text-sm font-bold text-[#0E6B5C] dark:text-[#2FBF9B]">
                      {getAppUpdateSourceLabelBn(currentSource.downloadSource)}
                    </div>
                  </div>

                  <div className="p-3.5 rounded-xl bg-[#FAF6F0] dark:bg-[#1A3B35] border border-[#EFE8DC] dark:border-[#24544B] col-span-2 sm:col-span-2">
                    <div className="text-xs font-medium text-[#5C6B66] dark:text-[#9AB5AE]">
                      সর্বশেষ প্রকাশ
                    </div>
                    <div className="mt-1 text-sm font-semibold text-[#1A2E2A] dark:text-[#E8F4F1]">
                      {formatDateTimeBn(config.updatedAtIso)}
                    </div>
                  </div>

                  <div className="p-3.5 rounded-xl bg-[#FAF6F0] dark:bg-[#1A3B35] border border-[#EFE8DC] dark:border-[#24544B] col-span-2 sm:col-span-1">
                    <div className="text-xs font-medium text-[#5C6B66] dark:text-[#9AB5AE]">
                      প্রকাশ করেছেন
                    </div>
                    <div className="mt-1 text-sm font-semibold text-[#1A2E2A] dark:text-[#E8F4F1] truncate">
                      {config.updatedByName || 'সুপার অ্যাডমিন'}
                    </div>
                  </div>
                </div>

                {/* Download Sources */}
                <div className="space-y-2.5">
                  <div className="text-xs font-semibold text-[#5C6B66] dark:text-[#9AB5AE]">
                    ডাউনলোড ফাইল ও লিংক
                  </div>

                  <div className="p-3.5 rounded-xl border border-[#E6DDD0] dark:border-[#24544B] bg-[#FAF6F0]/60 dark:bg-[#1A3B35]/70 flex flex-wrap items-center justify-between gap-3">
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <div className="flex items-center gap-2 text-xs font-bold text-[#0E6B5C] dark:text-[#2FBF9B]">
                        {currentSource.uploadedApkUrl ? (
                          <FileArchive className="w-4 h-4 shrink-0" />
                        ) : (
                          <Link2 className="w-4 h-4 shrink-0" />
                        )}
                        <span>
                          {currentSource.downloadSource === 'both'
                            ? 'মূল ডাউনলোড (আপলোড করা APK)'
                            : currentSource.uploadedApkUrl
                              ? 'আপলোড করা APK ফাইল'
                              : 'APK ডাউনলোড লিংক'}
                        </span>
                      </div>
                      {currentSource.uploadedApkUrl && config.apkFileName && (
                        <div className="text-xs font-semibold text-[#1A2E2A] dark:text-[#E8F4F1] break-all">
                          {config.apkFileName}
                          {config.apkFileSize ? ` (${formatApkFileSize(config.apkFileSize)})` : ''}
                        </div>
                      )}
                      <div className="text-xs font-mono text-[#5C6B66] dark:text-[#9AB5AE] break-all">
                        {currentSource.apkUrl}
                      </div>
                    </div>

                    <a
                      href={currentSource.apkUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[#0E6B5C]/30 dark:border-[#2FBF9B]/35 bg-white dark:bg-[#14302B] text-xs font-semibold text-[#0E6B5C] dark:text-[#2FBF9B] hover:bg-[#EAF4F2] dark:hover:bg-[#234D45] shrink-0"
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                      খুলুন
                    </a>
                  </div>

                  {currentSource.backupApkUrl && (
                    <div className="p-3.5 rounded-xl border border-[#E6DDD0] dark:border-[#24544B] bg-[#FAF6F0]/40 dark:bg-[#1A3B35]/45 flex flex-wrap items-center justify-between gap-3">
                      <div className="min-w-0 flex-1 space-y-0.5">
                        <div className="flex items-center gap-2 text-xs font-bold text-[#92400E] dark:text-[#E9A426]">
                          <Link2 className="w-4 h-4 shrink-0" />
                          <span>ব্যাকআপ লিংক</span>
                        </div>
                        <div className="text-xs font-mono text-[#5C6B66] dark:text-[#9AB5AE] break-all">
                          {currentSource.backupApkUrl}
                        </div>
                      </div>

                      <a
                        href={currentSource.backupApkUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[#D8CFC2] dark:border-[#24544B] bg-white dark:bg-[#14302B] text-xs font-semibold text-[#1A2E2A] dark:text-[#E8F4F1] hover:bg-[#FAF6F0] dark:hover:bg-[#234D45] shrink-0"
                      >
                        <ExternalLink className="w-3.5 h-3.5" />
                        খুলুন
                      </a>
                    </div>
                  )}
                </div>

                {/* Release Notes */}
                <div className="space-y-1.5">
                  <div className="text-xs font-semibold text-[#5C6B66] dark:text-[#9AB5AE]">
                    রিলিজ নোট
                  </div>
                  <div className="p-3.5 rounded-xl bg-[#FAF6F0] dark:bg-[#1A3B35] border border-[#EFE8DC] dark:border-[#24544B] text-sm text-[#1A2E2A] dark:text-[#E8F4F1] whitespace-pre-wrap">
                    {config.releaseNotesBn?.trim()
                      ? config.releaseNotesBn
                      : 'কোনো রিলিজ নোট দেওয়া হয়নি।'}
                  </div>
                </div>
              </div>
            </>
          ) : (
            <div className="p-8 text-center space-y-4">
              <div className="w-12 h-12 mx-auto rounded-2xl bg-[#FAF6F0] dark:bg-[#1A3B35] border border-[#E6DDD0] dark:border-[#24544B] flex items-center justify-center">
                <Smartphone className="w-6 h-6 text-[#0E6B5C] dark:text-[#2FBF9B]" />
              </div>
              <div className="text-base font-semibold text-[#1A2E2A] dark:text-[#E8F4F1]">
                এখনো কোনো আপডেট প্রকাশ করা হয়নি।
              </div>
              <button
                type="button"
                onClick={handleOpenEditor}
                className="inline-flex items-center gap-1.5 px-5 py-2.5 rounded-xl bg-[#0E6B5C] hover:bg-[#0B574B] text-white text-sm font-semibold shadow-sm transition-colors cursor-pointer"
              >
                <Plus className="w-4 h-4" />
                নতুন আপডেট প্রকাশ করুন
              </button>
            </div>
          )}
        </section>
      )}

      {/* Open Form (Only shown when user clicks "নতুন আপডেট প্রকাশ করুন" / "সম্পাদনা") */}
      {!loading && editing && (
        <form
          onSubmit={handleSave}
          className="rounded-2xl border border-[#0E6B5C]/35 dark:border-[#2FBF9B]/35 bg-white dark:bg-[#14302B] shadow-[0_6px_24px_-8px_rgba(14,107,92,0.16)] overflow-hidden"
        >
          <div className="card-header-ivory px-5 py-4 border-b border-[#EFE8DC] dark:border-[#214B43] flex items-center justify-between gap-3">
            <h3 className="text-base font-bold text-[#1A2E2A] dark:text-[#E8F4F1]">
              {config?.configured ? 'অ্যাপ আপডেট সম্পাদনা / নতুন প্রকাশ' : 'নতুন অ্যাপ আপডেট প্রকাশ করুন'}
            </h3>
            <button
              type="button"
              onClick={handleCancelEdit}
              disabled={saving}
              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs font-semibold text-[#5C6B66] dark:text-[#9AB5AE] hover:bg-white/80 dark:hover:bg-[#1A3B35] cursor-pointer"
            >
              <X className="w-4 h-4" />
              বাতিল
            </button>
          </div>

          <div className="p-5 space-y-5">
            {formError && (
              <div className="p-3.5 rounded-xl border border-[#FCA5A5] dark:border-[#7F1D1D] bg-[#FEF2F2] dark:bg-[#3A1919]/70 text-sm text-[#991B1B] dark:text-[#FECACA] flex items-start gap-2">
                <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{formError}</span>
              </div>
            )}

            {/* Version & Version Code */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block text-sm font-semibold text-[#1A2E2A] dark:text-[#E8F4F1] mb-1.5">
                  ভার্সন নম্বর <span className="text-[#B91C1C] dark:text-[#FCA5A5]">*</span>
                </label>
                <input
                  type="text"
                  value={latestVersion}
                  onChange={(e) => setLatestVersion(e.target.value)}
                  placeholder="1.2.0"
                  disabled={saving}
                  className="w-full px-3.5 py-2.5 rounded-xl border border-[#D8CFC2] dark:border-[#24544B] bg-white dark:bg-[#1A3B35] text-sm font-mono text-[#1A2E2A] dark:text-[#E8F4F1] focus:outline-none focus:border-[#0E6B5C] dark:focus:border-[#2FBF9B]"
                />
              </div>

              <div>
                <label className="block text-sm font-semibold text-[#1A2E2A] dark:text-[#E8F4F1] mb-1.5">
                  ভার্সন কোড <span className="text-[#B91C1C] dark:text-[#FCA5A5]">*</span>
                </label>
                <input
                  type="number"
                  min={1}
                  step={1}
                  value={latestVersionCode}
                  onChange={(e) => setLatestVersionCode(e.target.value)}
                  placeholder="12"
                  disabled={saving}
                  className="w-full px-3.5 py-2.5 rounded-xl border border-[#D8CFC2] dark:border-[#24544B] bg-white dark:bg-[#1A3B35] text-sm font-mono text-[#1A2E2A] dark:text-[#E8F4F1] focus:outline-none focus:border-[#0E6B5C] dark:focus:border-[#2FBF9B]"
                />
              </div>
            </div>

            {/* Flexible Download Source Section: APK Upload OR Link OR Both */}
            <div className="p-4 rounded-2xl border border-[#E6DDD0] dark:border-[#24544B] bg-[#FAF6F0]/60 dark:bg-[#1A3B35]/50 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-sm font-bold text-[#1A2E2A] dark:text-[#E8F4F1]">
                  ডাউনলোড উৎস (APK আপলোড অথবা লিংক অথবা দুটোই)
                </span>
                {hasBothInForm && (
                  <span className="px-2.5 py-0.5 rounded-md text-xs font-semibold bg-[#EAF4F2] dark:bg-[#14302B] text-[#0E6B5C] dark:text-[#2FBF9B] border border-[#0E6B5C]/20 dark:border-[#2FBF9B]/25">
                    দুটোই সংযুক্ত
                  </span>
                )}
              </div>

              {/* 1. APK File Upload Box */}
              <div className="space-y-2">
                <label className="block text-xs font-semibold text-[#5C6B66] dark:text-[#9AB5AE]">
                  APK ফাইল আপলোড (.apk)
                </label>

                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".apk,application/vnd.android.package-archive"
                  onChange={handleFileInputChange}
                  disabled={uploadingApk || saving}
                  className="hidden"
                />

                {selectedApkFile ? (
                  <div className="p-3.5 rounded-xl border border-[#0E6B5C]/30 dark:border-[#2FBF9B]/35 bg-white dark:bg-[#14302B] space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2.5 min-w-0">
                        <FileArchive className="w-5 h-5 text-[#0E6B5C] dark:text-[#2FBF9B] shrink-0" />
                        <div className="min-w-0">
                          <div className="text-sm font-semibold text-[#1A2E2A] dark:text-[#E8F4F1] truncate">
                            {selectedApkFile.name}
                          </div>
                          <div className="text-xs text-[#5C6B66] dark:text-[#9AB5AE]">
                            {formatApkFileSize(selectedApkFile.size)}
                          </div>
                        </div>
                      </div>

                      <div className="flex items-center gap-2">
                        {!uploadingApk && (
                          <button
                            type="button"
                            onClick={() => void handleStartManualUpload()}
                            disabled={saving}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#0E6B5C] hover:bg-[#0B574B] text-white text-xs font-semibold cursor-pointer"
                          >
                            <UploadCloud className="w-3.5 h-3.5" />
                            আপলোড করুন
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={resetPendingUpload}
                          disabled={saving}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-[#D8CFC2] dark:border-[#24544B] text-xs font-semibold text-[#B91C1C] dark:text-[#FCA5A5] hover:bg-[#FEF2F2] dark:hover:bg-[#3A1919]/60 cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          সরিয়ে দিন
                        </button>
                      </div>
                    </div>

                    {uploadingApk && (
                      <div className="space-y-1.5">
                        <div className="flex items-center justify-between text-xs font-semibold text-[#0E6B5C] dark:text-[#2FBF9B]">
                          <span>আপলোড হচ্ছে...</span>
                          <span>{uploadProgress}%</span>
                        </div>
                        <div className="w-full h-2 rounded-full bg-[#EAF4F2] dark:bg-[#1A3B35] overflow-hidden">
                          <div
                            className="h-full bg-[#0E6B5C] dark:bg-[#2FBF9B] transition-all duration-200"
                            style={{ width: `${uploadProgress}%` }}
                          />
                        </div>
                      </div>
                    )}
                  </div>
                ) : uploadedApkUrl ? (
                  <div className="p-3.5 rounded-xl border border-[#0E6B5C]/30 dark:border-[#2FBF9B]/35 bg-white dark:bg-[#14302B] flex flex-wrap items-center justify-between gap-3">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <CheckCircle2 className="w-5 h-5 text-[#0E6B5C] dark:text-[#2FBF9B] shrink-0" />
                      <div className="min-w-0">
                        <div className="text-sm font-semibold text-[#1A2E2A] dark:text-[#E8F4F1] truncate">
                          {uploadedFileName || 'আপলোড করা APK ফাইল'}
                        </div>
                        <div className="text-xs text-[#5C6B66] dark:text-[#9AB5AE]">
                          {uploadedFileSize ? formatApkFileSize(uploadedFileSize) : 'APK সংযুক্ত আছে'}
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => fileInputRef.current?.click()}
                        disabled={saving || uploadingApk}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[#D8CFC2] dark:border-[#24544B] text-xs font-semibold text-[#1A2E2A] dark:text-[#E8F4F1] hover:bg-[#FAF6F0] dark:hover:bg-[#1A3B35] cursor-pointer"
                      >
                        <UploadCloud className="w-3.5 h-3.5" />
                        বদলান
                      </button>
                      <button
                        type="button"
                        onClick={handleRemoveUploadedApk}
                        disabled={saving || uploadingApk}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-[#FCA5A5] dark:border-[#7F1D1D] text-xs font-semibold text-[#B91C1C] dark:text-[#FCA5A5] hover:bg-[#FEF2F2] dark:hover:bg-[#3A1919]/60 cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        সরিয়ে দিন
                      </button>
                    </div>
                  </div>
                ) : (
                  <div
                    onDragOver={(e) => {
                      e.preventDefault();
                      setApkDragActive(true);
                    }}
                    onDragLeave={(e) => {
                      e.preventDefault();
                      setApkDragActive(false);
                    }}
                    onDrop={handleDropApk}
                    onClick={() => fileInputRef.current?.click()}
                    className={`p-5 rounded-xl border-2 border-dashed text-center cursor-pointer transition-colors ${
                      apkDragActive
                        ? 'border-[#0E6B5C] dark:border-[#2FBF9B] bg-[#EAF4F2] dark:bg-[#1E4740]'
                        : 'border-[#D8CFC2] dark:border-[#2B5E54] bg-white dark:bg-[#14302B] hover:border-[#0E6B5C] dark:hover:border-[#2FBF9B]'
                    }`}
                  >
                    <UploadCloud className="w-6 h-6 mx-auto text-[#0E6B5C] dark:text-[#2FBF9B] mb-2" />
                    <div className="text-sm font-semibold text-[#1A2E2A] dark:text-[#E8F4F1]">
                      APK ফাইল এখানে টেনে আনুন অথবা ফাইল বাছাই করুন
                    </div>
                    <div className="mt-1 text-xs text-[#5C6B66] dark:text-[#9AB5AE]">
                      শুধুমাত্র .apk ফাইল (সর্বোচ্চ ২০০ MB)
                    </div>
                  </div>
                )}

                {uploadError && (
                  <div className="text-xs font-medium text-[#B91C1C] dark:text-[#FCA5A5]">
                    {uploadError}
                  </div>
                )}
              </div>

              {/* 2. Manual HTTPS APK Link (Optional — NO required star) */}
              <div>
                <label className="block text-xs font-semibold text-[#5C6B66] dark:text-[#9AB5AE] mb-1.5">
                  APK ডাউনলোড লিংক (https://)
                </label>
                <input
                  type="url"
                  value={manualApkUrl}
                  onChange={(e) => setManualApkUrl(e.target.value)}
                  placeholder="https://downloads.sendxbd.com/sendx-v1.2.0.apk"
                  disabled={saving}
                  className="w-full px-3.5 py-2.5 rounded-xl border border-[#D8CFC2] dark:border-[#24544B] bg-white dark:bg-[#14302B] text-sm font-mono text-[#1A2E2A] dark:text-[#E8F4F1] focus:outline-none focus:border-[#0E6B5C] dark:focus:border-[#2FBF9B]"
                />
                {hasBothInForm && (
                  <p className="mt-1.5 text-xs font-medium text-[#0E6B5C] dark:text-[#2FBF9B]">
                    আপলোড করা APK মূল ডাউনলোড হিসেবে থাকবে, এবং এই লিংকটি ব্যাকআপ হিসেবে সংরক্ষিত হবে।
                  </p>
                )}
              </div>
            </div>

            {/* Release Notes */}
            <div>
              <label className="block text-sm font-semibold text-[#1A2E2A] dark:text-[#E8F4F1] mb-1.5">
                রিলিজ নোট (বাংলায়)
              </label>
              <textarea
                rows={3}
                value={releaseNotesBn}
                onChange={(e) => setReleaseNotesBn(e.target.value)}
                placeholder="এই ভার্সনে কী কী পরিবর্তন বা উন্নতি করা হয়েছে..."
                disabled={saving}
                className="w-full px-3.5 py-2.5 rounded-xl border border-[#D8CFC2] dark:border-[#24544B] bg-white dark:bg-[#1A3B35] text-sm text-[#1A2E2A] dark:text-[#E8F4F1] focus:outline-none focus:border-[#0E6B5C] dark:focus:border-[#2FBF9B]"
              />
            </div>

            {/* Mandatory Switch */}
            <label className="flex items-center justify-between gap-3 p-3.5 rounded-xl border border-[#E6DDD0] dark:border-[#24544B] bg-[#FAF6F0] dark:bg-[#1A3B35] cursor-pointer">
              <span className="text-sm font-semibold text-[#1A2E2A] dark:text-[#E8F4F1]">
                বাধ্যতামূলক আপডেট
              </span>
              <input
                type="checkbox"
                checked={mandatory}
                onChange={(e) => setMandatory(e.target.checked)}
                disabled={saving}
                className="w-5 h-5 accent-[#0E6B5C] cursor-pointer"
              />
            </label>

            {/* Form Actions */}
            <div className="flex flex-wrap items-center justify-end gap-2.5 pt-2 border-t border-[#EFE8DC] dark:border-[#214B43]">
              <button
                type="button"
                onClick={handleCancelEdit}
                disabled={saving}
                className="px-4 py-2.5 rounded-xl border border-[#D8CFC2] dark:border-[#24544B] bg-white dark:bg-[#1A3B35] text-sm font-semibold text-[#1A2E2A] dark:text-[#E8F4F1] hover:bg-[#FAF6F0] dark:hover:bg-[#234D45] disabled:opacity-60 cursor-pointer"
              >
                বাতিল
              </button>
              <button
                type="submit"
                disabled={saving || uploadingApk}
                className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-[#0E6B5C] hover:bg-[#0B574B] text-white text-sm font-semibold shadow-sm disabled:opacity-60 cursor-pointer"
              >
                {saving || uploadingApk ? (
                  <RefreshCw className="w-4 h-4 animate-spin" />
                ) : (
                  <Save className="w-4 h-4" />
                )}
                {uploadingApk
                  ? 'APK আপলোড হচ্ছে...'
                  : saving
                    ? 'প্রকাশ হচ্ছে...'
                    : 'আপডেট প্রকাশ করুন'}
              </button>
            </div>
          </div>
        </form>
      )}

      {/* Publish History / Update Log Section */}
      <section className="rounded-2xl border border-[#E6DDD0] dark:border-[#24544B] bg-white dark:bg-[#14302B] shadow-[0_2px_12px_-4px_rgba(14,107,92,0.08)] overflow-hidden">
        <div className="card-header-ivory px-5 py-4 border-b border-[#EFE8DC] dark:border-[#214B43] flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <History className="w-5 h-5 text-[#0E6B5C] dark:text-[#2FBF9B]" />
            <h3 className="text-base font-bold text-[#1A2E2A] dark:text-[#E8F4F1]">
              আপডেট প্রকাশের ইতিহাস
            </h3>
            {mergedLogs.length > 0 && (
              <span className="px-2 py-0.5 rounded-md text-xs font-bold bg-[#EAF4F2] dark:bg-[#1A3B35] text-[#0E6B5C] dark:text-[#2FBF9B]">
                {mergedLogs.length}
              </span>
            )}
          </div>
        </div>

        <div className="p-5">
          {logsError && (
            <div className="mb-4 p-3.5 rounded-xl border border-[#FCA5A5] dark:border-[#7F1D1D] bg-[#FEF2F2] dark:bg-[#3A1919]/70 flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-start gap-2 text-sm text-[#991B1B] dark:text-[#FECACA]">
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{logsError}</span>
              </div>
              <button
                type="button"
                onClick={() => void loadLogs()}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white dark:bg-[#1A3B35] border border-[#FCA5A5] dark:border-[#7F1D1D] text-xs font-semibold text-[#991B1B] dark:text-[#FECACA] cursor-pointer"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                আবার চেষ্টা করুন
              </button>
            </div>
          )}

          {logsLoading && mergedLogs.length === 0 ? (
            <div className="py-6 text-sm text-[#5C6B66] dark:text-[#9AB5AE] flex items-center justify-center gap-2">
              <RefreshCw className="w-4 h-4 animate-spin text-[#0E6B5C] dark:text-[#2FBF9B]" />
              ইতিহাস লোড হচ্ছে...
            </div>
          ) : mergedLogs.length === 0 ? (
            <div className="py-8 text-center text-sm font-medium text-[#5C6B66] dark:text-[#9AB5AE]">
              এখনো কোনো আপডেট প্রকাশ করা হয়নি।
            </div>
          ) : (
            <div className="space-y-3">
              {mergedLogs.map((entry, idx) => {
                const isLatest = idx === 0;
                return (
                  <div
                    key={entry.id}
                    className={`p-4 rounded-xl border transition-colors ${
                      isLatest
                        ? 'border-[#0E6B5C]/40 dark:border-[#2FBF9B]/40 bg-[#FAF6F0] dark:bg-[#1A3B35]'
                        : 'border-[#E6DDD0] dark:border-[#24544B] bg-white dark:bg-[#14302B]'
                    }`}
                  >
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="space-y-2 min-w-0 flex-1">
                        {/* Top metadata row */}
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-base font-bold font-mono text-[#1A2E2A] dark:text-[#E8F4F1]">
                            v{entry.latestVersion}
                          </span>
                          <span className="text-xs font-mono font-semibold text-[#5C6B66] dark:text-[#9AB5AE]">
                            কোড {entry.latestVersionCode}
                          </span>

                          {isLatest && (
                            <span className="px-2 py-0.5 rounded-md text-xs font-bold bg-[#0E6B5C] dark:bg-[#2FBF9B] text-white dark:text-[#0B1F1C]">
                              সর্বশেষ প্রকাশ
                            </span>
                          )}

                          {entry.isRollback && (
                            <span className="px-2 py-0.5 rounded-md text-xs font-semibold bg-[#FEF3C7] dark:bg-[#4D3410] text-[#92400E] dark:text-[#FCD34D]">
                              পুনরায় প্রকাশ
                            </span>
                          )}

                          <span
                            className={`px-2 py-0.5 rounded-md text-xs font-semibold ${
                              entry.mandatory
                                ? 'bg-[#FEF3C7] dark:bg-[#4D3410]/80 text-[#92400E] dark:text-[#FCD34D]'
                                : 'bg-[#EAF4F2] dark:bg-[#14302B] text-[#0E6B5C] dark:text-[#2FBF9B]'
                            }`}
                          >
                            {entry.mandatory ? 'বাধ্যতামূলক' : 'ঐচ্ছিক'}
                          </span>

                          <span className="px-2 py-0.5 rounded-md text-xs font-semibold bg-[#F3ECE1] dark:bg-[#14302B] text-[#1A2E2A] dark:text-[#CDE3DD] border border-[#E6DDD0] dark:border-[#24544B]">
                            {getAppUpdateSourceLabelBn(entry.downloadSource)}
                          </span>
                        </div>

                        {/* Date-time & publisher */}
                        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-[#5C6B66] dark:text-[#9AB5AE]">
                          <span className="inline-flex items-center gap-1">
                            <Clock className="w-3.5 h-3.5" />
                            {formatDateTimeBn(entry.publishedAtIso)}
                          </span>
                          <span className="inline-flex items-center gap-1">
                            <User className="w-3.5 h-3.5" />
                            {entry.publishedByName}
                          </span>
                        </div>

                        {/* Release notes */}
                        {entry.releaseNotesBn?.trim() && (
                          <p className="text-sm text-[#1A2E2A] dark:text-[#E8F4F1] whitespace-pre-wrap">
                            {entry.releaseNotesBn}
                          </p>
                        )}

                        {/* Source URLs */}
                        <div className="space-y-1 pt-0.5">
                          <div className="flex flex-wrap items-center gap-2 text-xs">
                            <span className="font-semibold text-[#0E6B5C] dark:text-[#2FBF9B]">
                              {entry.downloadSource === 'both'
                                ? 'মূল (APK):'
                                : entry.uploadedApkUrl
                                  ? 'APK:'
                                  : 'লিংক:'}
                            </span>
                            <a
                              href={entry.apkUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="font-mono text-[#5C6B66] dark:text-[#9AB5AE] hover:text-[#0E6B5C] dark:hover:text-[#2FBF9B] underline break-all"
                            >
                              {entry.apkFileName || entry.apkUrl}
                            </a>
                          </div>

                          {entry.backupApkUrl && (
                            <div className="flex flex-wrap items-center gap-2 text-xs">
                              <span className="font-semibold text-[#92400E] dark:text-[#E9A426]">
                                ব্যাকআপ লিংক:
                              </span>
                              <a
                                href={entry.backupApkUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="font-mono text-[#5C6B66] dark:text-[#9AB5AE] hover:text-[#0E6B5C] dark:hover:text-[#2FBF9B] underline break-all"
                              >
                                {entry.backupApkUrl}
                              </a>
                            </div>
                          )}
                        </div>
                      </div>

                      {/* Re-publish button (No delete button anywhere) */}
                      <button
                        type="button"
                        onClick={() => setRepublishTarget(entry)}
                        disabled={saving || republishing}
                        className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-[#0E6B5C]/30 dark:border-[#2FBF9B]/35 bg-white dark:bg-[#14302B] text-xs font-semibold text-[#0E6B5C] dark:text-[#2FBF9B] hover:bg-[#EAF4F2] dark:hover:bg-[#234D45] disabled:opacity-60 shrink-0 transition-colors cursor-pointer"
                      >
                        <RotateCcw className="w-3.5 h-3.5" />
                        আবার প্রকাশ করুন
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </section>

      {/* Confirmation Modal for Rollback / Re-publish */}
      <Modal
        open={Boolean(republishTarget)}
        title="আবার প্রকাশ নিশ্চিত করুন"
        onClose={() => {
          if (!republishing) setRepublishTarget(null);
        }}
      >
        {republishTarget && (
          <div className="space-y-4">
            <p className="text-sm text-[#1A2E2A] dark:text-[#E8F4F1]">
              আপনি কি <strong className="font-mono">v{republishTarget.latestVersion}</strong> (কোড{' '}
              <strong className="font-mono">{republishTarget.latestVersionCode}</strong>) বর্তমান
              আপডেট হিসেবে আবার প্রকাশ করতে চান?
            </p>

            <div className="p-3.5 rounded-xl bg-[#FAF6F0] dark:bg-[#14302B] border border-[#E6DDD0] dark:border-[#24544B] space-y-1.5 text-xs text-[#1A2E2A] dark:text-[#E8F4F1]">
              <div>
                <span className="text-[#5C6B66] dark:text-[#9AB5AE]">ডাউনলোড উৎস: </span>
                <span className="font-semibold">
                  {getAppUpdateSourceLabelBn(republishTarget.downloadSource)}
                </span>
              </div>
              <div>
                <span className="text-[#5C6B66] dark:text-[#9AB5AE]">আপডেট ধরন: </span>
                <span className="font-semibold">
                  {republishTarget.mandatory ? 'বাধ্যতামূলক' : 'ঐচ্ছিক'}
                </span>
              </div>
              {republishTarget.releaseNotesBn?.trim() && (
                <div>
                  <span className="text-[#5C6B66] dark:text-[#9AB5AE]">রিলিজ নোট: </span>
                  <span>{republishTarget.releaseNotesBn}</span>
                </div>
              )}
            </div>

            <p className="text-xs text-[#5C6B66] dark:text-[#9AB5AE]">
              নিশ্চিত করলে এই ভার্সনটি Android অ্যাপে সক্রিয় হবে এবং ইতিহাসে একটি নতুন প্রকাশ এন্ট্রি
              যোগ হবে।
            </p>

            <div className="flex items-center justify-end gap-2.5 pt-2">
              <button
                type="button"
                onClick={() => setRepublishTarget(null)}
                disabled={republishing}
                className="px-4 py-2 rounded-xl border border-[#D8CFC2] dark:border-[#24544B] bg-white dark:bg-[#14302B] text-sm font-semibold text-[#1A2E2A] dark:text-[#E8F4F1] hover:bg-[#FAF6F0] dark:hover:bg-[#234D45] cursor-pointer"
              >
                বাতিল
              </button>
              <button
                type="button"
                onClick={() => void handleConfirmRepublish()}
                disabled={republishing}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#0E6B5C] hover:bg-[#0B574B] text-white text-sm font-semibold disabled:opacity-60 cursor-pointer"
              >
                {republishing ? (
                  <RefreshCw className="w-4 h-4 animate-spin" />
                ) : (
                  <RotateCcw className="w-4 h-4" />
                )}
                {republishing ? 'প্রকাশ হচ্ছে...' : 'আবার প্রকাশ করুন'}
              </button>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}
