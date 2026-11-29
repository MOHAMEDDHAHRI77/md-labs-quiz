/**
 * Host screen — quiz picker, room setup, lobby, QR invitation and live controls.
 *
 * The backend is authoritative: timers, answer acceptance and scoring all happen
 * server-side (local simulated backend or Supabase Edge Functions). This page
 * only renders state and asks the backend to move the game forward.
 */
import { api, IS_LOCAL } from '../lib/api.js';
import { mountShell } from '../ui/shell.js';
import { avatarHtml, podium, questionTypeMeta, statusBadge } from '../ui/components.js';
import { icon } from '../ui/icons.js';
import { confirmDialog } from '../lib/modal.js';
import { toastError, toastSuccess, toastWarn } from '../lib/toast.js';
import { copyText, downloadQrPng, invitationUrl, qrSvg } from '../lib/qr.js';
import { escapeHtml, formatNumber, qs, queryParam, safeImageUrl } from '../lib/dom.js';
import {
  answerLetter,
  formatDuration,
  hydrateIcons,
  setButtonLoading,
  showPageError,
  showPageLoading,
} from '../lib/page-utils.js';
import { requireAuth } from '../lib/guard.js';
import { celebrate } from '../lib/confetti.js';
import { AIDS_QUIZ_ID } from '../data/seed.js';

const root = qs('#host-root');
const ANSWER_COLORS = ['var(--answer-1)', 'var(--answer-2)', 'var(--answer-3)', 'var(--answer-4)'];
const ANSWER_INKS = ['var(--answer-1-ink)', 'var(--answer-2-ink)', 'var(--answer-3-ink)', 'var(--answer-4-ink)'];
const ANSWER_CONTRASTS = [
  'var(--answer-1-contrast)',
  'var(--answer-2-contrast)',
  'var(--answer-3-contrast)',
  'var(--answer-4-contrast)',
];
const DEFAULT_SETTINGS = {
  mode: 'individual',
  team_count: 2,
  auto_advance: true,
  manual_progression: false,
  show_leaderboard: true,
  allow_late_join: true,
  reveal_seconds: 6,
};

const ANSWER_KEY_NOTE =
  'The proposed keys come from circled choices in the source photograph. The photograph was not supplied for independent verification — review every answer in the builder before starting.';

const state = {
  user: null,
  quizzes: [],
  publicQuizzes: [],
  roomId: cleanId(queryParam('room')),
  selectedQuizId: cleanId(queryParam('quiz')),
  settings: { ...DEFAULT_SETTINGS },
  data: null,
  busy: false,
  refreshing: false,
  signature: '',
  poll: null,
  clock: null,
  unsubscribe: null,
  refreshSoon: null,
  serverOffset: 0,
  celebrated: false,
  playersKey: '',
  teamsKey: '',
  boardKey: '',
};

function cleanId(value) {
  const text = String(value || '').trim();
  if (!text || text.length > 100) return '';
  return /^[A-Za-z0-9_-]+$/.test(text) ? text : '';
}

function plural(count, word) {
  return `${count} ${word}${Number(count) === 1 ? '' : 's'}`;
}

function coverThumb(quiz, size = 58) {
  const cover = safeImageUrl(quiz.cover_image);
  const inner = cover
    ? `<img src="${escapeHtml(cover)}" alt="" style="width:100%;height:100%;object-fit:cover" />`
    : icon('layers', { size: 20 });
  return `<span class="recent-quiz-thumb" style="width:${size}px;height:${Math.round(size * 0.76)}px">${inner}</span>`;
}

function selectedQuiz() {
  return [...state.quizzes, ...state.publicQuizzes].find((quiz) => quiz.id === state.selectedQuizId) || null;
}

function settingsFromQuiz(quiz) {
  const settings = quiz?.settings || {};
  const manual = settings.manual_progression === true || quiz?.id === AIDS_QUIZ_ID;
  return {
    ...DEFAULT_SETTINGS,
    ...settings,
    manual_progression: manual,
    auto_advance: manual ? false : settings.auto_advance !== false,
  };
}

function needsAnswerReview(quiz) {
  return Boolean(quiz?.id === AIDS_QUIZ_ID || quiz?.settings?.verify_answers);
}

function isArabic(data) {
  const text = [data?.quiz?.lang, data?.quiz?.title, data?.question?.prompt].join(' ');
  if (data?.quiz?.lang === 'ar') return true;
  return /[\u0600-\u06FF]/.test(text);
}

/* ── Boot ─────────────────────────────────────────────────── */

async function boot() {
  await mountShell({ active: '' });
  state.user = await requireAuth();
  if (!state.user) return;

  root.addEventListener('click', onClick);
  root.addEventListener('change', onChange);
  root.addEventListener('input', onInput);
  root.addEventListener('submit', onSubmit);
  window.addEventListener('beforeunload', cleanup);
  document.addEventListener('visibilitychange', onVisibility);

  if (state.roomId) await loadRoom();
  else await loadPicker();

  state.clock = setInterval(updateTimer, 200);
}

function cleanup() {
  stopWatchers();
  if (state.clock) clearInterval(state.clock);
  state.clock = null;
}

function onVisibility() {
  if (!document.hidden && state.roomId) refreshState();
}

/* ── Picker ───────────────────────────────────────────────── */

async function loadPicker() {
  showPageLoading(root, 'Loading your quizzes…');
  try {
    const [mine, publicPage] = await Promise.all([
      api.quizzes.listMine(),
      api.quizzes.listPublic({ limit: 12, sort: 'popular' }),
    ]);
    state.quizzes = mine;
    state.publicQuizzes = (publicPage.items || []).filter(
      (quiz) => !mine.some((own) => own.id === quiz.id)
    );

    if (state.selectedQuizId && !selectedQuiz()) {
      // A deep link can point at a public quiz outside the first page.
      try {
        const quiz = await api.quizzes.get(state.selectedQuizId);
        if (quiz.status === 'published') state.publicQuizzes.unshift(quiz);
      } catch {
        state.selectedQuizId = '';
      }
    }

    if (!selectedQuiz() || selectedQuiz().status !== 'published') {
      const firstPublished =
        mine.find((quiz) => quiz.status === 'published') ||
        state.publicQuizzes.find((quiz) => quiz.status === 'published');
      state.selectedQuizId = firstPublished?.id || '';
    }
    if (selectedQuiz()) state.settings = settingsFromQuiz(selectedQuiz());

    renderPicker();
  } catch (error) {
    showPageError(root, {
      title: 'Could not load your quizzes',
      message: error?.message || 'Try again in a moment.',
      actionHref: 'dashboard.html',
      actionLabel: 'Back to dashboard',
    });
  }
}

function pickerRow(quiz) {
  const selected = quiz.id === state.selectedQuizId;
  const meta = `${plural(quiz.question_count, 'question')} · ${quiz.category}`;
  if (quiz.status !== 'published') {
    return `<div class="picker-row is-disabled">
      ${coverThumb(quiz)}
      <span class="grow" style="min-width:0">
        <strong>${escapeHtml(quiz.title)}</strong>
        <span class="picker-meta">${escapeHtml(meta)}</span>
      </span>
      ${statusBadge(quiz.status)}
      <a class="btn btn-ghost btn-sm" href="builder.html?id=${encodeURIComponent(quiz.id)}">${icon('edit', { size: 14 })} Edit</a>
    </div>`;
  }
  return `<button type="button" class="picker-row ${selected ? 'selected' : ''}" data-pick="${quiz.id}" aria-pressed="${selected}">
    ${coverThumb(quiz)}
    <span class="grow" style="min-width:0">
      <strong>${escapeHtml(quiz.title)}</strong>
      <span class="picker-meta">${escapeHtml(meta)}</span>
    </span>
    ${selected ? `<span class="badge badge-teal">${icon('check', { size: 12 })} Selected</span>` : statusBadge(quiz.status)}
  </button>`;
}

function toggleRow(settings, prefix, name, label, hint, { disabled = false } = {}) {
  return `<div class="setting-row">
    <div><strong>${label}</strong><span>${hint}</span></div>
    <label class="switch">
      <input type="checkbox" name="${name}" id="${prefix}-${name}" ${settings[name] ? 'checked' : ''} ${disabled ? 'disabled' : ''} />
      <span class="switch-track"></span>
    </label>
  </div>`;
}

function settingsFields(settings, prefix, { requireManual = false } = {}) {
  const manual = requireManual || settings.manual_progression === true;
  return `
    <div class="field">
      <label class="field-label" for="${prefix}-mode">Game mode</label>
      <select class="select" id="${prefix}-mode" name="mode">
        <option value="individual" ${settings.mode === 'individual' ? 'selected' : ''}>Individual players</option>
        <option value="team" ${settings.mode === 'team' ? 'selected' : ''}>Teams</option>
      </select>
    </div>
    <div class="field ${settings.mode === 'team' ? '' : 'hidden'}" id="${prefix}-teams-field">
      <label class="field-label" for="${prefix}-team-count">Number of teams</label>
      <select class="select" id="${prefix}-team-count" name="team_count">
        ${[2, 3, 4]
          .map((count) => `<option value="${count}" ${settings.team_count === count ? 'selected' : ''}>${count} teams</option>`)
          .join('')}
      </select>
      <span class="field-help">Players pick a team in the lobby, or you can assign them.</span>
    </div>
    <div class="field">
      <label class="field-label" for="${prefix}-reveal">
        Reveal time <span class="hint" id="${prefix}-reveal-value">${settings.reveal_seconds}s</span>
      </label>
      <input class="input" type="range" min="3" max="15" step="1" id="${prefix}-reveal" name="reveal_seconds" value="${settings.reveal_seconds}" />
      <span class="field-help">How long the correct answer stays on screen. ${manual ? 'The next question opens only when you choose Next.' : 'The next question opens automatically after this window.'}</span>
    </div>
    <div class="settings-list" style="margin-bottom:16px">
      ${toggleRow(settings, prefix, 'manual_progression', 'Host-controlled progression', 'Questions never advance on their own; you decide when to move on.', {
        disabled: requireManual,
      })}
      ${requireManual ? `<input type="hidden" name="manual_progression" value="true" />` : ''}
      <div class="setting-row ${manual ? 'is-muted-setting' : ''}">
        <div><strong>Auto-advance</strong><span>${manual ? 'Disabled while host-controlled progression is on.' : 'Move to the next question automatically'}</span></div>
        <label class="switch">
          <input type="checkbox" name="auto_advance" id="${prefix}-auto_advance" ${settings.auto_advance && !manual ? 'checked' : ''} ${manual ? 'disabled' : ''} />
          <span class="switch-track"></span>
        </label>
      </div>
      ${toggleRow(settings, prefix, 'show_leaderboard', 'Show leaderboard', 'Players see live standings between questions')}
      ${toggleRow(settings, prefix, 'allow_late_join', 'Allow late joining', 'Players can join after the first question')}
    </div>`;
}

function setupMarkup(quiz) {
  const settings = state.settings;
  const requireManual = needsAnswerReview(quiz);
  return `
    <h2 style="font-size:1rem;margin-bottom:4px">Room setup</h2>
    <p class="text-xs text-muted" style="margin-bottom:14px">Settings lock when the game starts.</p>
    ${
      quiz
        ? `<div class="picker-selected">
            ${coverThumb(quiz, 54)}
            <div class="grow" style="min-width:0">
              <strong>${escapeHtml(quiz.title)}</strong>
              <span>${plural(quiz.question_count, 'question')} · ~${quiz.estimated_minutes || 1} min</span>
            </div>
          </div>`
        : `<div class="alert alert-warn">${icon('info', { size: 18 })}<div class="grow">Choose a published quiz to continue.</div></div>`
    }
    ${
      requireManual
        ? `<div class="verification-card" id="setup-verification">
            <span class="vc-icon">${icon('shield', { size: 18 })}</span>
            <div class="grow">
              <strong>Review the proposed answer keys</strong>
              <span>${ANSWER_KEY_NOTE}</span>
              <a class="btn btn-outline btn-sm" href="builder.html?id=${encodeURIComponent(quiz.id)}">${icon('edit', { size: 14 })} Open in builder</a>
            </div>
          </div>`
        : ''
    }
    <form id="setup-form" novalidate>
      ${settingsFields(settings, 'setup', { requireManual })}
      <button class="btn btn-primary btn-lg btn-block" type="submit" ${quiz ? '' : 'disabled'}>
        ${icon('play', { size: 18 })} Create room
      </button>
    </form>`;
}

function renderPicker() {
  const quiz = selectedQuiz();
  const mine = state.quizzes;
  const publicQuizzes = state.publicQuizzes;
  root.innerHTML = `
    <div class="game-topbar">
      <div class="gt-title">
        <span class="eyebrow">${icon('qr', { size: 14 })} Host a game</span>
        <h1>Run a live quiz</h1>
        <p>Choose a published quiz, set the room rules, then invite players with a code or QR.</p>
      </div>
      <div class="game-topbar-actions">
        <a class="btn btn-outline btn-sm" href="join.html">${icon('play', { size: 15 })} <span>Join instead</span></a>
        <a class="btn btn-ghost btn-sm" href="dashboard.html">${icon('grid', { size: 15 })} <span>Dashboard</span></a>
      </div>
    </div>
    <div class="lobby-grid">
      <div class="lobby-main">
        <section class="lobby-card">
          <div class="flex items-center justify-between gap-2 mb-2">
            <div>
              <h2 style="font-size:1rem">Your quizzes</h2>
              <p class="text-xs text-muted" style="margin:2px 0 0">Published quizzes can be hosted immediately.</p>
            </div>
            <a class="btn btn-ghost btn-sm" href="builder.html">${icon('plus', { size: 15 })} New</a>
          </div>
          ${
            mine.length
              ? `<div class="picker-list">${mine.map(pickerRow).join('')}</div>`
              : `<div class="empty-lobby">
                  <span class="empty-icon">${icon('layers', { size: 24 })}</span>
                  <div><strong>You have not created a quiz yet</strong><br>Build one, publish it, then host it live.</div>
                  <a class="btn btn-primary btn-sm" href="builder.html">${icon('plus', { size: 15 })} Create a quiz</a>
                </div>`
          }
        </section>
        ${
          publicQuizzes.length
            ? `<section class="lobby-card">
                <h2 style="font-size:1rem">Public quizzes you can host</h2>
                <p class="text-xs text-muted" style="margin:2px 0 14px">Published by the community. Your room keeps your own settings.</p>
                <div class="picker-list">${publicQuizzes.map(pickerRow).join('')}</div>
              </section>`
            : ''
        }
      </div>
      <aside class="lobby-side">
        <section class="lobby-card" id="picker-setup">${setupMarkup(quiz)}</section>
        <section class="lobby-card" style="background:var(--surface-2)">
          <h3 style="font-size:0.9rem;margin-bottom:8px;display:flex;align-items:center;gap:6px">${icon('shield', { size: 16 })} Fair play by design</h3>
          <p class="text-xs text-muted" style="margin:0;line-height:1.65">
            Points and timer windows are computed by the backend, not the browser. Faster correct answers earn more,
            and duplicate submissions never score twice.
          </p>
          ${
            IS_LOCAL
              ? `<p class="text-xs" style="margin:10px 0 0;color:var(--warning);font-weight:600">
                  Local development mode: rooms are shared between tabs of this browser only.
                </p>`
              : ''
          }
        </section>
      </aside>
    </div>`;
  hydrateIcons(root);
}

/* ── Room loading ─────────────────────────────────────────── */

async function loadRoom() {
  showPageLoading(root, 'Loading the room…');
  try {
    const data = await api.rooms.state(state.roomId, { isHost: true });
    if (!data?.room) throw new Error('Room not found.');
    if (data.room.host_id && data.room.host_id !== state.user.id) {
      renderNotHost(data);
      return;
    }
    applyState(data, { force: true });
    startWatchers();
  } catch (error) {
    showPageError(root, {
      title: 'Could not open that room',
      message: error?.message || 'The room may have been removed or belongs to another host.',
      actionHref: 'host.html',
      actionLabel: 'Host a quiz',
    });
  }
}

async function refreshState({ silent = true } = {}) {
  if (!state.roomId || state.refreshing) return null;
  state.refreshing = true;
  try {
    const data = await api.rooms.state(state.roomId, { isHost: true });
    if (!data?.room) return null;
    if (data.room.host_id && data.room.host_id !== state.user.id) {
      stopWatchers();
      renderNotHost(data);
      return null;
    }
    applyState(data);
    return data;
  } catch (error) {
    if (error?.code === 'NOT_FOUND') {
      stopWatchers();
      showPageError(root, {
        title: 'Room not found',
        message: 'This room no longer exists. Create a new room to keep hosting.',
        actionHref: 'host.html',
        actionLabel: 'Host a quiz',
      });
    } else if (!silent) {
      toastError(error?.message || 'Could not refresh the room.');
    }
    return null;
  } finally {
    state.refreshing = false;
  }
}

function startWatchers() {
  stopWatchers();
  state.poll = setInterval(() => refreshState(), 1500);
  try {
    const maybeUnsubscribe = api.rooms.subscribe(state.roomId, () => {
      if (state.refreshSoon) return;
      state.refreshSoon = setTimeout(() => {
        state.refreshSoon = null;
        refreshState();
      }, 260);
    });
    if (typeof maybeUnsubscribe?.then === 'function') {
      maybeUnsubscribe.then((unsubscribe) => {
        state.unsubscribe = unsubscribe;
      }).catch(() => {});
    } else {
      state.unsubscribe = maybeUnsubscribe;
    }
  } catch {
    /* Polling still keeps the room in sync if realtime is unavailable. */
  }
}

function stopWatchers() {
  if (state.poll) clearInterval(state.poll);
  state.poll = null;
  if (state.refreshSoon) clearTimeout(state.refreshSoon);
  state.refreshSoon = null;
  if (typeof state.unsubscribe === 'function') {
    try {
      state.unsubscribe();
    } catch {
      /* already closed */
    }
  }
  state.unsubscribe = null;
}

function applyState(data, { force = false } = {}) {
  const previous = state.data;
  state.data = data;
  state.serverOffset = new Date(data.server_time).getTime() - Date.now();
  const signature = [
    data.phase,
    data.room.status,
    data.question?.id || '',
    data.question?.status || '',
    data.question?.revealed ? 'revealed' : 'hidden',
    JSON.stringify(data.room.settings || {}),
  ].join('|');

  if (force || signature !== state.signature) {
    state.signature = signature;
    if (data.phase === 'ended' && previous?.phase !== 'ended') state.celebrated = false;
    renderRoom();
  } else {
    patchRoom();
  }
}

/* ── Rendering ────────────────────────────────────────────── */

function renderRoom() {
  const data = state.data;
  if (!data) return;
  if (data.phase === 'ended') renderEnded();
  else if (data.phase === 'lobby') renderLobby();
  else renderStage();
  hydrateIcons(root);
  updateTimer();
  if (data.phase === 'ended' && !state.celebrated) {
    state.celebrated = true;
    celebrate({ count: 80 });
  }
}

function topbar({ badge, badgeClass, title, subtitle, actions }) {
  return `<div class="game-topbar">
    <div class="gt-title">
      <span class="live-badge ${badgeClass || ''}">${badge}</span>
      <h1>${escapeHtml(title)}</h1>
      <p>${subtitle}</p>
    </div>
    <div class="game-topbar-actions">${actions}</div>
  </div>`;
}

function roomCodePill(code) {
  return `<span class="room-code-display"><span class="rc-label">Room</span>${escapeHtml(code)}</span>`;
}

/** QR/deep-link invitations auto-join signed-in players using their profile name. */
function joinInviteUrl(code) {
  return `${invitationUrl(code)}&auto=1`;
}

function playersKey(data) {
  return data.participants
    .map((p) => `${p.id}:${p.team_id || ''}:${p.online ? 1 : 0}:${p.ready ? 1 : 0}:${p.score}`)
    .join('|');
}

function teamsKey(data) {
  return `${data.teams.map((t) => `${t.id}:${t.members}:${t.score}`).join('|')}::${data.participants
    .map((p) => `${p.id}:${p.team_id || ''}`)
    .join('|')}`;
}

function playerChip(player, data) {
  const teamMode = data.room.settings.mode === 'team';
  const teamSelect = teamMode
    ? `<select class="select pc-team-select" data-team-select data-player-id="${player.id}" aria-label="Assign a team to ${escapeHtml(player.name)}">
        <option value="">No team</option>
        ${data.teams
          .map(
            (team) =>
              `<option value="${team.id}" ${player.team_id === team.id ? 'selected' : ''}>${escapeHtml(team.name)}</option>`
          )
          .join('')}
      </select>`
    : '';
  return `<div class="player-chip ${player.online ? '' : 'offline'} ${teamMode ? 'wrap' : ''}">
    ${avatarHtml(player.name, player.avatar_url, '')}
    <div class="pc-name">
      <strong>${escapeHtml(player.name)}</strong>
      <span>${player.online ? 'Online' : 'Offline'}${player.team_name ? ` · ${escapeHtml(player.team_name)}` : ''}</span>
    </div>
    <span class="pc-status"><span class="pc-dot"></span></span>
    <button class="btn btn-icon btn-ghost btn-sm" type="button" data-action="remove-player" data-player-id="${player.id}" aria-label="Remove ${escapeHtml(player.name)}" title="Remove player">${icon('x', { size: 14 })}</button>
    ${teamSelect}
  </div>`;
}

function playersMarkup(data) {
  if (!data.participants.length) {
    return `<div class="empty-lobby">
      <span class="empty-icon">${icon('users', { size: 24 })}</span>
      <div><strong>No players yet</strong><br>Share code <b>${escapeHtml(data.room.code)}</b> or the QR invitation to get started.</div>
    </div>`;
  }
  return `<div class="player-grid" ${data.room.settings.mode === 'team' ? 'style="grid-template-columns:repeat(auto-fill,minmax(220px,1fr))"' : ''}>
    ${data.participants.map((player) => playerChip(player, data)).join('')}
  </div>`;
}

function teamLanesMarkup(data) {
  if (!data.teams.length) {
    return `<div class="team-lane-empty">No teams yet. Add one below.</div>`;
  }
  return data.teams
    .map((team) => {
      const members = data.participants.filter((player) => player.team_id === team.id);
      return `<div class="team-lane">
        <div class="team-lane-head" style="background:${team.color}">
          <span>${escapeHtml(team.name)}</span>
          <span class="tl-count">${members.length}</span>
        </div>
        <div class="team-lane-body">
          ${
            members.length
              ? members
                  .map(
                    (player) => `<div class="player-chip ${player.online ? '' : 'offline'}">
                      ${avatarHtml(player.name, player.avatar_url, 'avatar-sm')}
                      <div class="pc-name"><strong>${escapeHtml(player.name)}</strong></div>
                    </div>`
                  )
                  .join('')
              : `<div class="team-lane-empty">Empty lane</div>`
          }
        </div>
      </div>`;
    })
    .join('');
}

function lobbyTeamCard(data) {
  return `<section class="lobby-card">
    <div class="flex items-center justify-between gap-2 mb-2">
      <h2 style="font-size:1rem">Teams</h2>
      <span class="badge badge-neutral">${plural(data.teams.length, 'team')}</span>
    </div>
    <div class="team-lanes" id="lobby-teams">${teamLanesMarkup(data)}</div>
    <form id="team-form" class="flex gap-1 mt-2" style="margin-top:14px">
      <input class="input input-sm" name="team_name" maxlength="24" minlength="2" placeholder="Add a team name" aria-label="New team name" />
      <button class="btn btn-outline btn-sm" type="submit">${icon('plus', { size: 14 })} Add</button>
    </form>
  </section>`;
}

function renderLobby() {
  const data = state.data;
  const settings = data.room.settings;
  const code = data.room.code;
  const invite = joinInviteUrl(code);
  const isTeam = settings.mode === 'team';
  const playerCount = data.participants.length;
  const requireManual = needsAnswerReview(data.quiz);
  root.classList.toggle('arabic-content', isArabic(data));

  root.innerHTML = `
    ${topbar({
      badge: 'Lobby open',
      badgeClass: 'lobby',
      title: data.quiz.title,
      subtitle: `${escapeHtml(data.quiz.category || 'Quiz')} · ${plural(data.total_questions, 'question')} · ${isTeam ? 'Teams' : 'Individual'} mode`,
      actions: `${roomCodePill(code)}
        <a class="btn btn-outline btn-sm" href="quiz.html?id=${encodeURIComponent(data.quiz.id)}">${icon('compass', { size: 15 })} <span>Quiz</span></a>
        <a class="btn btn-ghost btn-sm" href="dashboard.html">${icon('grid', { size: 15 })} <span>Dashboard</span></a>`,
    })}
    <div class="lobby-grid">
      <div class="lobby-main">
        <section class="lobby-code-hero">
          <span class="lch-label">Room code</span>
          <div class="lobby-code" id="lobby-code">${escapeHtml(code)}</div>
          <p>Share this code, or let players scan the QR invitation.</p>
          <div class="lobby-code-actions">
            <button class="btn btn-primary btn-sm" type="button" data-action="copy-code">${icon('copy', { size: 15 })} Copy code</button>
            <button class="btn btn-outline btn-sm" type="button" data-action="copy-link">${icon('link', { size: 15 })} Copy link</button>
            <button class="btn btn-outline btn-sm" type="button" data-action="share">${icon('share', { size: 15 })} Share</button>
          </div>
          <div class="lobby-meta">
            <span>${icon('users', { size: 14 })} <b id="lobby-count">${playerCount}</b>&nbsp;player${playerCount === 1 ? '' : 's'}</span>
            <span>${icon('layers', { size: 14 })} ${plural(data.total_questions, 'question')}</span>
            <span>${icon('clock', { size: 14 })} ~${data.quiz.question_time_total ? Math.max(1, Math.round(data.quiz.question_time_total / 60)) : 1} min</span>
          </div>
        </section>

        <section class="lobby-card">
          <div class="flex items-center justify-between gap-2 mb-2">
            <h2 style="font-size:1rem;display:flex;align-items:center;gap:7px">
              Players <span class="badge badge-neutral" id="lobby-count-badge">${playerCount}</span>
            </h2>
            <button class="btn btn-ghost btn-sm" type="button" data-action="refresh">${icon('refresh', { size: 15 })} Refresh</button>
          </div>
          <div id="lobby-players">${playersMarkup(data)}</div>
        </section>

        ${isTeam ? lobbyTeamCard(data) : ''}

        <section class="lobby-card">
          <h2 style="font-size:1rem;margin-bottom:4px">Room settings</h2>
          <p class="text-xs text-muted" style="margin-bottom:14px">Save changes before you start. Teams are locked once the game begins.</p>
          <form id="lobby-settings-form">
            ${settingsFields(settings, 'lobby', { requireManual })}
            <button class="btn btn-outline btn-block" type="submit">${icon('settings', { size: 16 })} Save settings</button>
          </form>
        </section>
      </div>

      <aside class="lobby-side">
        ${
          requireManual
            ? `<section class="lobby-card verification-card" id="lobby-verification">
                <span class="vc-icon">${icon('shield', { size: 18 })}</span>
                <div class="grow">
                  <h2 style="font-size:0.95rem">Verify the answer keys</h2>
                  <p class="host-tip">${ANSWER_KEY_NOTE}</p>
                  <a class="btn btn-outline btn-sm" href="builder.html?id=${encodeURIComponent(data.quiz.id)}">${icon('edit', { size: 14 })} Edit answers in builder</a>
                </div>
              </section>`
            : ''
        }
        <section class="lobby-card qr-panel">
          <h2>Scan to join</h2>
          <p>Point a phone camera at the code. The join page opens with the room code filled in.</p>
          <div class="qr-frame">${qrSvg(invite, { size: 210 })}</div>
          <div class="qr-actions">
            <button class="btn btn-primary btn-sm" type="button" data-action="download-qr">${icon('download', { size: 15 })} Download PNG</button>
            <a class="btn btn-outline btn-sm" href="${escapeHtml(invite)}" target="_blank" rel="noopener">${icon('arrow-right', { size: 15 })} Open join page</a>
          </div>
          <span class="qr-invite-url">${escapeHtml(invite)}</span>
        </section>

        <section class="lobby-card host-controls">
          <h2 style="font-size:1rem">Host controls</h2>
          <p class="host-tip">Players can join until you start. Late joining follows the room setting.</p>
          <button class="btn btn-primary btn-lg btn-block" type="button" data-action="start" id="lobby-start" ${playerCount === 0 ? 'disabled' : ''}>
            ${icon('play', { size: 18 })} Start game
          </button>
          <p class="host-tip" id="lobby-start-hint">${
            playerCount === 0
              ? 'Waiting for at least one player to join.'
              : 'Ready when you are — question 1 opens immediately.'
          }</p>
        </section>

        <section class="lobby-card" style="background:var(--surface-2)">
          <h3 style="font-size:0.9rem;margin-bottom:8px;display:flex;align-items:center;gap:6px">${icon('smartphone', { size: 16 })} Joining tips</h3>
          <ol class="text-xs text-muted" style="margin:0;padding-left:18px;line-height:1.8">
            <li>Players open <b>join.html</b> or scan the QR.</li>
            <li>They enter the code and a display name.</li>
            <li>No account is required to play.</li>
          </ol>
        </section>
      </aside>
    </div>`;

  state.playersKey = playersKey(data);
  state.teamsKey = teamsKey(data);
}

function leaderboardMarkup(rows, { limit = 8 } = {}) {
  if (!rows?.length) return `<p class="lb-empty">No scores yet.</p>`;
  return `<div class="lb-list">${rows
    .slice(0, limit)
    .map(
      (row) => `<div class="lb-row ${row.is_viewer ? 'me' : ''}">
        <span class="lb-rank">${row.rank}</span>
        <span class="lb-name">${escapeHtml(row.name)}${
          row.team_name ? ` <span class="lb-team">${escapeHtml(row.team_name)}</span>` : ''
        }</span>
        <span class="lb-score">${formatNumber(row.score)}</span>
      </div>`
    )
    .join('')}</div>`;
}

function teamBoardMarkup(rows) {
  if (!rows?.length) return `<p class="lb-empty">No teams yet.</p>`;
  return `<div class="team-board">${rows
    .map(
      (team) => `<div class="team-board-row">
        <span class="team-board-dot" style="background:${team.color}"></span>
        <span>${escapeHtml(team.name)}</span>
        <strong>${formatNumber(team.score)}</strong>
      </div>`
    )
    .join('')}</div>`;
}

function answerGrid(q) {
  return `<div class="answer-grid">${q.options
    .map((option, index) => {
      let cls = '';
      if (q.revealed) cls = option.is_correct ? 'correct' : 'dim';
      const answerIndex = index % ANSWER_COLORS.length;
      return `<div class="answer-btn ${cls}" style="--answer-color:${ANSWER_COLORS[answerIndex]};--answer-ink:${ANSWER_INKS[answerIndex]};--answer-contrast:${ANSWER_CONTRASTS[answerIndex]}">
        <span class="ans-letter">${answerLetter(index)}</span>
        <span class="ans-text">${escapeHtml(option.text)}</span>
        <span class="ans-count" data-option-count="${option.id}">${plural(option.answer_count || 0, 'answer')}</span>
      </div>`;
    })
    .join('')}</div>`;
}

function shortAnswerPanel(q, data) {
  if (q.revealed) {
    const accepted = q.reveal?.accepted_answers || [];
    return `<div class="short-answer-form">
      <div class="alert alert-success">
        ${icon('check-circle', { size: 18 })}
        <div class="grow"><strong>Accepted answers:</strong> ${escapeHtml(accepted.join(' · ') || '—')}</div>
      </div>
      <p class="short-answer-hint">${data.answered_count} of ${data.participants.length} players answered</p>
    </div>`;
  }
  return `<div class="short-answer-form">
    <div class="alert">
      ${icon('edit', { size: 18 })}
      <div class="grow">Players are typing on their own devices. Accepted answers stay hidden until you close the question.</div>
    </div>
    <p class="short-answer-hint">${data.answered_count} of ${data.participants.length} players answered</p>
  </div>`;
}

function answeredStrip(data) {
  const answered = data.participants.filter((player) => player.answered);
  return `<span class="has-count">${data.answered_count}</span> of ${data.participants.length} answered
    <div class="avatar-stack">${answered
      .slice(0, 6)
      .map((player) => avatarHtml(player.name, player.avatar_url, 'avatar-sm'))
      .join('')}</div>`;
}

function stageControls(data) {
  const q = data.question;
  if (data.phase === 'paused') {
    return `<button class="btn btn-primary" type="button" data-action="resume">${icon('play', { size: 16 })} Resume game</button>
      <button class="btn btn-ghost" type="button" data-action="end" style="color:var(--danger)">${icon('flag', { size: 16 })} End game</button>`;
  }
  if (q?.revealed) {
    const last = q.index + 1 >= q.total;
    return `<button class="btn btn-primary" type="button" data-action="next">${
      last ? `${icon('trophy', { size: 16 })} Finish & show results` : `${icon('skip-forward', { size: 16 })} Next question`
    }</button>
      <button class="btn btn-ghost" type="button" data-action="end" style="color:var(--danger)">${icon('flag', { size: 16 })} End game</button>`;
  }
  return `<button class="btn btn-primary" type="button" data-action="close-question">${icon('skip-forward', { size: 16 })} Close question</button>
    <button class="btn btn-outline" type="button" data-action="pause">${icon('pause', { size: 16 })} Pause</button>
    <button class="btn btn-ghost" type="button" data-action="end" style="color:var(--danger)">${icon('flag', { size: 16 })} End game</button>`;
}

function renderStage() {
  const data = state.data;
  const q = data.question;
  if (!q) {
    renderLobby();
    return;
  }
  const paused = data.phase === 'paused';
  const revealed = Boolean(q.revealed || q.status === 'closed');
  const meta = questionTypeMeta(q.type);
  const progress = Array.from(
    { length: q.total },
    (_, index) => `<i class="${index < q.index ? 'done' : index === q.index ? 'current' : ''}"></i>`
  ).join('');
  const image = safeImageUrl(q.image_url);
  const invite = joinInviteUrl(data.room.code);
  const manual = Boolean(data.room.settings.manual_progression);
  root.classList.toggle('arabic-content', isArabic(data));

  const stageBody = paused
    ? `<div class="stage-body">
        <div class="pause-overlay">
          <span class="pause-icon">${icon('pause', { size: 30 })}</span>
          <h2>Game paused</h2>
          <p>Players see a paused screen. The timer is frozen and answers are rejected until you resume.</p>
          <button class="btn btn-primary" type="button" data-action="resume">${icon('play', { size: 16 })} Resume game</button>
        </div>
      </div>`
    : `<div class="stage-body">
        <div class="stage-timer-wrap">
          <div class="stage-timer" id="stage-timer">—</div>
          <div class="grow">
            <div class="stage-timer-track"><div class="stage-timer-fill" id="stage-timer-fill" style="width:0%"></div></div>
            <div class="host-status-line" style="margin-top:6px">
              <span class="dot"></span>
              <span>${
                revealed
                  ? manual
                    ? 'Answer revealed — waiting for you to choose Next.'
                    : 'Answer revealed — move on when ready.'
                  : 'Question open — answers update live.'
              }</span>
            </div>
          </div>
        </div>
        ${image ? `<img class="stage-image" src="${escapeHtml(image)}" alt="Question image" />` : ''}
        <h2 class="stage-question" ${isArabic(data) ? 'dir="rtl" lang="ar"' : ''}>${escapeHtml(q.prompt)}</h2>
        ${q.type === 'short' ? shortAnswerPanel(q, data) : answerGrid(q)}
        ${
          revealed
            ? `<div class="reveal-banner good">
                <span class="rb-icon">${icon('check', { size: 22 })}</span>
                <div class="grow">
                  <strong>Answer revealed</strong>
                  <span>${escapeHtml(
                    q.reveal?.correct_option_text ||
                      (q.reveal?.accepted_answers || []).join(' / ') ||
                      'See the explanation below.'
                  )}</span>
                </div>
                <span class="rb-points">${data.answered_count}/${data.participants.length}</span>
              </div>
              ${q.reveal?.explanation ? `<div class="reveal-explanation">${escapeHtml(q.reveal.explanation)}</div>` : ''}`
            : ''
        }
      </div>
      <div class="host-answered-strip" id="stage-answered">${answeredStrip(data)}</div>`;

  root.innerHTML = `
    ${topbar({
      badge: paused ? 'Paused' : 'Live',
      badgeClass: paused ? 'ended' : '',
      title: data.quiz.title,
      subtitle: `Question ${q.index + 1} of ${q.total} · ${escapeHtml(meta.label)} · ${plural(data.participants.length, 'player')}`,
      actions: `${roomCodePill(data.room.code)}
        <button class="btn btn-outline btn-sm" type="button" data-action="copy-link">${icon('link', { size: 15 })} <span>Invite</span></button>
        <button class="btn btn-ghost btn-sm" type="button" data-action="refresh">${icon('refresh', { size: 15 })} <span>Refresh</span></button>`,
    })}
    <div class="stage-layout">
      <div class="stage-main">
        <div class="stage-card host-stage">
          <div class="stage-top">
            <span class="st-index">Question ${q.index + 1} of ${q.total}</span>
            <span class="badge badge-neutral st-type">${escapeHtml(meta.label)}</span>
            <span class="badge ${revealed ? 'badge-teal' : 'badge-live'}">${revealed ? 'Revealed' : paused ? 'Paused' : 'Open'}</span>
          </div>
          <div class="stage-progress">${progress}</div>
          ${stageBody}
          <div class="host-control-bar">${stageControls(data)}</div>
        </div>
      </div>

      <aside class="stage-side">
        <section class="side-card">
          <div class="side-card-head">
            <h3>${icon('trophy', { size: 16 })} Leaderboard</h3>
            <span class="badge badge-neutral">Live</span>
          </div>
          <div class="side-card-body" id="stage-leaderboard">${leaderboardMarkup(data.leaderboard)}</div>
        </section>
        ${
          data.room.settings.mode === 'team'
            ? `<section class="side-card">
                <div class="side-card-head"><h3>${icon('users', { size: 16 })} Teams</h3></div>
                <div class="side-card-body" id="stage-teams">${teamBoardMarkup(data.team_leaderboard)}</div>
              </section>`
            : ''
        }
        <section class="side-card">
          <div class="side-card-head"><h3>${icon('qr', { size: 16 })} Invite</h3></div>
          <div class="side-card-body" style="text-align:center">
            <div class="qr-frame" style="padding:8px">${qrSvg(invite, { size: 150 })}</div>
            <p class="text-xs text-muted" style="margin:10px 0 0">Room <b>${escapeHtml(data.room.code)}</b></p>
            <button class="btn btn-outline btn-sm btn-block" type="button" data-action="copy-link" style="margin-top:8px">${icon('link', { size: 14 })} Copy invite link</button>
          </div>
        </section>
      </aside>
    </div>`;

  state.playersKey = playersKey(data);
  state.boardKey = JSON.stringify({
    leaderboard: data.leaderboard.map((row) => [row.id, row.score]),
    teams: data.team_leaderboard.map((team) => [team.id, team.score]),
    answered: data.answered_count,
    options: (data.question?.options || []).map((option) => [option.id, option.answer_count]),
  });
}

function renderEnded() {
  const data = state.data;
  const rows = data.leaderboard || [];
  const teamMode = data.room.settings.mode === 'team';
  const top = rows.slice(0, 3);
  const startedAt = data.session?.started_at ? new Date(data.session.started_at).getTime() : null;
  const endedAt = data.session?.ended_at ? new Date(data.session.ended_at).getTime() : Date.now();
  const duration = startedAt ? formatDuration(endedAt - startedAt) : '—';
  root.classList.toggle('arabic-content', isArabic(data));

  const table = rows.length
    ? `<div class="table-wrap">
        <table class="table result-table">
          <thead><tr><th>Rank</th><th>Player</th>${teamMode ? '<th>Team</th>' : ''}<th class="num">Score</th></tr></thead>
          <tbody>
            ${rows
              .map(
                (row) => `<tr>
                  <td class="rt-rank">#${row.rank}</td>
                  <td><div class="rt-player">${avatarHtml(row.name, row.avatar_url, 'avatar-sm')}<span>${escapeHtml(row.name)}</span></div></td>
                  ${teamMode ? `<td>${escapeHtml(row.team_name || '—')}</td>` : ''}
                  <td class="num">${formatNumber(row.score)}</td>
                </tr>`
              )
              .join('')}
          </tbody>
        </table>
      </div>`
    : `<p class="text-muted" style="margin:0">No players completed this session.</p>`;

  root.innerHTML = `
    <div class="results-hero">
      <span class="eyebrow teal">${icon('flag', { size: 14 })} Game complete</span>
      <h1>${escapeHtml(data.quiz.title)}</h1>
      <p>${plural(data.participants.length, 'player')} · ${plural(data.total_questions, 'question')} · ${
        teamMode ? 'Team mode' : 'Individual mode'
      }</p>
      <div class="results-meta">
        <span>${icon('key', { size: 14 })} Room ${escapeHtml(data.room.code)}</span>
        <span>${icon('clock', { size: 14 })} ${duration}</span>
        <span>${icon('users', { size: 14 })} ${plural(data.participants.length, 'player')}</span>
      </div>
    </div>
    ${top.length ? podium(top, { showTeams: teamMode }).outerHTML : ''}
    <div class="results-layout">
      <div class="results-col">
        <section class="result-card">
          <div class="result-card-head">
            <h2>${icon('trophy', { size: 18 })} Final leaderboard</h2>
            <span class="badge badge-neutral">${rows.length} ranked</span>
          </div>
          <div class="result-card-body">${table}</div>
        </section>
        ${
          teamMode
            ? `<section class="result-card">
                <div class="result-card-head"><h2>${icon('users', { size: 18 })} Team standings</h2></div>
                <div class="result-card-body">${teamBoardMarkup(data.team_leaderboard)}</div>
              </section>`
            : ''
        }
      </div>
      <aside class="results-col">
        <section class="results-viewer">
          <h3>Host summary</h3>
          <div class="rv-rank">${rows[0] ? formatNumber(rows[0].score) : '—'}</div>
          <div class="rv-label">Winning score</div>
          <div class="rv-stats">
            <div><strong>${data.participants.length}</strong><span>Players</span></div>
            <div><strong>${data.total_questions}</strong><span>Questions</span></div>
            <div><strong>${teamMode ? data.teams.length : '—'}</strong><span>Teams</span></div>
          </div>
        </section>
        <section class="result-card">
          <div class="result-card-body">
            ${
              data.results_url
                ? `<a class="btn btn-primary btn-block" href="${escapeHtml(data.results_url)}">${icon('chart-line', { size: 16 })} Open full results</a>`
                : ''
            }
            <a class="btn btn-outline btn-block" href="host.html" style="margin-top:8px">${icon('refresh', { size: 16 })} Host another quiz</a>
            <a class="btn btn-ghost btn-block" href="dashboard.html" style="margin-top:8px">${icon('grid', { size: 16 })} Back to dashboard</a>
          </div>
        </section>
      </aside>
    </div>`;
}

function renderNotHost(data) {
  root.innerHTML = `
    <div class="card card-pad" style="max-width:600px;margin:40px auto;text-align:center">
      <div class="empty-state">
        <div class="empty-icon">${icon('lock', { size: 28 })}</div>
        <h3>This room belongs to another host</h3>
        <p>Only the host who created room <b>${escapeHtml(data.room.code)}</b> can run its controls. You can join as a player instead.</p>
        <div class="flex gap-1 justify-center flex-wrap">
          <a class="btn btn-primary btn-sm" href="join.html?code=${encodeURIComponent(data.room.code)}">${icon('play', { size: 15 })} Join as a player</a>
          <a class="btn btn-outline btn-sm" href="host.html">Host your own</a>
        </div>
      </div>
    </div>`;
  hydrateIcons(root);
}

/* ── Live patching ────────────────────────────────────────── */

function patchRoom() {
  const data = state.data;
  if (!data) return;
  if (data.phase === 'lobby') patchLobby(data);
  else if (data.phase !== 'ended') patchStage(data);
}

function patchLobby(data) {
  const nextPlayersKey = playersKey(data);
  if (nextPlayersKey !== state.playersKey) {
    state.playersKey = nextPlayersKey;
    const players = qs('#lobby-players');
    if (players) players.innerHTML = playersMarkup(data);
  }

  const nextTeamsKey = teamsKey(data);
  if (nextTeamsKey !== state.teamsKey) {
    state.teamsKey = nextTeamsKey;
    const teams = qs('#lobby-teams');
    if (teams) teams.innerHTML = teamLanesMarkup(data);
  }

  const count = qs('#lobby-count');
  if (count) count.textContent = String(data.participants.length);
  const badge = qs('#lobby-count-badge');
  if (badge) badge.textContent = String(data.participants.length);
  const start = qs('#lobby-start');
  if (start) start.disabled = data.participants.length === 0 || state.busy;
  const hint = qs('#lobby-start-hint');
  if (hint) {
    hint.textContent =
      data.participants.length === 0
        ? 'Waiting for at least one player to join.'
        : 'Ready when you are — question 1 opens immediately.';
  }
}

function patchStage(data) {
  const boardKey = JSON.stringify({
    leaderboard: data.leaderboard.map((row) => [row.id, row.score]),
    teams: data.team_leaderboard.map((team) => [team.id, team.score]),
    answered: data.answered_count,
    options: (data.question?.options || []).map((option) => [option.id, option.answer_count]),
  });
  if (boardKey === state.boardKey) return;
  state.boardKey = boardKey;

  const board = qs('#stage-leaderboard');
  if (board) board.innerHTML = leaderboardMarkup(data.leaderboard);
  const teams = qs('#stage-teams');
  if (teams) teams.innerHTML = teamBoardMarkup(data.team_leaderboard);
  const answered = qs('#stage-answered');
  if (answered) answered.innerHTML = answeredStrip(data);

  (data.question?.options || []).forEach((option) => {
    const node = qs(`[data-option-count="${option.id}"]`);
    if (node) node.textContent = plural(option.answer_count || 0, 'answer');
  });
}

function updateTimer() {
  const data = state.data;
  const q = data?.question;
  const timer = qs('#stage-timer');
  if (!timer || !q) return;

  if (data.phase === 'paused') {
    timer.textContent = '—';
    timer.classList.remove('warn', 'danger');
    return;
  }
  if (q.status !== 'open') {
    timer.textContent = '0';
    timer.classList.remove('warn', 'danger');
    const fillDone = qs('#stage-timer-fill');
    if (fillDone) {
      fillDone.style.width = '0%';
      fillDone.classList.remove('warn', 'danger');
    }
    return;
  }

  const remaining = new Date(q.ends_at).getTime() - (Date.now() + state.serverOffset);
  const total = Math.max(1000, (Number(q.time_limit) || 20) * 1000);
  const seconds = Math.max(0, Math.ceil(remaining / 1000));
  timer.textContent = String(seconds);
  const warn = remaining <= total * 0.4 && remaining > total * 0.2;
  const danger = remaining <= total * 0.2;
  timer.classList.toggle('warn', warn);
  timer.classList.toggle('danger', danger);
  const fill = qs('#stage-timer-fill');
  if (fill) {
    fill.style.width = `${Math.max(0, Math.min(100, (remaining / total) * 100))}%`;
    fill.classList.toggle('warn', warn);
    fill.classList.toggle('danger', danger);
  }
}

/* ── Events ───────────────────────────────────────────────── */

function onClick(event) {
  const pick = event.target.closest('[data-pick]');
  if (pick) {
    const quizId = cleanId(pick.dataset.pick);
    if (!quizId) return;
    state.selectedQuizId = quizId;
    const quiz = selectedQuiz();
    if (quiz) state.settings = settingsFromQuiz(quiz);
    const setup = qs('#picker-setup');
    if (setup && quiz) setup.innerHTML = setupMarkup(quiz);
    root.querySelectorAll('[data-pick]').forEach((row) => {
      const selected = row.dataset.pick === quizId;
      row.classList.toggle('selected', selected);
      row.setAttribute('aria-pressed', String(selected));
    });
    hydrateIcons(setup || root);
    return;
  }

  const actionNode = event.target.closest('[data-action]');
  if (!actionNode) return;
  handleAction(actionNode.dataset.action, actionNode, event);
}

function onChange(event) {
  const target = event.target;
  if (target.matches('[data-team-select]')) {
    assignTeam(target);
    return;
  }
  if (target.id === 'setup-mode' || target.id === 'lobby-mode') {
    const field = qs(target.id === 'setup-mode' ? '#setup-teams-field' : '#lobby-teams-field');
    if (field) field.classList.toggle('hidden', target.value !== 'team');
  }
  if (target.id === 'setup-reveal' || target.id === 'lobby-reveal') {
    const label = qs(target.id === 'setup-reveal' ? '#setup-reveal-value' : '#lobby-reveal-value');
    if (label) label.textContent = `${target.value}s`;
  }
  if (target.closest('#setup-form')) {
    state.settings = readSettingsForm(qs('#setup-form')) || state.settings;
  }
}

function onInput(event) {
  const target = event.target;
  if (target.id === 'setup-reveal' || target.id === 'lobby-reveal') {
    const label = qs(target.id === 'setup-reveal' ? '#setup-reveal-value' : '#lobby-reveal-value');
    if (label) label.textContent = `${target.value}s`;
  }
}

function onSubmit(event) {
  const form = event.target;
  if (form.id === 'setup-form') {
    event.preventDefault();
    createRoomFromSetup(form);
  } else if (form.id === 'lobby-settings-form') {
    event.preventDefault();
    saveLobbySettings(form);
  } else if (form.id === 'team-form') {
    event.preventDefault();
    addTeam(form);
  }
}

function readSettingsForm(form) {
  if (!form) return null;
  const data = new FormData(form);
  return {
    mode: data.get('mode') === 'team' ? 'team' : 'individual',
    team_count: Number(data.get('team_count')) || 2,
    manual_progression: data.get('manual_progression') === 'true' || data.get('manual_progression') === 'on',
    auto_advance: data.get('auto_advance') === 'on',
    show_leaderboard: data.get('show_leaderboard') === 'on',
    allow_late_join: data.get('allow_late_join') === 'on',
    reveal_seconds: Number(data.get('reveal_seconds')) || 6,
  };
}

async function withBusy(button, fn) {
  if (state.busy) return { ok: false, value: null };
  state.busy = true;
  if (button) setButtonLoading(button, true, 'Working…');
  try {
    return { ok: true, value: await fn() };
  } catch (error) {
    toastError(error?.message || 'That action failed.');
    return { ok: false, value: null };
  } finally {
    state.busy = false;
    if (button?.isConnected) setButtonLoading(button, false);
  }
}

async function createRoomFromSetup(form) {
  if (!state.selectedQuizId) {
    toastWarn('Choose a published quiz first.');
    return;
  }
  const settings = readSettingsForm(form) || state.settings;
  state.settings = settings;
  const button = form.querySelector('[type="submit"]');
  const result = await withBusy(button, () => api.rooms.create({ quizId: state.selectedQuizId, settings }));
  if (!result.ok || !result.value?.room) return;
  const data = result.value;
  state.roomId = data.room.id;
  window.history.replaceState({}, '', `host.html?room=${encodeURIComponent(data.room.id)}`);
  applyState(data, { force: true });
  startWatchers();
  toastSuccess('Room created. Share the code or QR with your players.');
}

async function saveLobbySettings(form) {
  const settings = readSettingsForm(form);
  if (!settings) return;
  const button = form.querySelector('[type="submit"]');
  const result = await withBusy(button, () => api.rooms.updateSettings(state.roomId, settings));
  if (!result.ok || !result.value) return;
  applyState(result.value, { force: true });
  toastSuccess('Room settings saved.');
}

async function addTeam(form) {
  if ((state.data?.teams?.length || 0) >= 4) {
    toastWarn('A room can have up to 4 teams.');
    return;
  }
  const input = form.querySelector('input[name="team_name"]');
  const name = String(input?.value || '').trim();
  if (name.length < 2 || name.length > 24) {
    toastWarn('Team name must be 2–24 characters.');
    input?.focus();
    return;
  }
  const button = form.querySelector('[type="submit"]');
  const result = await withBusy(button, () => api.rooms.createTeam({ roomId: state.roomId, name }));
  if (!result.ok) return;
  input.value = '';
  await refreshState();
  toastSuccess(`Team “${name}” added.`);
}

async function assignTeam(select) {
  if (state.busy) return;
  const participantId = select.dataset.playerId;
  const teamId = select.value || null;
  select.disabled = true;
  try {
    await api.rooms.assignTeam({ roomId: state.roomId, participantId, teamId });
    await refreshState();
    toastSuccess('Team updated.');
  } catch (error) {
    toastError(error?.message || 'Could not change that player’s team.');
    await refreshState();
  } finally {
    if (select.isConnected) select.disabled = false;
  }
}

async function shareRoom(data) {
  const url = joinInviteUrl(data.room.code);
  const payload = {
    title: `Join my MD LABS QUIZ: ${data.quiz.title}`,
    text: `Room code ${data.room.code}`,
    url,
  };
  if (navigator.share) {
    try {
      await navigator.share(payload);
      return;
    } catch (error) {
      if (error?.name === 'AbortError') return;
    }
  }
  await copyText(url);
  toastSuccess('Invite link copied to your clipboard.');
}

async function handleAction(action, button, event) {
  const data = state.data;
  switch (action) {
    case 'refresh': {
      const result = await refreshState({ silent: false });
      if (result) toastSuccess('Room refreshed.');
      return;
    }
    case 'copy-code': {
      if (!data?.room) return;
      await copyText(data.room.code);
      toastSuccess('Room code copied.');
      return;
    }
    case 'copy-link': {
      if (!data?.room) return;
      await copyText(joinInviteUrl(data.room.code));
      toastSuccess('Invite link copied.');
      return;
    }
    case 'download-qr': {
      if (!data?.room) return;
      try {
        await downloadQrPng(
          joinInviteUrl(data.room.code),
          `md-labs-quiz-room-${data.room.code}.png`
        );
        toastSuccess('QR code downloaded as a PNG.');
      } catch (error) {
        toastError(error?.message || 'Could not create the PNG.');
      }
      return;
    }
    case 'share': {
      if (data?.room) await shareRoom(data);
      return;
    }
    case 'start': {
      if (!data) return;
      if (needsAnswerReview(data.quiz)) {
        const reviewed = await confirmDialog({
          title: 'Answer keys need review',
          message:
            'The proposed keys have not been independently verified. Open the builder to check every circled choice, then confirm only when you have reviewed them.',
          confirmText: 'I reviewed them — start',
          danger: true,
        });
        if (!reviewed) return;
      }
      const settings = readSettingsForm(qs('#lobby-settings-form')) || data.room.settings;
      const result = await withBusy(button, async () => {
        await api.rooms.updateSettings(state.roomId, settings);
        return api.rooms.start(state.roomId);
      });
      if (!result.ok || !result.value) return;
      applyState(result.value, { force: true });
      toastSuccess('Game started. Question 1 is live.');
      return;
    }
    case 'pause': {
      const result = await withBusy(button, () => api.rooms.pause(state.roomId));
      if (!result.ok || !result.value) return;
      applyState(result.value, { force: true });
      toastSuccess('Game paused. Players cannot answer.');
      return;
    }
    case 'resume': {
      const result = await withBusy(button, () => api.rooms.resume(state.roomId));
      if (!result.ok || !result.value) return;
      applyState(result.value, { force: true });
      toastSuccess('Game resumed.');
      return;
    }
    case 'close-question': {
      const result = await withBusy(button, () => api.rooms.closeQuestion(state.roomId));
      if (!result.ok || !result.value) return;
      applyState(result.value, { force: true });
      toastSuccess('Question closed. The answer is revealed.');
      return;
    }
    case 'next': {
      const result = await withBusy(button, () => api.rooms.advance(state.roomId));
      if (!result.ok || !result.value) return;
      applyState(result.value, { force: true });
      if (result.value.phase === 'ended') toastSuccess('Final results are ready.');
      else toastSuccess('Moved to the next question.');
      return;
    }
    case 'end': {
      event?.preventDefault();
      const ok = await confirmDialog({
        title: 'End the game now?',
        message:
          'The current question closes, scores are finalized, and players are sent to the results screen. This cannot be undone.',
        confirmText: 'End game',
        danger: true,
      });
      if (!ok) return;
      const result = await withBusy(button, () => api.rooms.end(state.roomId));
      if (!result.ok || !result.value) return;
      applyState(result.value, { force: true });
      toastSuccess('Game ended. Final results are ready.');
      return;
    }
    case 'remove-player': {
      if (!data) return;
      const participantId = button.dataset.playerId;
      const player = data.participants.find((item) => item.id === participantId);
      if (!player) return;
      const ok = await confirmDialog({
        title: `Remove ${player.name}?`,
        message: 'They will be disconnected from this room and their answers in this session will be removed.',
        confirmText: 'Remove player',
        danger: true,
      });
      if (!ok) return;
      const result = await withBusy(button, () =>
        api.rooms.removeParticipant({ roomId: state.roomId, participantId })
      );
      if (!result.ok) return;
      await refreshState();
      toastSuccess(`${player.name} was removed from the room.`);
      return;
    }
    default:
      return;
  }
}

boot();
