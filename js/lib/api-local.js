/**
 * Local development API — the "server" for Local Development Mode.
 *
 * Implements the same public surface as the Supabase adapter:
 *   auth.*, quizzes.*, rooms.*, analytics.*, profile.*, templates.*
 *
 * Game rules (timers, scoring, duplicate/late answers, host permissions) are
 * enforced here, away from page UI code. In Supabase mode the equivalent rules
 * run inside Postgres RPCs + Edge Functions and the browser never receives
 * correct answers early.
 */
import { readDb, updateDb, subscribeEvents } from './store.js';
import { getRawUser, getPublicUserById, publicProfile } from './auth-local.js';
import { CATEGORY_LIST } from '../data/seed.js';

const GRACE_MS = 0;
const REVEAL_DEFAULT_MS = 6000;
const ONLINE_WINDOW_MS = 60_000;
const TEAM_PALETTE = [
  { name: 'Blue Bolts', color: '#6c4cf1' },
  { name: 'Teal Titans', color: '#28c76f' },
  { name: 'Orange Orbit', color: '#ffb43d' },
  { name: 'Purple Pulse', color: '#8b6fff' },
];

export class ApiError extends Error {
  constructor(message, code = 'API_ERROR', extra = {}) {
    super(message);
    this.name = 'ApiError';
    this.code = code;
    Object.assign(this, extra);
  }
}

const now = () => Date.now();
const iso = (ms = Date.now()) => new Date(ms).toISOString();
const randomId = (prefix) =>
  `${prefix}_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 9)}`;

function requireUser() {
  const user = getRawUser();
  if (!user) throw new ApiError('Please sign in to continue.', 'UNAUTHENTICATED');
  return user;
}

function publicCreator(user) {
  if (!user) return { id: null, display_name: 'MD LABS', avatar_url: '', bio: '' };
  const p = publicProfile(user);
  return { id: p.id, display_name: p.display_name, avatar_url: p.avatar_url, bio: p.bio };
}

function roomCode(db) {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  for (let attempt = 0; attempt < 40; attempt += 1) {
    let code = '';
    const bytes = new Uint8Array(6);
    crypto.getRandomValues(bytes);
    for (const byte of bytes) code += alphabet[byte % alphabet.length];
    if (!db.rooms.some((room) => room.code === code && room.status !== 'ended')) return code;
  }
  return `Q${Date.now().toString(36).slice(-5).toUpperCase()}`;
}

function normalizeText(value) {
  return String(value ?? '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function defaultSettings(settings = {}) {
  return {
    mode: settings.mode === 'team' ? 'team' : 'individual',
    team_count: Math.min(4, Math.max(2, Number(settings.team_count) || 2)),
    auto_advance: settings.auto_advance !== false && settings.manual_progression !== true,
    manual_progression: settings.manual_progression === true,
    show_leaderboard: settings.show_leaderboard !== false,
    allow_late_join: settings.allow_late_join !== false,
    reveal_seconds: Math.min(15, Math.max(3, Number(settings.reveal_seconds) || 6)),
  };
}

function quizSettings(settings = {}) {
  return {
    mode: settings.mode === 'team' ? 'team' : 'individual',
    team_count: Math.min(4, Math.max(2, Number(settings.team_count) || 2)),
    auto_advance: settings.auto_advance !== false && settings.manual_progression !== true,
    manual_progression: settings.manual_progression === true,
    show_leaderboard: settings.show_leaderboard !== false,
    allow_late_join: settings.allow_late_join !== false,
    default_time_limit: Math.min(120, Math.max(5, Number(settings.default_time_limit) || 20)),
  };
}

function sortQuestions(questions) {
  return [...questions].sort((a, b) => a.position - b.position);
}

function quizQuestions(db, quizId) {
  return sortQuestions(db.questions.filter((question) => question.quiz_id === quizId));
}

function sanitizeQuestion(question, { includeAnswers = false } = {}) {
  if (!question) return null;
  return {
    id: question.id,
    quiz_id: question.quiz_id,
    type: question.type,
    prompt: question.prompt,
    image_url: question.image_url || '',
    time_limit: question.time_limit,
    points: question.points,
    position: question.position,
    options: (question.options || []).map((option) => ({
      id: option.id,
      text: option.text,
      ...(includeAnswers ? { is_correct: Boolean(option.is_correct) } : {}),
    })),
    ...(includeAnswers
      ? {
          accepted_answers: question.accepted_answers || [],
          explanation: question.explanation || '',
        }
      : {}),
  };
}

function quizPlays(db, quizId) {
  const sessionIds = new Set(db.sessions.filter((s) => s.quiz_id === quizId).map((s) => s.id));
  const participants = new Set(
    db.participants.filter((p) => sessionIds.has(p.session_id)).map((p) => p.id)
  );
  return {
    sessions: sessionIds.size,
    players: participants.size,
  };
}

function quizSummary(db, quiz) {
  const questions = quizQuestions(db, quiz.id);
  const plays = quizPlays(db, quiz.id);
  const owner = db.users.find((user) => user.id === quiz.owner_id);
  return {
    id: quiz.id,
    owner_id: quiz.owner_id,
    title: quiz.title,
    description: quiz.description,
    category: quiz.category,
    cover_image: quiz.cover_image,
    visibility: quiz.visibility,
    status: quiz.status,
    lang: quiz.lang || '',
    settings: quiz.settings,
    created_at: quiz.created_at,
    updated_at: quiz.updated_at,
    published_at: quiz.published_at,
    question_count: questions.length,
    total_points: questions.reduce((sum, q) => sum + (Number(q.points) || 0), 0),
    estimated_minutes: Math.max(1, Math.round(questions.reduce((sum, q) => sum + q.time_limit, 0) / 60)),
    plays: plays.sessions,
    players: plays.players,
    creator: publicCreator(owner),
  };
}

function getQuizFull(db, quizId, { includeAnswers }) {
  const quiz = db.quizzes.find((item) => item.id === quizId);
  if (!quiz) throw new ApiError('Quiz not found.', 'NOT_FOUND');
  return {
    ...quizSummary(db, quiz),
    questions: quizQuestions(db, quizId).map((q) => sanitizeQuestion(q, { includeAnswers })),
  };
}

function logActivity(db, userId, type, message, entityId = null) {
  if (!userId) return;
  db.activity.unshift({
    id: randomId('act'),
    user_id: userId,
    type,
    message,
    entity_id: entityId,
    is_read: false,
    created_at: iso(),
    updated_at: iso(),
  });
  db.activity = db.activity.slice(0, 400);
}

function assertOwnedQuiz(db, quizId, userId) {
  const quiz = db.quizzes.find((item) => item.id === quizId);
  if (!quiz) throw new ApiError('Quiz not found.', 'NOT_FOUND');
  if (quiz.owner_id !== userId) throw new ApiError('You do not have permission to edit this quiz.', 'FORBIDDEN');
  return quiz;
}

/* ══════════════════════════════════════════════════════════
   QUIZZES
   ══════════════════════════════════════════════════════════ */

export async function listPublicQuizzes({ search = '', category = 'all', sort = 'popular', limit = 12, offset = 0 } = {}) {
  const db = readDb();
  let items = db.quizzes
    .filter((quiz) => quiz.visibility === 'public' && quiz.status === 'published')
    .map((quiz) => quizSummary(db, quiz));

  const term = String(search || '').trim().toLowerCase();
  if (term) {
    items = items.filter(
      (quiz) =>
        quiz.title.toLowerCase().includes(term) ||
        quiz.description.toLowerCase().includes(term) ||
        quiz.category.toLowerCase().includes(term) ||
        quiz.creator.display_name.toLowerCase().includes(term)
    );
  }
  if (category && category !== 'all') items = items.filter((quiz) => quiz.category === category);

  const sorters = {
    popular: (a, b) => b.players - a.players || b.plays - a.plays || new Date(b.published_at || 0) - new Date(a.published_at || 0),
    latest: (a, b) => new Date(b.published_at || b.created_at) - new Date(a.published_at || a.created_at),
    az: (a, b) => a.title.localeCompare(b.title),
    questions: (a, b) => b.question_count - a.question_count,
  };
  items.sort(sorters[sort] || sorters.popular);

  const total = items.length;
  return {
    items: items.slice(offset, offset + limit),
    total,
    hasMore: offset + limit < total,
    categories: categoryCounts(db),
  };
}

function categoryCounts(db) {
  const published = db.quizzes.filter((q) => q.visibility === 'public' && q.status === 'published');
  return CATEGORY_LIST.map((name) => ({
    name,
    count: published.filter((q) => q.category === name).length,
  }));
}

export async function listMyQuizzes() {
  const user = requireUser();
  const db = readDb();
  return db.quizzes
    .filter((quiz) => quiz.owner_id === user.id)
    .map((quiz) => quizSummary(db, quiz))
    .sort((a, b) => new Date(b.updated_at) - new Date(a.updated_at));
}

export async function getQuiz(quizId) {
  const db = readDb();
  const quiz = db.quizzes.find((item) => item.id === quizId);
  if (!quiz) throw new ApiError('Quiz not found.', 'NOT_FOUND');
  const user = getRawUser();
  const isOwner = user && quiz.owner_id === user.id;
  if (!isOwner && (quiz.visibility !== 'public' || quiz.status !== 'published')) {
    throw new ApiError('This quiz is private or not published yet.', 'NOT_FOUND');
  }
  return getQuizFull(db, quizId, { includeAnswers: Boolean(isOwner) });
}

function validateQuestionPayload(question, index, strict) {
  const errors = [];
  const prompt = String(question.prompt || '').trim();
  if (strict && prompt.length < 3) errors.push(`Question ${index + 1}: add a question prompt.`);
  if (prompt.length > 300) errors.push(`Question ${index + 1}: prompt is too long (max 300).`);
  const type = ['mcq', 'truefalse', 'short', 'image'].includes(question.type) ? question.type : 'mcq';
  let options = Array.isArray(question.options) ? question.options : [];
  if (type === 'truefalse') {
    options = [
      { text: 'True', is_correct: Boolean(options[0]?.is_correct) },
      { text: 'False', is_correct: Boolean(options[1]?.is_correct) },
    ];
    if (!options.some((o) => o.is_correct)) options[0].is_correct = true;
  }
  if (type === 'mcq' || type === 'image' || type === 'truefalse') {
    const filled = options.filter((option) => String(option.text || '').trim());
    if (strict && filled.length < 2) errors.push(`Question ${index + 1}: provide at least two answer options.`);
    if (strict && !filled.some((option) => option.is_correct)) {
      errors.push(`Question ${index + 1}: mark one answer as correct.`);
    }
    if (filled.length > 6) errors.push(`Question ${index + 1}: maximum 6 answer options.`);
  }
  if (type === 'short') {
    const accepted = (question.accepted_answers || []).map((a) => String(a).trim()).filter(Boolean);
    if (strict && accepted.length === 0) errors.push(`Question ${index + 1}: add at least one accepted answer.`);
  }
  if (type === 'image' && strict && !String(question.image_url || '').trim()) {
    errors.push(`Question ${index + 1}: image questions need an image.`);
  }
  const timeLimit = Math.round(Number(question.time_limit) || 20);
  if (timeLimit < 5 || timeLimit > 120) errors.push(`Question ${index + 1}: time limit must be 5–120 seconds.`);
  const points = Math.round(Number(question.points) || 1000);
  if (points < 100 || points > 2000) errors.push(`Question ${index + 1}: points must be 100–2000.`);
  return { errors, type, options, prompt, timeLimit, points };
}

export async function saveQuiz(payload) {
  const user = requireUser();
  const db = readDb();
  const title = String(payload.title || '').trim();
  if (title.length < 3) throw new ApiError('Quiz title must be at least 3 characters.', 'VALIDATION');
  if (title.length > 120) throw new ApiError('Quiz title must be 120 characters or fewer.', 'VALIDATION');
  const description = String(payload.description || '').trim();
  if (description.length > 600) throw new ApiError('Description must be 600 characters or fewer.', 'VALIDATION');
  const category = CATEGORY_LIST.includes(payload.category) ? payload.category : 'General';
  const status = payload.status === 'published' ? 'published' : 'draft';
  const strict = status === 'published';
  const questions = Array.isArray(payload.questions) ? payload.questions : [];
  if (strict && questions.length === 0) {
    throw new ApiError('Add at least one question before publishing.', 'VALIDATION');
  }
  const allErrors = [];
  const normalized = questions.map((question, index) => {
    const result = validateQuestionPayload(question, index, strict);
    allErrors.push(...result.errors);
    return result;
  });
  if (allErrors.length) throw new ApiError(allErrors[0], 'VALIDATION', { errors: allErrors });

  let quiz = payload.id ? assertOwnedQuiz(db, payload.id, user.id) : null;
  const quizId = quiz?.id || randomId('quiz');
  const wasPublished = quiz?.status === 'published';
  const createdAt = quiz?.created_at || iso();

  const updated = await updateDb((draft) => {
    if (!quiz) {
      quiz = {
        id: quizId,
        owner_id: user.id,
        title,
        description,
        category,
        cover_image: String(payload.cover_image || ''),
        visibility: payload.visibility === 'private' ? 'private' : 'public',
        status,
        lang: String(payload.lang || ''),
        settings: quizSettings(payload.settings),
        created_at: createdAt,
        updated_at: iso(),
        published_at: status === 'published' ? iso() : null,
      };
      draft.quizzes.push(quiz);
    } else {
      const target = draft.quizzes.find((item) => item.id === quizId);
      Object.assign(target, {
        title,
        description,
        category,
        cover_image: String(payload.cover_image || ''),
        visibility: payload.visibility === 'private' ? 'private' : 'public',
        status,
        lang: String(payload.lang || ''),
        settings: quizSettings(payload.settings),
        updated_at: iso(),
        published_at:
          status === 'published' ? target.published_at || iso() : target.published_at,
      });
      quiz = target;
    }

    // Replace the question set, preserving ids where possible.
    const existing = draft.questions.filter((q) => q.quiz_id === quizId);
    const keepIds = new Set();
    normalized.forEach((item, index) => {
      const source = questions[index];
      const questionId =
        source.id && existing.some((q) => q.id === source.id) ? source.id : randomId('q');
      keepIds.add(questionId);
      const optionPayload =
        item.type === 'short'
          ? []
          : item.options
              .filter((option) => String(option.text || '').trim())
              .map((option, optionIndex) => ({
                id:
                  option.id && String(option.id).startsWith(`${questionId}_o`)
                    ? option.id
                    : `${questionId}_o${optionIndex + 1}`,
                text: String(option.text).trim(),
                is_correct: Boolean(option.is_correct),
              }));
      const question = {
        id: questionId,
        quiz_id: quizId,
        type: item.type,
        prompt: item.prompt || 'Untitled question',
        image_url: String(source.image_url || ''),
        time_limit: item.timeLimit,
        points: item.points,
        position: index,
        options: optionPayload,
        accepted_answers:
          item.type === 'short'
            ? (source.accepted_answers || []).map((a) => String(a).trim()).filter(Boolean)
            : [],
        explanation: String(source.explanation || '').slice(0, 500),
        created_at: source.created_at || iso(),
      };
      const existingQuestion = draft.questions.find((q) => q.id === questionId);
      if (existingQuestion) Object.assign(existingQuestion, question);
      else draft.questions.push(question);
    });
    draft.questions = draft.questions.filter(
      (q) => q.quiz_id !== quizId || keepIds.has(q.id)
    );

    logActivity(
      draft,
      user.id,
      status === 'published' ? (wasPublished ? 'quiz_updated' : 'quiz_published') : 'quiz_updated',
      status === 'published'
        ? `${wasPublished ? 'Updated' : 'Published'} “${title}”`
        : `Saved draft “${title}”`,
      quizId
    );
    return quiz;
  }, { quizId });

  return getQuizFull(updated ? readDb() : db, quizId, { includeAnswers: true });
}

export async function deleteQuiz(quizId) {
  const user = requireUser();
  const db = readDb();
  const quiz = assertOwnedQuiz(db, quizId, user.id);
  const liveRoom = db.rooms.find(
    (room) => room.quiz_id === quizId && ['lobby', 'active', 'paused'].includes(room.status)
  );
  if (liveRoom) {
    throw new ApiError('This quiz has a live room. End the room before deleting the quiz.', 'ROOM_LIVE');
  }
  await updateDb((draft) => {
    draft.quizzes = draft.quizzes.filter((item) => item.id !== quizId);
    draft.questions = draft.questions.filter((item) => item.quiz_id !== quizId);
    draft.rooms = draft.rooms.filter((room) => !(room.quiz_id === quizId && room.status === 'ended'));
    logActivity(draft, user.id, 'quiz_deleted', `Deleted “${quiz.title}”`);
  });
  return { deleted: true };
}

export async function setQuizStatus(quizId, status) {
  const user = requireUser();
  const db = readDb();
  assertOwnedQuiz(db, quizId, user.id);
  if (status === 'published') {
    const questions = quizQuestions(db, quizId);
    if (!questions.length) throw new ApiError('Add at least one question before publishing.', 'VALIDATION');
    for (let i = 0; i < questions.length; i += 1) {
      const result = validateQuestionPayload(questions[i], i, true);
      if (result.errors.length) throw new ApiError(result.errors[0], 'VALIDATION');
    }
  }
  await updateDb((draft) => {
    const target = draft.quizzes.find((quiz) => quiz.id === quizId);
    target.status = status;
    target.updated_at = iso();
    if (status === 'published') target.published_at = target.published_at || iso();
    logActivity(
      draft,
      user.id,
      status === 'published' ? 'quiz_published' : 'quiz_unpublished',
      `${status === 'published' ? 'Published' : 'Moved to draft'} “${target.title}”`,
      quizId
    );
  });
  return { status };
}

export async function duplicateQuiz(quizId) {
  const user = requireUser();
  const db = readDb();
  const source = db.quizzes.find((quiz) => quiz.id === quizId);
  if (!source) throw new ApiError('Quiz not found.', 'NOT_FOUND');
  if (source.owner_id !== user.id && (source.visibility !== 'public' || source.status !== 'published')) {
    throw new ApiError('You cannot duplicate this quiz.', 'FORBIDDEN');
  }
  const newId = randomId('quiz');
  const questions = quizQuestions(db, quizId);
  await updateDb((draft) => {
    draft.quizzes.push({
      ...source,
      id: newId,
      owner_id: user.id,
      title: `${source.title} (copy)`.slice(0, 120),
      status: 'draft',
      visibility: 'private',
      published_at: null,
      created_at: iso(),
      updated_at: iso(),
    });
    questions.forEach((question, index) => {
      const questionId = `${newId}_q${index + 1}_${Math.random().toString(36).slice(2, 5)}`;
      draft.questions.push({
        ...question,
        id: questionId,
        quiz_id: newId,
        position: index,
        options: (question.options || []).map((option, optionIndex) => ({
          ...option,
          id: `${questionId}_o${optionIndex + 1}`,
        })),
      });
    });
    logActivity(draft, user.id, 'quiz_created', `Duplicated “${source.title}”`, newId);
  });
  return { id: newId };
}

/* ══════════════════════════════════════════════════════════
   PUBLIC STATS, PROFILE, ANALYTICS
   ══════════════════════════════════════════════════════════ */

export async function publicStats() {
  const db = readDb();
  const published = db.quizzes.filter((q) => q.visibility === 'public' && q.status === 'published');
  return {
    quizzes: published.length,
    questions: db.questions.filter((q) => published.some((quiz) => quiz.id === q.quiz_id)).length,
    players: db.users.length,
    games: db.sessions.length,
    answers: db.answers.length,
    categories: new Set(published.map((q) => q.category)).size,
  };
}

export async function featuredQuizzes(limit = 3) {
  const { items } = await listPublicQuizzes({ sort: 'popular', limit: 24 });
  return items.slice(0, limit);
}

export async function getProfile(userId) {
  const db = readDb();
  const user = db.users.find((item) => item.id === userId);
  if (!user) throw new ApiError('Profile not found.', 'NOT_FOUND');
  const profile = publicProfile(user);
  const ownQuizzes = db.quizzes.filter((quiz) => quiz.owner_id === userId);
  const publicQuizzes = ownQuizzes
    .filter((quiz) => quiz.visibility === 'public' && quiz.status === 'published')
    .map((quiz) => quizSummary(db, quiz));
  const sessionIds = new Set(
    db.sessions.filter((session) => session.host_id === userId).map((session) => session.id)
  );
  const participantCount = new Set(
    db.participants.filter((p) => sessionIds.has(p.session_id)).map((p) => p.id)
  ).size;
  return {
    ...profile,
    stats: {
      quizzes: ownQuizzes.length,
      public_quizzes: publicQuizzes.length,
      hosted_sessions: sessionIds.size,
      participants: participantCount,
    },
    public_quizzes: publicQuizzes.sort(
      (a, b) => new Date(b.published_at || 0) - new Date(a.published_at || 0)
    ),
  };
}

export async function dashboardData() {
  const user = requireUser();
  const db = readDb();
  const quizzes = db.quizzes.filter((quiz) => quiz.owner_id === user.id);
  const quizIds = new Set(quizzes.map((quiz) => quiz.id));
  const sessions = db.sessions.filter((session) => quizIds.has(session.quiz_id));
  const sessionIds = new Set(sessions.map((session) => session.id));
  const participants = db.participants.filter((p) => sessionIds.has(p.session_id));
  const results = db.results.filter((r) => sessionIds.has(r.session_id));
  const avgAccuracy = results.length
    ? Math.round(results.reduce((sum, r) => sum + (Number(r.accuracy) || 0), 0) / results.length)
    : 0;

  const recentQuizzes = quizzes
    .map((quiz) => quizSummary(db, quiz))
    .sort((a, b) => new Date(b.updated_at) - new Date(a.updated_at))
    .slice(0, 5);

  const recentSessions = sessions
    .slice()
    .sort((a, b) => new Date(b.started_at) - new Date(a.started_at))
    .slice(0, 4)
    .map((session) => {
      const quiz = db.quizzes.find((q) => q.id === session.quiz_id);
      const sessionParticipants = participants.filter((p) => p.session_id === session.id);
      return {
        id: session.id,
        room_id: session.room_id,
        quiz_id: session.quiz_id,
        quiz_title: session.quiz_snapshot?.title || quiz?.title || 'Quiz',
        cover_image: session.quiz_snapshot?.cover_image || quiz?.cover_image || '',
        status: session.status,
        started_at: session.started_at,
        ended_at: session.ended_at,
        participant_count: sessionParticipants.length,
        top_score: Math.max(0, ...sessionParticipants.map((p) => p.score)),
      };
    });

  const activity = db.activity
    .filter((item) => item.user_id === user.id)
    .slice(0, 8);

  return {
    profile: publicProfile(user),
    stats: {
      quizzes: quizzes.length,
      published: quizzes.filter((quiz) => quiz.status === 'published').length,
      drafts: quizzes.filter((quiz) => quiz.status === 'draft').length,
      sessions: sessions.length,
      participants: new Set(participants.map((p) => p.user_id || p.id)).size,
      answers: db.answers.filter((a) => sessionIds.has(a.session_id)).length,
      avg_accuracy: avgAccuracy,
    },
    recentQuizzes,
    recentSessions,
    activity,
  };
}

function buildQuestionStats(db, sessionIds) {
  const questions = db.session_questions.filter((sq) => sessionIds.includes(sq.session_id));
  const answers = db.answers.filter((a) => sessionIds.includes(a.session_id));
  // The same quiz question can appear in several sessions. Aggregate by
  // question_id so the analytics page shows one accuracy row per question.
  const buckets = new Map();
  for (const sq of questions) {
    const key = sq.question_id || `${sq.index}:${sq.question_snapshot?.prompt || ''}`;
    const bucket =
      buckets.get(key) || {
        session_question_id: sq.id,
        question_id: sq.question_id,
        index: sq.index,
        prompt: sq.question_snapshot?.prompt || 'Question',
        type: sq.question_snapshot?.type || 'mcq',
        answers: 0,
        correct: 0,
        time_total_ms: 0,
      };
    bucket.index = Math.min(bucket.index, sq.index);
    const questionAnswers = answers.filter((a) => a.session_question_id === sq.id);
    bucket.answers += questionAnswers.length;
    bucket.correct += questionAnswers.filter((a) => a.is_correct).length;
    bucket.time_total_ms += questionAnswers.reduce((sum, a) => sum + a.time_ms, 0);
    buckets.set(key, bucket);
  }
  return [...buckets.values()]
    .map(({ time_total_ms: timeTotal, ...bucket }) => ({
      ...bucket,
      accuracy: bucket.answers ? Math.round((bucket.correct / bucket.answers) * 100) : 0,
      avg_time_ms: bucket.answers ? Math.round(timeTotal / bucket.answers) : 0,
    }))
    .sort((a, b) => a.index - b.index);
}

export async function quizAnalytics(quizId) {
  const user = requireUser();
  const db = readDb();
  const quiz = db.quizzes.find((item) => item.id === quizId);
  if (!quiz) throw new ApiError('Quiz not found.', 'NOT_FOUND');
  if (quiz.owner_id !== user.id) throw new ApiError('Only the creator can view analytics.', 'FORBIDDEN');
  const sessions = db.sessions
    .filter((session) => session.quiz_id === quizId)
    .sort((a, b) => new Date(b.started_at) - new Date(a.started_at));
  const sessionIds = sessions.map((s) => s.id);
  const participants = db.participants.filter((p) => sessionIds.includes(p.session_id));
  const results = db.results.filter((r) => sessionIds.includes(r.session_id));
  const answered = db.answers.filter((a) => sessionIds.includes(a.session_id));
  const completed = sessions.filter((s) => s.status === 'ended');
  const avgScore = results.length
    ? Math.round(results.reduce((sum, r) => sum + (Number(r.score) || 0), 0) / results.length)
    : 0;
  const avgAccuracy = results.length
    ? Math.round(results.reduce((sum, r) => sum + (Number(r.accuracy) || 0), 0) / results.length)
    : 0;
  const completion = sessions.length ? Math.round((completed.length / sessions.length) * 100) : 0;

  const timelineMap = new Map();
  for (const session of completed) {
    const key = new Date(session.ended_at || session.started_at).toISOString().slice(0, 10);
    const bucket = timelineMap.get(key) || { date: key, sessions: 0, players: 0, scoreTotal: 0, resultCount: 0 };
    bucket.sessions += 1;
    bucket.players += participants.filter((p) => p.session_id === session.id).length;
    const sessionResults = results.filter((r) => r.session_id === session.id);
    bucket.scoreTotal += sessionResults.reduce((sum, r) => sum + r.score, 0);
    bucket.resultCount += sessionResults.length;
    timelineMap.set(key, bucket);
  }
  const timeline = [...timelineMap.values()]
    .sort((a, b) => a.date.localeCompare(b.date))
    .map((bucket) => ({
      date: bucket.date,
      sessions: bucket.sessions,
      players: bucket.players,
      avg_score: bucket.resultCount ? Math.round(bucket.scoreTotal / bucket.resultCount) : 0,
    }));

  const questionStats = buildQuestionStats(db, sessionIds).sort((a, b) => a.index - b.index);
  const topParticipants = participants
    .filter((p) => p.session_id)
    .sort((a, b) => b.score - a.score)
    .slice(0, 10)
    .map((p) => ({
      id: p.id,
      name: p.name,
      avatar_url: p.avatar_url,
      score: p.score,
      session_id: p.session_id,
      joined_at: p.joined_at,
    }));

  const scoreBuckets = [
    { label: '0–24%', count: 0 },
    { label: '25–49%', count: 0 },
    { label: '50–74%', count: 0 },
    { label: '75–99%', count: 0 },
    { label: '100%', count: 0 },
  ];
  for (const result of results) {
    const pct = Number(result.accuracy) || 0;
    if (pct === 100) scoreBuckets[4].count += 1;
    else if (pct >= 75) scoreBuckets[3].count += 1;
    else if (pct >= 50) scoreBuckets[2].count += 1;
    else if (pct >= 25) scoreBuckets[1].count += 1;
    else scoreBuckets[0].count += 1;
  }

  return {
    quiz: quizSummary(db, quiz),
    totals: {
      sessions: sessions.length,
      completed_sessions: completed.length,
      participants: new Set(participants.map((p) => p.user_id || p.id)).size,
      answers: answered.length,
      avg_score: avgScore,
      avg_accuracy: avgAccuracy,
      completion_rate: completion,
      avg_time_ms: answered.length
        ? Math.round(answered.reduce((sum, a) => sum + a.time_ms, 0) / answered.length)
        : 0,
    },
    timeline,
    question_stats: questionStats,
    top_participants: topParticipants,
    score_distribution: scoreBuckets,
    sessions: sessions.slice(0, 12).map((session) => {
      const sessionParticipants = participants.filter((p) => p.session_id === session.id);
      const winner = sessionParticipants.slice().sort((a, b) => b.score - a.score)[0];
      return {
        id: session.id,
        started_at: session.started_at,
        ended_at: session.ended_at,
        status: session.status,
        participants: sessionParticipants.length,
        winner_name: winner?.name || '—',
        winner_score: winner?.score || 0,
      };
    }),
  };
}

export async function userAnalytics() {
  const user = requireUser();
  const db = readDb();
  const quizzes = db.quizzes.filter((quiz) => quiz.owner_id === user.id);
  const quizIds = new Set(quizzes.map((q) => q.id));
  const sessions = db.sessions.filter((s) => quizIds.has(s.quiz_id));
  const sessionIds = sessions.map((s) => s.id);
  const participants = db.participants.filter((p) => sessionIds.includes(p.session_id));
  const results = db.results.filter((r) => sessionIds.includes(r.session_id));
  const perQuiz = quizzes.map((quiz) => {
    const qSessions = sessions.filter((s) => s.quiz_id === quiz.id);
    const qSessionIds = qSessions.map((s) => s.id);
    const qResults = results.filter((r) => qSessionIds.includes(r.session_id));
    return {
      ...quizSummary(db, quiz),
      session_count: qSessions.length,
      avg_accuracy: qResults.length
        ? Math.round(qResults.reduce((sum, r) => sum + r.accuracy, 0) / qResults.length)
        : 0,
      participant_count: new Set(
        participants.filter((p) => qSessionIds.includes(p.session_id)).map((p) => p.user_id || p.id)
      ).size,
    };
  });
  const timelineMap = new Map();
  for (const session of sessions) {
    const key = new Date(session.started_at).toISOString().slice(0, 10);
    const bucket = timelineMap.get(key) || { date: key, sessions: 0, players: 0 };
    bucket.sessions += 1;
    bucket.players += participants.filter((p) => p.session_id === session.id).length;
    timelineMap.set(key, bucket);
  }
  return {
    totals: {
      quizzes: quizzes.length,
      published: quizzes.filter((q) => q.status === 'published').length,
      sessions: sessions.length,
      participants: new Set(participants.map((p) => p.user_id || p.id)).size,
      answers: db.answers.filter((a) => sessionIds.includes(a.session_id)).length,
      avg_accuracy: results.length
        ? Math.round(results.reduce((sum, r) => sum + r.accuracy, 0) / results.length)
        : 0,
    },
    per_quiz: perQuiz.sort((a, b) => b.session_count - a.session_count),
    timeline: [...timelineMap.values()].sort((a, b) => a.date.localeCompare(b.date)).slice(-21),
  };
}

export async function activityFeed(limit = 10) {
  const user = requireUser();
  const db = readDb();
  return db.activity.filter((item) => item.user_id === user.id).slice(0, limit);
}

/* ══════════════════════════════════════════════════════════
   NOTIFICATIONS
   Local mirror of public.notifications / notification RPCs.
   ══════════════════════════════════════════════════════════ */

function notificationView(item) {
  return {
    id: item.id,
    user_id: item.user_id,
    type: item.type,
    message: item.message,
    entity_id: item.entity_id ?? null,
    is_read: Boolean(item.is_read),
    created_at: item.created_at,
    updated_at: item.updated_at || item.created_at,
  };
}

function notificationLimit(limit) {
  return Math.max(1, Math.min(100, Number(limit) || 20));
}

function ownNotifications(db, userId) {
  return [...db.activity]
    .filter((item) => item.user_id === userId)
    .sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')));
}

export async function listNotifications(limit = 20, { unreadOnly = false } = {}) {
  const user = requireUser();
  const db = readDb();
  return ownNotifications(db, user.id)
    .filter((item) => !unreadOnly || !item.is_read)
    .slice(0, notificationLimit(limit))
    .map(notificationView);
}

export async function unreadNotificationCount() {
  const user = requireUser();
  const db = readDb();
  return ownNotifications(db, user.id).filter((item) => !item.is_read).length;
}

export async function markNotificationRead(notificationId) {
  const user = requireUser();
  return updateDb(
    (db) => {
      const item = db.activity.find(
        (entry) => entry.id === notificationId && entry.user_id === user.id
      );
      if (!item) throw new ApiError('Notification not found.', 'NOT_FOUND');
      item.is_read = true;
      item.updated_at = iso();
      return notificationView(item);
    },
    { type: 'notification:read' }
  );
}

export async function markAllNotificationsRead() {
  const user = requireUser();
  return updateDb(
    (db) =>
      ownNotifications(db, user.id).reduce((count, item) => {
        if (item.is_read) return count;
        item.is_read = true;
        item.updated_at = iso();
        return count + 1;
      }, 0),
    { type: 'notification:read-all' }
  );
}

/* ══════════════════════════════════════════════════════════
   TEMPLATES
   ══════════════════════════════════════════════════════════ */

export async function listTemplates() {
  return readDb().templates;
}

export async function createQuizFromTemplate(templateId) {
  const user = requireUser();
  const db = readDb();
  const template = db.templates.find((item) => item.id === templateId);
  if (!template) throw new ApiError('Template not found.', 'NOT_FOUND');
  const correctIndexes = (q) => (Array.isArray(q.correct) ? q.correct : [q.correct ?? 0]);
  const payload = {
    title: template.title,
    description: template.description,
    category: CATEGORY_LIST.includes(template.category) ? template.category : 'General',
    visibility: 'private',
    status: 'draft',
    cover_image: '',
    settings: quizSettings({
      auto_advance: template.id !== 'tpl_aids_ar',
      manual_progression: template.id === 'tpl_aids_ar',
    }),
    lang: template.lang || '',
    questions: template.questions.map((q) => ({
      type: q.type,
      prompt: q.prompt,
      time_limit: q.time_limit,
      points: q.points,
      options: (q.options || []).map((text, i) => ({
        text,
        is_correct: correctIndexes(q).includes(i),
      })),
      accepted_answers: q.accepted_answers || [],
      explanation: q.explanation || '',
    })),
  };
  const quiz = await saveQuiz(payload);
  return quiz;
}

/* ══════════════════════════════════════════════════════════
   ROOMS & LIVE GAME
   ══════════════════════════════════════════════════════════ */

export function subscribeRoom(roomId, handler) {
  return subscribeEvents((event) => {
    if (event.type === 'db:changed' || event.type === 'db:reset') {
      handler(event);
    }
  });
}

function findRoom(db, roomId) {
  const room = db.rooms.find((item) => item.id === roomId);
  if (!room) throw new ApiError('Room not found.', 'NOT_FOUND');
  return room;
}

function roomParticipants(db, roomId) {
  return db.participants
    .filter((p) => p.room_id === roomId)
    .sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
}

function roomTeams(db, roomId) {
  return db.teams.filter((team) => team.room_id === roomId);
}

function participantView(participant, db, currentSq, teams) {
  const answered = currentSq
    ? db.answers.some(
        (answer) =>
          answer.session_question_id === currentSq.id &&
          answer.participant_id === participant.id &&
          !answer.unanswered
      )
    : false;
  return {
    id: participant.id,
    name: participant.name,
    avatar_url: participant.avatar_url || '',
    user_id: participant.user_id || null,
    score: participant.score,
    team_id: participant.team_id || null,
    team_name: teams.find((team) => team.id === participant.team_id)?.name || null,
    ready: Boolean(participant.ready),
    is_host: Boolean(participant.is_host),
    online:
      Boolean(participant.connected) &&
      now() - new Date(participant.last_seen || participant.joined_at).getTime() < ONLINE_WINDOW_MS,
    joined_at: participant.joined_at,
    answered,
  };
}

function computeRanks(rows, scoreKey = 'score') {
  const sorted = [...rows].sort(
    (a, b) => b[scoreKey] - a[scoreKey] || String(a.name).localeCompare(String(b.name))
  );
  let lastScore = null;
  let lastRank = 0;
  return sorted.map((row, index) => {
    const score = Number(row[scoreKey]) || 0;
    const rank = score === lastScore ? lastRank : index + 1;
    lastScore = score;
    lastRank = rank;
    return { ...row, rank };
  });
}

function currentSessionQuestion(db, room) {
  if (!room.session_id) return null;
  return (
    db.session_questions.find(
      (sq) => sq.session_id === room.session_id && sq.index === room.current_index
    ) || null
  );
}

function answerOptionIds(answer) {
  if (!answer) return [];
  if (Array.isArray(answer.answer_option_ids) && answer.answer_option_ids.length) {
    return answer.answer_option_ids.map(String);
  }
  return answer.answer_option_id ? [String(answer.answer_option_id)] : [];
}

function recordUnanswered(db, room, sq) {
  if (!sq || sq.status === 'open') return 0;
  let recorded = 0;
  for (const participant of roomParticipants(db, room.id)) {
    const existing = db.answers.find(
      (a) => a.session_question_id === sq.id && a.participant_id === participant.id
    );
    if (existing) continue;
    db.answers.push({
      id: randomId('ans'),
      session_id: room.session_id,
      session_question_id: sq.id,
      question_id: sq.question_id,
      room_id: room.id,
      participant_id: participant.id,
      answer_option_id: null,
      answer_option_ids: [],
      answer_text: '—',
      is_correct: false,
      points: 0,
      time_ms: 0,
      unanswered: true,
      created_at: iso(),
    });
    recorded += 1;
  }
  return recorded;
}

function sanitizeRoomQuestion(db, room, sq, viewerParticipantId) {
  if (!sq) return null;
  const snapshot = sq.question_snapshot || {};
  const participants = roomParticipants(db, room.id);
  const answers = db.answers.filter((a) => a.session_question_id === sq.id);
  const realAnswers = answers.filter((a) => !a.unanswered);
  const myAnswer = viewerParticipantId
    ? answers.find((a) => a.participant_id === viewerParticipantId) || null
    : null;
  const revealed = sq.status === 'closed';
  const options = (snapshot.options || []).map((option) => ({
    id: option.id,
    text: option.text,
    ...(revealed ? { is_correct: Boolean(option.is_correct) } : {}),
    answer_count: realAnswers.filter((a) => answerOptionIds(a).includes(option.id)).length,
  }));
  return {
    id: sq.id,
    question_id: sq.question_id,
    index: sq.index,
    total: db.session_questions.filter((x) => x.session_id === room.session_id).length,
    type: snapshot.type || 'mcq',
    prompt: snapshot.prompt || '',
    image_url: snapshot.image_url || '',
    time_limit: snapshot.time_limit || 20,
    points: snapshot.points || 1000,
    options,
    started_at: sq.started_at,
    ends_at: sq.ends_at,
    status: sq.status,
    server_time: iso(),
    remaining_ms: revealed ? 0 : Math.max(0, new Date(sq.ends_at).getTime() - now()),
    answers_count: realAnswers.length,
    participants_count: participants.length,
    revealed,
    reveal: revealed
      ? {
          correct_option_ids: (snapshot.options || [])
            .filter((option) => option.is_correct)
            .map((option) => option.id),
          correct_option_text: (snapshot.options || [])
            .filter((option) => option.is_correct)
            .map((option) => option.text)
            .join(' / '),
          accepted_answers: snapshot.accepted_answers || [],
          explanation: snapshot.explanation || '',
        }
      : null,
    my_answer: myAnswer
      ? {
          answer_option_id: myAnswer.answer_option_id,
          answer_option_ids: answerOptionIds(myAnswer),
          answer_text: myAnswer.answer_text,
          time_ms: myAnswer.time_ms,
          unanswered: Boolean(myAnswer.unanswered),
          ...(revealed ? { is_correct: myAnswer.is_correct, points: myAnswer.points } : {}),
        }
      : null,
  };
}

function openQuestion(db, room, index) {
  const sq = db.session_questions.find((x) => x.session_id === room.session_id && x.index === index);
  if (!sq) return false;
  const snapshot = sq.question_snapshot || {};
  sq.status = 'open';
  sq.started_at = iso();
  sq.ends_at = iso(now() + (Number(snapshot.time_limit) || 20) * 1000);
  sq.closed_at = null;
  room.current_index = index;
  room.status = 'active';
  room.question_started_at = sq.started_at;
  return true;
}

function closeQuestion(db, room, sq) {
  if (!sq || sq.status !== 'open') return false;
  sq.status = 'closed';
  sq.closed_at = iso();
  recordUnanswered(db, room, sq);
  return true;
}

function finalizeSession(db, room, reason = 'host') {
  if (!room.session_id) return;
  const session = db.sessions.find((s) => s.id === room.session_id);
  if (!session || session.status === 'ended') {
    room.status = 'ended';
    return;
  }
  const sq = currentSessionQuestion(db, room);
  closeQuestion(db, room, sq);
  session.status = 'ended';
  session.ended_at = iso();
  session.end_reason = reason;
  room.status = 'ended';
  room.ended_at = iso();

  const participants = roomParticipants(db, room.id);
  const allQuestions = db.session_questions.filter((x) => x.session_id === session.id);
  // A question the host never opened is still an unanswered question for every player.
  allQuestions.forEach((question) => recordUnanswered(db, room, question));
  const answers = db.answers.filter((a) => a.session_id === session.id);
  const teams = roomTeams(db, room.id);
  const rows = participants.map((participant) => {
    const mine = answers
      .filter((a) => a.participant_id === participant.id)
      .filter((a) => !a.unanswered);
    const correct = mine.filter((a) => a.is_correct).length;
    const score = mine.reduce((sum, a) => sum + (Number(a.points) || 0), 0);
    // Final scores always come from stored answers, never from a client value.
    participant.score = score;
    return {
      session_id: session.id,
      participant_id: participant.id,
      name: participant.name,
      avatar_url: participant.avatar_url || '',
      team_id: participant.team_id || null,
      score,
      correct_count: correct,
      answered_count: mine.length,
      total_questions: allQuestions.length,
      accuracy: allQuestions.length ? Math.round((correct / allQuestions.length) * 100) : 0,
      avg_time_ms: mine.length
        ? Math.round(mine.reduce((sum, a) => sum + a.time_ms, 0) / mine.length)
        : 0,
      created_at: iso(),
    };
  });
  const ranked = computeRanks(rows);
  const teamRows = teams.map((team) => {
    const members = ranked.filter((row) => row.team_id === team.id);
    return {
      team_id: team.id,
      name: team.name,
      color: team.color,
      score: members.reduce((sum, member) => sum + member.score, 0),
      members: members.length,
    };
  });
  const rankedTeams = computeRanks(teamRows);
  db.results = db.results.filter((r) => r.session_id !== session.id);
  for (const row of ranked) {
    const team = rankedTeams.find((t) => t.team_id === row.team_id);
    db.results.push({
      id: randomId('res'),
      ...row,
      rank: row.rank,
      team_rank: team?.rank || null,
    });
  }
  session.team_results = rankedTeams;
  const host = db.users.find((u) => u.id === room.host_id);
  logActivity(
    db,
    room.host_id,
    'session_ended',
    `Finished hosting “${session.quiz_snapshot?.title || 'a quiz'}”`,
    session.id
  );
  // Players signed in receive an activity entry.
  for (const participant of participants) {
    if (participant.user_id) {
      const result = ranked.find((r) => r.participant_id === participant.id);
      logActivity(
        db,
        participant.user_id,
        'session_played',
        `Played “${session.quiz_snapshot?.title || 'a quiz'}” — ${result?.score || 0} points`,
        session.id
      );
    }
  }
  if (!host) {
    // guest host — nothing else to record
  }
}

/**
 * Server-side clock: close expired questions and auto-advance when enabled.
 * Called on every state read and heartbeat.
 */
function tickRoom(db, room) {
  if (!room || room.status !== 'active' || !room.session_id) return false;
  let changed = false;
  const sq = currentSessionQuestion(db, room);
  if (!sq) return false;
  if (sq.status === 'open' && now() >= new Date(sq.ends_at).getTime() + GRACE_MS) {
    closeQuestion(db, room, sq);
    changed = true;
  }
  if (sq.status === 'closed' && room.settings.auto_advance && !room.settings.manual_progression) {
    const closedAt = new Date(sq.closed_at || sq.ends_at).getTime();
    const revealMs = (Number(room.settings.reveal_seconds) || 6) * 1000;
    if (now() >= closedAt + revealMs) {
      const nextIndex = sq.index + 1;
      const hasNext = db.session_questions.some(
        (x) => x.session_id === room.session_id && x.index === nextIndex
      );
      if (hasNext) {
        openQuestion(db, room, nextIndex);
      } else {
        finalizeSession(db, room, 'auto');
      }
      changed = true;
    }
  }
  return changed;
}

function ensureRoomLive(db, roomId) {
  const room = findRoom(db, roomId);
  const changed = tickRoom(db, room);
  if (changed) return { room, changed: true };
  return { room, changed: false };
}

function requireHost(db, room, user) {
  if (!user || room.host_id !== user.id) {
    throw new ApiError('Only the room host can do that.', 'FORBIDDEN');
  }
}

function participantByToken(db, roomId, participantId, token) {
  const participant = db.participants.find((p) => p.id === participantId && p.room_id === roomId);
  if (!participant) throw new ApiError('You are not in this room.', 'NOT_IN_ROOM');
  if (participant.token && token && participant.token !== token) {
    throw new ApiError('Participant session is invalid. Please rejoin.', 'INVALID_PARTICIPANT');
  }
  return participant;
}

function createTeamsForRoom(db, roomId, count) {
  const teams = [];
  for (let i = 0; i < Math.min(4, Math.max(2, count)); i += 1) {
    teams.push({
      id: randomId('team'),
      room_id: roomId,
      name: TEAM_PALETTE[i].name,
      color: TEAM_PALETTE[i].color,
      created_at: iso(),
    });
  }
  db.teams.push(...teams);
  return teams;
}

function buildLeaderboard(db, room, viewerParticipantId) {
  const participants = roomParticipants(db, room.id);
  const teams = roomTeams(db, room.id);
  const individual = computeRanks(
    participants.map((p) => ({
      id: p.id,
      name: p.name,
      avatar_url: p.avatar_url || '',
      score: p.score,
      team_id: p.team_id || null,
      team_name: teams.find((t) => t.id === p.team_id)?.name || null,
      is_viewer: p.id === viewerParticipantId,
    }))
  );
  const teamBoard = computeRanks(
    teams.map((team) => ({
      id: team.id,
      name: team.name,
      color: team.color,
      score: participants.filter((p) => p.team_id === team.id).reduce((sum, p) => sum + p.score, 0),
      members: participants.filter((p) => p.team_id === team.id).length,
    }))
  );
  return { individual, teams: teamBoard };
}

export async function createRoom({ quizId, settings = {} }) {
  const user = requireUser();
  const db = readDb();
  const quiz = db.quizzes.find((item) => item.id === quizId);
  if (!quiz) throw new ApiError('Quiz not found.', 'NOT_FOUND');
  if (quiz.status !== 'published') throw new ApiError('Publish the quiz before hosting it.', 'QUIZ_DRAFT');
  if (quiz.visibility !== 'public' && quiz.owner_id !== user.id) {
    throw new ApiError('This quiz is private.', 'FORBIDDEN');
  }
  if (quizQuestions(db, quizId).length === 0) {
    throw new ApiError('This quiz has no questions yet.', 'QUIZ_EMPTY');
  }
  const roomId = randomId('room');
  const code = roomCode(db);
  const config = defaultSettings({ ...quiz.settings, ...settings });
  await updateDb((draft) => {
    draft.rooms.push({
      id: roomId,
      code,
      quiz_id: quizId,
      host_id: user.id,
      status: 'lobby',
      current_index: -1,
      session_id: null,
      settings: config,
      created_at: iso(),
      started_at: null,
      ended_at: null,
      paused_at: null,
      solo: false,
    });
    if (config.mode === 'team') createTeamsForRoom(draft, roomId, config.team_count);
    logActivity(draft, user.id, 'room_created', `Opened a room for “${quiz.title}”`, roomId);
  }, { roomId });
  return getRoomState(roomId);
}

export async function updateRoomSettings(roomId, settings) {
  const user = requireUser();
  const db = readDb();
  const room = findRoom(db, roomId);
  requireHost(db, room, user);
  if (room.status !== 'lobby') throw new ApiError('Settings can only change in the lobby.', 'ROOM_STARTED');
  const config = defaultSettings({ ...room.settings, ...settings });
  await updateDb((draft) => {
    const target = findRoom(draft, roomId);
    target.settings = config;
    const existingTeams = roomTeams(draft, roomId);
    if (config.mode === 'team' && existingTeams.length === 0) {
      createTeamsForRoom(draft, roomId, config.team_count);
    }
    if (config.mode === 'individual') {
      draft.participants
        .filter((p) => p.room_id === roomId)
        .forEach((p) => {
          p.team_id = null;
        });
      draft.teams = draft.teams.filter((t) => t.room_id !== roomId);
    }
    if (config.mode === 'team' && existingTeams.length > 0) {
      const keep = existingTeams.slice(0, config.team_count).map((t) => t.id);
      draft.participants
        .filter((p) => p.room_id === roomId && p.team_id && !keep.includes(p.team_id))
        .forEach((p) => {
          p.team_id = keep[0] || null;
        });
      draft.teams = draft.teams.filter((t) => t.room_id !== roomId || keep.includes(t.id));
    }
  }, { roomId });
  return getRoomState(roomId);
}

export async function getRoomByCode(code) {
  const clean = String(code || '').trim().toUpperCase();
  const db = readDb();
  const room = db.rooms.find((item) => item.code === clean);
  if (!room) return null;
  const quiz = db.quizzes.find((q) => q.id === room.quiz_id);
  return {
    id: room.id,
    code: room.code,
    status: room.status,
    quiz_title: quiz?.title || 'Quiz',
    host_id: room.host_id,
    participant_count: roomParticipants(db, room.id).length,
    created_at: room.created_at,
  };
}

export async function joinRoom({ code, roomId, displayName }) {
  const db = readDb();
  const room = roomId
    ? db.rooms.find((item) => item.id === roomId)
    : db.rooms.find((item) => item.code === String(code || '').trim().toUpperCase());
  if (!room) throw new ApiError('That room code does not match a live room.', 'ROOM_NOT_FOUND');
  if (room.status === 'ended') throw new ApiError('This game has already ended.', 'ROOM_ENDED');
  const user = getRawUser();
  if (user && room.host_id === user.id) {
    throw new ApiError('You are hosting this room — open the host screen to run the game.', 'IS_HOST');
  }
  const existing = user
    ? db.participants.find((p) => p.room_id === room.id && p.user_id === user.id)
    : null;
  if (existing) {
    return {
      participantId: existing.id,
      token: existing.token,
      roomId: room.id,
      roomCode: room.code,
      name: existing.name,
      rejoin: true,
    };
  }
  if (room.status === 'active' && !room.settings.allow_late_join) {
    throw new ApiError('This game is already in progress and late joining is disabled.', 'LATE_JOIN_DISABLED');
  }
  const name = String(displayName || user?.display_name || '').trim();
  if (name.length < 2 || name.length > 24) {
    throw new ApiError('Enter a display name between 2 and 24 characters.', 'INVALID_NAME');
  }
  const participantId = randomId('p');
  const token = randomId('tok');
  const teams = roomTeams(db, room.id);
  let teamId = null;
  if (room.settings.mode === 'team' && teams.length) {
    const counts = teams.map((team) => ({
      team,
      count: db.participants.filter((p) => p.room_id === room.id && p.team_id === team.id).length,
    }));
    counts.sort((a, b) => a.count - b.count);
    teamId = counts[0].team.id;
  }
  await updateDb((draft) => {
    draft.participants.push({
      id: participantId,
      room_id: room.id,
      session_id: null,
      user_id: user?.id || null,
      name,
      avatar_url: user?.avatar_url || '',
      token,
      score: 0,
      team_id: teamId,
      ready: room.status === 'active',
      connected: true,
      is_host: false,
      joined_at: iso(),
      last_seen: iso(),
    });
    if (user) {
      logActivity(draft, user.id, 'room_joined', `Joined “${room.code}”`, room.id);
    }
  }, { roomId: room.id });
  return {
    participantId,
    token,
    roomId: room.id,
    roomCode: room.code,
    name,
    rejoin: false,
  };
}

export async function rejoinRoom({ roomId, participantId, token }) {
  const db = readDb();
  const participant = participantByToken(db, roomId, participantId, token);
  await updateDb((draft) => {
    const target = draft.participants.find((p) => p.id === participantId);
    target.connected = true;
    target.last_seen = iso();
  }, { roomId });
  return { participantId, token, roomId };
}

export async function heartbeat({ roomId, participantId, token }) {
  const db = readDb();
  const participant = db.participants.find((p) => p.id === participantId && p.room_id === roomId);
  if (!participant) return { ok: false };
  await updateDb((draft) => {
    const target = draft.participants.find((p) => p.id === participantId);
    if (target) {
      target.last_seen = iso();
      target.connected = true;
    }
  }, { roomId });
  return { ok: true };
}

export async function leaveRoom({ roomId, participantId, token }) {
  const db = readDb();
  participantByToken(db, roomId, participantId, token);
  await updateDb((draft) => {
    const target = draft.participants.find((p) => p.id === participantId);
    if (target) {
      target.connected = false;
      target.ready = false;
    }
  }, { roomId });
  return { left: true };
}

export async function setReady({ roomId, participantId, token, ready }) {
  const db = readDb();
  participantByToken(db, roomId, participantId, token);
  await updateDb((draft) => {
    const target = draft.participants.find((p) => p.id === participantId);
    target.ready = Boolean(ready);
    target.last_seen = iso();
  }, { roomId });
  return { ready: Boolean(ready) };
}

export async function chooseTeam({ roomId, participantId, token, teamId }) {
  const db = readDb();
  const room = findRoom(db, roomId);
  const participant = participantByToken(db, roomId, participantId, token);
  if (room.status !== 'lobby') throw new ApiError('Teams are locked once the game starts.', 'ROOM_STARTED');
  if (!roomTeams(db, roomId).some((team) => team.id === teamId)) {
    throw new ApiError('That team is not part of this room.', 'NOT_FOUND');
  }
  await updateDb((draft) => {
    const target = draft.participants.find((p) => p.id === participant.id);
    target.team_id = teamId;
  }, { roomId });
  return { teamId };
}

export async function assignParticipantTeam({ roomId, participantId, teamId }) {
  const user = requireUser();
  const db = readDb();
  const room = findRoom(db, roomId);
  requireHost(db, room, user);
  if (room.status !== 'lobby') throw new ApiError('Teams are locked once the game starts.', 'ROOM_STARTED');
  if (teamId && !roomTeams(db, roomId).some((team) => team.id === teamId)) {
    throw new ApiError('Unknown team.', 'NOT_FOUND');
  }
  await updateDb((draft) => {
    const target = draft.participants.find((p) => p.id === participantId && p.room_id === roomId);
    if (target) target.team_id = teamId || null;
  }, { roomId });
  return { ok: true };
}

export async function createTeam({ roomId, name, color }) {
  const user = requireUser();
  const db = readDb();
  const room = findRoom(db, roomId);
  requireHost(db, room, user);
  if (room.status !== 'lobby') throw new ApiError('Teams are locked once the game starts.', 'ROOM_STARTED');
  const cleanName = String(name || '').trim();
  if (cleanName.length < 2 || cleanName.length > 24) {
    throw new ApiError('Team name must be 2–24 characters.', 'VALIDATION');
  }
  if (roomTeams(db, roomId).length >= 6) throw new ApiError('Maximum of 6 teams.', 'VALIDATION');
  const teamId = randomId('team');
  await updateDb((draft) => {
    draft.teams.push({
      id: teamId,
      room_id: roomId,
      name: cleanName,
      color: /^#[0-9a-f]{6}$/i.test(color || '') ? color : '#6c4cf1',
      created_at: iso(),
    });
  }, { roomId });
  return { teamId };
}

export async function removeParticipant({ roomId, participantId }) {
  const user = requireUser();
  const db = readDb();
  const room = findRoom(db, roomId);
  requireHost(db, room, user);
  if (room.status === 'ended') throw new ApiError('This game has ended.', 'ROOM_ENDED');
  await updateDb((draft) => {
    draft.participants = draft.participants.filter(
      (p) => !(p.id === participantId && p.room_id === roomId)
    );
    draft.answers = draft.answers.filter((a) => a.participant_id !== participantId);
  }, { roomId });
  return { removed: true };
}

export async function startGame(roomId) {
  const user = requireUser();
  const db = readDb();
  const room = findRoom(db, roomId);
  requireHost(db, room, user);
  if (room.status !== 'lobby') throw new ApiError('This room has already started.', 'ROOM_STARTED');
  const participants = roomParticipants(db, roomId);
  if (participants.length === 0) {
    throw new ApiError('At least one player needs to join before you start.', 'NO_PLAYERS');
  }
  const quiz = db.quizzes.find((q) => q.id === room.quiz_id);
  if (!quiz) throw new ApiError('Quiz not found.', 'NOT_FOUND');
  const questions = quizQuestions(db, quiz.id);
  if (!questions.length) throw new ApiError('This quiz has no questions.', 'QUIZ_EMPTY');

  const sessionId = randomId('ses');
  await updateDb((draft) => {
    const target = findRoom(draft, roomId);
    const session = {
      id: sessionId,
      room_id: roomId,
      quiz_id: quiz.id,
      host_id: user.id,
      mode: target.settings.mode,
      status: 'active',
      started_at: iso(),
      ended_at: null,
      quiz_snapshot: {
        title: quiz.title,
        category: quiz.category,
        cover_image: quiz.cover_image,
        question_count: questions.length,
      },
      team_results: [],
    };
    draft.sessions.push(session);
    for (const participant of draft.participants.filter((p) => p.room_id === roomId)) {
      participant.session_id = sessionId;
      participant.score = 0;
      participant.ready = true;
    }
    questions.forEach((question, index) => {
      draft.session_questions.push({
        id: randomId('sq'),
        session_id: sessionId,
        question_id: question.id,
        index,
        status: 'pending',
        started_at: null,
        ends_at: null,
        closed_at: null,
        question_snapshot: {
          id: question.id,
          type: question.type,
          prompt: question.prompt,
          image_url: question.image_url,
          time_limit: question.time_limit,
          points: question.points,
          options: (question.options || []).map((option) => ({
            id: option.id,
            text: option.text,
            is_correct: Boolean(option.is_correct),
          })),
          accepted_answers: question.accepted_answers || [],
          explanation: question.explanation || '',
        },
      });
    });
    target.session_id = sessionId;
    target.status = 'active';
    target.started_at = iso();
    target.current_index = 0;
    openQuestion(draft, target, 0);
    logActivity(draft, user.id, 'session_started', `Started “${quiz.title}”`, sessionId);
  }, { roomId });
  return getRoomState(roomId);
}

export async function pauseGame(roomId) {
  const user = requireUser();
  const db = readDb();
  const room = findRoom(db, roomId);
  requireHost(db, room, user);
  if (room.status !== 'active') throw new ApiError('The game is not running.', 'NOT_ACTIVE');
  await updateDb((draft) => {
    const target = findRoom(draft, roomId);
    target.status = 'paused';
    target.paused_at = iso();
  }, { roomId });
  return getRoomState(roomId);
}

export async function resumeGame(roomId) {
  const user = requireUser();
  const db = readDb();
  const room = findRoom(db, roomId);
  requireHost(db, room, user);
  if (room.status !== 'paused') throw new ApiError('The game is not paused.', 'NOT_PAUSED');
  await updateDb((draft) => {
    const target = findRoom(draft, roomId);
    const pausedFor = target.paused_at ? now() - new Date(target.paused_at).getTime() : 0;
    const sq = currentSessionQuestion(draft, target);
    if (sq && sq.status === 'open' && sq.ends_at) {
      sq.ends_at = iso(new Date(sq.ends_at).getTime() + pausedFor);
    }
    target.status = 'active';
    target.paused_at = null;
  }, { roomId });
  return getRoomState(roomId);
}

export async function advanceQuestion(roomId) {
  const user = requireUser();
  const db = readDb();
  const room = findRoom(db, roomId);
  const isHost = room.host_id === user.id;
  if (!isHost) throw new ApiError('Only the host can move the game forward.', 'FORBIDDEN');
  if (!['active', 'paused'].includes(room.status)) {
    throw new ApiError('The game is not running.', 'NOT_ACTIVE');
  }
  await updateDb((draft) => {
    const target = findRoom(draft, roomId);
    if (target.status === 'paused') {
      target.status = 'active';
      target.paused_at = null;
    }
    const sq = currentSessionQuestion(draft, target);
    if (!sq) return;
    if (sq.status === 'open') {
      closeQuestion(draft, target, sq);
      return;
    }
    const nextIndex = sq.index + 1;
    const hasNext = draft.session_questions.some(
      (x) => x.session_id === target.session_id && x.index === nextIndex
    );
    if (hasNext) openQuestion(draft, target, nextIndex);
    else finalizeSession(draft, target, 'host');
  }, { roomId });
  return getRoomState(roomId);
}

export async function endGame(roomId) {
  const user = requireUser();
  const db = readDb();
  const room = findRoom(db, roomId);
  requireHost(db, room, user);
  if (room.status === 'ended') return getRoomState(roomId);
  await updateDb((draft) => {
    const target = findRoom(draft, roomId);
    finalizeSession(draft, target, 'host');
  }, { roomId });
  return getRoomState(roomId);
}

export async function getRoomState(roomId, viewer = {}) {
  const db = readDb();
  let room = findRoom(db, roomId);
  const tickChanged = tickRoom(db, room);
  if (tickChanged) {
    // Persist the server-side transition.
    return getRoomStateAfterTick(roomId, viewer);
  }
  return buildRoomState(db, room, viewer);
}

async function getRoomStateAfterTick(roomId, viewer) {
  let built = null;
  await updateDb((draft) => {
    const room = findRoom(draft, roomId);
    tickRoom(draft, room);
    built = buildRoomState(draft, room, viewer);
    return built;
  }, { roomId });
  return built;
}

function buildRoomState(db, room, viewer = {}) {
  const quiz = db.quizzes.find((q) => q.id === room.quiz_id);
  const session = room.session_id
    ? db.sessions.find((s) => s.id === room.session_id) || null
    : null;
  const participants = roomParticipants(db, room.id);
  const teams = roomTeams(db, room.id);
  const sq = currentSessionQuestion(db, room);
  const viewerParticipantId = viewer.participantId || null;
  const viewerParticipant = viewerParticipantId
    ? db.participants.find((p) => p.id === viewerParticipantId && p.room_id === room.id)
    : null;
  const leaderboard = buildLeaderboard(db, room, viewerParticipantId);
  const totalQuestions = session
    ? db.session_questions.filter((x) => x.session_id === session.id).length
    : quizQuestions(db, room.quiz_id).length;

  let phase = 'lobby';
  if (room.status === 'ended') phase = 'ended';
  else if (room.status === 'paused') phase = 'paused';
  else if (room.status === 'active') phase = sq?.status === 'closed' ? 'reveal' : 'question';

  return {
    room: {
      id: room.id,
      code: room.code,
      host_id: room.host_id,
      status: room.status,
      settings: room.settings,
      created_at: room.created_at,
      started_at: room.started_at,
      ended_at: room.ended_at,
      current_index: room.current_index,
      solo: Boolean(room.solo),
      quiz_id: room.quiz_id,
    },
    quiz: quiz
      ? {
          id: quiz.id,
          title: quiz.title,
          category: quiz.category,
          cover_image: quiz.cover_image,
          lang: quiz.lang || '',
          creator: publicCreator(db.users.find((u) => u.id === quiz.owner_id)),
          question_count: totalQuestions,
          question_time_total: quizQuestions(db, quiz.id).reduce((sum, q) => sum + q.time_limit, 0),
        }
      : {
          id: room.quiz_id,
          title: session?.quiz_snapshot?.title || 'Quiz',
          category: session?.quiz_snapshot?.category || '',
          cover_image: session?.quiz_snapshot?.cover_image || '',
          creator: null,
          question_count: totalQuestions,
          question_time_total: 0,
        },
    session: session
      ? {
          id: session.id,
          status: session.status,
          started_at: session.started_at,
          ended_at: session.ended_at,
          mode: session.mode,
          question_count: totalQuestions,
        }
      : null,
    phase,
    participants: participants.map((p) => participantView(p, db, sq, teams)),
    teams: teams.map((team) => ({
      id: team.id,
      name: team.name,
      color: team.color,
      members: participants.filter((p) => p.team_id === team.id).length,
      score: participants
        .filter((p) => p.team_id === team.id)
        .reduce((sum, p) => sum + p.score, 0),
    })),
    question: sanitizeRoomQuestion(db, room, sq, viewerParticipantId),
    answered_count: sq
      ? db.answers.filter((a) => a.session_question_id === sq.id && !a.unanswered).length
      : 0,
    leaderboard: leaderboard.individual,
    team_leaderboard: leaderboard.teams,
    my_participant: viewerParticipant
      ? participantView(viewerParticipant, db, sq, teams)
      : null,
    is_host: Boolean(viewer.isHost),
    server_time: iso(),
    total_questions: totalQuestions,
    results_url: session ? `results.html?session=${session.id}` : null,
  };
}

function parseAnswerInput(answer) {
  if (Array.isArray(answer)) return { optionIds: answer.map(String), text: '' };
  if (answer && typeof answer === 'object') {
    const raw = answer.option_ids ?? answer.answer_option_ids ?? answer.options;
    if (Array.isArray(raw)) return { optionIds: raw.map(String), text: String(answer.text ?? '') };
    if (typeof answer.answer_option_id === 'string') {
      return { optionIds: [answer.answer_option_id], text: String(answer.text ?? '') };
    }
    return { optionIds: [], text: String(answer.text ?? '') };
  }
  return { optionIds: [], text: String(answer ?? '') };
}

/**
 * Score an answer from the server snapshot only. Both the accepted answer and
 * the submitted choice are compared as complete sets, so multi-select questions
 * require every correct option and reject every incorrect one.
 */
function scoreAnswer(snapshot, answer) {
  const input = parseAnswerInput(answer);
  if (snapshot.type === 'short') {
    const answerText = input.text.slice(0, 120);
    const normalized = normalizeText(answerText);
    if (!normalized) throw new ApiError('Type an answer first.', 'INVALID_ANSWER');
    const accepted = (snapshot.accepted_answers || []).map(normalizeText);
    return {
      isCorrect: accepted.includes(normalized),
      answerOptionIds: [],
      answerOptionId: null,
      answerText,
      duplicateOptionIds: [],
    };
  }

  const rawIds = input.optionIds.filter((id) => id !== '');
  const selections = [...new Set(rawIds)];
  const duplicateOptionIds = rawIds.filter((id, index) => rawIds.indexOf(id) !== index);
  if (!selections.length) throw new ApiError('Choose at least one answer.', 'INVALID_ANSWER');
  const options = snapshot.options || [];
  const known = new Set(options.map((option) => String(option.id)));
  if (selections.some((id) => !known.has(id))) {
    throw new ApiError('Choose one of the available answers.', 'INVALID_ANSWER');
  }
  const correct = new Set(
    options.filter((option) => option.is_correct).map((option) => String(option.id))
  );
  const selected = new Set(selections);
  const isCorrect =
    correct.size > 0 && selected.size === correct.size && [...selected].every((id) => correct.has(id));
  return {
    isCorrect,
    answerOptionIds: selections,
    answerOptionId: selections[0] || null,
    answerText: options
      .filter((option) => selected.has(String(option.id)))
      .map((option) => option.text)
      .join(' | '),
    duplicateOptionIds,
  };
}

export async function submitAnswer({ roomId, participantId, token, answer }) {
  const db = readDb();
  const room = findRoom(db, roomId);
  const participant = participantByToken(db, roomId, participantId, token);
  if (room.status === 'paused') throw new ApiError('The game is paused.', 'PAUSED');
  if (room.status !== 'active') throw new ApiError('The question is not open.', 'NOT_ACTIVE');
  const sq = currentSessionQuestion(db, room);
  if (!sq) throw new ApiError('No question is open.', 'NO_QUESTION');
  if (sq.status !== 'open') throw new ApiError('This question has already closed.', 'QUESTION_CLOSED');

  const existing = db.answers.find(
    (a) => a.session_question_id === sq.id && a.participant_id === participantId && !a.unanswered
  );
  if (existing) {
    return {
      duplicate: true,
      is_correct: existing.is_correct,
      points: existing.points,
      score: participant.score,
      time_ms: existing.time_ms,
      answer_option_ids: answerOptionIds(existing),
      answer_option_id: existing.answer_option_id || null,
      duplicate_option_ids: [],
    };
  }

  if (now() >= new Date(sq.ends_at).getTime()) {
    // The deadline is taken from the server clock, never from the device.
    await updateDb((draft) => {
      const target = findRoom(draft, roomId);
      closeQuestion(draft, target, currentSessionQuestion(draft, target));
    }, { roomId });
    throw new ApiError('Time is up for this question.', 'LATE_ANSWER');
  }

  const snapshot = sq.question_snapshot || {};
  const scored = scoreAnswer(snapshot, answer);
  const startedMs = new Date(sq.started_at).getTime();
  const endsMs = new Date(sq.ends_at).getTime();
  const totalMs = Math.max(1000, endsMs - startedMs);
  const elapsed = Math.max(0, Math.min(totalMs, now() - startedMs));
  const basePoints = Number(snapshot.points) || 1000;
  const points = scored.isCorrect
    ? Math.max(1, Math.round(basePoints * (1 - 0.5 * (elapsed / totalMs))))
    : 0;
  const timeMs = Math.round(elapsed);

  let newScore = participant.score;
  let timedOut = false;
  await updateDb((draft) => {
    const targetRoom = findRoom(draft, roomId);
    const targetSq = currentSessionQuestion(draft, targetRoom);
    if (!targetSq || targetSq.status !== 'open' || now() >= new Date(targetSq.ends_at).getTime()) {
      if (targetSq?.status === 'open') closeQuestion(draft, targetRoom, targetSq);
      timedOut = true;
      return;
    }
    const duplicate = draft.answers.find(
      (a) => a.session_question_id === targetSq.id && a.participant_id === participantId && !a.unanswered
    );
    if (duplicate) {
      newScore = draft.participants.find((p) => p.id === participantId)?.score || participant.score;
      timedOut = false;
      return;
    }
    draft.answers.push({
      id: randomId('ans'),
      session_id: targetRoom.session_id,
      session_question_id: targetSq.id,
      question_id: targetSq.question_id,
      room_id: roomId,
      participant_id: participantId,
      answer_option_id: scored.answerOptionId,
      answer_option_ids: scored.answerOptionIds,
      answer_text: scored.answerText,
      is_correct: scored.isCorrect,
      points,
      time_ms: timeMs,
      unanswered: false,
      created_at: iso(),
    });
    const targetParticipant = draft.participants.find((p) => p.id === participantId);
    targetParticipant.score += points;
    targetParticipant.last_seen = iso();
    newScore = targetParticipant.score;
  }, { roomId });

  if (timedOut) throw new ApiError('Time is up for this question.', 'LATE_ANSWER');

  return {
    is_correct: scored.isCorrect,
    points,
    score: newScore,
    time_ms: timeMs,
    answer_option_id: scored.answerOptionId,
    answer_option_ids: scored.answerOptionIds,
    duplicate_option_ids: scored.duplicateOptionIds,
  };
}

export async function closeQuestionEarly(roomId) {
  const user = requireUser();
  const db = readDb();
  const room = findRoom(db, roomId);
  requireHost(db, room, user);
  if (room.status !== 'active') throw new ApiError('The game is not running.', 'NOT_ACTIVE');
  await updateDb((draft) => {
    const target = findRoom(draft, roomId);
    closeQuestion(draft, target, currentSessionQuestion(draft, target));
  }, { roomId });
  return getRoomState(roomId);
}

export async function getSessionResults(sessionId, { participantId = null } = {}) {
  const db = readDb();
  const session = db.sessions.find((item) => item.id === sessionId);
  if (!session) throw new ApiError('Results not found.', 'NOT_FOUND');
  const room = db.rooms.find((r) => r.id === session.room_id);
  const quiz = db.quizzes.find((q) => q.id === session.quiz_id);
  const participants = db.participants.filter((p) => p.session_id === sessionId);
  const teams = room ? roomTeams(db, room.id) : [];
  let results = db.results.filter((r) => r.session_id === sessionId);
  if (!results.length && session.status === 'ended') {
    // Defensive recompute if results are missing.
    const answers = db.answers.filter((a) => a.session_id === sessionId);
    const total = db.session_questions.filter((q) => q.session_id === sessionId).length;
    results = computeRanks(
      participants.map((p) => {
        const mine = answers.filter((a) => a.participant_id === p.id);
        const correct = mine.filter((a) => a.is_correct).length;
        return {
          participant_id: p.id,
          name: p.name,
          avatar_url: p.avatar_url,
          team_id: p.team_id,
          score: p.score,
          correct_count: correct,
          answered_count: mine.length,
          total_questions: total,
          accuracy: total ? Math.round((correct / total) * 100) : 0,
          avg_time_ms: mine.length
            ? Math.round(mine.reduce((sum, a) => sum + a.time_ms, 0) / mine.length)
            : 0,
        };
      })
    );
  }
  const ranked = computeRanks(results);
  const teamResults =
    session.team_results?.length > 0
      ? session.team_results
      : computeRanks(
          teams.map((team) => ({
            team_id: team.id,
            name: team.name,
            color: team.color,
            score: ranked
              .filter((r) => r.team_id === team.id)
              .reduce((sum, r) => sum + r.score, 0),
            members: ranked.filter((r) => r.team_id === team.id).length,
          }))
        );
  const answers = db.answers.filter((a) => a.session_id === sessionId);
  const questionStats = db.session_questions
    .filter((sq) => sq.session_id === sessionId)
    .sort((a, b) => a.index - b.index)
    .map((sq) => {
      const qAnswers = answers.filter((a) => a.session_question_id === sq.id);
      return {
        index: sq.index,
        prompt: sq.question_snapshot?.prompt || 'Question',
        type: sq.question_snapshot?.type || 'mcq',
        points: sq.question_snapshot?.points || 0,
        correct_option: (sq.question_snapshot?.options || [])
          .filter((o) => o.is_correct)
          .map((o) => o.text)
          .join(' / '),
        accepted_answers: sq.question_snapshot?.accepted_answers || [],
        answers: qAnswers.length,
        correct: qAnswers.filter((a) => a.is_correct).length,
        accuracy: qAnswers.length
          ? Math.round((qAnswers.filter((a) => a.is_correct).length / qAnswers.length) * 100)
          : 0,
        avg_time_ms: qAnswers.length
          ? Math.round(qAnswers.reduce((sum, a) => sum + a.time_ms, 0) / qAnswers.length)
          : 0,
      };
    });
  const viewer =
    ranked.find((r) => r.participant_id === participantId) ||
    (getRawUser()
      ? ranked.find(
          (r) => participants.find((p) => p.id === r.participant_id)?.user_id === getRawUser()?.id
        )
      : null) ||
    null;
  const host = session.host_id === getRawUser()?.id;
  return {
    session: {
      id: session.id,
      status: session.status,
      started_at: session.started_at,
      ended_at: session.ended_at,
      mode: session.mode,
      host_id: session.host_id,
      duration_ms:
        session.ended_at && session.started_at
          ? new Date(session.ended_at) - new Date(session.started_at)
          : 0,
      quiz_snapshot: session.quiz_snapshot,
    },
    quiz: quiz
      ? {
          id: quiz.id,
          title: quiz.title,
          category: quiz.category,
          cover_image: quiz.cover_image,
          visibility: quiz.visibility,
          status: quiz.status,
        }
      : {
          id: session.quiz_id,
          title: session.quiz_snapshot?.title || 'Quiz',
          category: session.quiz_snapshot?.category || '',
          cover_image: session.quiz_snapshot?.cover_image || '',
          visibility: 'private',
          status: 'draft',
        },
    room: room ? { id: room.id, code: room.code } : null,
    leaderboard: ranked,
    team_leaderboard: teamResults,
    question_stats: questionStats,
    viewer,
    is_host: host,
    totals: {
      players: ranked.length,
      questions: questionStats.length,
      answers: answers.length,
      avg_score: ranked.length
        ? Math.round(ranked.reduce((sum, r) => sum + r.score, 0) / ranked.length)
        : 0,
      avg_accuracy: ranked.length
        ? Math.round(ranked.reduce((sum, r) => sum + r.accuracy, 0) / ranked.length)
        : 0,
      avg_time_ms: answers.length
        ? Math.round(answers.reduce((sum, a) => sum + a.time_ms, 0) / answers.length)
        : 0,
    },
  };
}

export async function listSessionHistory() {
  const user = requireUser();
  const db = readDb();
  const hosted = db.sessions.filter((s) => s.host_id === user.id);
  const participantSessionIds = new Set(
    db.participants.filter((p) => p.user_id === user.id).map((p) => p.session_id)
  );
  const played = db.sessions.filter(
    (s) => participantSessionIds.has(s.id) && s.host_id !== user.id
  );
  const map = [...hosted, ...played]
    .sort((a, b) => new Date(b.started_at) - new Date(a.started_at))
    .map((session) => ({
      id: session.id,
      quiz_id: session.quiz_id,
      quiz_title: session.quiz_snapshot?.title || 'Quiz',
      cover_image: session.quiz_snapshot?.cover_image || '',
      started_at: session.started_at,
      ended_at: session.ended_at,
      status: session.status,
      role: session.host_id === user.id ? 'host' : 'player',
      participants: db.participants.filter((p) => p.session_id === session.id).length,
    }));
  return map;
}

/* ══════════════════════════════════════════════════════════
   SOLO PRACTICE (reuses the room engine)
   ══════════════════════════════════════════════════════════ */

export async function startSolo(quizId, displayName) {
  const db = readDb();
  const quiz = db.quizzes.find((q) => q.id === quizId);
  if (!quiz) throw new ApiError('Quiz not found.', 'NOT_FOUND');
  const user = getRawUser();
  const isOwner = user && quiz.owner_id === user.id;
  if (!isOwner && (quiz.visibility !== 'public' || quiz.status !== 'published')) {
    throw new ApiError('This quiz is not available for practice.', 'NOT_FOUND');
  }
  const questions = quizQuestions(db, quizId);
  if (!questions.length) throw new ApiError('This quiz has no questions yet.', 'QUIZ_EMPTY');
  const roomId = randomId('solo');
  const participantId = randomId('p');
  const token = randomId('tok');
  const sessionId = randomId('ses');
  const name = String(displayName || user?.display_name || 'Solo player').slice(0, 24);

  await updateDb((draft) => {
    draft.rooms.push({
      id: roomId,
      code: `S${Date.now().toString(36).slice(-5).toUpperCase()}`,
      quiz_id: quizId,
      host_id: user?.id || null,
      status: 'active',
      current_index: 0,
      session_id: sessionId,
      settings: defaultSettings({ mode: 'individual', auto_advance: false, show_leaderboard: true }),
      created_at: iso(),
      started_at: iso(),
      ended_at: null,
      paused_at: null,
      solo: true,
    });
    draft.participants.push({
      id: participantId,
      room_id: roomId,
      session_id: sessionId,
      user_id: user?.id || null,
      name,
      avatar_url: user?.avatar_url || '',
      token,
      score: 0,
      team_id: null,
      ready: true,
      connected: true,
      is_host: false,
      joined_at: iso(),
      last_seen: iso(),
    });
    draft.sessions.push({
      id: sessionId,
      room_id: roomId,
      quiz_id: quizId,
      host_id: user?.id || null,
      mode: 'solo',
      status: 'active',
      started_at: iso(),
      ended_at: null,
      quiz_snapshot: {
        title: quiz.title,
        category: quiz.category,
        cover_image: quiz.cover_image,
        question_count: questions.length,
      },
      team_results: [],
    });
    questions.forEach((question, index) => {
      draft.session_questions.push({
        id: randomId('sq'),
        session_id: sessionId,
        question_id: question.id,
        index,
        status: 'pending',
        started_at: null,
        ends_at: null,
        closed_at: null,
        question_snapshot: {
          id: question.id,
          type: question.type,
          prompt: question.prompt,
          image_url: question.image_url,
          time_limit: question.time_limit,
          points: question.points,
          options: (question.options || []).map((option) => ({
            id: option.id,
            text: option.text,
            is_correct: Boolean(option.is_correct),
          })),
          accepted_answers: question.accepted_answers || [],
          explanation: question.explanation || '',
        },
      });
    });
    openQuestion(draft, draft.rooms.find((r) => r.id === roomId), 0);
    if (user) logActivity(draft, user.id, 'practice_started', `Practised “${quiz.title}”`, sessionId);
  }, { roomId });

  return { roomId, participantId, token, sessionId, name };
}

export async function soloAdvance({ roomId, participantId, token }) {
  const db = readDb();
  const room = findRoom(db, roomId);
  if (!room.solo) throw new ApiError('Not a solo room.', 'FORBIDDEN');
  participantByToken(db, roomId, participantId, token);
  await updateDb((draft) => {
    const target = findRoom(draft, roomId);
    const sq = currentSessionQuestion(draft, target);
    if (!sq) return;
    if (sq.status === 'open') {
      closeQuestion(draft, target, sq);
      return;
    }
    const nextIndex = sq.index + 1;
    const hasNext = draft.session_questions.some(
      (x) => x.session_id === target.session_id && x.index === nextIndex
    );
    if (hasNext) openQuestion(draft, target, nextIndex);
    else finalizeSession(draft, target, 'solo');
  }, { roomId });
  return getRoomState(roomId, { participantId });
}

/* ══════════════════════════════════════════════════════════
   LOCAL DATA MANAGEMENT (Settings → development tools)
   ══════════════════════════════════════════════════════════ */

export function storageInfo() {
  let bytes = 0;
  try {
    for (const key of Object.keys(localStorage)) {
      if (key.startsWith('mdlabs:')) bytes += (localStorage.getItem(key) || '').length;
    }
  } catch {
    /* ignore */
  }
  return { bytes, kb: Math.round(bytes / 1024) };
}
