import React, { useEffect, useMemo, useState } from 'react';
import {
  Check,
  Clock,
  Copy,
  KeyRound,
  LogOut,
  Plus,
  RefreshCw,
  ShieldCheck,
  Sliders,
  Trash2,
  UserCheck,
  UserMinus,
  UserPlus,
  X,
} from 'lucide-react';
import type { StaffPermissionKey, StaffPermissionsMap, StaffRolePreset } from '../../types/models';
import {
  fetchAdminStaffListApi,
  forceLogoutAdminStaffApi,
  inviteAdminStaffApi,
  resendAdminStaffInviteApi,
  revokeAdminStaffInviteApi,
  toggleAdminStaffStatusApi,
  updateAdminStaffPermissionsApi,
  type SerializedAdminStaffItem,
} from '../../services/firestoreService';
import {
  getPresetPermissions,
  STAFF_PERMISSION_META,
  STAFF_ROLE_LABELS_BN,
  summarizePermissionsBn,
  type StaffPermissionMeta,
} from '../../utils/prompt09Rules';
import { usePreferences } from '../PreferencesContext';
import {
  AdminActionButton,
  AdminActionRow,
  AdminConfirmDialog,
  type AdminRowActionItem,
} from './AdminActionUI';

interface AdminStaffProps {
  onShowToast: (msg: string, type?: 'success' | 'error') => void;
}

const PRESETS: StaffRolePreset[] = ['support', 'operations', 'accounts', 'custom'];

const PERMISSION_GROUP_ORDER: readonly StaffPermissionMeta['groupBn'][] = [
  'ড্যাশবোর্ড ও রিপোর্ট',
  'কাস্টমার ও সাপোর্ট',
  'টাকা, প্ল্যান ও লাভ',
  'গেটওয়ে ও নিরাপত্তা',
];

function formatDateLocalized(ms: number | null, lang: 'bn' | 'en'): string {
  if (!ms) return '—';
  return new Date(ms).toLocaleString(lang === 'en' ? 'en-GB' : 'bn-BD', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function getStatusBadge(
  status: SerializedAdminStaffItem['status'],
  tr: (bn: string, en: string) => string
) {
  if (status === 'active') {
    return (
      <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-semibold bg-[#E6F4F1] text-[#0E6B5C]">
        {tr('সক্রিয়', 'Active')}
      </span>
    );
  }
  if (status === 'invited') {
    return (
      <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-semibold bg-[#FEF5E2] text-[#9A6700]">
        {tr('আমন্ত্রণ বাকি', 'Pending Invite')}
      </span>
    );
  }
  return (
    <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-semibold bg-[#FDECEA] text-[#B42318]">
      {tr('বন্ধ', 'Disabled')}
    </span>
  );
}

export const AdminStaff: React.FC<AdminStaffProps> = ({ onShowToast }) => {
  const { prefs, tr } = usePreferences();
  const [staffList, setStaffList] = useState<SerializedAdminStaffItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [revokeModalStaff, setRevokeModalStaff] = useState<SerializedAdminStaffItem | null>(null);
  const [revoking, setRevoking] = useState(false);

  // Invite modal state
  const [inviteOpen, setInviteOpen] = useState(false);
  const [inviteName, setInviteName] = useState('');
  const [inviteEmail, setInviteEmail] = useState('');
  const [invitePreset, setInvitePreset] = useState<StaffRolePreset>('support');
  const [invitePerms, setInvitePerms] = useState<StaffPermissionsMap>(() =>
    getPresetPermissions('support')
  );
  const [submittingInvite, setSubmittingInvite] = useState(false);
  const [inviteFieldErrors, setInviteFieldErrors] = useState<{
    name?: string;
    email?: string;
    form?: string;
  }>({});

  // Created/Resent invite link popup
  const [generatedLink, setGeneratedLink] = useState<{
    name: string;
    email: string;
    url: string;
    expiresAtMs: number;
  } | null>(null);
  const [copiedLink, setCopiedLink] = useState(false);

  // Edit permissions modal
  const [editingStaff, setEditingStaff] = useState<SerializedAdminStaffItem | null>(null);
  const [editPreset, setEditPreset] = useState<StaffRolePreset>('custom');
  const [editPerms, setEditPerms] = useState<StaffPermissionsMap>(() =>
    getPresetPermissions('custom')
  );
  const [savingPerms, setSavingPerms] = useState(false);

  // Deactivate / Reactivate confirmation modal
  const [statusModalStaff, setStatusModalStaff] = useState<SerializedAdminStaffItem | null>(null);
  const [statusReason, setStatusReason] = useState('');

  const loadStaff = async () => {
    setLoading(true);
    try {
      const items = await fetchAdminStaffListApi();
      setStaffList(items);
    } catch (err) {
      onShowToast(err instanceof Error ? err.message : 'স্টাফ তালিকা লোড করা যায়নি।', 'error');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadStaff();
  }, []);

  const groupedMeta = useMemo(() => {
    return PERMISSION_GROUP_ORDER.map((groupBn) => ({
      groupBn,
      items: STAFF_PERMISSION_META.filter((m) => m.groupBn === groupBn),
    }));
  }, []);

  const handleSelectInvitePreset = (preset: StaffRolePreset) => {
    setInvitePreset(preset);
    if (preset !== 'custom') {
      setInvitePerms(getPresetPermissions(preset));
    }
  };

  const handleToggleInvitePerm = (key: StaffPermissionKey) => {
    setInvitePreset('custom');
    setInvitePerms((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const handleSubmitInvite = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submittingInvite) return;
    const cleanName = inviteName.trim();
    const cleanEmail = inviteEmail.trim().toLowerCase();
    const nextErrors: { name?: string; email?: string } = {};
    if (cleanName.length < 2) {
      nextErrors.name = 'স্টাফের নাম কমপক্ষে ২ অক্ষরের হতে হবে।';
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      nextErrors.email = 'সঠিক ইমেইল ঠিকানা লিখুন।';
    }
    if (Object.keys(nextErrors).length > 0) {
      setInviteFieldErrors(nextErrors);
      return;
    }

    setInviteFieldErrors({});
    setSubmittingInvite(true);
    try {
      const res = await inviteAdminStaffApi({
        name: cleanName,
        email: cleanEmail,
        rolePreset: invitePreset,
        permissions: invitePerms,
      });
      setInviteOpen(false);
      setInviteName('');
      setInviteEmail('');
      setInvitePreset('support');
      setInvitePerms(getPresetPermissions('support'));
      setGeneratedLink({
        name: cleanName,
        email: cleanEmail,
        url: res.inviteUrl,
        expiresAtMs: res.expiresAtMs,
      });
      setCopiedLink(false);
      onShowToast(res.message, 'success');
      await loadStaff();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'আমন্ত্রণ তৈরি করা যায়নি।';
      setInviteFieldErrors({ form: msg });
      onShowToast(msg, 'error');
    } finally {
      setSubmittingInvite(false);
    }
  };

  const openEditPermissions = (member: SerializedAdminStaffItem) => {
    setEditingStaff(member);
    setEditPreset(member.rolePreset);
    setEditPerms({ ...member.permissions });
  };

  const handleSavePermissions = async () => {
    if (savingPerms || !editingStaff) return;
    setSavingPerms(true);
    try {
      const res = await updateAdminStaffPermissionsApi(editingStaff.id, {
        rolePreset: editPreset,
        permissions: editPerms,
      });
      onShowToast(res.message, 'success');
      setEditingStaff(null);
      await loadStaff();
    } catch (err) {
      onShowToast(err instanceof Error ? err.message : 'অনুমতি আপডেট করা যায়নি।', 'error');
    } finally {
      setSavingPerms(false);
    }
  };

  const handleConfirmToggleStatus = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!statusModalStaff) return;
    const nextActive = statusModalStaff.status !== 'active';
    setBusyId(statusModalStaff.id);
    try {
      const res = await toggleAdminStaffStatusApi(
        statusModalStaff.id,
        nextActive,
        statusReason.trim() || undefined
      );
      onShowToast(res.message, 'success');
      setStatusModalStaff(null);
      setStatusReason('');
      await loadStaff();
    } catch (err) {
      onShowToast(err instanceof Error ? err.message : 'অবস্থা পরিবর্তন করা যায়নি।', 'error');
    } finally {
      setBusyId(null);
    }
  };

  const handleResendInvite = async (member: SerializedAdminStaffItem) => {
    setBusyId(member.id);
    try {
      const res = await resendAdminStaffInviteApi(member.id);
      setGeneratedLink({
        name: member.name,
        email: member.email,
        url: res.inviteUrl,
        expiresAtMs: res.expiresAtMs,
      });
      setCopiedLink(false);
      onShowToast(res.message, 'success');
      await loadStaff();
    } catch (err) {
      onShowToast(err instanceof Error ? err.message : 'আমন্ত্রণ পুনরায় তৈরি করা যায়নি।', 'error');
    } finally {
      setBusyId(null);
    }
  };

  const handleConfirmRevokeInvite = async () => {
    if (!revokeModalStaff || revoking) return;
    const target = revokeModalStaff;
    setRevoking(true);
    setBusyId(target.id);
    try {
      const res = await revokeAdminStaffInviteApi(target.id);
      setStaffList((prev) => prev.filter((item) => item.id !== target.id));
      setRevokeModalStaff(null);
      onShowToast(
        tr(res.message, 'Staff invite revoked and invite link deactivated.'),
        'success'
      );
      await loadStaff();
    } catch (err) {
      onShowToast(
        err instanceof Error
          ? err.message
          : tr('আমন্ত্রণ বাতিল করা যায়নি।', 'Could not revoke invite.'),
        'error'
      );
    } finally {
      setRevoking(false);
      setBusyId(null);
    }
  };

  const handleForceLogout = async (member: SerializedAdminStaffItem) => {
    setBusyId(member.id);
    try {
      const res = await forceLogoutAdminStaffApi(member.id);
      onShowToast(res.message, 'success');
    } catch (err) {
      onShowToast(err instanceof Error ? err.message : 'সেশন বাতিল করা যায়নি।', 'error');
    } finally {
      setBusyId(null);
    }
  };

  const handleCopyLink = async () => {
    if (!generatedLink) return;
    try {
      await navigator.clipboard.writeText(generatedLink.url);
      setCopiedLink(true);
      onShowToast(tr('আমন্ত্রণ লিংক কপি হয়েছে।', 'Invite link copied.'), 'success');
    } catch {
      onShowToast(
        tr('কপি করা যায়নি, লিংকটি ম্যানুয়ালি সিলেক্ট করুন।', 'Could not copy — please select the link manually.'),
        'error'
      );
    }
  };

  const activeCount = staffList.filter((s) => s.status === 'active').length;
  const invitedCount = staffList.filter((s) => s.status === 'invited').length;
  const disabledCount = staffList.filter((s) => s.status === 'disabled').length;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="font-serif-bn text-2xl font-bold text-[#122622]">স্টাফ</h1>
        <div className="flex flex-wrap items-center gap-2">
          <AdminActionButton
            variant="secondary"
            icon={<RefreshCw className={loading ? 'animate-spin' : ''} />}
            loading={loading}
            onClick={() => void loadStaff()}
          >
            রিফ্রেশ
          </AdminActionButton>
          <AdminActionButton
            variant="primary"
            icon={<UserPlus />}
            onClick={() => setInviteOpen(true)}
          >
            নতুন স্টাফ আমন্ত্রণ
          </AdminActionButton>
        </div>
      </div>

      {/* Summary Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3.5">
        <div className="bg-white border border-[#E6DFD3] rounded-2xl p-4">
          <div className="text-xs font-medium text-[#5A6D68]">মোট স্টাফ</div>
          <div className="mt-1 text-2xl font-bold text-[#122622]">{staffList.length}</div>
        </div>
        <div className="bg-white border border-[#E6DFD3] rounded-2xl p-4">
          <div className="text-xs font-medium text-[#5A6D68]">সক্রিয়</div>
          <div className="mt-1 text-2xl font-bold text-[#0E6B5C]">{activeCount}</div>
        </div>
        <div className="bg-white border border-[#E6DFD3] rounded-2xl p-4">
          <div className="text-xs font-medium text-[#5A6D68]">আমন্ত্রণ বাকি</div>
          <div className="mt-1 text-2xl font-bold text-[#9A6700]">{invitedCount}</div>
        </div>
        <div className="bg-white border border-[#E6DFD3] rounded-2xl p-4">
          <div className="text-xs font-medium text-[#5A6D68]">বন্ধ</div>
          <div className="mt-1 text-2xl font-bold text-[#B42318]">{disabledCount}</div>
        </div>
      </div>

      {/* Owner-only protection notice */}
      <div className="bg-white border border-[#E6DFD3] rounded-2xl p-4 flex items-start gap-3">
        <div className="w-9 h-9 rounded-xl bg-[#E6F4F1] text-[#0E6B5C] flex items-center justify-center shrink-0">
          <ShieldCheck className="w-5 h-5" />
        </div>
        <div className="text-sm text-[#4A5D58] leading-relaxed">
          স্টাফ ম্যানেজমেন্ট, লাইসেন্স, ব্র্যান্ডিং ও পাবলিক কন্টেন্ট, PayVerify সিক্রেট, এডিশন মোড এবং
          সতর্কতা নিয়ম কেবল মালিকের জন্য সংরক্ষিত — কোনো স্টাফকে এসব অনুমতি দেওয়া যাবে না। স্টাফরা
          কেবল <span className="font-mono font-semibold text-[#122622]">/admin</span> থেকে লগইন করতে
          পারবেন।
        </div>
      </div>

      {/* Staff List */}
      <div className="bg-white border border-[#E6DFD3] rounded-2xl overflow-hidden">
        {loading ? (
          <div className="p-10 text-center text-sm text-[#5A6D68]">স্টাফ তালিকা লোড হচ্ছে...</div>
        ) : staffList.length === 0 ? (
          <div className="p-10 text-center space-y-3">
            <div className="w-12 h-12 rounded-2xl bg-[#FAF6F0] text-[#0E6B5C] flex items-center justify-center mx-auto">
              <UserPlus className="w-6 h-6" />
            </div>
            <div className="text-base font-bold text-[#122622]">এখনো কোনো স্টাফ যোগ করা হয়নি</div>
            <div className="text-sm text-[#5A6D68]">
              সাপোর্ট, অপারেশন বা হিসাব পরিচালনার জন্য সীমিত অনুমতির স্টাফ আমন্ত্রণ করুন।
            </div>
            <div className="flex justify-center pt-1">
              <AdminActionButton
                variant="primary"
                icon={<Plus />}
                onClick={() => setInviteOpen(true)}
              >
                প্রথম স্টাফ আমন্ত্রণ করুন
              </AdminActionButton>
            </div>
          </div>
        ) : (
          <>
            {/* Desktop table */}
            <div className="hidden lg:block overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-[#E6DFD3] bg-[#FAF6F0] text-xs font-semibold text-[#5A6D68]">
                    <th className="py-3 px-4">নাম ও ইমেইল</th>
                    <th className="py-3 px-4">ভূমিকা ও অনুমতি</th>
                    <th className="py-3 px-4">অবস্থা</th>
                    <th className="py-3 px-4">শেষ লগইন / তৈরি</th>
                    <th className="py-3 px-4 text-right">কাজ</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#EFE9DF] text-sm">
                  {staffList.map((member) => {
                    const isBusy = busyId === member.id;
                    return (
                      <tr key={member.id} className="hover:bg-[#FAF6F0]/60">
                        <td className="py-3.5 px-4">
                          <div className="font-semibold text-[#122622]">{member.name}</div>
                          <div className="text-xs text-[#5A6D68] font-mono">{member.email}</div>
                        </td>
                        <td className="py-3.5 px-4">
                          <div className="font-semibold text-[#0E6B5C] text-xs">
                            {STAFF_ROLE_LABELS_BN[member.rolePreset]}
                          </div>
                          <div className="text-xs text-[#5A6D68] mt-0.5 max-w-xs">
                            {summarizePermissionsBn(member.permissions)}
                          </div>
                        </td>
                        <td className="py-3.5 px-4">{getStatusBadge(member.status, tr)}</td>
                        <td className="py-3.5 px-4 text-xs text-[#5A6D68]">
                          {member.status === 'invited' ? (
                            <>
                              <div className="flex items-center gap-1">
                                <Clock className="w-3.5 h-3.5 shrink-0 text-[#9A6700]" />
                                <span
                                  className={
                                    member.inviteExpiresAtMs && member.inviteExpiresAtMs <= Date.now()
                                      ? 'font-semibold text-[#B42318]'
                                      : 'font-medium text-[#7A5100]'
                                  }
                                >
                                  {tr('মেয়াদ:', 'Expires:')}{' '}
                                  {formatDateLocalized(member.inviteExpiresAtMs, prefs.language)}
                                  {member.inviteExpiresAtMs && member.inviteExpiresAtMs <= Date.now()
                                    ? tr(' (মেয়াদ শেষ)', ' (Expired)')
                                    : ''}
                                </span>
                              </div>
                              <div className="mt-0.5">
                                {tr('তৈরি:', 'Created:')}{' '}
                                {formatDateLocalized(member.createdAtMs, prefs.language)}
                              </div>
                            </>
                          ) : (
                            <>
                              <div>
                                {tr('লগইন:', 'Login:')}{' '}
                                {formatDateLocalized(member.lastLoginAtMs, prefs.language)}
                              </div>
                              <div className="mt-0.5">
                                {tr('তৈরি:', 'Created:')}{' '}
                                {formatDateLocalized(member.createdAtMs, prefs.language)}
                              </div>
                            </>
                          )}
                        </td>
                        <td className="py-3.5 px-4">
                          {(() => {
                            const rowActions: AdminRowActionItem[] = [
                              {
                                key: 'perms',
                                label: tr('অনুমতি', 'Permissions'),
                                icon: <Sliders />,
                                variant: 'secondary',
                                disabled: isBusy,
                                onClick: () => openEditPermissions(member),
                              },
                              ...(member.status === 'invited'
                                ? [
                                    {
                                      key: 'resend',
                                      label: tr('লিংক আবার দিন', 'Resend Link'),
                                      icon: <KeyRound />,
                                      variant: 'warning' as const,
                                      disabled: isBusy,
                                      loading: isBusy,
                                      onClick: () => void handleResendInvite(member),
                                    },
                                    {
                                      key: 'revoke',
                                      label: tr('বাতিল করুন', 'Revoke'),
                                      icon: <Trash2 />,
                                      variant: 'danger' as const,
                                      disabled: isBusy,
                                      testId: `revoke-invite-${member.id}`,
                                      onClick: () => setRevokeModalStaff(member),
                                    },
                                  ]
                                : []),
                              ...(member.status === 'active'
                                ? [
                                    {
                                      key: 'force-logout',
                                      label: tr('লগআউট', 'Sign Out'),
                                      icon: <LogOut />,
                                      variant: 'warning' as const,
                                      disabled: isBusy,
                                      onClick: () => void handleForceLogout(member),
                                    },
                                  ]
                                : []),
                              ...(member.status !== 'invited'
                                ? [
                                    {
                                      key: 'toggle-active',
                                      label: member.status === 'active' ? 'বন্ধ করুন' : 'চালু করুন',
                                      icon:
                                        member.status === 'active' ? <UserMinus /> : <UserCheck />,
                                      variant: (member.status === 'active'
                                        ? 'danger'
                                        : 'secondary') as 'danger' | 'secondary',
                                      disabled: isBusy,
                                      onClick: () => {
                                        setStatusModalStaff(member);
                                        setStatusReason('');
                                      },
                                    },
                                  ]
                                : []),
                            ];
                            return <AdminActionRow actions={rowActions} maxVisible={3} align="end" />;
                          })()}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {/* Mobile cards */}
            <div className="lg:hidden divide-y divide-[#EFE9DF]">
              {staffList.map((member) => {
                const isBusy = busyId === member.id;
                return (
                  <div key={member.id} className="p-4 space-y-3">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="font-bold text-[#122622] truncate">{member.name}</div>
                        <div className="text-xs text-[#5A6D68] font-mono truncate">
                          {member.email}
                        </div>
                      </div>
                      {getStatusBadge(member.status, tr)}
                    </div>
                    <div className="bg-[#FAF6F0] rounded-xl p-2.5 text-xs space-y-1">
                      <div className="font-semibold text-[#0E6B5C]">
                        {STAFF_ROLE_LABELS_BN[member.rolePreset]}
                      </div>
                      <div className="text-[#4A5D58]">
                        {summarizePermissionsBn(member.permissions)}
                      </div>
                    </div>
                    <div className="text-xs text-[#5A6D68] flex flex-wrap gap-x-4 gap-y-1">
                      {member.status === 'invited' ? (
                        <span
                          className={`inline-flex items-center gap-1 ${
                            member.inviteExpiresAtMs && member.inviteExpiresAtMs <= Date.now()
                              ? 'font-semibold text-[#B42318]'
                              : 'font-medium text-[#7A5100]'
                          }`}
                        >
                          <Clock className="w-3.5 h-3.5 shrink-0" />
                          {tr('মেয়াদ:', 'Expires:')}{' '}
                          {formatDateLocalized(member.inviteExpiresAtMs, prefs.language)}
                          {member.inviteExpiresAtMs && member.inviteExpiresAtMs <= Date.now()
                            ? tr(' (মেয়াদ শেষ)', ' (Expired)')
                            : ''}
                        </span>
                      ) : (
                        <span>
                          {tr('শেষ লগইন:', 'Last login:')}{' '}
                          {formatDateLocalized(member.lastLoginAtMs, prefs.language)}
                        </span>
                      )}
                      <span>
                        {tr('তৈরি:', 'Created:')}{' '}
                        {formatDateLocalized(member.createdAtMs, prefs.language)}
                      </span>
                    </div>
                    {(() => {
                      const mobileActions: AdminRowActionItem[] = [
                        {
                          key: 'perms',
                          label: tr('অনুমতি', 'Permissions'),
                          icon: <Sliders />,
                          variant: 'secondary',
                          disabled: isBusy,
                          onClick: () => openEditPermissions(member),
                        },
                        ...(member.status === 'invited'
                          ? [
                              {
                                key: 'resend',
                                label: tr('লিংক আবার দিন', 'Resend Link'),
                                icon: <KeyRound />,
                                variant: 'warning' as const,
                                disabled: isBusy,
                                loading: isBusy,
                                onClick: () => void handleResendInvite(member),
                              },
                              {
                                key: 'revoke',
                                label: tr('বাতিল করুন', 'Revoke'),
                                icon: <Trash2 />,
                                variant: 'danger' as const,
                                disabled: isBusy,
                                testId: `revoke-invite-mobile-${member.id}`,
                                onClick: () => setRevokeModalStaff(member),
                              },
                            ]
                          : []),
                        ...(member.status === 'active'
                          ? [
                              {
                                key: 'force-logout',
                                label: tr('লগআউট', 'Log Out'),
                                icon: <LogOut />,
                                variant: 'warning' as const,
                                disabled: isBusy,
                                onClick: () => void handleForceLogout(member),
                              },
                            ]
                          : []),
                        ...(member.status !== 'invited'
                          ? [
                              {
                                key: 'toggle-active',
                                label: member.status === 'active' ? 'বন্ধ করুন' : 'চালু করুন',
                                icon: member.status === 'active' ? <UserMinus /> : <UserCheck />,
                                variant: (member.status === 'active'
                                  ? 'danger'
                                  : 'secondary') as 'danger' | 'secondary',
                                disabled: isBusy,
                                onClick: () => {
                                  setStatusModalStaff(member);
                                  setStatusReason('');
                                },
                              },
                            ]
                          : []),
                      ];
                      return <AdminActionRow actions={mobileActions} maxVisible={3} align="start" />;
                    })()}
                  </div>
                );
              })}
            </div>
          </>
        )}
      </div>

      {/* Invite Staff Popup Modal */}
      {inviteOpen && (
        <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white border border-[#E6DFD3] rounded-2xl w-full max-w-2xl max-h-[90vh] flex flex-col overflow-hidden shadow-xl">
            <div className="px-5 py-4 border-b border-[#E6DFD3] flex items-center justify-between">
              <h2 className="font-serif-bn text-lg font-bold text-[#122622]">
                নতুন স্টাফ আমন্ত্রণ
              </h2>
              <button
                type="button"
                onClick={() => setInviteOpen(false)}
                className="p-1.5 rounded-lg text-[#5A6D68] hover:bg-[#FAF6F0] cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleSubmitInvite} className="overflow-y-auto p-5 space-y-5">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <div>
                  <label className="block text-xs font-semibold text-[#122622] mb-1.5">
                    স্টাফের নাম
                  </label>
                  <input
                    type="text"
                    required
                    value={inviteName}
                    onChange={(e) => {
                      setInviteName(e.target.value);
                      setInviteFieldErrors((prev) => ({ ...prev, name: undefined }));
                    }}
                    placeholder="যেমন: তানভীর আহমেদ"
                    className="w-full px-3.5 py-2.5 rounded-xl border border-[#DDD5C7] bg-[#FAF6F0]/40 text-sm focus:outline-none focus:border-[#0E6B5C]"
                  />
                  {inviteFieldErrors.name && (
                    <p role="alert" className="text-xs font-medium text-[#B42318] mt-1">
                      {inviteFieldErrors.name}
                    </p>
                  )}
                </div>
                <div>
                  <label className="block text-xs font-semibold text-[#122622] mb-1.5">
                    ইমেইল ঠিকানা
                  </label>
                  <input
                    type="email"
                    required
                    value={inviteEmail}
                    onChange={(e) => {
                      setInviteEmail(e.target.value);
                      setInviteFieldErrors((prev) => ({ ...prev, email: undefined }));
                    }}
                    placeholder="staff@example.com"
                    className="w-full px-3.5 py-2.5 rounded-xl border border-[#DDD5C7] bg-[#FAF6F0]/40 text-sm focus:outline-none focus:border-[#0E6B5C]"
                  />
                  {inviteFieldErrors.email && (
                    <p role="alert" className="text-xs font-medium text-[#B42318] mt-1">
                      {inviteFieldErrors.email}
                    </p>
                  )}
                </div>
              </div>
              {inviteFieldErrors.form && (
                <div
                  role="alert"
                  className="rounded-xl bg-[#FDF2F2] border border-[#F5C6C6] px-3.5 py-2.5 text-xs font-medium text-[#9B1C1C]"
                >
                  {inviteFieldErrors.form}
                </div>
              )}

              <div>
                <div className="text-xs font-semibold text-[#122622] mb-2">ভূমিকার ধরন</div>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                  {PRESETS.map((preset) => (
                    <button
                      key={preset}
                      type="button"
                      onClick={() => handleSelectInvitePreset(preset)}
                      className={`px-3 py-2 rounded-xl border text-xs font-semibold transition-colors cursor-pointer ${
                        invitePreset === preset
                          ? 'bg-[#0E6B5C] text-white border-[#0E6B5C]'
                          : 'bg-white text-[#122622] border-[#DDD5C7] hover:bg-[#FAF6F0]'
                      }`}
                    >
                      {STAFF_ROLE_LABELS_BN[preset]}
                    </button>
                  ))}
                </div>
              </div>

              <div className="space-y-3">
                <div className="text-xs font-semibold text-[#122622]">
                  অনুমতির তালিকা (প্রয়োজনে আলাদাভাবে চালু বা বন্ধ করুন)
                </div>
                {groupedMeta.map((group) => (
                  <div
                    key={group.groupBn}
                    className="border border-[#E6DFD3] rounded-xl p-3.5 bg-[#FAF6F0]/50 space-y-2"
                  >
                    <div className="text-xs font-bold text-[#0E6B5C]">{group.groupBn}</div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      {group.items.map((perm) => (
                        <label
                          key={perm.key}
                          className="flex items-center justify-between gap-2 bg-white border border-[#EAE2D6] rounded-lg px-3 py-2 text-xs text-[#122622] cursor-pointer"
                        >
                          <span>{perm.labelBn}</span>
                          <input
                            type="checkbox"
                            checked={invitePerms[perm.key]}
                            onChange={() => handleToggleInvitePerm(perm.key)}
                            className="w-4 h-4 accent-[#0E6B5C]"
                          />
                        </label>
                      ))}
                    </div>
                  </div>
                ))}
              </div>

              <div className="flex flex-wrap items-center justify-end gap-2.5 pt-3 border-t border-[#E6DFD3]">
                <AdminActionButton
                  variant="quiet"
                  disabled={submittingInvite}
                  onClick={() => setInviteOpen(false)}
                >
                  বাতিল
                </AdminActionButton>
                <AdminActionButton
                  type="submit"
                  variant="primary"
                  icon={<UserPlus />}
                  loading={submittingInvite}
                  loadingLabel="তৈরি হচ্ছে..."
                >
                  আমন্ত্রণ লিংক তৈরি করুন
                </AdminActionButton>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Generated Single-Use Invite Link Modal */}
      {generatedLink && (
        <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white border border-[#E6DFD3] rounded-2xl w-full max-w-lg p-5 space-y-4 shadow-xl">
            <div className="flex items-center justify-between">
              <h2 className="font-serif-bn text-lg font-bold text-[#122622]">
                একবার ব্যবহারযোগ্য আমন্ত্রণ লিংক
              </h2>
              <button
                type="button"
                onClick={() => setGeneratedLink(null)}
                className="p-1.5 rounded-lg text-[#5A6D68] hover:bg-[#FAF6F0] cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="text-sm text-[#4A5D58]">
              <span className="font-semibold text-[#122622]">{generatedLink.name}</span> (
              <span className="font-mono text-xs">{generatedLink.email}</span>)-কে এই লিংকটি পাঠান।
              লিংকটি একবার ব্যবহার করা যাবে এবং মেয়াদ{' '}
              <span className="font-semibold text-[#122622]">
                {formatDateLocalized(generatedLink.expiresAtMs, prefs.language)}
              </span>{' '}
              পর্যন্ত।
            </div>
            <div className="bg-[#FAF6F0] border border-[#E6DFD3] rounded-xl p-3 font-mono text-xs break-all text-[#122622] select-all">
              {generatedLink.url}
            </div>
            <div className="flex flex-wrap items-center justify-end gap-2.5 pt-2 border-t border-[#E6DFD3]">
              <AdminActionButton variant="quiet" onClick={() => setGeneratedLink(null)}>
                বন্ধ করুন
              </AdminActionButton>
              <AdminActionButton
                variant="primary"
                icon={copiedLink ? <Check /> : <Copy />}
                onClick={() => void handleCopyLink()}
              >
                {copiedLink ? 'কপি হয়েছে' : 'লিংক কপি করুন'}
              </AdminActionButton>
            </div>
          </div>
        </div>
      )}

      {/* Edit Permissions Popup Modal */}
      {editingStaff && (
        <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white border border-[#E6DFD3] rounded-2xl w-full max-w-2xl max-h-[90vh] flex flex-col overflow-hidden shadow-xl">
            <div className="px-5 py-4 border-b border-[#E6DFD3] flex items-center justify-between">
              <div>
                <h2 className="font-serif-bn text-lg font-bold text-[#122622]">
                  অনুমতি সম্পাদনা — {editingStaff.name}
                </h2>
                <div className="text-xs text-[#5A6D68] font-mono">{editingStaff.email}</div>
              </div>
              <button
                type="button"
                onClick={() => setEditingStaff(null)}
                className="p-1.5 rounded-lg text-[#5A6D68] hover:bg-[#FAF6F0] cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="overflow-y-auto p-5 space-y-4">
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                {PRESETS.map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    onClick={() => {
                      setEditPreset(preset);
                      if (preset !== 'custom') {
                        setEditPerms(getPresetPermissions(preset));
                      }
                    }}
                    className={`px-3 py-2 rounded-xl border text-xs font-semibold cursor-pointer ${
                      editPreset === preset
                        ? 'bg-[#0E6B5C] text-white border-[#0E6B5C]'
                        : 'bg-white text-[#122622] border-[#DDD5C7] hover:bg-[#FAF6F0]'
                    }`}
                  >
                    {STAFF_ROLE_LABELS_BN[preset]}
                  </button>
                ))}
              </div>

              {groupedMeta.map((group) => (
                <div
                  key={group.groupBn}
                  className="border border-[#E6DFD3] rounded-xl p-3.5 bg-[#FAF6F0]/50 space-y-2"
                >
                  <div className="text-xs font-bold text-[#0E6B5C]">{group.groupBn}</div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    {group.items.map((perm) => (
                      <label
                        key={perm.key}
                        className="flex items-center justify-between gap-2 bg-white border border-[#EAE2D6] rounded-lg px-3 py-2 text-xs text-[#122622] cursor-pointer"
                      >
                        <span>{perm.labelBn}</span>
                        <input
                          type="checkbox"
                          checked={editPerms[perm.key]}
                          onChange={() => {
                            setEditPreset('custom');
                            setEditPerms((prev) => ({ ...prev, [perm.key]: !prev[perm.key] }));
                          }}
                          className="w-4 h-4 accent-[#0E6B5C]"
                        />
                      </label>
                    ))}
                  </div>
                </div>
              ))}

              <div className="flex flex-wrap items-center justify-end gap-2.5 pt-3 border-t border-[#E6DFD3]">
                <AdminActionButton
                  variant="quiet"
                  disabled={savingPerms}
                  onClick={() => setEditingStaff(null)}
                >
                  বাতিল
                </AdminActionButton>
                <AdminActionButton
                  variant="primary"
                  loading={savingPerms}
                  loadingLabel="সংরক্ষণ হচ্ছে..."
                  onClick={() => void handleSavePermissions()}
                >
                  অনুমতি সংরক্ষণ করুন
                </AdminActionButton>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Deactivate / Reactivate Staff Modal */}
      {statusModalStaff && (
        <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-center justify-center p-4">
          <form
            onSubmit={handleConfirmToggleStatus}
            className="bg-white border border-[#E6DFD3] rounded-2xl w-full max-w-md p-5 space-y-4 shadow-xl"
          >
            <div className="flex items-center justify-between">
              <h2 className="font-serif-bn text-lg font-bold text-[#122622]">
                {statusModalStaff.status === 'active'
                  ? 'স্টাফ অ্যাকাউন্ট বন্ধ করবেন?'
                  : 'স্টাফ অ্যাকাউন্ট চালু করবেন?'}
              </h2>
              <button
                type="button"
                onClick={() => setStatusModalStaff(null)}
                className="p-1.5 rounded-lg text-[#5A6D68] hover:bg-[#FAF6F0] cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="text-sm text-[#4A5D58]">
              <span className="font-semibold text-[#122622]">{statusModalStaff.name}</span> (
              <span className="font-mono text-xs">{statusModalStaff.email}</span>)
              {statusModalStaff.status === 'active'
                ? ' — বন্ধ করলে তার চলমান সেশন সাথে সাথেই বাতিল হয়ে যাবে।'
                : ' — পুনরায় চালু করলে তিনি নির্ধারিত অনুমতিসহ /admin-এ লগইন করতে পারবেন।'}
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#122622] mb-1.5">
                কারণ (ঐচ্ছিক নোট, অডিটে থাকবে)
              </label>
              <input
                type="text"
                value={statusReason}
                onChange={(e) => setStatusReason(e.target.value)}
                placeholder="যেমন: দায়িত্ব পরিবর্তন"
                className="w-full px-3.5 py-2.5 rounded-xl border border-[#DDD5C7] text-sm focus:outline-none focus:border-[#0E6B5C]"
              />
            </div>
            <div className="flex flex-wrap items-center justify-end gap-2.5 pt-3 border-t border-[#E6DFD3]">
              <AdminActionButton
                variant="quiet"
                disabled={busyId === statusModalStaff.id}
                onClick={() => setStatusModalStaff(null)}
              >
                বাতিল
              </AdminActionButton>
              <AdminActionButton
                type="submit"
                variant={statusModalStaff.status === 'active' ? 'dangerSolid' : 'primary'}
                loading={busyId === statusModalStaff.id}
              >
                {statusModalStaff.status === 'active' ? 'বন্ধ করুন' : 'চালু করুন'}
              </AdminActionButton>
            </div>
          </form>
        </div>
      )}

      {/* Revoke Pending Staff Invite Confirmation Dialog */}
      <AdminConfirmDialog
        open={Boolean(revokeModalStaff)}
        title={tr('স্টাফ আমন্ত্রণ বাতিল করবেন?', 'Revoke Staff Invite?')}
        tone="danger"
        loading={revoking}
        loadingLabel={tr('বাতিল হচ্ছে...', 'Revoking...')}
        confirmLabel={tr('হ্যাঁ, বাতিল করুন', 'Yes, Revoke Invite')}
        cancelLabel={tr('ফিরে যান', 'Cancel')}
        confirmTestId="confirm-revoke-invite-btn"
        onClose={() => setRevokeModalStaff(null)}
        onConfirm={() => void handleConfirmRevokeInvite()}
        description={
          revokeModalStaff ? (
            <p>
              <span className="font-semibold text-[#122622]" data-no-translate="true">
                {revokeModalStaff.name}
              </span>{' '}
              (<span className="font-mono text-xs">{revokeModalStaff.email}</span>)
              {tr(
                '-এর অপেক্ষমাণ আমন্ত্রণটি বাতিল করা হবে। আমন্ত্রণ লিংকটি সাথে সাথেই কাজ করা বন্ধ করে দেবে এবং তালিকা থেকে মুছে যাবে।',
                "'s pending invite will be cancelled. The invite link will stop working immediately and this row will be removed."
              )}
            </p>
          ) : null
        }
      >
        {revokeModalStaff?.inviteExpiresAtMs ? (
          <div className="text-xs text-[#7A5100] bg-[#FEF5E2] rounded-xl px-3.5 py-2.5">
            {tr('বর্তমান মেয়াদ:', 'Current expiry:')}{' '}
            {formatDateLocalized(revokeModalStaff.inviteExpiresAtMs, prefs.language)}
          </div>
        ) : null}
      </AdminConfirmDialog>
    </div>
  );
};
