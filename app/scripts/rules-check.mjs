/**
 * KON10 — Firebase rules sync & behavior audit.
 *
 * Why this exists: the site silently falls back to seed content when a
 * collection read is denied (listManaged catch → []). Once, the deployed
 * Firestore rules drifted from firestore.rules in this repo and the whole
 * public site (portfolio, catalog, templates) broke for anonymous visitors
 * while looking perfectly fine on the admin's machine.
 *
 * Two layers of protection:
 *   1. DRIFT CHECK — sha256 of local firestore.rules / storage.rules vs the
 *      stamp recorded by `npm run rules:deploy`. Catches "edited the rules
 *      but never deployed them".
 *   2. BEHAVIOR PROBE — anonymous REST reads against the LIVE project:
 *      every public collection must return 200, every protected collection
 *      must return 403. Catches console edits, stale deploys, and any rule
 *      regression that byte-diffing alone would miss.
 *
 * Usage:
 *   node scripts/rules-check.mjs              # audit (exit 1 on failure)
 *   node scripts/rules-check.mjs --write-stamp # record current rules as deployed
 */
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const APP = join(dirname(fileURLToPath(import.meta.url)), '..');
const STAMP = join(APP, '.rules-deploy-stamp.json');

/* ---------- env (never printed) ---------- */
function readEnv() {
  const out = {};
  for (const name of ['.env', '.env.local']) {
    const p = join(APP, name);
    if (!existsSync(p)) continue;
    for (const line of readFileSync(p, 'utf8').split('\n')) {
      const m = line.match(/^\s*(VITE_[A-Z0-9_]+)\s*=\s*(.*)\s*$/);
      if (m && !out[m[1]]) out[m[1]] = m[2].replace(/^["']|["']$/g, '');
    }
  }
  return out;
}
const env = readEnv();
const PROJECT = env.VITE_FIREBASE_PROJECT_ID;
const API_KEY = env.VITE_FIREBASE_API_KEY;

let passed = 0, failed = 0;
const ok = (name, cond, detail = '') => {
  if (cond) { passed++; console.log(`  ✓ ${name}`); }
  else { failed++; console.log(`  ✗ ${name} ${detail}`); }
};

/* ---------- 1. drift check ---------- */
const sha = (f) => createHash('sha256').update(readFileSync(join(APP, f))).digest('hex');
const current = { 'firestore.rules': sha('firestore.rules'), 'storage.rules': sha('storage.rules') };

if (process.argv.includes('--write-stamp')) {
  writeFileSync(STAMP, JSON.stringify({ deployedAt: new Date().toISOString(), hashes: current }, null, 2) + '\n');
  console.log(`stamp written → .rules-deploy-stamp.json (${new Date().toISOString()})`);
  process.exit(0);
}

console.log('\n[1] Local-vs-deployed drift (stamp comparison)');
if (!existsSync(STAMP)) {
  failed++;
  console.log('  ✗ no deploy stamp found — run `npm run rules:deploy` to deploy rules and record the baseline');
} else {
  const stamp = JSON.parse(readFileSync(STAMP, 'utf8'));
  for (const f of Object.keys(current)) {
    ok(`${f} unchanged since last deploy`, stamp.hashes?.[f] === current[f],
      '(edited locally but not deployed — run npm run rules:deploy)');
  }
  console.log(`  · stamp from ${stamp.deployedAt}`);
}

/* ---------- 2. behavior probe (anonymous, live project) ---------- */
console.log('\n[2] Live anonymous-read behavior probe');
if (!PROJECT || !API_KEY) {
  failed++;
  console.log('  ✗ VITE_FIREBASE_PROJECT_ID / VITE_FIREBASE_API_KEY missing from .env — cannot probe');
  finish();
}

// Collections the PUBLIC site must be able to read (match `allow read: if true`
// blocks in firestore.rules). If any of these 403s, visitors see empty sections.
const PUBLIC = [
  'portfolio', 'testimonials', 'faqs', 'promos', 'services',
  'designCategories', 'designServices', 'designSizes', 'designOptions', 'designPackages',
  'templates', 'templateCategories', 'templateBundles', 'templateReviews',
  'websiteAddons', 'websiteAddonCategories', 'agencyServices',
  'settings', 'serviceOverrides',
];
// Collections that must NEVER be anonymously listable (PII / money / private).
const PROTECTED_LIST = [
  'orders', 'leads', 'mail', 'profiles', 'orderRefs',
  'intakes', 'customerDesigns', 'userUploads', 'downloadRecords', 'designAudit',
  'docAccess', 'paymentLinks',
  'meetings', 'call_history',
  'financePayments', 'financeTaxRates', 'financeDocSequences', 'financeClients', 'financeAuditLog', 'financeDocuments',
  'analytics_sessions', 'analytics_events', 'analytics_page_views',
];

async function probe(coll) {
  const url = `https://firestore.googleapis.com/v1/projects/${PROJECT}/databases/(default)/documents/${coll}?key=${API_KEY}&pageSize=1`;
  try {
    const r = await fetch(url);
    return r.status;
  } catch (e) {
    return `network error: ${e.message}`;
  }
}

for (const coll of PUBLIC) {
  const status = await probe(coll);
  ok(`public   ${coll} readable anonymously`, status === 200, `→ got ${status} (deployed rules out of sync? run npm run rules:deploy)`);
}
for (const coll of PROTECTED_LIST) {
  const status = await probe(coll);
  ok(`protected ${coll} rejects anonymous list`, status === 403, `→ got ${status} (SECURITY: check firestore.rules in console)`);
}

function finish() {
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}
finish();
