import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export const EXPECTED_TEST_PROJECT_ID = 'sendx-bd-test';
export const FORBIDDEN_PRODUCTION_PROJECT_IDS = new Set([
  'sendxbd',
  'sendx-bd',
  'sendxbd-prod',
  'sendxbd-production',
]);

/**
 * Fail-closed guard: refuses ANY non-TEST or production service account.
 */
export function assertValidTestServiceAccount(sa) {
  if (!sa || typeof sa !== 'object') {
    throw new Error('Invalid service account JSON payload.');
  }
  const projectId = String(sa.project_id || '').trim();
  if (!projectId) {
    throw new Error('Service account JSON missing project_id.');
  }
  if (FORBIDDEN_PRODUCTION_PROJECT_IDS.has(projectId.toLowerCase())) {
    throw new Error(
      `REFUSED: Production project "${projectId}" cannot be seeded by TEST seed script.`
    );
  }
  if (projectId !== EXPECTED_TEST_PROJECT_ID) {
    throw new Error(
      `REFUSED: Expected project "${EXPECTED_TEST_PROJECT_ID}", got "${projectId}".`
    );
  }
  if (!sa.client_email || !sa.private_key) {
    throw new Error('Service account JSON missing client_email or private_key.');
  }
  return {
    projectId,
    clientEmail: String(sa.client_email),
    privateKey: String(sa.private_key),
  };
}

export function buildTestSeedDocuments(nowIso = new Date().toISOString()) {
  const ts = { __timestamp: nowIso };

  const plans = [
    {
      id: 'starter',
      name: 'Starter [TEST]',
      smsCount: 500,
      priceBdt: 149,
      isPopular: false,
      isActive: true,
      sortOrder: 1,
      tenantId: null,
      isTestSeed: true,
      environment: 'test',
      updatedAt: ts,
    },
    {
      id: 'growth',
      name: 'Growth [TEST]',
      smsCount: 2000,
      priceBdt: 499,
      isPopular: true,
      isActive: true,
      sortOrder: 2,
      tenantId: null,
      isTestSeed: true,
      environment: 'test',
      updatedAt: ts,
    },
    {
      id: 'business',
      name: 'Business [TEST]',
      smsCount: 5000,
      priceBdt: 999,
      isPopular: false,
      isActive: true,
      sortOrder: 3,
      tenantId: null,
      isTestSeed: true,
      environment: 'test',
      updatedAt: ts,
    },
  ];

  const rechargePackages = [
    {
      id: 'test_rpkg_250',
      name: '২৫০ SMS প্যাক [TEST]',
      smsCount: 250,
      priceBdt: 30,
      offerLabel: 'টেস্ট অফার',
      validityLabel: null,
      isPopular: false,
      isActive: true,
      sortOrder: 1,
      tenantId: null,
      isTestSeed: true,
      environment: 'test',
      createdAt: ts,
      updatedAt: ts,
    },
    {
      id: 'test_rpkg_1000',
      name: '১,০০০ SMS প্যাক [TEST]',
      smsCount: 1000,
      priceBdt: 110,
      offerLabel: 'টেস্ট জনপ্রিয়',
      validityLabel: null,
      isPopular: true,
      isActive: true,
      sortOrder: 2,
      tenantId: null,
      isTestSeed: true,
      environment: 'test',
      createdAt: ts,
      updatedAt: ts,
    },
  ];

  // Note: NEVER pre-seed `settings/bootstrap` so the first Super Admin login on TEST
  // creates settings/bootstrap + users/{uid} atomically per firestore.rules.
  const settings = {
    branding: {
      brandName: 'SendX BD',
      logoUrl: null,
      logoSavedAt: null,
      accentColor: '#0E6B5C',
      accentHover: '#0B564A',
      accentSoft: '#EEF6F4',
      supportPhone: '+880 1700-000000',
      supportEmail: 'test-support@sendxbd.com',
      minAppVersion: '',
      latestVersion: '',
      seoTitle: null,
      seoDescription: null,
      ogImageUrl: null,
      isTestSeed: true,
      environment: 'test',
      updatedAt: ts,
    },
    public: {
      contactPhone: '+880 1700-000000',
      contactWhatsapp: '+880 1700-000000',
      contactEmail: 'test-support@sendxbd.com',
      contactAddress: 'ঢাকা, বাংলাদেশ (Test Environment)',
      updatedAt: ts,
    },
    publicSite: {
      faqs: [
        {
          id: 'faq_how_it_works',
          question: 'এই SMS গেটওয়ে কীভাবে কাজ করে?',
          answer:
            'আপনার ওয়েবসাইট API Key ব্যবহার করে আমাদের সার্ভারে SMS অনুরোধ পাঠায়। বার্তাটি প্রথমে কিউতে "অপেক্ষমাণ" অবস্থায় থাকে এবং গেটওয়ে ফোনের আসল SIM কার্ডের মাধ্যমে গ্রাহকের মোবাইল নম্বরে পাঠানো হয়।',
        },
        {
          id: 'faq_sender_id',
          question: 'SMS কোন নম্বর থেকে যায় এবং ব্র্যান্ড নাম কি দেখানো যাবে?',
          answer:
            'সব SMS গেটওয়ে ফোনে থাকা সাধারণ বাংলাদেশী SIM নম্বর থেকে পাঠানো হয়। এখানে কোনো ব্র্যান্ড-নেম মাস্কিং (Masking) বা ভুয়া সেন্ডার আইডি নেই।',
        },
        {
          id: 'faq_speed',
          question: 'SMS যেতে কত সময় লাগে?',
          answer:
            'গেটওয়ে ফোন অনলাইন থাকলে সাধারণত কয়েক সেকেন্ডের মধ্যেই কিউ থেকে নিয়ে SMS পাঠানো শুরু হয়। OTP এবং জরুরি অ্যালার্ট সাধারণ ক্যাম্পেইনের আগে অগ্রাধিকার পায়।',
        },
        {
          id: 'faq_recharge',
          question: 'ব্যালেন্স শেষ হলে কীভাবে রিচার্জ করব?',
          answer:
            'ড্যাশবোর্ডের "প্ল্যান ও রিচার্জ" পেজ থেকে অথবা আপনার ওয়েবসাইটের জন্য তৈরি রিচার্জ লিংক থেকে PayVerify পেমেন্টের মাধ্যমে সরাসরি প্ল্যান বা কাস্টম টপ-আপ কিনতে পারবেন। পেমেন্ট নিশ্চিত হলেই ব্যালেন্স স্বয়ংক্রিয়ভাবে যোগ হয়।',
        },
        {
          id: 'faq_refund',
          question: 'কোনো SMS ব্যর্থ হলে কি টাকা বা SMS ফেরত পাওয়া যায়?',
          answer:
            'হ্যাঁ। গেটওয়ে ফোন থেকে কোনো SMS ব্যর্থ হিসেবে রিপোর্ট হলে অথবা দীর্ঘক্ষণ আটকে থেকে বাতিল হলে, সেই SMS-এর পার্ট স্বয়ংক্রিয়ভাবে আপনার ওয়ালেট ব্যালেন্সে ফেরত দেওয়া হয়।',
        },
      ],
      termsText:
        '১. এই প্ল্যাটফর্ম ব্যবহার করে শুধুমাত্র বৈধ ব্যবসায়িক নোটিফিকেশন, অর্ডার আপডেট, OTP এবং অনুমোদিত প্রচারণামূলক SMS পাঠানো যাবে।\n\n২. প্রতারণামূলক, স্প্যাম বা বাংলাদেশের প্রচলিত আইনবিরোধী কোনো বার্তা পাঠালে অ্যাকাউন্ট স্থগিত করা হতে পারে।\n\n৩. সব SMS গেটওয়ে ফোনের সাধারণ SIM নম্বর থেকে প্রেরিত হয়; কোনো মাস্কিং বা অনির্দিষ্ট ডেলিভারির মিথ্যা নিশ্চয়তা দেওয়া হয় না।\n\n৪. গ্রাহক তাঁর নিজস্ব API Key, Webhook Secret এবং অ্যাকাউন্ট পাসওয়ার্ড নিরাপদ রাখার জন্য দায়িত্বশীল।',
      privacyText:
        '১. আমরা শুধুমাত্র সেবা প্রদানের জন্য প্রয়োজনীয় তথ্য (নাম, ইমেইল, প্রাপকের নম্বর, বার্তার বিবরণ ও লেনদেন রেকর্ড) সংরক্ষণ করি।\n\n২. API Key, Webhook Secret এবং ডিভাইস কী একমুখী হ্যাশ বা সার্ভার-এনক্রিপ্টেড অবস্থায় সংরক্ষিত থাকে এবং ব্রাউজারে পুনরায় প্লেইনটেক্সট দেখানো হয় না।\n\n৩. আপনার কন্টাক্ট তালিকা এবং SMS ইতিহাস সম্পূর্ণ আপনার অ্যাকাউন্টের মধ্যে সীমাবদ্ধ — অন্য কোনো গ্রাহকের সাথে কখনোই শেয়ার বা বিক্রি করা হয় না।\n\n৪. আপনি যেকোনো সময় প্যানেল থেকে আপনার কন্টাক্ট, SMS ইতিহাস ও লেনদেনের CSV কপি ডাউনলোড করতে পারবেন।',
      refundText:
        '১. কোনো SMS গেটওয়ে ফোন থেকে পাঠানো ব্যর্থ হলে অথবা সময়মতো প্রসেস না হয়ে ব্যর্থ হলে, কাটা হওয়া SMS পার্ট স্বয়ংক্রিয়ভাবে আপনার ওয়ালেটে ফেরত দেওয়া হয়।\n\n২. সফলভাবে সম্পন্ন হওয়া পেমেন্টের SMS ব্যালেন্সের মেয়াদ প্ল্যান অনুযায়ী প্রযোজ্য থাকে। ভুলে অতিরিক্ত বা ভিন্ন পরিমাণ পেমেন্ট হলে অ্যাডমিন যাচাইপূর্বক সমন্বয় করে দেবেন।\n\n৩. যেকোনো রিফান্ড বা পেমেন্ট সংক্রান্ত সহায়তার জন্য ফুটারে প্রদত্ত সাপোর্ট ফোন বা ইমেইলে যোগাযোগ করুন।',
      isTestSeed: true,
      environment: 'test',
      updatedAt: ts,
    },
    edition: {
      mode: 'provider',
      ownerUid: null,
      updatedBy: 'test-seed',
      isTestSeed: true,
      environment: 'test',
      updatedAt: ts,
    },
    security: {
      maxFailedAttempts: 5,
      lockoutMinutes: 15,
      merchantIdleTimeoutHours: 168,
      adminIdleTimeoutHours: 24,
      rateLimits: {
        authPerMinPerIp: 15,
        rechargePerMinPerIp: 25,
        sendApiPerMinPerKey: 60,
        sandboxApiPerMinPerKey: 20,
        sendApiPerMinPerIp: 120,
        gatewayPerMinPerDevice: 90,
        licencePerMinPerIp: 20,
        supportTicketPerHourPerUser: 10,
      },
      captchaEnabled: false,
      captchaSiteKey: '',
      captchaSecretConfigured: false,
      captchaSecretMasked: '',
      backupReminderInterval: 'weekly',
      canonicalUrl: 'https://sendx-bd-test.web.app',
      canonicalUrlLocked: false,
      checklistHiddenWhenComplete: false,
      isTestSeed: true,
      environment: 'test',
      updatedAt: ts,
    },
    maintenance: {
      enabled: false,
      messageBn: 'সিস্টেম রক্ষণাবেক্ষণের কাজ চলছে। কিছুক্ষণ পর আবার চেষ্টা করুন।',
      messageEn: 'Scheduled system maintenance is in progress. Please try again shortly.',
      estimatedEndIso: null,
      plannedBannerActive: false,
      plannedBannerBn: '',
      plannedBannerEn: '',
      statusPagePublished: true,
      isTestSeed: true,
      environment: 'test',
      updatedAt: ts,
    },
    simAlerts: {
      thresholdHigh: 200,
      thresholdMedium: 100,
      thresholdLow: 50,
      hardStopOnEmptyStock: true,
      updatedAt: ts,
    },
    paymentPublic: {
      topUpRateBdt: 0.4,
      minTopUpSms: 50,
      payverifyConfigured: false,
      payverifyConnected: false,
      lastTestOk: null,
      lastTestedAt: null,
      lastTestMessageBn: null,
      paymentMethods: ['bKash', 'Nagad', 'Rocket'],
      isTestSeed: true,
      environment: 'test',
      updatedAt: ts,
    },
  };

  return { plans, rechargePackages, settings };
}

export function toFirestoreValue(value) {
  if (value === null || value === undefined) {
    return { nullValue: null };
  }
  if (typeof value === 'boolean') {
    return { booleanValue: value };
  }
  if (typeof value === 'number') {
    if (Number.isInteger(value)) {
      return { integerValue: String(value) };
    }
    return { doubleValue: value };
  }
  if (typeof value === 'string') {
    return { stringValue: value };
  }
  if (Array.isArray(value)) {
    return { arrayValue: { values: value.map((item) => toFirestoreValue(item)) } };
  }
  if (typeof value === 'object') {
    if (typeof value.__timestamp === 'string') {
      return { timestampValue: value.__timestamp };
    }
    const fields = {};
    for (const [k, v] of Object.entries(value)) {
      if (v !== undefined) {
        fields[k] = toFirestoreValue(v);
      }
    }
    return { mapValue: { fields } };
  }
  return { stringValue: String(value) };
}

export function toFirestoreDocumentFields(obj) {
  const fields = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v !== undefined) {
      fields[k] = toFirestoreValue(v);
    }
  }
  return { fields };
}

function base64UrlEncode(input) {
  return Buffer.from(input)
    .toString('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
}

async function fetchGoogleAccessToken(clientEmail, privateKey) {
  const nowSec = Math.floor(Date.now() / 1000);
  const header = base64UrlEncode(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claimSet = base64UrlEncode(
    JSON.stringify({
      iss: clientEmail,
      scope: 'https://www.googleapis.com/auth/datastore',
      aud: 'https://oauth2.googleapis.com/token',
      iat: nowSec,
      exp: nowSec + 3600,
    })
  );
  const unsignedJwt = `${header}.${claimSet}`;
  const signer = crypto.createSign('RSA-SHA256');
  signer.update(unsignedJwt);
  const signature = base64UrlEncode(signer.sign(privateKey));
  const assertion = `${unsignedJwt}.${signature}`;

  const body = new URLSearchParams({
    grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
    assertion,
  });

  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
  });
  const json = await res.json();
  if (!res.ok || !json.access_token) {
    throw new Error(
      `Failed to mint OAuth2 token: ${res.status} ${JSON.stringify(json)}`
    );
  }
  return json.access_token;
}

async function listCollectionDocs(baseUrl, accessToken, collectionName) {
  const res = await fetch(`${baseUrl}/${collectionName}?pageSize=5`, {
    method: 'GET',
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (!res.ok) {
    const errText = await res.text();
    throw new Error(
      `Failed to list collection "${collectionName}": ${res.status} ${errText}`
    );
  }
  const data = await res.json();
  return Array.isArray(data.documents) ? data.documents : [];
}

async function createDocumentIfMissing(
  baseUrl,
  accessToken,
  docPath,
  payloadObj
) {
  const url = `${baseUrl}/${docPath}?currentDocument.exists=false`;
  const res = await fetch(url, {
    method: 'PATCH',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(toFirestoreDocumentFields(payloadObj)),
  });

  if (res.ok) {
    return 'created';
  }
  const errText = await res.text();
  if (
    res.status === 409 ||
    (res.status === 400 && errText.includes('ALREADY_EXISTS')) ||
    errText.includes('FAILED_PRECONDITION') ||
    errText.includes('already exists')
  ) {
    return 'skipped';
  }
  throw new Error(`Failed to seed "${docPath}": ${res.status} ${errText}`);
}

function loadServiceAccountFromEnvOrArgs() {
  const credFlagIdx = process.argv.indexOf('--credentials');
  const filePath =
    (credFlagIdx >= 0 && process.argv[credFlagIdx + 1]) ||
    process.env.GOOGLE_APPLICATION_CREDENTIALS ||
    '';

  if (filePath.trim()) {
    const resolved = path.resolve(filePath.trim());
    return JSON.parse(fs.readFileSync(resolved, 'utf8'));
  }

  if (process.env.FIREBASE_SERVICE_ACCOUNT_TEST) {
    return JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT_TEST);
  }

  throw new Error(
    'Missing credentials: set GOOGLE_APPLICATION_CREDENTIALS or FIREBASE_SERVICE_ACCOUNT_TEST.'
  );
}

export async function runSeedTestFirestore() {
  const rawSa = loadServiceAccountFromEnvOrArgs();
  const { projectId, clientEmail, privateKey } =
    assertValidTestServiceAccount(rawSa);

  const accessToken = await fetchGoogleAccessToken(clientEmail, privateKey);
  const baseUrl = `https://firestore.googleapis.com/v1/projects/${projectId}/databases/(default)/documents`;
  const { plans, rechargePackages, settings } = buildTestSeedDocuments();

  const existingPlans = await listCollectionDocs(baseUrl, accessToken, 'plans');
  let seededPlans = 0;
  if (existingPlans.length === 0) {
    for (const plan of plans) {
      const outcome = await createDocumentIfMissing(
        baseUrl,
        accessToken,
        `plans/${plan.id}`,
        plan
      );
      if (outcome === 'created') seededPlans += 1;
    }
  }

  const existingPkgs = await listCollectionDocs(
    baseUrl,
    accessToken,
    'rechargePackages'
  );
  let seededPkgs = 0;
  if (existingPkgs.length === 0) {
    for (const pkg of rechargePackages) {
      const outcome = await createDocumentIfMissing(
        baseUrl,
        accessToken,
        `rechargePackages/${pkg.id}`,
        pkg
      );
      if (outcome === 'created') seededPkgs += 1;
    }
  }

  let seededSettings = 0;
  for (const [docId, docPayload] of Object.entries(settings)) {
    const outcome = await createDocumentIfMissing(
      baseUrl,
      accessToken,
      `settings/${docId}`,
      docPayload
    );
    if (outcome === 'created') seededSettings += 1;
  }

  console.log(
    `[seed-test-firestore] project=${projectId} plans_created=${seededPlans} packages_created=${seededPkgs} settings_created=${seededSettings}`
  );
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href
) {
  runSeedTestFirestore().catch((err) => {
    console.error('[seed-test-firestore] ERROR:', err);
    process.exit(1);
  });
}
