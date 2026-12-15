import crypto from 'node:crypto';
import type { Express, Request, Response } from 'express';
import type { FirebaseApp } from 'firebase/app';
import type { Auth } from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  query,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
  where,
  type Firestore,
} from 'firebase/firestore';
import {
  maskSecretValue,
  signWebhookPayload,
} from '../utils/paymentApiRules';
import {
  classifyApiKeyPrefix,
  classifyWebhookFailure,
  DEFAULT_DEVELOPER_DOCS_CMS,
  maskPhonePreview,
  maskWebhookSignaturePreview,
  PLAYGROUND_HISTORY_MAX,
  SANDBOX_KEY_PREFIX,
  SANDBOX_TEST_NUMBERS,
  sanitizeDeveloperDocsCms,
  sanitizeWebhookBodyPreview,
  SENDX_API_ENDPOINTS,
  SENDX_API_ERROR_CODES,
  WEBHOOK_RESEND_RATE_LIMIT_PER_MIN,
  type PlaygroundEndpointId,
} from '../utils/prompt12Rules';
import { validateMandatoryReason } from '../utils/prompt09Rules';
import { normalizeCanonicalUrl } from '../utils/prompt11Rules';
import {
  assertSafeExternalUrlWithDns,
  createInternalPlaygroundToken,
  verifyCustomerBearerToken,
  type ServerFirebaseConfig,
} from './paymentAndApiRoutes';
import { writeAdminAudit } from './prompt05Routes';
import { requireAdminActorOrSend } from './prompt09Routes';
import { getLiveSecuritySettings, resolveCanonicalBaseUrlForRequest } from './prompt11Routes';
import {
  getTenantSettingDoc,
  recordCrossTenantProbeAnd404,
  resolveRequestTenantContext,
  setTenantSettingDoc,
} from './prompt13Routes';
import { evaluateTenantBoundary, normalizeTenantId } from '../utils/prompt13Rules';

function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

function randomDocId(prefix: string): string {
  return `${prefix}_${crypto.randomBytes(10).toString('hex')}`;
}

function toIsoSafe(ts: unknown): string | null {
  if (!ts) return null;
  if (ts instanceof Timestamp) return ts.toDate().toISOString();
  if (
    typeof ts === 'object' &&
    'toMillis' in ts &&
    typeof (ts as { toMillis: unknown }).toMillis === 'function'
  ) {
    return new Date((ts as { toMillis: () => number }).toMillis()).toISOString();
  }
  return null;
}

const p12RateWindow = new Map<string, number[]>();

function checkP12Rate(bucketKey: string, maxRequests: number, windowMs: number): {
  allowed: boolean;
  retryAfterSec: number;
} {
  const now = Date.now();
  const prev = p12RateWindow.get(bucketKey) ?? [];
  const recent = prev.filter((t) => now - t < windowMs);
  if (recent.length >= maxRequests) {
    p12RateWindow.set(bucketKey, recent);
    const retryAfterSec = Math.max(1, Math.ceil((windowMs - (now - (recent[0] ?? now))) / 1000));
    return { allowed: false, retryAfterSec };
  }
  recent.push(now);
  p12RateWindow.set(bucketKey, recent);
  if (p12RateWindow.size > 2000) {
    for (const [k, arr] of p12RateWindow.entries()) {
      if (arr.length === 0 || now - arr[arr.length - 1] > 3_600_000) {
        p12RateWindow.delete(k);
      }
    }
  }
  return { allowed: true, retryAfterSec: 0 };
}

export function registerPrompt12Routes(params: {
  app: Express;
  firebaseConfig: ServerFirebaseConfig;
  getBackendService: () => Promise<{ app: FirebaseApp; auth: Auth; db: Firestore; uid: string }>;
}): void {
  const { app, firebaseConfig, getBackendService } = params;

  const extractBearer = (req: Request): string => {
    const authHeader = req.header('Authorization') ?? '';
    return authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  };

  // ---------------------------------------------------------------------------
  // 1. SANDBOX API KEY GENERATION (Isolated sxb_test_... stored in sandboxKeys)
  // ---------------------------------------------------------------------------
  app.post('/api/customer/sandbox-key', async (req, res) => {
    const user = await verifyCustomerBearerToken(firebaseConfig, extractBearer(req), getBackendService);
    if (!user) {
      res.status(401).json({ ok: false, errorCode: 'UNAUTHORIZED', message: 'আগে লগইন করুন।' });
      return;
    }

    try {
      const { db } = await getBackendService();
      const userSnap = await getDoc(doc(db, 'users', user.uid));
      const userTenantId = normalizeTenantId(userSnap.exists() ? userSnap.data().tenantId : null);
      const rawKey = `${SANDBOX_KEY_PREFIX}${crypto.randomBytes(24).toString('hex')}`;
      const keyHash = sha256Hex(rawKey);
      const maskedKey = maskSecretValue(rawKey);
      const ref = doc(db, 'sandboxKeys', user.uid);
      const existing = await getDoc(ref);

      await setDoc(ref, {
        userId: user.uid,
        tenantId: userTenantId,
        maskedKey,
        keyHash,
        status: 'active',
        createdAt: existing.exists() ? existing.data().createdAt ?? serverTimestamp() : serverTimestamp(),
        updatedAt: serverTimestamp(),
      });

      res.json({
        ok: true,
        sandboxKey: rawKey,
        maskedKey,
        message: 'স্যান্ডবক্স টেস্ট কী (sxb_test_...) তৈরি হয়েছে। এটি এক্ষুণি নিরাপদে কপি করে রাখুন।',
      });
    } catch {
      res.status(500).json({
        ok: false,
        errorCode: 'SANDBOX_KEY_ERROR',
        message: 'স্যান্ডবক্স টেস্ট কী তৈরি করা সম্ভব হয়নি।',
      });
    }
  });

  app.delete('/api/customer/sandbox-key', async (req, res) => {
    const user = await verifyCustomerBearerToken(firebaseConfig, extractBearer(req), getBackendService);
    if (!user) {
      res.status(401).json({ ok: false, errorCode: 'UNAUTHORIZED', message: 'আগে লগইন করুন।' });
      return;
    }
    try {
      const { db } = await getBackendService();
      await deleteDoc(doc(db, 'sandboxKeys', user.uid));
      res.json({ ok: true, message: 'স্যান্ডবক্স টেস্ট কী বাতিল ও মুছে ফেলা হয়েছে।' });
    } catch {
      res.status(500).json({
        ok: false,
        errorCode: 'SANDBOX_KEY_REVOKE_ERROR',
        message: 'স্যান্ডবক্স টেস্ট কী বাতিল করা সম্ভব হয়নি।',
      });
    }
  });

  app.delete('/api/customer/api-key', async (req, res) => {
    const user = await verifyCustomerBearerToken(firebaseConfig, extractBearer(req), getBackendService);
    if (!user) {
      res.status(401).json({ ok: false, errorCode: 'UNAUTHORIZED', message: 'আগে লগইন করুন।' });
      return;
    }
    try {
      const { db } = await getBackendService();
      await deleteDoc(doc(db, 'apiKeys', user.uid));
      res.json({ ok: true, message: 'লাইভ API Key বাতিল ও মুছে ফেলা হয়েছে।' });
    } catch {
      res.status(500).json({
        ok: false,
        errorCode: 'API_KEY_REVOKE_ERROR',
        message: 'লাইভ API Key বাতিল করা সম্ভব হয়নি।',
      });
    }
  });

  // ---------------------------------------------------------------------------
  // 2. WEBHOOK SAFE MANUAL RESEND (Same eventId, NEVER re-sends SMS or charges)
  // ---------------------------------------------------------------------------
  app.post('/api/customer/webhook/logs/:logId/resend', async (req, res) => {
    const user = await verifyCustomerBearerToken(firebaseConfig, extractBearer(req), getBackendService);
    if (!user) {
      res.status(401).json({ ok: false, errorCode: 'UNAUTHORIZED', message: 'আগে লগইন করুন।' });
      return;
    }

    const rate = checkP12Rate(`wh_resend:${user.uid}`, WEBHOOK_RESEND_RATE_LIMIT_PER_MIN, 60_000);
    if (!rate.allowed) {
      res.setHeader('Retry-After', String(rate.retryAfterSec));
      res.status(429).json({
        ok: false,
        errorCode: 'RATE_LIMITED',
        message: `প্রতি মিনিটে সর্বোচ্চ ${WEBHOOK_RESEND_RATE_LIMIT_PER_MIN} বার Webhook রিসেন্ড করা যাবে।`,
      });
      return;
    }

    const logId = String(req.params.logId || '').trim();
    if (!/^[a-zA-Z0-9_-]{3,128}$/.test(logId)) {
      res.status(400).json({ ok: false, errorCode: 'INVALID_LOG_ID', message: 'সঠিক লগ ID দিন।' });
      return;
    }

    try {
      const { db } = await getBackendService();
      const logRef = doc(db, 'customerWebhookLogs', logId);
      const logSnap = await getDoc(logRef);
      if (!logSnap.exists()) {
        res.status(404).json({ ok: false, errorCode: 'LOG_NOT_FOUND', message: 'Webhook লগ পাওয়া যায়নি।' });
        return;
      }

      const logData = logSnap.data();
      if (logData.userId !== user.uid) {
        res.status(403).json({ ok: false, errorCode: 'FORBIDDEN', message: 'এই লগে অ্যাক্সেস নেই।' });
        return;
      }

      if (logData.ok === true && logData.finalState !== 'failed') {
        res.status(400).json({
          ok: false,
          errorCode: 'ALREADY_DELIVERED',
          message: 'এই ইভেন্টটি ইতিমধ্যেই সফলভাবে ডেলিভার্ড হয়েছে।',
        });
        return;
      }

      const mode: 'live' | 'sandbox' = logData.mode === 'sandbox' ? 'sandbox' : 'live';
      const secretSnap = await getDoc(doc(db, 'serverSecrets', `cwh_${user.uid}`));
      if (!secretSnap.exists()) {
        res.status(400).json({
          ok: false,
          errorCode: 'NO_WEBHOOK',
          message: 'কোনো Webhook কনফিগারেশন সংরক্ষিত নেই।',
        });
        return;
      }

      const secData = secretSnap.data();
      const url =
        mode === 'sandbox'
          ? typeof secData.sandboxUrl === 'string'
            ? secData.sandboxUrl.trim()
            : ''
          : typeof secData.url === 'string'
            ? secData.url.trim()
            : '';
      const secret =
        mode === 'sandbox'
          ? typeof secData.sandboxSecret === 'string'
            ? secData.sandboxSecret.trim()
            : ''
          : typeof secData.secret === 'string'
            ? secData.secret.trim()
            : '';

      const urlCheck = await assertSafeExternalUrlWithDns(url);
      if (!urlCheck.valid || !secret) {
        res.status(400).json({
          ok: false,
          errorCode: 'INVALID_WEBHOOK_CONFIG',
          message:
            urlCheck.reasonBn ||
            `${mode === 'sandbox' ? 'স্যান্ডবক্স ' : ''}Webhook URL বা Secret সঠিকভাবে সংরক্ষিত নেই।`,
        });
        return;
      }

      const messageId = String(logData.messageId || '');
      const eventName = String(logData.event || 'sms.delivered');
      const eventId =
        typeof logData.eventId === 'string' && logData.eventId.trim()
          ? logData.eventId.trim()
          : `evt_${sha256Hex(logId).slice(0, 16)}`;

      // Reconstruct recipient & status from source record if available (zero SMS re-sending or charge!)
      let to = '01700000001';
      let msgStatus = eventName.replace('sms.', '') || 'delivered';
      let parts = 1;
      let failureReason: string | null = null;
      let refunded = false;

      if (eventName !== 'sms.test' && messageId) {
        const msgCol = mode === 'sandbox' ? 'sandboxMessages' : 'messages';
        const mSnap = await getDoc(doc(db, msgCol, messageId));
        if (mSnap.exists() && mSnap.data().userId === user.uid) {
          const m = mSnap.data();
          to = String(m.recipient || to);
          msgStatus = String(m.status || msgStatus);
          parts = Number(m.parts || 1);
          failureReason = typeof m.failureReason === 'string' ? m.failureReason : null;
          refunded = Boolean(m.refunded);
        }
      }

      const payload: Record<string, unknown> = {
        event: eventName,
        eventId,
        sandbox: mode === 'sandbox',
        resend: true,
        messageId,
        to,
        status: msgStatus,
        parts,
        failureReason,
        refunded,
        timestamp: new Date().toISOString(),
      };
      const rawBody = JSON.stringify(payload);
      const signature = signWebhookPayload(rawBody, secret);
      const maskedSignature = maskWebhookSignaturePreview(signature);
      const requestPreview = sanitizeWebhookBodyPreview(rawBody);

      let ok = false;
      let httpStatus: number | null = null;
      let errorMessage: string | null = null;
      const started = Date.now();
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 8000);

      try {
        const resp = await fetch(urlCheck.normalized, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-SendX-Signature': signature,
            'X-SendX-Event': eventName,
            'X-SendX-Event-Id': eventId,
            'X-SendX-Webhook-Resend': 'true',
            ...(mode === 'sandbox' ? { 'X-SendX-Sandbox': 'true' } : {}),
          },
          body: rawBody,
          signal: controller.signal,
        });
        ok = resp.ok;
        httpStatus = resp.status;
        if (!resp.ok) {
          errorMessage = `HTTP ${resp.status}`;
        }
      } catch (err) {
        errorMessage = err instanceof Error ? err.message.slice(0, 160) : 'নেটওয়ার্ক সংযোগ ব্যর্থ';
      } finally {
        clearTimeout(timer);
      }

      const durationMs = Date.now() - started;
      const failureInfo = ok
        ? { category: null, hintBn: null, hintEn: null }
        : classifyWebhookFailure({ ok, httpStatus, errorMessage });

      const logTenantId = normalizeTenantId(logData.tenantId);
      const newLogId = randomDocId('whl');
      await setDoc(doc(db, 'customerWebhookLogs', newLogId), {
        userId: user.uid,
        tenantId: logTenantId,
        eventId,
        messageId,
        event: eventName,
        mode,
        url: urlCheck.normalized,
        recipientMasked: String(logData.recipientMasked || maskPhonePreview(to)),
        attempt: Number(logData.attempt || 1) + 1,
        ok,
        httpStatus,
        durationMs,
        nextRetryAtMs: null,
        finalState: ok ? 'delivered' : 'failed',
        isResend: true,
        failureCategory: failureInfo.category,
        failureHintBn: failureInfo.hintBn,
        failureHintEn: failureInfo.hintEn,
        maskedSignature,
        requestPreview,
        responsePreview: ok ? `HTTP ${httpStatus}` : errorMessage || `HTTP ${httpStatus ?? '—'}`,
        errorMessage,
        createdAt: serverTimestamp(),
      });

      if (ok) {
        await updateDoc(logRef, { finalState: 'delivered' }).catch(() => {});
        if (mode === 'live') {
          await Promise.all([
            setDoc(
              doc(db, 'customerSandboxUsage', user.uid),
              {
                userId: user.uid,
                tenantId: logTenantId,
                consecutiveWebhookFailures: 0,
                updatedAt: serverTimestamp(),
              },
              { merge: true }
            ),
            setDoc(
              doc(db, 'customerWebhooks', user.uid),
              {
                userId: user.uid,
                tenantId: logTenantId,
                consecutiveFailures: 0,
                updatedAt: serverTimestamp(),
              },
              { merge: true }
            ),
          ]).catch(() => {});
        }
      }

      res.json({
        ok,
        delivered: ok,
        logId: newLogId,
        eventId,
        httpStatus,
        durationMs,
        failureHintBn: failureInfo.hintBn,
        failureHintEn: failureInfo.hintEn,
        messageBn: ok
          ? `একই ইভেন্ট (${eventId}) সফলভাবে পুনরায় পাঠানো হয়েছে (কোনো SMS পুনরায় যায়নি বা ব্যালেন্স কাটা হয়নি)।`
          : `পুনরায় পাঠানো ব্যর্থ হয়েছে: ${errorMessage || `HTTP ${httpStatus ?? '—'}`}`,
      });
    } catch {
      res.status(500).json({
        ok: false,
        errorCode: 'WEBHOOK_RESEND_FAILED',
        message: 'Webhook পুনরায় পাঠানো সম্ভব হয়নি।',
      });
    }
  });

  // ---------------------------------------------------------------------------
  // 3. SERVER-MEDIATED API PLAYGROUND EXECUTION (Masked auth + Live typed check + History)
  // ---------------------------------------------------------------------------
  app.post('/api/customer/playground/execute', async (req, res) => {
    const user = await verifyCustomerBearerToken(firebaseConfig, extractBearer(req), getBackendService);
    if (!user) {
      res.status(401).json({ ok: false, errorCode: 'UNAUTHORIZED', message: 'আগে লগইন করুন।' });
      return;
    }

    const rate = checkP12Rate(`pg_exec:${user.uid}`, 30, 60_000);
    if (!rate.allowed) {
      res.setHeader('Retry-After', String(rate.retryAfterSec));
      res.status(429).json({
        ok: false,
        errorCode: 'RATE_LIMITED',
        message: 'খুব দ্রুত প্লেগ্রাউন্ড কল করা হচ্ছে। অনুগ্রহ করে একটু অপেক্ষা করুন।',
      });
      return;
    }

    const mode: 'sandbox' | 'live' = req.body?.mode === 'live' ? 'live' : 'sandbox';
    const endpoint = String(req.body?.endpoint || 'send') as PlaygroundEndpointId;
    if (!['send', 'bulk', 'status', 'balance'].includes(endpoint)) {
      res.status(400).json({ ok: false, errorCode: 'INVALID_ENDPOINT', message: 'সঠিক এন্ডপয়েন্ট বেছে নিন।' });
      return;
    }

    const optionalApiKey =
      typeof req.body?.optionalApiKey === 'string' ? req.body.optionalApiKey.trim() : '';
    const confirmLiveText =
      typeof req.body?.confirmLiveText === 'string' ? req.body.confirmLiveText.trim() : '';

    if (mode === 'live') {
      const upper = confirmLiveText.toUpperCase();
      if (upper !== 'LIVE' && confirmLiveText !== 'লাইভ') {
        res.status(400).json({
          ok: false,
          errorCode: 'LIVE_CONFIRMATION_REQUIRED',
          message: 'লাইভ API চালানোর আগে নিশ্চিতকরণ বক্সে "LIVE" বা "লাইভ" লিখুন।',
        });
        return;
      }
    }

    try {
      const { db } = await getBackendService();
      const [userSnap, keySnap] = await Promise.all([
        getDoc(doc(db, 'users', user.uid)),
        getDoc(doc(db, mode === 'sandbox' ? 'sandboxKeys' : 'apiKeys', user.uid)),
      ]);
      const userTenantId = normalizeTenantId(userSnap.exists() ? userSnap.data().tenantId : null);

      if (!keySnap.exists() || keySnap.data().status !== 'active') {
        res.status(400).json({
          ok: false,
          errorCode: mode === 'sandbox' ? 'SANDBOX_KEY_REQUIRED' : 'API_KEY_NOT_FOUND',
          message:
            mode === 'sandbox'
              ? 'প্রথমে API কী পেজ থেকে স্যান্ডবক্স টেস্ট কী (sxb_test_...) তৈরি করুন।'
              : 'প্রথমে API কী পেজ থেকে লাইভ API কী (sxb_...) তৈরি করুন।',
        });
        return;
      }

      const keyData = keySnap.data();
      const maskedKey = String(keyData.maskedKey || (mode === 'sandbox' ? 'sxb_test_••••' : 'sxb_••••'));

      if (optionalApiKey) {
        const prefixType = classifyApiKeyPrefix(optionalApiKey);
        if (prefixType === 'invalid') {
          res.status(401).json({
            ok: false,
            errorCode: 'INVALID_API_KEY',
            message: 'প্রদত্ত API Key-এর ফরম্যাট সঠিক নয়।',
          });
          return;
        }
        if (prefixType !== mode) {
          res.status(403).json({
            ok: false,
            errorCode: 'KEY_MODE_MISMATCH',
            message:
              mode === 'live'
                ? 'লাইভ মোডে স্যান্ডবক্স কী (sxb_test_...) ব্যবহার করা যাবে না।'
                : 'স্যান্ডবক্স মোডে লাইভ কী (sxb_...) ব্যবহার করা যাবে না।',
          });
          return;
        }
        if (sha256Hex(optionalApiKey) !== String(keyData.keyHash || '')) {
          res.status(401).json({
            ok: false,
            errorCode: 'API_KEY_NOT_FOUND',
            message: 'প্রদত্ত API Key-টি আপনার সক্রিয় কী-এর সাথে মিলছে না।',
          });
          return;
        }
      }

      const bodyInput = req.body?.payload && typeof req.body.payload === 'object' ? req.body.payload : {};
      let targetPath = '/api/v1/balance';
      let method: 'GET' | 'POST' = 'GET';
      let forwardBodyObj: Record<string, unknown> | null = null;
      let maskedRecipient: string | null = null;

      if (endpoint === 'send') {
        method = 'POST';
        targetPath = '/api/v1/sms/send';
        const toVal = String((bodyInput as Record<string, unknown>).to ?? '').trim();
        maskedRecipient = toVal ? maskPhonePreview(toVal) : null;
        forwardBodyObj = {
          to: toVal,
          message: String((bodyInput as Record<string, unknown>).message ?? ''),
          type: (bodyInput as Record<string, unknown>).type ?? 'otp',
          ...(typeof (bodyInput as Record<string, unknown>).websiteId === 'string' &&
          (bodyInput as Record<string, unknown>).websiteId
            ? { websiteId: (bodyInput as Record<string, unknown>).websiteId }
            : {}),
        };
      } else if (endpoint === 'bulk') {
        method = 'POST';
        targetPath = '/api/v1/sms/bulk';
        const rawTo = (bodyInput as Record<string, unknown>).to;
        const list = Array.isArray(rawTo) ? rawTo.map((v) => String(v).trim()).filter(Boolean) : [];
        maskedRecipient =
          list.length > 0 ? `${maskPhonePreview(list[0])} (+${Math.max(0, list.length - 1)})` : null;
        forwardBodyObj = {
          to: list,
          message: String((bodyInput as Record<string, unknown>).message ?? ''),
          type: (bodyInput as Record<string, unknown>).type ?? 'campaign',
          ...(typeof (bodyInput as Record<string, unknown>).websiteId === 'string' &&
          (bodyInput as Record<string, unknown>).websiteId
            ? { websiteId: (bodyInput as Record<string, unknown>).websiteId }
            : {}),
        };
      } else if (endpoint === 'status') {
        method = 'GET';
        const msgId = String((bodyInput as Record<string, unknown>).messageId ?? '').trim();
        targetPath = `/api/v1/sms/status/${encodeURIComponent(msgId || 'missing')}`;
        maskedRecipient = msgId ? msgId.slice(0, 18) : null;
      }

      const idempotencyKey =
        typeof (bodyInput as Record<string, unknown>).idempotencyKey === 'string'
          ? String((bodyInput as Record<string, unknown>).idempotencyKey).trim()
          : '';

      const internalToken = createInternalPlaygroundToken(user.uid, mode);
      const localUrl = `http://127.0.0.1:3000${targetPath}`;
      const headers: Record<string, string> = {
        'X-SendX-Playground-Internal': internalToken,
        ...(userTenantId ? { 'x-sendx-tenant': userTenantId } : {}),
        ...(method === 'POST' ? { 'Content-Type': 'application/json' } : {}),
        ...(idempotencyKey && method === 'POST' ? { 'Idempotency-Key': idempotencyKey } : {}),
      };

      const started = Date.now();
      const apiRes = await fetch(localUrl, {
        method,
        headers,
        ...(method === 'POST' ? { body: JSON.stringify(forwardBodyObj) } : {}),
      });
      const durationMs = Date.now() - started;

      let responseJson: unknown = {};
      try {
        responseJson = await apiRes.json();
      } catch {
        responseJson = { ok: false, message: 'Invalid JSON response' };
      }

      const canonicalBase = await resolveCanonicalBaseUrlForRequest(req, getBackendService);
      const displayedRequest = {
        method,
        url: `${canonicalBase}${targetPath}`,
        headers: {
          Authorization: `Bearer ${maskedKey}`,
          ...(method === 'POST' ? { 'Content-Type': 'application/json' } : {}),
          ...(idempotencyKey && method === 'POST' ? { 'Idempotency-Key': idempotencyKey } : {}),
        },
        ...(forwardBodyObj ? { body: forwardBodyObj } : {}),
      };

      // Write REDACTED metadata ONLY to playgroundHistory (ZERO message bodies, ZERO API keys)
      const histId = randomDocId('pgh');
      const nowMs = Date.now();
      const errCode =
        responseJson &&
        typeof responseJson === 'object' &&
        'errorCode' in responseJson &&
        typeof (responseJson as { errorCode?: unknown }).errorCode === 'string'
          ? (responseJson as { errorCode: string }).errorCode
          : null;

      await setDoc(doc(db, 'playgroundHistory', histId), {
        userId: user.uid,
        tenantId: userTenantId,
        endpoint: targetPath,
        method,
        mode,
        httpStatus: apiRes.status,
        durationMs,
        maskedRecipient,
        summaryBn: apiRes.ok
          ? `${mode === 'sandbox' ? 'স্যান্ডবক্স' : 'লাইভ'} কল সফল (HTTP ${apiRes.status})`
          : `${errCode || `HTTP ${apiRes.status}`} ত্রুটি`,
        summaryEn: apiRes.ok
          ? `${mode} call ok (HTTP ${apiRes.status})`
          : `${errCode || `HTTP ${apiRes.status}`} error`,
        createdAtMs: nowMs,
        createdAt: serverTimestamp(),
      }).catch(() => {});

      // Keep max 50 history records per merchant (prune oldest)
      try {
        const allHist = await getDocs(
          query(collection(db, 'playgroundHistory'), where('userId', '==', user.uid), limit(90))
        );
        if (allHist.size > PLAYGROUND_HISTORY_MAX) {
          const sorted = [...allHist.docs].sort(
            (a, b) => Number(b.data().createdAtMs || 0) - Number(a.data().createdAtMs || 0)
          );
          const toDelete = sorted.slice(PLAYGROUND_HISTORY_MAX);
          await Promise.all(toDelete.map((d) => deleteDoc(d.ref).catch(() => {})));
        }
      } catch {
        // Non-fatal cleanup
      }

      res.status(200).json({
        ok: true,
        apiHttpStatus: apiRes.status,
        apiOk: apiRes.ok,
        durationMs,
        mode,
        displayedRequest,
        responseJson,
      });
    } catch {
      res.status(500).json({
        ok: false,
        errorCode: 'PLAYGROUND_EXECUTION_FAILED',
        message: 'API প্লেগ্রাউন্ড রিকোয়েস্ট চালানো যায়নি।',
      });
    }
  });

  // ---------------------------------------------------------------------------
  // 4. ADMIN SANDBOX & WEBHOOK HEALTH SUMMARY + OWNER CONTROLS (Zero Message Bodies)
  // ---------------------------------------------------------------------------
  app.get('/api/admin/sandbox-webhooks/summary', async (req, res) => {
    const actor = await requireAdminActorOrSend(req, res, firebaseConfig, getBackendService, {
      permission: 'viewCustomers',
    });
    if (!actor) return;

    try {
      const { db } = await getBackendService();
      const [usageSnap, whMetaSnap] = await Promise.all([
        actor.tenantId
          ? getDocs(
              query(
                collection(db, 'customerSandboxUsage'),
                where('tenantId', '==', actor.tenantId),
                limit(300)
              )
            )
          : getDocs(query(collection(db, 'customerSandboxUsage'), limit(300))),
        actor.tenantId
          ? getDocs(
              query(
                collection(db, 'customerWebhooks'),
                where('tenantId', '==', actor.tenantId),
                limit(300)
              )
            )
          : getDocs(query(collection(db, 'customerWebhooks'), limit(300))),
      ]);

      const scopedUsageDocs = usageSnap.docs.filter(
        (d) => evaluateTenantBoundary(actor.tenantId, d.data().tenantId).allowed
      );
      const scopedWhDocs = whMetaSnap.docs.filter(
        (d) => evaluateTenantBoundary(actor.tenantId, d.data().tenantId).allowed
      );

      const whMap = new Map<string, Record<string, unknown>>();
      for (const d of scopedWhDocs) {
        whMap.set(d.id, d.data() as Record<string, unknown>);
      }

      const items = scopedUsageDocs.map((d) => {
        const data = d.data();
        const wh = whMap.get(d.id);
        return {
          userId: d.id,
          sandboxCallsTotal: Number(data.sandboxCallsTotal || 0),
          sandboxDisabledByAdmin: Boolean(data.sandboxDisabledByAdmin),
          lastSandboxCallAtIso: toIsoSafe(data.sandboxLastCallAt),
          webhookFailuresTotal: Number(data.webhookFailuresTotal ?? wh?.totalFailures ?? 0),
          webhooksPaused: Boolean(data.webhooksPaused ?? wh?.webhooksPaused),
          webhooksPausedReasonBn:
            typeof data.pausedReasonBn === 'string'
              ? data.pausedReasonBn
              : typeof wh?.pausedReasonBn === 'string'
                ? wh.pausedReasonBn
                : null,
        };
      });

      // Include any customerWebhooks rows not yet in customerSandboxUsage
      const seenIds = new Set(items.map((x) => x.userId));
      for (const [uid, wh] of whMap.entries()) {
        if (seenIds.has(uid)) continue;
        items.push({
          userId: uid,
          sandboxCallsTotal: 0,
          sandboxDisabledByAdmin: false,
          lastSandboxCallAtIso: null,
          webhookFailuresTotal: Number(wh.totalFailures || 0),
          webhooksPaused: Boolean(wh.webhooksPaused),
          webhooksPausedReasonBn: typeof wh.pausedReasonBn === 'string' ? wh.pausedReasonBn : null,
        });
      }

      res.json({ ok: true, items });
    } catch {
      res.status(500).json({
        ok: false,
        errorCode: 'SUMMARY_FAILED',
        message: 'স্যান্ডবক্স ও Webhook সারসংক্ষেপ লোড করা যায়নি।',
      });
    }
  });

  app.post('/api/admin/customers/:uid/sandbox-toggle', async (req, res) => {
    const actor = await requireAdminActorOrSend(req, res, firebaseConfig, getBackendService, {
      ownerOnly: true,
    });
    if (!actor) return;

    const targetUid = String(req.params.uid || '').trim();
    if (!/^[a-zA-Z0-9_-]{3,128}$/.test(targetUid)) {
      res.status(400).json({ ok: false, errorCode: 'INVALID_USER', message: 'সঠিক গ্রাহক ID দিন।' });
      return;
    }

    const disabled = Boolean(req.body?.disabled);
    const reasonCheck = validateMandatoryReason(req.body?.reason, 4);
    if (!reasonCheck.ok) {
      res.status(400).json({
        ok: false,
        errorCode: 'REASON_REQUIRED',
        message: reasonCheck.errorBn || 'কারণ লেখা আবশ্যক।',
      });
      return;
    }

    try {
      const { db } = await getBackendService();
      const userSnap = await getDoc(doc(db, 'users', targetUid));
      if (!userSnap.exists()) {
        res.status(404).json({ ok: false, errorCode: 'NOT_FOUND', message: 'গ্রাহক পাওয়া যায়নি।' });
        return;
      }
      const targetTenantId = normalizeTenantId(userSnap.data().tenantId);
      if (!evaluateTenantBoundary(actor.tenantId, targetTenantId).allowed) {
        await recordCrossTenantProbeAnd404(db, res, {
          actorUid: actor.uid,
          actorEmail: actor.email,
          actorTenantId: actor.tenantId,
          targetResource: `users/${targetUid}`,
          targetTenantId,
        });
        return;
      }

      await setDoc(
        doc(db, 'customerSandboxUsage', targetUid),
        {
          userId: targetUid,
          tenantId: targetTenantId,
          sandboxDisabledByAdmin: disabled,
          sandboxDisabledReasonBn: disabled ? reasonCheck.value : null,
          updatedAt: serverTimestamp(),
        },
        { merge: true }
      );

      await setDoc(doc(db, 'customerNotifications', randomDocId('notif')), {
        userId: targetUid,
        tenantId: targetTenantId,
        title: disabled ? 'স্যান্ডবক্স সুবিধা সাময়িকভাবে বন্ধ' : 'স্যান্ডবক্স সুবিধা পুনরায় চালু',
        message: disabled
          ? `অ্যাডমিন আপনার স্যান্ডবক্স টেস্ট সুবিধা বন্ধ করেছেন। কারণ: ${reasonCheck.value}`
          : `অ্যাডমিন আপনার স্যান্ডবক্স টেস্ট সুবিধা পুনরায় চালু করেছেন (${reasonCheck.value})।`,
        type: disabled ? 'warning' : 'info',
        read: false,
        createdAt: serverTimestamp(),
      });

      const targetName = String(userSnap.data().name || targetUid);
      await writeAdminAudit(db, {
        tenantId: actor.tenantId,
        category: 'customer',
        action: disabled ? 'sandbox_disabled' : 'sandbox_enabled',
        detailBn: disabled
          ? `${targetName}-এর স্যান্ডবক্স সুবিধা বন্ধ করা হয়েছে`
          : `${targetName}-এর স্যান্ডবক্স সুবিধা পুনরায় চালু করা হয়েছে`,
        reason: reasonCheck.value,
        targetId: targetUid,
        targetLabel: targetName,
        afterValue: disabled ? 'disabled' : 'enabled',
        actorRole: actor.isOwner ? 'owner' : 'staff',
        adminUid: actor.uid,
        adminName: actor.name,
        adminEmail: actor.email,
      });

      res.json({
        ok: true,
        sandboxDisabledByAdmin: disabled,
        message: disabled ? 'স্যান্ডবক্স বন্ধ করা হয়েছে।' : 'স্যান্ডবক্স পুনরায় চালু হয়েছে।',
      });
    } catch {
      res.status(500).json({
        ok: false,
        errorCode: 'SANDBOX_TOGGLE_FAILED',
        message: 'স্যান্ডবক্স অবস্থা পরিবর্তন করা যায়নি।',
      });
    }
  });

  app.post('/api/admin/customers/:uid/webhook-toggle', async (req, res) => {
    const actor = await requireAdminActorOrSend(req, res, firebaseConfig, getBackendService, {
      ownerOnly: true,
    });
    if (!actor) return;

    const targetUid = String(req.params.uid || '').trim();
    if (!/^[a-zA-Z0-9_-]{3,128}$/.test(targetUid)) {
      res.status(400).json({ ok: false, errorCode: 'INVALID_USER', message: 'সঠিক গ্রাহক ID দিন।' });
      return;
    }

    const paused = Boolean(req.body?.paused);
    const reasonCheck = validateMandatoryReason(req.body?.reason, 4);
    if (!reasonCheck.ok) {
      res.status(400).json({
        ok: false,
        errorCode: 'REASON_REQUIRED',
        message: reasonCheck.errorBn || 'কারণ লেখা আবশ্যক।',
      });
      return;
    }

    try {
      const { db } = await getBackendService();
      const userSnap = await getDoc(doc(db, 'users', targetUid));
      if (!userSnap.exists()) {
        res.status(404).json({ ok: false, errorCode: 'NOT_FOUND', message: 'গ্রাহক পাওয়া যায়নি।' });
        return;
      }
      const targetTenantId = normalizeTenantId(userSnap.data().tenantId);
      if (!evaluateTenantBoundary(actor.tenantId, targetTenantId).allowed) {
        await recordCrossTenantProbeAnd404(db, res, {
          actorUid: actor.uid,
          actorEmail: actor.email,
          actorTenantId: actor.tenantId,
          targetResource: `users/${targetUid}`,
          targetTenantId,
        });
        return;
      }

      const reasonBn = paused ? reasonCheck.value : null;
      await Promise.all([
        setDoc(
          doc(db, 'customerSandboxUsage', targetUid),
          {
            userId: targetUid,
            tenantId: targetTenantId,
            webhooksPaused: paused,
            pausedReasonBn: reasonBn,
            ...(paused ? {} : { consecutiveWebhookFailures: 0 }),
            updatedAt: serverTimestamp(),
          },
          { merge: true }
        ),
        setDoc(
          doc(db, 'customerWebhooks', targetUid),
          {
            userId: targetUid,
            tenantId: targetTenantId,
            webhooksPaused: paused,
            pausedReasonBn: reasonBn,
            ...(paused ? {} : { consecutiveFailures: 0 }),
            updatedAt: serverTimestamp(),
          },
          { merge: true }
        ),
      ]);

      await setDoc(doc(db, 'customerNotifications', randomDocId('notif')), {
        userId: targetUid,
        tenantId: targetTenantId,
        title: paused ? 'লাইভ ডেলিভারি Webhook স্থগিত' : 'লাইভ ডেলিভারি Webhook চালু',
        message: paused
          ? `অ্যাডমিন আপনার লাইভ Webhook স্থগিত করেছেন (${reasonCheck.value})। সমাধান করে "টেস্ট Webhook পাঠান" চাপলে স্বয়ংক্রিয়ভাবে চালু হবে।`
          : `অ্যাডমিন আপনার লাইভ Webhook পুনরায় চালু করেছেন (${reasonCheck.value})।`,
        type: paused ? 'warning' : 'info',
        read: false,
        createdAt: serverTimestamp(),
      });

      const targetName = String(userSnap.data().name || targetUid);
      await writeAdminAudit(db, {
        tenantId: actor.tenantId,
        category: 'customer',
        action: paused ? 'webhooks_paused' : 'webhooks_resumed',
        detailBn: paused
          ? `${targetName}-এর লাইভ Webhook স্থগিত করা হয়েছে`
          : `${targetName}-এর লাইভ Webhook পুনরায় চালু করা হয়েছে`,
        reason: reasonCheck.value,
        targetId: targetUid,
        targetLabel: targetName,
        afterValue: paused ? 'paused' : 'active',
        actorRole: actor.isOwner ? 'owner' : 'staff',
        adminUid: actor.uid,
        adminName: actor.name,
        adminEmail: actor.email,
      });

      res.json({
        ok: true,
        webhooksPaused: paused,
        message: paused ? 'লাইভ Webhook স্থগিত করা হয়েছে।' : 'লাইভ Webhook পুনরায় চালু হয়েছে।',
      });
    } catch {
      res.status(500).json({
        ok: false,
        errorCode: 'WEBHOOK_TOGGLE_FAILED',
        message: 'Webhook অবস্থা পরিবর্তন করা যায়নি।',
      });
    }
  });

  // ---------------------------------------------------------------------------
  // 5. PUBLIC DEVELOPER DOCS + OWNER-EDITABLE INTRO & DEVELOPER FAQS
  // ---------------------------------------------------------------------------
  app.get('/api/public/developer-docs', async (req, res) => {
    try {
      const [baseUrl, sec] = await Promise.all([
        resolveCanonicalBaseUrlForRequest(req, getBackendService),
        getLiveSecuritySettings(getBackendService),
      ]);

      let cms = DEFAULT_DEVELOPER_DOCS_CMS;
      let resolvedBaseUrl = baseUrl;
      try {
        const { db } = await getBackendService();
        const tenantCtx = await resolveRequestTenantContext(db, req);
        if (tenantCtx.notFoundSlug) {
          res.status(404).json({ ok: false, errorCode: 'TENANT_NOT_FOUND', message: 'প্রোভাইডার পাওয়া যায়নি।' });
          return;
        }
        const docsData = await getTenantSettingDoc(db, tenantCtx.tenantId, 'developerDocs');
        if (docsData) {
          cms = sanitizeDeveloperDocsCms(docsData);
        }
        if (tenantCtx.tenant?.boundDomain) {
          const secData = await getTenantSettingDoc(db, tenantCtx.tenantId, 'security');
          if (secData && typeof secData.canonicalUrl === 'string') {
            const safeCanonical = normalizeCanonicalUrl(secData.canonicalUrl);
            if (safeCanonical) {
              resolvedBaseUrl = safeCanonical;
            }
          }
        }
      } catch {
        // Keep DEFAULT_DEVELOPER_DOCS_CMS when Firestore rule or service auth is unavailable
      }

      res.json({
        ok: true,
        baseUrl: resolvedBaseUrl,
        endpoints: SENDX_API_ENDPOINTS,
        errors: SENDX_API_ERROR_CODES,
        testNumbers: SANDBOX_TEST_NUMBERS,
        rateLimits: {
          sendApiPerMinPerKey: sec.rateLimits.sendApiPerMinPerKey,
          sandboxApiPerMinPerKey: sec.rateLimits.sandboxApiPerMinPerKey ?? 20,
          sendApiPerMinPerIp: sec.rateLimits.sendApiPerMinPerIp,
        },
        cms,
      });
    } catch {
      res.status(500).json({
        ok: false,
        errorCode: 'DOCS_LOAD_FAILED',
        message: 'ডেভেলপার ডকুমেন্টেশন লোড করা যায়নি।',
      });
    }
  });

  app.post('/api/admin/developer-docs', async (req, res) => {
    const actor = await requireAdminActorOrSend(req, res, firebaseConfig, getBackendService, {
      ownerOnly: true,
    });
    if (!actor) return;

    try {
      const { db } = await getBackendService();
      const sanitized = sanitizeDeveloperDocsCms(req.body || {});
      await setTenantSettingDoc(db, actor.tenantId, 'developerDocs', {
        ...sanitized,
        updatedAt: serverTimestamp(),
      });

      await writeAdminAudit(db, {
        tenantId: actor.tenantId,
        category: 'branding',
        action: 'developer_docs_updated',
        detailBn: `ডেভেলপার ডক্স কন্টেন্ট আপডেট (${sanitized.faqs.length}টি FAQ)`,
        reason: 'মালিক কর্তৃক ডেভেলপার ডক্স আপডেট',
        targetId: actor.tenantId ? `tenant_${actor.tenantId}_developerDocs` : 'developerDocs',
        targetLabel: 'Developer Docs Intro & FAQs',
        afterValue: `${sanitized.faqs.length} FAQs`,
        actorRole: actor.isOwner ? 'owner' : 'staff',
        adminUid: actor.uid,
        adminName: actor.name,
        adminEmail: actor.email,
      });

      res.json({
        ok: true,
        cms: sanitized,
        message: 'ডেভেলপার ডকুমেন্টেশন সংরক্ষিত হয়েছে।',
      });
    } catch {
      res.status(500).json({
        ok: false,
        errorCode: 'DOCS_SAVE_FAILED',
        message: 'ডেভেলপার ডকুমেন্টেশন সংরক্ষণ করা যায়নি।',
      });
    }
  });
}
