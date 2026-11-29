#!/usr/bin/env node
/**
 * Unit tests for pure modules: seed integrity, config, QR helpers and the
 * shared formatting/validation utilities. No browser or Supabase needed.
 *
 * Run with `npm test` (or `node tests/unit.test.mjs`).
 */
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readFile } from 'node:fs/promises';
import {
  AIDS_QUIZ_ID,
  AIDS_TEMPLATE_ID,
  buildSeed,
  CATEGORY_LIST,
  DEMO_ACCOUNT,
} from '../js/data/seed.js';
import { CONFIG, invitationUrl } from '../js/config.js';
import { buildQr, invitationQr, qrSvg } from '../js/lib/qr.js';
import {
  answerLetter,
  clockLabel,
  formatDuration,
  numberOr,
  passwordScore,
  percent,
  safeNumber,
  scoreLabel,
  statusText,
} from '../js/lib/page-utils.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

let passed = 0;
const failures = [];

function check(name, condition, detail = '') {
  if (condition) {
    passed += 1;
    return;
  }
  failures.push(`${name}${detail ? ` — ${detail}` : ''}`);
}

function equal(name, actual, expected) {
  check(name, Object.is(actual, expected), `expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
}

function makeDb() {
  return {
    seed_version: 1,
    users: [],
    quizzes: [],
    questions: [],
    rooms: [],
    participants: [],
    teams: [],
    sessions: [],
    session_questions: [],
    answers: [],
    results: [],
    activity: [],
    templates: [],
    outbox: [],
  };
}

/* ══════════════════════════════════════════════════════════════
   Seed data
   ══════════════════════════════════════════════════════════════ */
const db = makeDb();
buildSeed(db);

equal('seed creates 3 creators', db.users.length, 3);
equal('seed creates 8 quizzes', db.quizzes.length, 8);
equal('seed creates 45 questions', db.questions.length, 45);
equal('seed creates 4 templates', db.templates.length, 4);
check('seed creates activity records', db.activity.length > 0);

const publicQuizzes = db.quizzes.filter((quiz) => quiz.visibility === 'public' && quiz.status === 'published');
equal('7 quizzes are public and published', publicQuizzes.length, 7);
equal('1 quiz is a private draft', db.quizzes.filter((quiz) => quiz.status === 'draft').length, 1);

for (const listName of ['users', 'quizzes', 'questions', 'templates']) {
  const ids = db[listName].map((row) => row.id);
  equal(`${listName} ids are unique`, new Set(ids).size, ids.length);
  check(`${listName} all have ids`, ids.every((id) => typeof id === 'string' && id.length > 0));
}

const userIds = new Set(db.users.map((user) => user.id));
const quizIds = new Set(db.quizzes.map((quiz) => quiz.id));

for (const quiz of db.quizzes) {
  check(`quiz ${quiz.id} has a title`, Boolean(quiz.title && quiz.title.trim()));
  check(`quiz ${quiz.id} has a description`, Boolean(quiz.description && quiz.description.trim()));
  check(`quiz ${quiz.id} has a known category`, CATEGORY_LIST.includes(quiz.category), quiz.category);
  check(`quiz ${quiz.id} has a real owner`, userIds.has(quiz.owner_id), quiz.owner_id);
  check(
    `quiz ${quiz.id} has at least one question`,
    db.questions.some((question) => question.quiz_id === quiz.id)
  );
  if (quiz.cover_image) {
    check(`quiz ${quiz.id} cover exists`, existsSync(join(ROOT, quiz.cover_image)), quiz.cover_image);
  }
}

const VALID_TYPES = new Set(['mcq', 'truefalse', 'short', 'image']);
for (const question of db.questions) {
  check(`question ${question.id} belongs to a quiz`, quizIds.has(question.quiz_id));
  check(`question ${question.id} has a prompt`, Boolean(question.prompt && question.prompt.trim()));
  check(`question ${question.id} has a valid type`, VALID_TYPES.has(question.type), question.type);
  check(
    `question ${question.id} time limit is sane`,
    Number.isInteger(question.time_limit) && question.time_limit >= 5 && question.time_limit <= 120,
    String(question.time_limit)
  );
  check(
    `question ${question.id} points are sane`,
    Number.isInteger(question.points) && question.points >= 100 && question.points <= 2000,
    String(question.points)
  );

  if (question.type === 'short') {
    check(
      `short question ${question.id} has accepted answers`,
      Array.isArray(question.accepted_answers) && question.accepted_answers.length > 0
    );
    equal(`short question ${question.id} has no options`, question.options.length, 0);
  } else {
    const correct = question.options.filter((option) => option.is_correct);
    check(`question ${question.id} has at least one correct option`, correct.length >= 1);
    if (question.type === 'truefalse') {
      equal(`true/false question ${question.id} has exactly one correct option`, correct.length, 1);
    }
    check(`question ${question.id} has at least 2 options`, question.options.length >= 2);
    check(
      `question ${question.id} option ids are unique`,
      new Set(question.options.map((option) => option.id)).size === question.options.length
    );
    check(
      `question ${question.id} option text is present`,
      question.options.every((option) => typeof option.text === 'string' && option.text.trim())
    );
  }

  if (question.type === 'image') {
    check(`image question ${question.id} has an image`, Boolean(question.image_url));
    check(
      `image question ${question.id} image exists`,
      existsSync(join(ROOT, question.image_url)),
      question.image_url
    );
  }
}

equal('demo account has a 32-char salt', DEMO_ACCOUNT.salt.length, 32);
equal('demo account has a 64-char hash', DEMO_ACCOUNT.hash.length, 64);
check('demo salt is hex', /^[0-9a-f]{32}$/.test(DEMO_ACCOUNT.salt));
check('demo hash is hex', /^[0-9a-f]{64}$/.test(DEMO_ACCOUNT.hash));
check('demo email is valid', /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(DEMO_ACCOUNT.email));

for (const template of db.templates) {
  check(`template ${template.id} has a title`, Boolean(template.title));
  check(`template ${template.id} has questions`, Array.isArray(template.questions) && template.questions.length > 0);
  for (const [index, question] of template.questions.entries()) {
    check(
      `template ${template.id} question ${index + 1} has a prompt`,
      Boolean(question.prompt && question.prompt.trim())
    );
    check(
      `template ${template.id} question ${index + 1} type is valid`,
      ['mcq', 'truefalse', 'short'].includes(question.type),
      question.type
    );
    if (question.type === 'short') {
      check(
        `template ${template.id} question ${index + 1} has accepted answers`,
        Array.isArray(question.accepted_answers) && question.accepted_answers.length > 0
      );
    } else {
      const positions = Array.isArray(question.correct) ? question.correct : [question.correct];
      check(
        `template ${template.id} question ${index + 1} options are valid`,
        Array.isArray(question.options) &&
          question.options.length >= 2 &&
          positions.length >= 1 &&
          positions.every((position) => Number.isInteger(position) && position >= 0 && position < question.options.length)
      );
    }
  }
}

/* ══════════════════════════════════════════════════════════════
   Live Quiz Room — Arabic AIDS awareness challenge
   ══════════════════════════════════════════════════════════════ */
const aidsQuiz = db.quizzes.find((quiz) => quiz.id === AIDS_QUIZ_ID);
check('AIDS quiz exists', Boolean(aidsQuiz));
equal('AIDS quiz is Arabic', aidsQuiz?.lang, 'ar');
equal('AIDS quiz is published', aidsQuiz?.status, 'published');
equal('AIDS quiz disables auto-advance', aidsQuiz?.settings?.auto_advance, false);
equal('AIDS quiz requires host progression', aidsQuiz?.settings?.manual_progression, true);
equal('AIDS quiz uses a 20s timer', aidsQuiz?.settings?.default_time_limit, 20);

const aidsQuestions = db.questions
  .filter((question) => question.quiz_id === AIDS_QUIZ_ID)
  .sort((a, b) => a.position - b.position);
equal('AIDS quiz has seven questions', aidsQuestions.length, 7);
const expectedCorrectCounts = [3, 3, 1, 1, 1, 1, 3];
for (const [index, question] of aidsQuestions.entries()) {
  equal(`AIDS question ${index + 1} timer is 20s`, question.time_limit, 20);
  equal(
    `AIDS question ${index + 1} correct-set size`,
    question.options.filter((option) => option.is_correct).length,
    expectedCorrectCounts[index]
  );
  check(`AIDS question ${index + 1} flags proposed keys`, /مراجعة/.test(question.explanation));
}

const aidsTemplate = db.templates.find((template) => template.id === AIDS_TEMPLATE_ID);
check('AIDS template exists', Boolean(aidsTemplate));
equal('AIDS template has seven questions', aidsTemplate?.questions?.length, 7);
for (const [index, question] of (aidsTemplate?.questions || []).entries()) {
  const positions = Array.isArray(question.correct) ? question.correct : [question.correct];
  equal(`AIDS template question ${index + 1} correct-set size`, positions.length, expectedCorrectCounts[index]);
  equal(`AIDS template question ${index + 1} timer is 20s`, question.time_limit, 20);
}

const localEngine = await readFile(join(ROOT, 'js/lib/api-local.js'), 'utf8');
check('local engine has zero grace period', /GRACE_MS\s*=\s*0/.test(localEngine));
check('local engine stores multi-select answers', /answer_option_ids/.test(localEngine));
check('local engine records unanswered answers', /unanswered/.test(localEngine));
check('local engine supports host-controlled progression', /manual_progression/.test(localEngine));
check('local engine reports duplicate option ids', /duplicate_option_ids/.test(localEngine));

const sqlMigration = await readFile(
  join(ROOT, 'supabase/migrations/20260101000600_live_room.sql'),
  'utf8'
);
check('migration has no ambiguous text answer overload', !/create or replace function public\.submit_answer\(\s*p_room_id text,\s*p_participant_id text,\s*p_token text,\s*p_answer text/s.test(sqlMigration));
check('migration uses null-safe token check', /p_token is null or v_participant\.token is distinct from p_token/.test(sqlMigration));
check('migration returns a structured late answer', /'late', true/.test(sqlMigration));
check('migration revokes public legacy RPCs', /revoke all on function public\.room_state_json_legacy/.test(sqlMigration));
check('migration revokes public tick_room', /revoke all on function public\.tick_room/.test(sqlMigration));
check('migration seeds the Arabic template', /'tpl_aids_ar'/.test(sqlMigration));

const supabaseAdapter = await readFile(join(ROOT, 'js/lib/backend-supabase.js'), 'utf8');
check('Supabase adapter sends JSON answers', /p_answer: payload/.test(supabaseAdapter));
check('Supabase adapter passes viewer token', /p_viewer_token: token/.test(supabaseAdapter));
check('Supabase adapter maps late answers', /result\?\.late/.test(supabaseAdapter));

/* ══════════════════════════════════════════════════════════════
   Configuration
   ══════════════════════════════════════════════════════════════ */
// These checks are intentionally mode-agnostic: the project ships in Local
// Development Mode, but a developer may have generated public Supabase config.
const hasSupabaseConfig =
  /^https:\/\/[a-z0-9-]+\.supabase\.co\/?$/i.test(CONFIG.SUPABASE_URL) &&
  CONFIG.SUPABASE_ANON_KEY &&
  !/^sb_secret_/i.test(CONFIG.SUPABASE_ANON_KEY) &&
  (CONFIG.SUPABASE_ANON_KEY.startsWith('sb_publishable_')
    ? CONFIG.SUPABASE_ANON_KEY.length > 30
    : CONFIG.SUPABASE_ANON_KEY.length > 40);
equal('mode matches supplied credentials', CONFIG.IS_LOCAL, !hasSupabaseConfig);
equal('mode label is honest', CONFIG.MODE_LABEL,
  hasSupabaseConfig ? 'Supabase connected' : 'Local development mode');
equal('mode matches flag', CONFIG.MODE, hasSupabaseConfig ? 'supabase' : 'local');
check('site URL has no trailing slash', !CONFIG.SITE_URL.endsWith('/'), CONFIG.SITE_URL);
check('room code length is 6', CONFIG.ROOM_CODE_LENGTH === 6);
check('upload cap is 2 MB', CONFIG.MAX_UPLOAD_BYTES === 2 * 1024 * 1024);

const plainInvite = invitationUrl('ABC123');
check('invitation URL points at join.html', plainInvite.endsWith('/join.html?code=ABC123'), plainInvite);
check('invitation URL uses SITE_URL', plainInvite.startsWith(CONFIG.SITE_URL), plainInvite);

const encodedInvite = invitationUrl('A B&C');
check(
  'invitation URL encodes the room code',
  encodedInvite.endsWith('/join.html?code=A%20B%26C'),
  encodedInvite
);

const generated = await readFile(join(ROOT, 'js/config.generated.js'), 'utf8');
check('generated config never contains a service-role key', !/service_role/i.test(generated));
check('generated config exports GENERATED', /export const GENERATED/.test(generated));

/* ══════════════════════════════════════════════════════════════
   QR helpers
   ══════════════════════════════════════════════════════════════ */
const qr = buildQr('https://example.com/join.html?code=ABC123');
check('QR module grid is square', qr.modules.length === qr.size);
check('QR module rows are square', qr.modules.every((row) => row.length === qr.size));
check('QR payload is preserved', qr.payload === 'https://example.com/join.html?code=ABC123');
check(
  'QR has dark modules',
  qr.modules.flat().filter(Boolean).length > qr.size * qr.size * 0.2
);

const qrAgain = buildQr('https://example.com/join.html?code=ABC123');
check('QR generation is deterministic', JSON.stringify(qr.modules) === JSON.stringify(qrAgain.modules));

const inviteQr = invitationQr('ZXCV99');
equal('invitation QR encodes the join URL', inviteQr.payload, invitationUrl('ZXCV99'));

let emptyQrError = '';
try {
  buildQr('   ');
} catch (error) {
  emptyQrError = error.message;
}
check('empty QR payload is rejected', /empty/i.test(emptyQrError), emptyQrError);

const svg = qrSvg('https://example.com/join.html?code=ABC123', { size: 200, label: '<b>Room</b>' });
check('QR SVG is well-formed at the edges', svg.startsWith('<svg') && svg.trim().endsWith('</svg>'));
check('QR SVG escapes label markup', svg.includes('&lt;b&gt;Room&lt;/b&gt;') && !svg.includes('<b>Room</b>'));
check('QR SVG includes a path', /<path d="M/.test(svg));

/* ══════════════════════════════════════════════════════════════
   Shared helpers
   ══════════════════════════════════════════════════════════════ */
equal('answer letters start at A', answerLetter(0), 'A');
equal('answer letters continue', answerLetter(3), 'D');

equal('duration under a minute', formatDuration(42_000), '42s');
equal('duration exact minute', formatDuration(60_000), '1m');
equal('duration minutes and seconds', formatDuration(125_000), '2m 5s');
equal('negative duration clamps to zero', formatDuration(-500), '0s');

equal('password score rejects empty input', passwordScore(''), 0);
equal('password score penalises short input', passwordScore('abc'), 0);
check('password score rewards length + digits', passwordScore('abcdefgh1') >= 2);
equal('password score caps at 4', passwordScore('Abcdefgh1234!'), 4);

equal('percent handles zero total', percent(3, 0), 0);
equal('percent rounds', percent(1, 3), 33);
equal('numberOr keeps numbers', numberOr('12', 0), 12);
equal('numberOr falls back', numberOr('nope', 7), 7);
equal('safeNumber falls back to zero', safeNumber(undefined), 0);
equal('scoreLabel formats points', scoreLabel(1500), '1,500 pts');
equal('clockLabel formats seconds', clockLabel(9_400), '0:10');
equal('statusText maps phases', statusText('active'), 'Live');
equal('statusText passes unknown values', statusText('custom'), 'custom');
equal('statusText handles empty input', statusText(''), 'Unknown');

/* ══════════════════════════════════════════════════════════════
   Report
   ══════════════════════════════════════════════════════════════ */
console.log(`\nUnit tests: ${passed} passed, ${failures.length} failed`);
if (failures.length) {
  for (const failure of failures) console.error(`  ✖ ${failure}`);
  process.exit(1);
}
