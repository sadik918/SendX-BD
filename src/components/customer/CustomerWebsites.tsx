import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  Check,
  Code2,
  Copy,
  ExternalLink,
  Globe,
  Link2,
  Plus,
  RefreshCw,
  Trash2,
} from 'lucide-react';
import {
  addCustomerWebsite,
  deleteCustomerWebsite,
  rotateWebsiteRechargeToken,
} from '../../services/firestoreService';
import { fetchPublicSecurityClientConfig } from '../../services/prompt11Service';
import type { UserProfile, WebsiteRecord } from '../../types/models';
import { buildRechargeButtonSnippet } from '../../utils/paymentClientUtils';
import { buildTenantPrefixedPath } from '../../utils/portalRules';
import { formatDateOnly } from '../../utils/smsUtils';
import { useBrand } from '../BrandContext';
import { Modal } from '../Modal';
import { usePreferences } from '../PreferencesContext';

interface CustomerWebsitesProps {
  user: UserProfile;
  websites: WebsiteRecord[];
  hideRechargeLinks?: boolean;
}

export function CustomerWebsites({
  user,
  websites,
  hideRechargeLinks = false,
}: CustomerWebsitesProps) {
  const { tenantSlug } = useBrand();
  const { tr } = usePreferences();
  const [modalOpen, setModalOpen] = useState(false);
  const [name, setName] = useState('');
  const [domain, setDomain] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<WebsiteRecord | null>(null);
  const [deleting, setDeleting] = useState(false);

  // Recharge link actions
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [snippetSite, setSnippetSite] = useState<WebsiteRecord | null>(null);
  const [rotateTarget, setRotateTarget] = useState<WebsiteRecord | null>(null);
  const [rotatingId, setRotatingId] = useState<string | null>(null);
  const [canonicalOrigin, setCanonicalOrigin] = useState<string>('');

  useEffect(() => {
    let active = true;
    void fetchPublicSecurityClientConfig()
      .then((cfg) => {
        if (active && cfg.canonicalUrl) {
          setCanonicalOrigin(cfg.canonicalUrl.replace(/\/+$/, ''));
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  // Auto-clear success banner so it never lingers stale
  useEffect(() => {
    if (!feedback || feedback.type !== 'ok') return;
    const t = window.setTimeout(() => setFeedback(null), 5000);
    return () => window.clearTimeout(t);
  }, [feedback]);

  const fallbackOrigin = typeof window !== 'undefined' ? window.location.origin : '';
  const origin = canonicalOrigin || fallbackOrigin;

  const getRechargeUrl = (site: WebsiteRecord) =>
    site.rechargeToken
      ? `${origin}${buildTenantPrefixedPath(`/recharge/${site.rechargeToken}`, tenantSlug)}`
      : '';

  const handleAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setFeedback(null);
    setSubmitting(true);
    try {
      const addedName = name.trim();
      await addCustomerWebsite(user.uid, name, domain);
      setName('');
      setDomain('');
      setModalOpen(false);
      setFeedback({
        type: 'ok',
        text: tr(
          `"${addedName}" ওয়েবসাইট সফলভাবে যোগ হয়েছে।`,
          `Website "${addedName}" added successfully.`
        ),
      });
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : tr('ওয়েবসাইট যোগ করা যায়নি।', 'Could not add website.')
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    setFeedback(null);
    try {
      const removedName = deleteTarget.name;
      await deleteCustomerWebsite(deleteTarget.id);
      setDeleteTarget(null);
      setFeedback({
        type: 'ok',
        text: tr(
          `"${removedName}" ওয়েবসাইট মুছে ফেলা হয়েছে।`,
          `Website "${removedName}" deleted.`
        ),
      });
    } catch (err) {
      setFeedback({
        type: 'err',
        text:
          err instanceof Error
            ? err.message
            : tr('ওয়েবসাইট মুছে ফেলা যায়নি।', 'Could not delete website.'),
      });
    } finally {
      setDeleting(false);
    }
  };

  const handleCopy = async (text: string, key: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(key);
      setTimeout(() => setCopiedId(null), 2000);
    } catch {
      // Ignore clipboard failure
    }
  };

  const handleGenerateOrRotateToken = async (site: WebsiteRecord) => {
    setRotatingId(site.id);
    setFeedback(null);
    try {
      await rotateWebsiteRechargeToken(site.id);
      setRotateTarget(null);
      setFeedback({
        type: 'ok',
        text: tr(
          `"${site.name}"-এর নতুন রিচার্জ লিংক তৈরি হয়েছে।`,
          `New recharge link generated for "${site.name}".`
        ),
      });
    } finally {
      setRotatingId(null);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl sm:text-3xl font-bold text-[#122622]">
          {tr('ওয়েবসাইটসমূহ', 'Websites')}
        </h1>
        <button
          type="button"
          disabled={!user.isActive}
          onClick={() => {
            setError(null);
            setFeedback(null);
            setModalOpen(true);
          }}
          className="min-h-[44px] px-4 py-2 rounded-xl bg-[#0E6B5C] text-white text-sm font-semibold inline-flex items-center gap-2 hover:bg-[#0B564A] disabled:opacity-60 transition-colors cursor-pointer"
        >
          <Plus className="w-4 h-4" />
          {tr('ওয়েবসাইট যোগ করুন', 'Add Website')}
        </button>
      </div>

      {feedback && (
        <div
          role="status"
          className={`rounded-[16px] p-4 text-sm font-medium border ${
            feedback.type === 'ok'
              ? 'bg-[#EEF6F4] border-[#C6E2DC] text-[#0E6B5C]'
              : 'bg-[#FDF2F2] border-[#F5C6C6] text-[#9B1C1C]'
          }`}
        >
          {feedback.text}
        </div>
      )}

      {websites.length === 0 ? (
        <div className="card-surface p-8 border border-[#ECE5DA] text-center space-y-3">
          <div className="w-12 h-12 rounded-2xl bg-[#EEF6F4] text-[#0E6B5C] mx-auto flex items-center justify-center">
            <Globe className="w-6 h-6" />
          </div>
          <p className="text-base font-semibold text-[#122622]">
            {tr('এখনও কোনো ওয়েবসাইট যোগ করা হয়নি', 'No websites connected yet')}
          </p>
          <p className="text-sm text-[#5A6A65]">
            {hideRechargeLinks
              ? tr(
                  'আপনার নিজস্ব ওয়েবসাইট যুক্ত করলে প্রতিটি সাইট অনুযায়ী SMS ও রিপোর্ট আলাদা করে দেখতে পারবেন।',
                  'Connect your websites to filter SMS logs and reports per site.'
                )
              : tr(
                  'আপনার ওয়েবসাইট যুক্ত করলে প্রতিটি সাইটের জন্য একটি আলাদা SMS রিচার্জ লিংক ও বাটন কোড পাবেন।',
                  'Connect your website to get a dedicated SMS recharge link and embeddable button code.'
                )}
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {websites.map((site) => {
            const rechargeUrl = getRechargeUrl(site);
            return (
              <div
                key={site.id}
                className="card-surface p-5 border border-[#ECE5DA] space-y-4"
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0 space-y-1">
                    <div
                      className="font-bold text-base text-[#122622] truncate"
                      data-no-translate="true"
                    >
                      {site.name}
                    </div>
                    <div
                      className="font-mono text-sm text-[#0E6B5C] truncate"
                      data-no-translate="true"
                    >
                      {site.domain}
                    </div>
                    <div className="text-xs text-[#6B7A75] tabular-nums">
                      {tr('যোগ হয়েছে:', 'Added:')} {formatDateOnly(site.createdAt)}
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={() => {
                      setFeedback(null);
                      setDeleteTarget(site);
                    }}
                    aria-label={tr(`${site.name} মুছে ফেলুন`, `Delete ${site.name}`)}
                    className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-xl text-[#8A3A3A] hover:bg-[#FDF2F2] transition-colors shrink-0 cursor-pointer"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>

                {/* Per-Website Recharge Link Box (Hidden in Single-User Edition mode) */}
                {!hideRechargeLinks && (
                  <div className="pt-3 border-t border-[#F0EAE1] space-y-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#3B4B46]">
                        <Link2 className="w-3.5 h-3.5 text-[#0E6B5C]" />
                        {tr(
                          'রিচার্জ লিংক (লগইন ছাড়াই রিচার্জ করা যাবে)',
                          'Recharge Link (Recharge without logging in)'
                        )}
                      </span>
                    </div>

                    {rechargeUrl ? (
                      <>
                        <input
                          type="text"
                          readOnly
                          aria-label={tr(`${site.name} রিচার্জ লিংক`, `${site.name} recharge link`)}
                          value={rechargeUrl}
                          className="w-full min-h-[40px] px-3 py-1.5 rounded-xl bg-[#FAF6F0] border border-[#E2DBD0] font-mono text-xs text-[#2A3A35] select-all"
                        />

                        <div className="flex flex-wrap items-center gap-2">
                          <button
                            type="button"
                            onClick={() => void handleCopy(rechargeUrl, `link_${site.id}`)}
                            className="min-h-[38px] px-3 py-1.5 rounded-lg bg-[#0E6B5C] text-white text-xs font-semibold inline-flex items-center gap-1.5 hover:bg-[#0B564A] cursor-pointer"
                          >
                            {copiedId === `link_${site.id}` ? (
                              <Check className="w-3.5 h-3.5" />
                            ) : (
                              <Copy className="w-3.5 h-3.5" />
                            )}
                            {copiedId === `link_${site.id}`
                              ? tr('কপি হয়েছে', 'Copied')
                              : tr('লিংক কপি করুন', 'Copy Link')}
                          </button>

                          <button
                            type="button"
                            onClick={() => setSnippetSite(site)}
                            className="min-h-[38px] px-3 py-1.5 rounded-lg border border-[#D8D1C5] text-xs font-semibold text-[#122622] hover:bg-[#FAF6F0] inline-flex items-center gap-1.5 cursor-pointer"
                          >
                            <Code2 className="w-3.5 h-3.5" />
                            {tr('HTML বাটন কোড', 'HTML Button Code')}
                          </button>

                          <a
                            href={rechargeUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="min-h-[38px] px-3 py-1.5 rounded-lg border border-[#D8D1C5] text-xs font-semibold text-[#0E6B5C] hover:bg-[#EEF6F4] inline-flex items-center gap-1"
                          >
                            {tr('খুলুন', 'Open')}
                            <ExternalLink className="w-3.5 h-3.5" />
                          </a>

                          <button
                            type="button"
                            disabled={rotatingId === site.id || !user.isActive}
                            onClick={() => {
                              setFeedback(null);
                              setRotateTarget(site);
                            }}
                            className="min-h-[38px] px-3 py-1.5 rounded-lg text-xs font-semibold text-[#5A6A65] hover:text-[#122622] inline-flex items-center gap-1 cursor-pointer"
                          >
                            <RefreshCw className="w-3.5 h-3.5" />
                            {tr('নতুন লিংক', 'Rotate Link')}
                          </button>
                        </div>
                      </>
                    ) : (
                      <button
                        type="button"
                        disabled={rotatingId === site.id || !user.isActive}
                        onClick={() => void handleGenerateOrRotateToken(site)}
                        className="min-h-[40px] px-4 py-2 rounded-xl border border-[#0E6B5C]/30 text-[#0E6B5C] text-xs font-semibold inline-flex items-center gap-1.5 hover:bg-[#EEF6F4] cursor-pointer"
                      >
                        <Link2 className="w-4 h-4" />
                        {rotatingId === site.id
                          ? tr('তৈরি হচ্ছে...', 'Generating...')
                          : tr('রিচার্জ লিংক তৈরি করুন', 'Generate Recharge Link')}
                      </button>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* Add Website Popup */}
      <Modal
        open={modalOpen}
        title={tr('ওয়েবসাইট যোগ করুন', 'Add Website')}
        onClose={() => !submitting && setModalOpen(false)}
      >
        <form onSubmit={handleAdd} className="space-y-4" noValidate>
          <div className="space-y-1.5">
            <label htmlFor="website-name" className="block text-sm font-medium text-[#2A3A35]">
              {tr('ওয়েবসাইটের নাম', 'Website Name')}
            </label>
            <input
              id="website-name"
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={tr('যেমন: আমার ই-কমার্স স্টোর', 'e.g. My E-Commerce Store')}
              maxLength={80}
              required
              className="w-full min-h-[44px] px-3.5 py-2 rounded-xl border border-[#D8D1C5] text-[15px] focus:outline-none focus:border-[#0E6B5C]"
            />
          </div>

          <div className="space-y-1.5">
            <label htmlFor="website-domain" className="block text-sm font-medium text-[#2A3A35]">
              {tr('ডোমেইন', 'Domain')}
            </label>
            <input
              id="website-domain"
              type="text"
              value={domain}
              onChange={(e) => setDomain(e.target.value)}
              placeholder="myshopbd.com"
              maxLength={120}
              required
              className="w-full min-h-[44px] px-3.5 py-2 rounded-xl border border-[#D8D1C5] font-mono text-sm focus:outline-none focus:border-[#0E6B5C]"
            />
          </div>

          {error && (
            <div role="alert" className="rounded-xl bg-[#FDF2F2] border border-[#F5C6C6] px-3.5 py-2.5 text-sm text-[#9B1C1C]">
              {error}
            </div>
          )}

          <div className="flex justify-end gap-3 pt-2">
            <button
              type="button"
              disabled={submitting}
              onClick={() => setModalOpen(false)}
              className="min-h-[44px] px-4 py-2 rounded-xl border border-[#D8D1C5] text-sm font-semibold text-[#3B4B46] hover:bg-[#FAF6F0] cursor-pointer"
            >
              {tr('বাতিল', 'Cancel')}
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="min-h-[44px] px-5 py-2 rounded-xl bg-[#0E6B5C] text-white text-sm font-semibold hover:bg-[#0B564A] disabled:opacity-60 cursor-pointer"
            >
              {submitting ? tr('সংরক্ষণ হচ্ছে...', 'Saving...') : tr('সংরক্ষণ করুন', 'Save')}
            </button>
          </div>
        </form>
      </Modal>

      {/* Delete Website Confirmation Modal */}
      <Modal
        open={Boolean(deleteTarget)}
        title={tr('ওয়েবসাইট মুছে ফেলবেন?', 'Delete Website?')}
        onClose={() => !deleting && setDeleteTarget(null)}
      >
        {deleteTarget && (
          <div className="space-y-5">
            <div className="rounded-xl bg-[#FDF2F2] border border-[#F5C6C6] p-4 flex items-start gap-3 text-sm text-[#9B1C1C]">
              <AlertTriangle className="w-5 h-5 shrink-0 mt-0.5" />
              <p className="leading-relaxed">
                {tr(
                  `আপনি কি নিশ্চিতভাবে "${deleteTarget.name}" (${deleteTarget.domain}) ওয়েবসাইটটি মুছে ফেলতে চান? এর রিচার্জ লিংকটিও অকার্যকর হয়ে যাবে।`,
                  `Are you sure you want to remove "${deleteTarget.name}" (${deleteTarget.domain})? Its recharge link will also stop working.`
                )}
              </p>
            </div>
            <div className="flex justify-end gap-2.5">
              <button
                type="button"
                disabled={deleting}
                onClick={() => setDeleteTarget(null)}
                className="min-h-[44px] px-4 py-2 rounded-xl border border-[#D8D1C5] text-sm font-semibold text-[#4E5E59] cursor-pointer"
              >
                {tr('বাতিল', 'Cancel')}
              </button>
              <button
                type="button"
                disabled={deleting}
                onClick={() => void handleConfirmDelete()}
                data-testid="confirm-delete-website-btn"
                className="min-h-[44px] px-5 py-2 rounded-xl bg-[#B42318] text-white text-sm font-semibold hover:bg-[#912018] disabled:opacity-60 cursor-pointer"
              >
                {deleting ? tr('মুছে ফেলা হচ্ছে...', 'Deleting...') : tr('হ্যাঁ, মুছুন', 'Yes, Delete')}
              </button>
            </div>
          </div>
        )}
      </Modal>

      {/* HTML Button Embed Snippet Modal */}
      <Modal
        open={Boolean(snippetSite)}
        title={tr('ওয়েবসাইটে বসানোর রিচার্জ বাটন কোড', 'Embeddable Recharge Button HTML')}
        onClose={() => setSnippetSite(null)}
      >
        {snippetSite && (
          <div className="space-y-4">
            <p className="text-sm text-[#4E5E59] leading-relaxed">
              {tr(
                `এই HTML কোডটি আপনার ওয়েবসাইটের অ্যাডমিন প্যানেলে বসালে সেখান থেকেই এক ক্লিকে ${snippetSite.name}-এর SMS রিচার্জ করা যাবে।`,
                `Paste this HTML snippet in your site's admin panel for one-click SMS recharge for ${snippetSite.name}.`
              )}
            </p>
            <pre className="p-3.5 rounded-xl bg-[#122622] text-[#EEF6F4] text-xs overflow-x-auto whitespace-pre-wrap break-all">
              <code>{buildRechargeButtonSnippet(getRechargeUrl(snippetSite), snippetSite.name)}</code>
            </pre>
            <div className="flex justify-end gap-2.5">
              <button
                type="button"
                onClick={() => setSnippetSite(null)}
                className="min-h-[42px] px-4 py-2 rounded-xl border border-[#D8D1C5] text-sm font-semibold text-[#4E5E59] cursor-pointer"
              >
                {tr('বন্ধ করুন', 'Close')}
              </button>
              <button
                type="button"
                onClick={() =>
                  void handleCopy(
                    buildRechargeButtonSnippet(getRechargeUrl(snippetSite), snippetSite.name),
                    `snip_${snippetSite.id}`
                  )
                }
                className="min-h-[42px] px-4 py-2 rounded-xl bg-[#0E6B5C] text-white text-sm font-semibold inline-flex items-center gap-1.5 cursor-pointer"
              >
                {copiedId === `snip_${snippetSite.id}` ? (
                  <Check className="w-4 h-4" />
                ) : (
                  <Copy className="w-4 h-4" />
                )}
                {copiedId === `snip_${snippetSite.id}`
                  ? tr('কপি হয়েছে', 'Copied')
                  : tr('কোড কপি করুন', 'Copy Code')}
              </button>
            </div>
          </div>
        )}
      </Modal>

      {/* Rotate Recharge Token Confirmation Modal */}
      <Modal
        open={Boolean(rotateTarget)}
        title={tr('নতুন রিচার্জ লিংক তৈরি করবেন?', 'Generate New Recharge Link?')}
        onClose={() => !rotatingId && setRotateTarget(null)}
      >
        {rotateTarget && (
          <div className="space-y-5">
            <div className="rounded-xl bg-[#FFF8EB] border border-[#F3D79B] p-4 flex items-start gap-3 text-sm text-[#8A5A00]">
              <AlertTriangle className="w-5 h-5 shrink-0 mt-0.5" />
              <p className="leading-relaxed">
                {tr(
                  `নতুন লিংক তৈরি করলে ${rotateTarget.name}-এর পুরোনো রিচার্জ লিংকটি সাথে সাথেই অকার্যকর হয়ে যাবে।`,
                  `Generating a new link will immediately invalidate the previous recharge link for ${rotateTarget.name}.`
                )}
              </p>
            </div>

            <div className="flex justify-end gap-2.5">
              <button
                type="button"
                disabled={Boolean(rotatingId)}
                onClick={() => setRotateTarget(null)}
                className="min-h-[44px] px-4 py-2 rounded-xl border border-[#D8D1C5] text-sm font-semibold text-[#4E5E59] cursor-pointer"
              >
                {tr('বাতিল', 'Cancel')}
              </button>
              <button
                type="button"
                disabled={Boolean(rotatingId)}
                onClick={() => void handleGenerateOrRotateToken(rotateTarget)}
                className="min-h-[44px] px-5 py-2 rounded-xl bg-[#0E6B5C] text-white text-sm font-semibold hover:bg-[#0B564A] disabled:opacity-60 cursor-pointer"
              >
                {rotatingId
                  ? tr('তৈরি হচ্ছে...', 'Generating...')
                  : tr('হ্যাঁ, নতুন লিংক তৈরি করুন', 'Yes, Generate New Link')}
              </button>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}
