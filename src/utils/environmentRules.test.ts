import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {
  canAutoSeedTestData,
  DEFAULT_PRODUCTION_WORKER_URL,
  formatEnvironmentDocumentTitle,
  getEnvironmentPortalAppName,
  isEnvironmentHeaderMismatch,
  isLocalOrPreviewHostname,
  isPurchaseEnvironmentMismatch,
  normalizeHostname,
  parseExtraProductionHostnames,
  resolveEnvironmentApiBaseUrls,
  resolveEnvironmentFromHostname,
  resolveServerEnvironment,
  selectDualFirebaseConfig,
  shouldAttachEnvHeader,
  TEST_SEED_PLANS,
  TEST_SEED_RECHARGE_PACKAGES,
  validateFirebaseWebConfig,
  type AppFirebaseWebConfig,
} from './environmentRules';

const SAMPLE_PROD_CONFIG: AppFirebaseWebConfig = {
  apiKey: 'AIzaSyProdRealKey1234567890',
  authDomain: 'sendxbd.firebaseapp.com',
  projectId: 'sendxbd',
  storageBucket: 'sendxbd.firebasestorage.app',
  messagingSenderId: '323613703920',
  appId: '1:323613703920:web:1017879f28b47c7d338c35',
};

const SAMPLE_TEST_CONFIG: AppFirebaseWebConfig = {
  apiKey: 'AIzaSyTestRealKey0987654321',
  authDomain: 'sendx-bd-test.firebaseapp.com',
  projectId: 'sendx-bd-test',
  storageBucket: 'sendx-bd-test.firebasestorage.app',
  messagingSenderId: '314778636995',
  appId: '1:314778636995:web:f3bc501210cd903576c876',
};

test('hostname strictly resolves production allowlist and fail-safes all other hosts to test', () => {
  assert.equal(resolveEnvironmentFromHostname('sendxbd.web.app'), 'production');
  assert.equal(resolveEnvironmentFromHostname('SENDXBD.WEB.APP'), 'production');
  assert.equal(resolveEnvironmentFromHostname('sendxbd.firebaseapp.com'), 'production');
  assert.equal(resolveEnvironmentFromHostname('https://sendxbd.web.app/login'), 'production');

  // Test hosts, local, preview, unknown, empty, and spoofed substrings MUST fail-safe to 'test'
  assert.equal(resolveEnvironmentFromHostname('sendx-bd-test.web.app'), 'test');
  assert.equal(resolveEnvironmentFromHostname('sendx-bd-test.firebaseapp.com'), 'test');
  assert.equal(resolveEnvironmentFromHostname('sendxbd-test.web.app'), 'test');
  assert.equal(resolveEnvironmentFromHostname('localhost'), 'test');
  assert.equal(resolveEnvironmentFromHostname('localhost:3000'), 'test');
  assert.equal(resolveEnvironmentFromHostname('127.0.0.1'), 'test');
  assert.equal(resolveEnvironmentFromHostname('ais-dev-abc123.us-west1.run.app'), 'test');
  assert.equal(resolveEnvironmentFromHostname('sendxbd.web.app.evil.com'), 'test');
  assert.equal(resolveEnvironmentFromHostname('evil-sendxbd.web.app'), 'test');
  assert.equal(resolveEnvironmentFromHostname(''), 'test');
  assert.equal(resolveEnvironmentFromHostname(null), 'test');

  // Optional custom production domain via env
  assert.equal(
    resolveEnvironmentFromHostname('app.sendxbd.com', 'app.sendxbd.com, sms.sendxbd.com'),
    'production'
  );
  assert.equal(
    resolveEnvironmentFromHostname('test.sendxbd.com', 'app.sendxbd.com, *.sendxbd.com'),
    'test'
  );
  assert.deepEqual(parseExtraProductionHostnames('app.sendxbd.com, *.bad.com, https://www.sendxbd.com/'), [
    'app.sendxbd.com',
    'www.sendxbd.com',
  ]);
  assert.equal(normalizeHostname('https://SendXBD.Web.App:443/admin'), 'sendxbd.web.app');
});

test('server environment resolves explicitly or from APP_URL with fail-safe to test', () => {
  assert.equal(resolveServerEnvironment({ explicitEnv: 'production' }), 'production');
  assert.equal(resolveServerEnvironment({ explicitEnv: 'test', appUrl: 'https://sendxbd.web.app' }), 'test');
  assert.equal(resolveServerEnvironment({ appUrl: 'https://sendxbd.web.app' }), 'production');
  assert.equal(resolveServerEnvironment({ appUrl: 'https://sendx-bd-test.web.app' }), 'test');
  assert.equal(resolveServerEnvironment({ appUrl: 'MY_APP_URL' }), 'test');
  assert.equal(resolveServerEnvironment({}), 'test');
});

test('dual Firebase config selector isolates production and test projects strictly', () => {
  // Production always uses prodConfig and never touches testConfig
  const prodSel = selectDualFirebaseConfig({
    env: 'production',
    prodConfig: SAMPLE_PROD_CONFIG,
    testConfig: SAMPLE_TEST_CONFIG,
  });
  assert.equal(prodSel.env, 'production');
  assert.equal(prodSel.config.projectId, 'sendxbd');
  assert.equal(prodSel.isIsolated, true);
  assert.equal(canAutoSeedTestData(prodSel), false);

  // Test with valid distinct testConfig uses sendx-bd-test exclusively
  const testSel = selectDualFirebaseConfig({
    env: 'test',
    prodConfig: SAMPLE_PROD_CONFIG,
    testConfig: SAMPLE_TEST_CONFIG,
  });
  assert.equal(testSel.env, 'test');
  assert.equal(testSel.config.projectId, 'sendx-bd-test');
  assert.equal(testSel.isTestProjectConfigured, true);
  assert.equal(testSel.isIsolated, true);
  assert.equal(testSel.warningReasonBn, null);
  assert.equal(canAutoSeedTestData(testSel), true);

  // Test with empty/placeholder config refuses test auto-seeding
  const missingSel = selectDualFirebaseConfig({
    env: 'test',
    prodConfig: SAMPLE_PROD_CONFIG,
    testConfig: { apiKey: '', projectId: '' },
  });
  assert.equal(missingSel.isTestProjectConfigured, false);
  assert.equal(missingSel.isIsolated, false);
  assert.ok(missingSel.warningReasonBn);
  assert.equal(canAutoSeedTestData(missingSel), false);

  // Test accidentally reusing production projectId 'sendxbd' is blocked from isolation/seeding
  const sameProjectSel = selectDualFirebaseConfig({
    env: 'test',
    prodConfig: SAMPLE_PROD_CONFIG,
    testConfig: { ...SAMPLE_TEST_CONFIG, projectId: 'sendxbd' },
  });
  assert.equal(sameProjectSel.isTestProjectConfigured, false);
  assert.equal(sameProjectSel.isIsolated, false);
  assert.equal(canAutoSeedTestData(sameProjectSel), false);

  // Placeholder validation rejects placeholder tokens
  assert.equal(
    validateFirebaseWebConfig({ ...SAMPLE_TEST_CONFIG, apiKey: 'YOUR_TEST_API_KEY' }),
    false
  );
  assert.equal(validateFirebaseWebConfig(SAMPLE_TEST_CONFIG), true);
});

test('document title adds single [TEST] prefix in test and leaves production untouched', () => {
  assert.equal(
    formatEnvironmentDocumentTitle('SendX BD — বাংলাদেশের Bulk SMS গেটওয়ে', 'production'),
    'SendX BD — বাংলাদেশের Bulk SMS গেটওয়ে'
  );
  assert.equal(
    formatEnvironmentDocumentTitle('[TEST] SendX BD — বাংলাদেশের Bulk SMS গেটওয়ে', 'production'),
    'SendX BD — বাংলাদেশের Bulk SMS গেটওয়ে'
  );
  assert.equal(
    formatEnvironmentDocumentTitle('SendX BD — বাংলাদেশের Bulk SMS গেটওয়ে', 'test'),
    '[TEST] SendX BD — বাংলাদেশের Bulk SMS গেটওয়ে'
  );
  // Never duplicates [TEST]
  assert.equal(
    formatEnvironmentDocumentTitle('[TEST] SendX BD — ড্যাশবোর্ড', 'test'),
    '[TEST] SendX BD — ড্যাশবোর্ড'
  );
});

test('API base URL resolution prevents TEST from falling back to production Worker', () => {
  // Production uses production worker default
  const prodUrls = resolveEnvironmentApiBaseUrls({
    env: 'production',
    isBrowser: true,
    hostname: 'sendxbd.web.app',
  });
  assert.deepEqual(prodUrls, [DEFAULT_PRODUCTION_WORKER_URL]);

  // Test with explicit TEST Worker uses ONLY TEST Worker
  const testExplicit = resolveEnvironmentApiBaseUrls({
    env: 'test',
    isBrowser: true,
    hostname: 'sendx-bd-test.web.app',
    testApiBaseUrls: ['https://sendx-bd-test.example.workers.dev'],
  });
  assert.deepEqual(testExplicit, ['https://sendx-bd-test.example.workers.dev']);

  // Test on local/preview Express without TEST Worker uses same-origin '' (never prod Worker)
  const testLocal = resolveEnvironmentApiBaseUrls({
    env: 'test',
    isBrowser: true,
    hostname: 'localhost',
    genericApiBaseUrls: [DEFAULT_PRODUCTION_WORKER_URL],
  });
  assert.deepEqual(testLocal, ['']);
  assert.equal(isLocalOrPreviewHostname('ais-dev-123.us-west1.run.app'), true);
  assert.equal(isLocalOrPreviewHostname('sendx-bd-test.web.app'), false);

  // Test on static test hosting without TEST Worker fails closed (never falls back to prod Worker)
  const testStaticUnconfigured = resolveEnvironmentApiBaseUrls({
    env: 'test',
    isBrowser: true,
    hostname: 'sendx-bd-test.web.app',
    genericApiBaseUrls: [DEFAULT_PRODUCTION_WORKER_URL],
  });
  assert.deepEqual(testStaticUnconfigured, []);
});

test('repository firebase-test-config.json matches sendx-bd-test and stays isolated from sendxbd', () => {
  const raw = JSON.parse(
    fs.readFileSync(path.resolve(process.cwd(), 'firebase-test-config.json'), 'utf8')
  ) as AppFirebaseWebConfig;
  assert.equal(raw.projectId, 'sendx-bd-test');
  assert.equal(raw.authDomain, 'sendx-bd-test.firebaseapp.com');
  assert.equal(raw.storageBucket, 'sendx-bd-test.firebasestorage.app');
  assert.equal(validateFirebaseWebConfig(raw), true);

  const selectedTest = selectDualFirebaseConfig({
    env: resolveEnvironmentFromHostname('sendx-bd-test.web.app'),
    prodConfig: SAMPLE_PROD_CONFIG,
    testConfig: raw,
  });
  assert.equal(selectedTest.env, 'test');
  assert.equal(selectedTest.config.projectId, 'sendx-bd-test');
  assert.equal(selectedTest.isTestProjectConfigured, true);
  assert.equal(selectedTest.isIsolated, true);
  assert.equal(canAutoSeedTestData(selectedTest), true);

  const selectedProd = selectDualFirebaseConfig({
    env: resolveEnvironmentFromHostname('sendxbd.web.app'),
    prodConfig: SAMPLE_PROD_CONFIG,
    testConfig: raw,
  });
  assert.equal(selectedProd.env, 'production');
  assert.equal(selectedProd.config.projectId, 'sendxbd');
  assert.equal(canAutoSeedTestData(selectedProd), false);
});

test('cross-environment headers, purchases, portal app names, and test seed fixtures enforce isolation', () => {
  assert.equal(isEnvironmentHeaderMismatch('production', 'test'), true);
  assert.equal(isEnvironmentHeaderMismatch('test', 'production'), true);
  assert.equal(isEnvironmentHeaderMismatch('production', 'production'), false);
  assert.equal(isEnvironmentHeaderMismatch('test', 'test'), false);
  assert.equal(isEnvironmentHeaderMismatch('production', null), false);

  assert.equal(isPurchaseEnvironmentMismatch('production', 'test'), true);
  assert.equal(isPurchaseEnvironmentMismatch('test', 'production'), true);
  assert.equal(isPurchaseEnvironmentMismatch('production', 'production'), false);
  assert.equal(isPurchaseEnvironmentMismatch('production', undefined), false);

  // Portal app names: production keeps legacy names untouched, test gets -test suffix
  assert.equal(getEnvironmentPortalAppName('sendx-merchant', 'production'), 'sendx-merchant');
  assert.equal(getEnvironmentPortalAppName('sendx-admin', 'production'), 'sendx-admin');
  assert.equal(getEnvironmentPortalAppName('sendx-merchant', 'test'), 'sendx-merchant-test');
  assert.equal(getEnvironmentPortalAppName('sendx-admin', 'test'), 'sendx-admin-test');

  // Test seed fixtures are clearly marked as test data
  assert.equal(TEST_SEED_PLANS.length, 3);
  for (const plan of TEST_SEED_PLANS) {
    assert.ok(plan.name.includes('[TEST]'));
    assert.equal(plan.isTestSeed, true);
    assert.equal(plan.environment, 'test');
  }
  assert.ok(TEST_SEED_RECHARGE_PACKAGES.length >= 2);
  for (const pkg of TEST_SEED_RECHARGE_PACKAGES) {
    assert.ok(pkg.name.includes('[TEST]'));
    assert.equal(pkg.isTestSeed, true);
    assert.equal(pkg.environment, 'test');
  }
});

test('shouldAttachEnvHeader skips cross-origin Workers to prevent CORS preflight failures and attaches only same-origin', () => {
  // Production site calling production Cloudflare Worker: MUST NOT attach X-SendX-Env
  assert.equal(
    shouldAttachEnvHeader(
      'https://sendxbd.sadikulislam45974.workers.dev/api/auth/login-precheck',
      true,
      'https://sendxbd.web.app'
    ),
    false
  );
  // Test site calling dedicated Test Worker: MUST NOT attach X-SendX-Env cross-origin
  assert.equal(
    shouldAttachEnvHeader(
      'https://sendx-bd-test.example.workers.dev/api/auth/login-precheck',
      true,
      'https://sendx-bd-test.web.app'
    ),
    false
  );
  // Same-origin relative '/api/*' and matching origin: attaches X-SendX-Env
  assert.equal(shouldAttachEnvHeader('/api/auth/login-precheck', true, 'https://sendxbd.web.app'), true);
  assert.equal(
    shouldAttachEnvHeader('http://localhost:3000/api/auth/login-precheck', true, 'http://localhost:3000'),
    true
  );
});

test('GitHub workflows and Firebase CLI config enforce TEST auto-deploy and manual-only PRODUCTION deploy', () => {
  const root = process.cwd();
  const testWorkflow = fs.readFileSync(
    path.resolve(root, '.github/workflows/deploy-test.yml'),
    'utf8'
  );
  const prodWorkflow = fs.readFileSync(
    path.resolve(root, '.github/workflows/firebase-hosting-deploy.yml'),
    'utf8'
  );
  const firebaserc = JSON.parse(
    fs.readFileSync(path.resolve(root, '.firebaserc'), 'utf8')
  ) as {
    projects: Record<string, string>;
    targets: Record<string, { hosting?: Record<string, string[]> }>;
  };
  const firebaseJson = JSON.parse(
    fs.readFileSync(path.resolve(root, 'firebase.json'), 'utf8')
  ) as { hosting?: { target?: string; public?: string } };

  // TEST workflow: push to main + workflow_dispatch -> sendx-bd-test + FIREBASE_SERVICE_ACCOUNT_TEST
  assert.match(testWorkflow, /^name:\s*Deploy SendX BD TEST/m);
  assert.match(testWorkflow, /\bpush:\s*\n\s*branches:\s*\n\s*-\s*main\b/);
  assert.match(testWorkflow, /\bworkflow_dispatch:/);
  assert.ok(testWorkflow.includes('secrets.FIREBASE_SERVICE_ACCOUNT_TEST'));
  assert.ok(testWorkflow.includes('--project sendx-bd-test'));
  assert.equal(testWorkflow.includes('FIREBASE_SERVICE_ACCOUNT_SENDXBD'), false);
  assert.equal(testWorkflow.includes('--project sendxbd'), false);

  // PRODUCTION workflow: manual workflow_dispatch ONLY (NO push trigger) -> sendxbd
  assert.match(prodWorkflow, /\bworkflow_dispatch:/);
  assert.equal(/\bpush:\s/m.test(prodWorkflow), false);
  assert.ok(prodWorkflow.includes('secrets.FIREBASE_SERVICE_ACCOUNT_SENDXBD'));
  assert.ok(prodWorkflow.includes('--project sendxbd'));

  // .firebaserc + firebase.json support both projects cleanly
  assert.equal(firebaserc.projects.default, 'sendxbd');
  assert.equal(firebaserc.projects.production, 'sendxbd');
  assert.equal(firebaserc.projects.test, 'sendx-bd-test');
  assert.equal(firebaseJson.hosting?.target, 'app');
  assert.deepEqual(firebaserc.targets.sendxbd.hosting?.app, ['sendxbd']);
  assert.deepEqual(firebaserc.targets['sendx-bd-test'].hosting?.app, ['sendx-bd-test']);
});
