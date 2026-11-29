// Regression: a stale GITHUB_PAT (401) must not stop release sync; errors are recorded, not swallowed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { syncReleasesFromGitHub } from '../functions/lib/releases.mjs';

function fakeDb() {
  const rows = new Map(); const cfg = new Map();
  return { rows, cfg, prepare(sql) { return { bind(...a) { return {
    async run() {
      if (sql.includes('INSERT INTO app_releases')) rows.set(a[0], a);
      else if (sql.includes('INSERT INTO programme_config')) cfg.set(sql.match(/'([a-z_]+)'/)[1], a[0]);
      return {};
    }, async first() { return null; }, async all() { return { results: [] }; } }; },
    async all() { return { results: [] }; }, async first() { return null; } }; } };
}
const rel = (n) => ({ tag_name: `v${n}`, prerelease: true, draft: false, assets: [{ name: `f-v${n}.apk`, browser_download_url: `https://x/${n}.apk`, size: 1 }] });

test('invalid token falls back to anonymous and inserts v41..v48', async () => {
  const calls = [];
  globalThis.fetch = async (url, o) => { calls.push(!!o?.headers?.Authorization);
    if (o?.headers?.Authorization) return { ok: false, status: 401, json: async () => ({}) };
    return { ok: true, status: 200, json: async () => [48, 47, 41].map(rel) }; };
  const DB = fakeDb();
  await syncReleasesFromGitHub({ DB, GITHUB_PAT: 'expired' }, { force: true });
  assert.deepEqual([...DB.rows.keys()].sort(), [41, 47, 48]);
  assert.equal(DB.cfg.get('last_github_release_sync_error'), '');
});

test('GitHub failure is recorded', async () => {
  globalThis.fetch = async () => ({ ok: false, status: 500, json: async () => ({}) });
  const DB = fakeDb();
  await syncReleasesFromGitHub({ DB }, { force: true });
  assert.match(DB.cfg.get('last_github_release_sync_error'), /500/);
});
