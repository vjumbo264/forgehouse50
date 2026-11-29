import assert from 'node:assert/strict';
import { createTestD1, seedCanonicalPlan } from './helpers_d1.mjs';
import { onRequestPost as complete } from '../functions/api/read/complete.mjs';
import { onRequestPost as submitQuiz } from '../functions/api/quiz/submit.mjs';
import { onRequestPost as repair } from '../functions/api/admin/points_repair.mjs';
import { totalPoints, findMissingReadingAwards } from '../functions/lib/points.mjs';
import { questionsForDay } from '../functions/lib/quiz_questions.mjs';

console.log('=== m1: reading + quiz points are both credited exactly once, in any order ===');
const DB = createTestD1();
seedCanonicalPlan(DB);
const exp = new Date(Date.now() + 86400_000).toISOString();
const tok = c => c.repeat(64);
// Programme started long ago so every day is a catch-up day unless noted; NOW_MS pins "today".
const NOW = Date.parse('2026-09-08T10:00:00Z'); // Tuesday... use Wednesday below
const WED = Date.parse('2026-09-09T10:00:00Z');
DB.exec(`
  INSERT INTO profiles (id, email, name, surname, password_hash, role, email_verified, programme_start_date) VALUES
   ('m-a','a@x.org','Ada','X','h','member',1,'2026-09-07'),
   ('m-b','b@x.org','Bola','X','h','member',1,'2026-09-07'),
   ('m-c','c@x.org','Chi','X','h','member',1,'2026-09-07'),
   ('adm','adm@x.org','Pastor','X','h','admin',1,'2026-09-07');
  INSERT INTO sessions (id, user_id, expires_at) VALUES
   ('${tok('a')}','m-a','${exp}'),('${tok('b')}','m-b','${exp}'),('${tok('c')}','m-c','${exp}');
  INSERT INTO admin_credentials (id, username, salt, password_hash) VALUES ('adm-cred','pastordave','s','h');
  INSERT INTO admin_sessions (id, admin_id, expires_at) VALUES ('${tok('d')}','adm-cred','${exp}');
`);
const req = (url, token, body) => new Request(`https://x.pages.dev${url}`, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
const env = { DB, NOW_MS: WED };
const first = '2026-09-09T09:00:00Z';
const body = n => ({ day_number: n, readingSeconds: 400, firstOpenedAt: new Date(WED - 3600e3).toISOString(), finalChapterReached: true });
const correct = n => questionsForDay(n).map(q => q.answer ?? q.correct ?? q.correct_index ?? 0);
const quiz = (t, n) => submitQuiz({ request: req('/api/quiz/submit', t, { day_number: n, answers: correct(n) }), env });
const done = (t, n) => complete({ request: req('/api/read/complete', t, body(n)), env });
const pts = (u) => DB.prepare("SELECT action, points FROM points WHERE user_id=?").bind(u).all().then(r => r.results);

// Order 1: finish reading, then quiz (day 1, member a)
let r = await (await done(tok('a'), 1)).json(); assert.equal(r.ok, true);
await quiz(tok('a'), 1);
let a = await pts('m-a');
assert.equal(a.filter(x => x.action === 'reading_completed').length, 1);
assert.equal(a.filter(x => x.action === 'quiz_score').length, 1);
assert.ok(a.some(x => x.action === 'reading_completed' && x.points === 70));

// Order 2: quiz first, then finish reading (member b)
await quiz(tok('b'), 1);
assert.equal((await pts('m-b')).filter(x => x.action === 'reading_completed').length, 0);
await done(tok('b'), 1);
let b = await pts('m-b');
assert.equal(b.filter(x => x.action === 'reading_completed').length, 1);
assert.equal(b.filter(x => x.action === 'quiz_score').length, 1);

// Double taps / retries never double-credit
const before = await totalPoints(DB, 'm-b');
await done(tok('b'), 1); await done(tok('b'), 1);
await DB.prepare("SELECT 1").bind().first();
assert.equal(await totalPoints(DB, 'm-b'), before);

// Day recorded complete but award rows missing (legacy loss): retry of complete heals it
DB.exec(`INSERT INTO reading_progress (id,user_id,day_number,completed,completed_at,reading_seconds,first_opened_at,final_chapter_reached_at,chapters_read,updated_at)
         VALUES ('rp1','m-c',1,1,'2026-09-09T08:00:00Z',400,'2026-09-09T07:00:00Z','2026-09-09T08:00:00Z',3,'2026-09-09T08:00:00Z')`);
assert.equal((await findMissingReadingAwards(DB, 'm-c')).length >= 1, true);
// quiz submit heals too, without touching quiz points
let q = await (await quiz(tok('c'), 1)).json();
let c = await pts('m-c');
assert.equal(c.filter(x => x.action === 'reading_completed').length, 1);
assert.equal(c.filter(x => x.action === 'quiz_score').length, 1);
assert.equal(q.reading_points_healed >= 70, true);

// Repair endpoint: dry-run changes nothing, apply is idempotent, admin-marked days skipped
DB.exec(`INSERT INTO reading_progress (id,user_id,day_number,completed,completed_at,chapters_read,updated_at)
         VALUES ('rp2','m-a',2,1,'2026-09-09T08:00:00Z',3,'2026-09-09T08:00:00Z');   -- admin-marked: no final_chapter_reached_at
         INSERT INTO reading_progress (id,user_id,day_number,completed,completed_at,reading_seconds,first_opened_at,final_chapter_reached_at,chapters_read,updated_at)
         VALUES ('rp3','m-b',2,1,'2026-09-09T08:00:00Z',400,'2026-09-09T07:00:00Z','2026-09-09T08:00:00Z',3,'2026-09-09T08:00:00Z');`);
const run = async dry => (await (await repair({ request: req('/api/admin/points_repair', tok('d'), { dry_run: dry }), env })).json());
const tb = await totalPoints(DB, 'm-b');
const dry = await run(true);
assert.equal(dry.dry_run, true); assert.equal(dry.members_affected, 1); assert.equal(await totalPoints(DB, 'm-b'), tb);
assert.equal(dry.members[0].user_id, 'm-b');
const applied = await run(false);
assert.equal(applied.total_credited > 0, true);
assert.equal(await totalPoints(DB, 'm-b'), tb + applied.total_credited);
const again = await run(false);
assert.equal(again.members_affected, 0); assert.equal(again.total_credited, 0);
assert.equal((await pts('m-a')).filter(x => x.action === 'reading_completed').length, 1); // admin-marked day 2 untouched
// non-admin cannot run it
assert.equal((await repair({ request: req('/api/admin/points_repair', tok('a'), {}), env })).status, 403);
console.log('PASS points_award_order_test');
