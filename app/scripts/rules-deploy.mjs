/**
 * KON10 — Deploy Firestore + Storage security rules, then verify.
 *
 *   npm run rules:deploy
 *
 * Steps: deploy via firebase CLI → record the local rules hashes as the
 * "deployed" stamp → run the full rules-check audit so a bad or partial
 * deploy fails loudly right here instead of on a customer's phone.
 * Requires: firebase CLI logged in (`firebase login`) and .firebaserc
 * pointing at the right project.
 */
import { spawnSync } from 'node:child_process';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const APP = join(dirname(fileURLToPath(import.meta.url)), '..');
const run = (cmd, args) => {
  const r = spawnSync(cmd, args, { cwd: APP, stdio: 'inherit' });
  return r.status ?? 1;
};

console.log('▶ deploying firestore + storage rules…');
if (run('firebase', ['deploy', '--only', 'firestore:rules,storage']) !== 0) {
  console.error('✗ firebase deploy failed — stamp NOT updated');
  process.exit(1);
}

console.log('\n▶ recording deploy stamp…');
if (run('node', ['scripts/rules-check.mjs', '--write-stamp']) !== 0) process.exit(1);

console.log('\n▶ verifying deployed behavior…');
process.exit(run('node', ['scripts/rules-check.mjs']));
