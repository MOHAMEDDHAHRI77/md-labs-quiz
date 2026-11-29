/**
 * Participant play screen.
 *
 * Everything that decides the game lives in the backend: the timer window,
 * whether an answer is still accepted, and the points awarded. This page renders
 * state, sends answers and shows the reveal — it never calculates a score.
 *
 * Works for live rooms (poll + realtime, host-driven) and solo practice
 * (`room.solo`, player-driven with `api.solo.advance`).
 */
import { api } from '../lib/api.js';
import { mountShell } from '../ui/shell.js';
import { avatarHtml, podium, questionTypeMeta } from '../ui/components.js';
import { icon } from '../ui/icons.js';
import { confirmDialog } from '../lib/modal.js';
import { toastError, toastSuccess, toastWarn } from '../lib/toast.js';
import { copyText, invitationUrl } from '../lib/qr.js';
import { escapeHtml, formatNumber, qs, queryParam, safeImageUrl } from '../lib/dom.js';
import {
  answerLetter,
  clearParticipant,
  formatDuration,
  getParticipant,
  hydrateIcons,
  showPageError,
  showPageLoading,
} from '../lib/page-utils.js';
import { celebrate } from '../lib/confetti.js';

const root = qs('#play-root');
const ANSWER_COLORS = ['var(--answer-1)', 'var(--answer-2)', 'var(--answer-3)', 'var(--answer-4)'];
const ANSWER_INKS = ['var(--answer-1-ink)', 'var(--answer-2-ink)', 'var(--answer-3-ink)', 'var(--answer-4-ink)'];
const ANSWER_CONTRASTS = [
  'var(--answer-1-contrast)',
  'var(--answer-2-contrast)',
  'var(--answer-3-contrast)',
  'var(--answer-4-contrast)',
];

const state = {
  roomId: cleanId(queryParam('room')),
  solo: queryParam('solo') === '1',
  participant: null,
  data: null,
  busy: false,
  answering: false,
  refreshing: false,
  selection: new Set(),
  signature: '',
  poll: null,
  clock: null,
  heartbeatTimer: null,
  unsubscribe: null,
  refreshSoon: null,
  serverOffset: 0,
  timeUpRefresh: false,
  celebrated: false,
  redirectScheduled: false,
};

function cleanId(value) {
  const text = String(value || '').trim();
  if (!text || text.length > 120) return '';
  return /^[A-Za-z0-9_-]+$/.test(text) ? text : '';
}

function plural(count, word) {
  return `${count} ${word}${Number(count) === 1 ? '' : 's'}`;
}

/* ── Boot ─────────────────────────────────────────────────── */

async function boot() {
  await mountShell({ active: '' });
  hydrateIcons();

  root.addEventListener('click', onClick);
  root.addEventListener('submit', onSubmit);
  root.addEventListener('change', onChange);
  window.addEventListener('beforeunload', cleanup);
  document.addEventListener('visibilitychange', onVisibility);

  if (!state.roomId) {
    showPageError(root, {
      title: 'No room selected',
      message: 'Open the join page and enter the room code from your host.',
      actionHref: 'join.html',
      actionLabel: 'Join a game',
    });
    return;
  }

  state.participant = getParticipant(state.roomId);
  if (!state.participant?.participantId || !state.participant?.token) {
    await redirectToJoin();
    return;
  }
  state.solo = state.solo || Boolean(state.participant.solo);

  await loadInitial();
  if (!state.data) return;
  startWatchers();
  state.clock = setInterval(updateTimer, 200);
  state.heartbeatTimer = setInterval(sendHeartbeat, 8000);
}

function cleanup() {
  stopWatchers();
  if (state.clock) clearInterval(state.clock);
  if (state.heartbeatTimer) clearInterval(state.heartbeatTimer);
  state.clock = null;
  state.heartbeatTimer = null;
}

function onVisibility() {
  if (!document.hidden && state.roomId) refreshState();
}

async function redirectToJoin() {
  showPageLoading(root, 'Looking up the room…');
  try {
    const data = await api.rooms.state(state.roomId);
    if (data?.phase === 'ended' && data.results_url) {
      window.location.replace(data.results_url);
      return;
    }
    if (data?.room?.code) {
      window.location.replace(`join.html?code=${encodeURIComponent(data.room.code)}`);
      return;
    }
  } catch {
    /* fall through to the manual prompt */
  }
  showPageError(root, {
    title: 'Join the room first',
    message: 'We could not find a player session for this room in this tab. Enter the room code to join.',
    actionHref: 'join.html',
    actionLabel: 'Join a game',
  });
}

async function loadInitial() {
  showPageLoading(root, state.solo ? 'Starting practice…' : 'Joining the room…');
  try {
    const data = await api.rooms.state(state.roomId, {
      participantId: state.participant.participantId,
      token: state.participant.token,
    });
    if (!data?.room) throw new Error('This room no longer exists.');
    if (!data.my_participant) {
      handleRemoved();
      return;
    }
    applyState(data, { force: true });
  } catch (error) {
    if (error?.code === 'NOT_FOUND') {
      showPageError(root, {
        title: 'Room not found',
        message: 'This room was closed. Ask your host for a new code.',
        actionHref: 'join.html',
        actionLabel: 'Join another game',
      });
      return;
    }
    showPageError(root, {
      title: 'Could not join this room',
      message: error?.message || 'Check the room code and try again.',
      actionHref: 'join.html',
      actionLabel: 'Back to join',
    });
  }
}

async function refreshState({ silent = true } = {}) {
  if (!state.roomId || state.refreshing || !state.participant) return null;
  state.refreshing = true;
  try {
    const data = await api.rooms.state(state.roomId, {
      participantId: state.participant.participantId,
      token: state.participant.token,
    });
    if (!data?.room) return null;
    if (!data.my_participant) {
      stopWatchers();
      handleRemoved();
      return null;
    }
    applyState(data);
    return data;
  } catch (error) {
    if (error?.code === 'NOT_FOUND') {
      stopWatchers();
      showPageError(root, {
        title: 'Room not found',
        message: 'This room was closed by the host.',
        actionHref: 'join.html',
        actionLabel: 'Join another game',
      });
    } else if (!silent) {
      toastError(error?.message || 'Could not refresh the game.');
    }
    return null;
  } finally {
    state.refreshing = false;
  }
}

function startWatchers() {
  stopWatchers();
  state.poll = setInterval(() => refreshState(), 1200);
  try {
    const maybeUnsubscribe = api.rooms.subscribe(state.roomId, () => {
      if (state.refreshSoon) return;
      state.refreshSoon = setTimeout(() => {
        state.refreshSoon = null;
        refreshState();
      }, 220);
    });
    if (typeof maybeUnsubscribe?.then === 'function') {
      maybeUnsubscribe
        .then((unsubscribe) => {
          state.unsubscribe = unsubscribe;
        })
        .catch(() => {});
    } else {
      state.unsubscribe = maybeUnsubscribe;
    }
  } catch {
    /* polling keeps the game in sync if realtime is unavailable */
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

async function sendHeartbeat() {
  if (!state.participant || document.hidden || !state.data) return;
  try {
    const result = await api.rooms.heartbeat({
      roomId: state.roomId,
      participantId: state.participant.participantId,
      token: state.participant.token,
    });
    if (result && result.ok === false) handleRemoved();
  } catch (error) {
    if (error?.code === 'NOT_IN_ROOM' || error?.code === 'INVALID_PARTICIPANT') handleRemoved();
  }
}

function handleRemoved() {
  cleanup();
  clearParticipant(state.roomId);
  root.innerHTML = `
    <div class="card card-pad" style="max-width:560px;margin:36px auto;text-align:center">
      <div class="empty-state">
        <div class="empty-icon">${icon('lock', { size: 28 })}</div>
        <h3>You are no longer in this room</h3>
        <p>The host may have removed you, or the room was closed. You can join again with the room code.</p>
        <a class="btn btn-primary btn-sm" href="join.html">${icon('play', { size: 15 })} Join a game</a>
      </div>
    </div>`;
  hydrateIcons(root);
}

/* ── State ────────────────────────────────────────────────── */

function applyState(data, { force = false } = {}) {
  const previous = state.data;
  if (previous?.question?.id !== data.question?.id) state.selection.clear();
  if (data.question?.my_answer?.answer_option_ids?.length) {
    state.selection = new Set(data.question.my_answer.answer_option_ids.map(String));
  }
  state.data = data;
  state.serverOffset = new Date(data.server_time).getTime() - Date.now();
  const signature = [
    data.phase,
    data.room.status,
    data.question?.id || '',
    data.question?.status || '',
    data.question?.revealed ? 'revealed' : 'hidden',
    JSON.stringify(data.question?.my_answer?.answer_option_ids || []),
    data.question?.my_answer?.unanswered ? 'unanswered' : '',
    data.question?.my_answer?.answer_option_id || data.question?.my_answer?.answer_text || '',
    data.room.settings?.mode || '',
    data.room.settings?.team_count || '',
    data.room.settings?.show_leaderboard ? 1 : 0,
    data.teams.map((team) => team.id).join(','),
    data.phase === 'lobby'
      ? data.participants
          .map((p) => `${p.id}:${p.ready ? 1 : 0}:${p.online ? 1 : 0}:${p.team_id || ''}`)
          .join(',')
      : '',
  ].join('|');

  if (force || signature !== state.signature) {
    state.signature = signature;
    state.timeUpRefresh = false;
    renderRoom();
  } else {
    patchRoom();
  }

  if (previous?.phase !== 'ended' && data.phase === 'ended') {
    state.celebrated = true;
    celebrate({ count: 70 });
    scheduleResultsRedirect(data);
  }
}

function scheduleResultsRedirect(data) {
  if (state.redirectScheduled) return;
  const target = resultsHref(data);
  if (!target) return;
  state.redirectScheduled = true;
  setTimeout(() => {
    if (state.data?.phase === 'ended' && !document.hidden) window.location.href = target;
  }, 6000);
}

function resultsHref(data) {
  if (!data?.results_url) return '';
  const sep = data.results_url.includes('?') ? '&' : '?';
  return `${data.results_url}${sep}p=${encodeURIComponent(state.participant.participantId)}`;
}

/* ── Rendering ────────────────────────────────────────────── */

function isArabic(data) {
  const text = [data?.quiz?.lang, data?.quiz?.title, data?.question?.prompt].join(' ');
  if (data?.quiz?.lang === 'ar') return true;
  return /[\u0600-\u06FF]/.test(text);
}

function renderRoom() {
  const data = state.data;
  if (!data) return;
  root.classList.toggle('arabic-content', isArabic(data));
  if (data.phase === 'ended') renderEnded();
  else if (data.phase === 'lobby') renderLobby();
  else renderGame();
  hydrateIcons(root);
  updateTimer();
}

function playerPill(data) {
  const me = data.my_participant;
  if (!me) return '';
  return `<span class="player-pill" title="${escapeHtml(me.name)}">
    ${avatarHtml(me.name, me.avatar_url, 'avatar-sm')}
    <span class="pp-name">${escapeHtml(me.name)}</span>
    <strong id="play-score-value">${formatNumber(me.score)}</strong>
  </span>`;
}

function topbar(data, { badge = 'Live', badgeClass = '', subtitle = '' } = {}) {
  const code = data.room.code;
  return `<div class="game-topbar play-topbar">
    <div class="gt-title">
      <span class="live-badge ${badgeClass}">${badge}</span>
      <h1>${escapeHtml(data.quiz.title)}</h1>
      <p>${subtitle || `${escapeHtml(data.quiz.category || 'Quiz')} · ${plural(data.total_questions, 'question')}`}</p>
    </div>
    <div class="game-topbar-actions">
      ${playerPill(data)}
      <span class="room-code-display"><span class="rc-label">Room</span>${escapeHtml(code)}</span>
      <button class="btn btn-ghost btn-sm" type="button" data-action="leave" title="Leave this room">
        ${icon('logout', { size: 15 })} <span>Leave</span>
      </button>
    </div>
  </div>`;
}

function lobbyPlayerChip(player) {
  return `<div class="player-chip ${player.online ? '' : 'offline'}">
    ${avatarHtml(player.name, player.avatar_url, '')}
    <div class="pc-name">
      <strong>${escapeHtml(player.name)}${player.id === state.participant.participantId ? ' (you)' : ''}</strong>
      <span>${player.team_name ? escapeHtml(player.team_name) : player.ready ? 'Ready' : 'Waiting'}</span>
    </div>
    <span class="pc-status"><span class="pc-dot"></span></span>
  </div>`;
}

function teamPicker(data) {
  if (data.room.settings.mode !== 'team' || !data.teams.length) return '';
  const me = data.my_participant;
  return `<div class="field" style="max-width:320px;margin:0 auto 14px;text-align:left">
    <label class="field-label" for="play-team">Your team</label>
    <select class="select" id="play-team" data-team-pick>
      ${data.teams
        .map(
          (team) =>
            `<option value="${team.id}" ${me?.team_id === team.id ? 'selected' : ''}>${escapeHtml(team.name)}</option>`
        )
        .join('')}
    </select>
    <span class="field-help">You can switch teams until the host starts.</span>
  </div>`;
}

function renderLobby() {
  const data = state.data;
  const me = data.my_participant;
  const players = data.participants;
  const ready = Boolean(me?.ready);
  const invite = invitationUrl(data.room.code);

  root.innerHTML = `
    ${topbar(data, {
      badge: state.solo ? 'Solo practice' : 'In the lobby',
      badgeClass: 'lobby',
      subtitle: `${escapeHtml(data.quiz.category || 'Quiz')} · ${plural(data.total_questions, 'question')}`,
    })}
    <div class="lobby-grid">
      <div class="lobby-main">
        <section class="lobby-card waiting-panel">
          <span class="waiting-icon">${icon(state.solo ? 'play' : 'users', { size: 32 })}</span>
          <h2>You’re in, ${escapeHtml(me?.name || state.participant.name || 'player')}!</h2>
          <p>${
            state.solo
              ? 'Get ready — your practice run starts as soon as the room opens.'
              : 'The host is getting the room ready. Keep this tab open; the first question appears automatically.'
          }</p>
          <div class="waiting-dots" aria-hidden="true"><i></i><i></i><i></i></div>
          ${teamPicker(data)}
          <div class="ready-toggle-row">
            <button class="btn ${ready ? 'btn-teal' : 'btn-primary'}" type="button" data-action="ready">
              ${icon(ready ? 'check' : 'zap', { size: 17 })} ${ready ? 'Ready to play' : 'I’m ready'}
            </button>
            <button class="btn btn-outline" type="button" data-action="copy-link">
              ${icon('link', { size: 16 })} Invite a friend
            </button>
          </div>
        </section>

        <section class="lobby-card">
          <div class="flex items-center justify-between gap-2 mb-2">
            <h2 style="font-size:1rem;display:flex;align-items:center;gap:7px">
              Players <span class="badge badge-neutral" id="play-count">${players.length}</span>
            </h2>
            <span class="text-xs text-muted">${plural(players.filter((p) => p.ready).length, 'player')} ready</span>
          </div>
          <div class="player-grid" id="play-players">${players.map(lobbyPlayerChip).join('')}</div>
        </section>
      </div>

      <aside class="lobby-side">
        <section class="lobby-card qr-panel">
          <h2>Room code</h2>
          <p>Share this code with anyone joining from another device.</p>
          <div class="lobby-code" style="font-size:clamp(2rem,7vw,2.8rem)">${escapeHtml(data.room.code)}</div>
          <div class="lobby-code-actions" style="margin-top:12px">
            <button class="btn btn-outline btn-sm" type="button" data-action="copy-code">${icon('copy', { size: 15 })} Copy code</button>
            <button class="btn btn-outline btn-sm" type="button" data-action="copy-link">${icon('link', { size: 15 })} Copy link</button>
          </div>
          <span class="qr-invite-url">${escapeHtml(invite)}</span>
        </section>
        <section class="lobby-card">
          <h3 style="font-size:0.92rem;margin-bottom:10px">How scoring works</h3>
          <ul class="text-xs text-muted" style="margin:0;padding-left:18px;line-height:1.8">
            <li>Correct answers earn points.</li>
            <li>Answer faster to earn a bigger bonus.</li>
            <li>Your first answer is final — duplicates never score twice.</li>
          </ul>
        </section>
      </aside>
    </div>`;
}

function submittedOptionIds(question) {
  const my = question?.my_answer;
  if (my?.answer_option_ids?.length) return my.answer_option_ids.map(String);
  return my?.answer_option_id ? [String(my.answer_option_id)] : [];
}

function answerButton(option, index, question) {
  const my = question.my_answer;
  const answered = Boolean(my) && !my.unanswered;
  const revealed = Boolean(question.revealed);
  const correct = (question.reveal?.correct_option_ids || []).includes(option.id);
  const mine = revealed
    ? submittedOptionIds(question).includes(option.id)
    : state.selection.has(String(option.id));
  let cls = '';
  let mark = '';
  if (revealed) {
    if (correct) {
      cls = 'correct';
      mark = icon('check', { size: 15 });
    } else if (mine) {
      cls = 'wrong';
      mark = icon('x', { size: 15 });
    } else {
      cls = 'dim';
    }
  } else if (mine) {
    cls = 'selected';
    mark = icon('check', { size: 15 });
  }
  const disabled = answered || revealed;
  const answerIndex = index % ANSWER_COLORS.length;
  return `<button type="button" class="answer-btn ${cls}" data-answer="${escapeHtml(option.id)}"
      style="--answer-color:${ANSWER_COLORS[answerIndex]};--answer-ink:${ANSWER_INKS[answerIndex]};--answer-contrast:${ANSWER_CONTRASTS[answerIndex]}"
      ${disabled ? 'disabled' : ''} aria-pressed="${mine ? 'true' : 'false'}">
    <span class="ans-letter">${answerLetter(index)}</span>
    <span class="ans-text">${escapeHtml(option.text)}</span>
    <span class="ans-mark">${mark}</span>
  </button>`;
}

function optionGrid(question) {
  const answered = Boolean(question.my_answer) && !question.my_answer.unanswered;
  const revealed = Boolean(question.revealed);
  const locked = answered || revealed;
  return `<div class="answer-grid" data-answer-grid>
      ${question.options.map((option, index) => answerButton(option, index, question)).join('')}
    </div>
    ${
      locked
        ? ''
        : `<div class="answer-submit-row">
            <p class="answer-select-hint">${icon('info', { size: 14 })} Choose one or more answers, then lock in once.</p>
            <button class="btn btn-primary btn-lg" type="button" data-action="submit-options"
              ${state.selection.size ? '' : 'disabled'} id="submit-options">
              ${icon('send', { size: 17 })} Lock in ${state.selection.size > 1 ? 'answers' : 'answer'}
            </button>
          </div>`
    }`;
}

function shortAnswerPanel(question) {
  const my = question.my_answer;
  const revealed = Boolean(question.revealed);
  if (my && !revealed) {
    return `<div class="short-answer-form">
      <div class="answer-locked">
        ${icon('lock', { size: 20 })}
        <div>
          <strong>Answer locked in</strong>
          <span>“${escapeHtml(my.answer_text || '—')}”</span>
        </div>
      </div>
      <p class="short-answer-hint">Waiting for the question to close…</p>
    </div>`;
  }
  if (revealed) {
    const accepted = question.reveal?.accepted_answers || [];
    return `<div class="short-answer-form">
      <div class="reveal-answer-line">
        Accepted answer${accepted.length === 1 ? '' : 's'}: <strong>${escapeHtml(accepted.join(' · ') || '—')}</strong>
      </div>
      ${
        my
          ? `<p class="short-answer-hint">Your answer: “${escapeHtml(my.answer_text || '—')}”</p>`
          : `<p class="short-answer-hint">You did not submit an answer.</p>`
      }
    </div>`;
  }
  return `<form class="short-answer-form" id="short-answer-form" autocomplete="off">
    <label class="field-label" for="short-answer-input" style="text-align:center">Type your answer</label>
    <input class="input" id="short-answer-input" name="answer" maxlength="120" minlength="1"
      placeholder="Your answer…" autocomplete="off" autocapitalize="off" spellcheck="false" required />
    <button class="btn btn-primary btn-lg" type="submit">${icon('send', { size: 17 })} Lock in answer</button>
    <p class="short-answer-hint">Spelling is checked against the accepted answers, ignoring case and extra spaces.</p>
  </form>`;
}

function revealBanner(question) {
  if (!question.revealed) return '';
  const my = question.my_answer && !question.my_answer.unanswered ? question.my_answer : null;
  const correct = Boolean(my?.is_correct);
  const cls = !my ? 'neutral' : correct ? 'good' : 'bad';
  const iconName = !my ? 'info' : correct ? 'check' : 'x';
  const title = !my ? 'No answer submitted' : correct ? 'Correct!' : 'Not quite';
  const answerText =
    question.type === 'short'
      ? (question.reveal?.accepted_answers || []).join(' / ')
      : question.reveal?.correct_option_text || '';
  return `<div class="reveal-banner ${cls}">
    <span class="rb-icon">${icon(iconName, { size: 22 })}</span>
    <div class="grow">
      <strong>${title}</strong>
      <span>${
        correct
          ? `Nice work — the answer is ${escapeHtml(answerText || 'shown above')}.`
          : `Correct answer: ${escapeHtml(answerText || 'see above')}`
      }</span>
    </div>
    ${correct ? `<span class="rb-points">+${formatNumber(my.points || 0)}</span>` : ''}
  </div>`;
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

function renderGame() {
  const data = state.data;
  const question = data.question;
  if (!question) {
    renderLobby();
    return;
  }
  const me = data.my_participant;
  const paused = data.phase === 'paused';
  const revealed = Boolean(question.revealed);
  const answered = Boolean(question.my_answer) && !question.my_answer.unanswered;
  const meta = questionTypeMeta(question.type);
  const image = safeImageUrl(question.image_url);
  const showBoard = Boolean(data.room.settings.show_leaderboard) || revealed;
  const progress = Array.from(
    { length: question.total },
    (_, index) => `<i class="${index < question.index ? 'done' : index === question.index ? 'current' : ''}"></i>`
  ).join('');

  const body = paused
    ? `<div class="stage-body">
        <div class="pause-overlay">
          <span class="pause-icon">${icon('pause', { size: 30 })}</span>
          <h2>Game paused</h2>
          <p>The host paused the game. The timer is frozen and answers are locked until play resumes.</p>
        </div>
      </div>`
    : `<div class="stage-body">
        <div class="stage-timer-wrap">
          <div class="stage-timer" id="play-timer">—</div>
          <div class="grow">
            <div class="stage-timer-track"><div class="stage-timer-fill" id="play-timer-fill" style="width:0%"></div></div>
            <div class="host-status-line" style="margin-top:6px">
              <span class="dot"></span>
              <span>${
                revealed
                  ? answered
                    ? 'Answer revealed — scores are in.'
                    : 'Time is up — no answer was submitted.'
                  : answered
                    ? 'Answer locked in. You cannot change it.'
                    : 'Choose your answers before the timer runs out.'
              }</span>
            </div>
          </div>
        </div>
        ${image ? `<img class="stage-image" src="${escapeHtml(image)}" alt="Question image" />` : ''}
        <h2 class="stage-question" ${isArabic(data) ? 'dir="rtl" lang="ar"' : ''}>${escapeHtml(
          question.prompt
        )}</h2>
        ${
          question.type === 'short'
            ? shortAnswerPanel(question)
            : optionGrid(question)
        }
        ${revealBanner(question)}
        ${question.reveal?.explanation ? `<div class="reveal-explanation">${escapeHtml(question.reveal.explanation)}</div>` : ''}
      </div>
      <div class="stage-answered" id="play-answered">
        <strong id="play-answered-count">${data.answered_count}</strong> of ${data.participants.length} answered
        ${
          revealed && state.solo
            ? `<button class="btn btn-primary btn-sm" type="button" data-action="solo-next" style="margin-left:auto">
                ${
                  question.index + 1 >= question.total
                    ? `${icon('trophy', { size: 15 })} Finish practice`
                    : `${icon('arrow-right', { size: 15 })} Next question`
                }
              </button>`
            : revealed
              ? `<span class="text-xs text-muted" style="margin-left:auto">${icon('clock', { size: 13 })} Waiting for the host…</span>`
              : ''
        }
      </div>`;

  root.innerHTML = `
    ${topbar(data, {
      badge: paused ? 'Paused' : revealed ? 'Reveal' : state.solo ? 'Solo practice' : 'Live',
      badgeClass: paused ? 'ended' : '',
      subtitle: `Question ${question.index + 1} of ${question.total} · ${escapeHtml(meta.label)} · ${formatNumber(
        me?.score || 0
      )} points`,
    })}
    <div class="stage-layout">
      <div class="stage-main">
        <div class="stage-card">
          <div class="stage-top">
            <span class="st-index">Question ${question.index + 1} of ${question.total}</span>
            <span class="badge badge-neutral st-type">${escapeHtml(meta.label)}</span>
            <span class="badge ${revealed ? 'badge-teal' : paused ? 'badge-orange' : 'badge-live'}">
              ${revealed ? 'Revealed' : paused ? 'Paused' : 'Open'}
            </span>
          </div>
          <div class="stage-progress">${progress}</div>
          ${body}
        </div>
      </div>

      <aside class="stage-side">
        <section class="side-card play-score-card">
          <div class="side-card-head"><h3>${icon('target', { size: 16 })} Your score</h3></div>
          <div class="side-card-body play-score-body">
            <strong>${formatNumber(me?.score || 0)}</strong>
            <span>points</span>
            ${me?.team_name ? `<span class="badge badge-neutral">${escapeHtml(me.team_name)}</span>` : ''}
          </div>
        </section>
        ${
          showBoard
            ? `<section class="side-card">
                <div class="side-card-head">
                  <h3>${icon('trophy', { size: 16 })} Leaderboard</h3>
                  <span class="badge badge-neutral">${revealed ? 'Updated' : 'Live'}</span>
                </div>
                <div class="side-card-body" id="play-leaderboard">${leaderboardMarkup(data.leaderboard)}</div>
              </section>`
            : ''
        }
        ${
          data.room.settings.mode === 'team'
            ? `<section class="side-card">
                <div class="side-card-head"><h3>${icon('users', { size: 16 })} Teams</h3></div>
                <div class="side-card-body" id="play-teams">${teamBoardMarkup(data.team_leaderboard)}</div>
              </section>`
            : ''
        }
        <section class="side-card">
          <div class="side-card-head"><h3>${icon('qr', { size: 16 })} Room</h3></div>
          <div class="side-card-body" style="text-align:center">
            <p class="text-xs text-muted" style="margin:0 0 8px">Code <b style="color:var(--text)">${escapeHtml(
              data.room.code
            )}</b></p>
            <button class="btn btn-outline btn-sm btn-block" type="button" data-action="copy-link">
              ${icon('link', { size: 14 })} Copy invite link
            </button>
          </div>
        </section>
      </aside>
    </div>`;
}

function renderEnded() {
  const data = state.data;
  const me = data.my_participant;
  const rows = data.leaderboard || [];
  const mine = rows.find((row) => row.id === state.participant.participantId);
  const teamMode = data.room.settings.mode === 'team';
  const startedAt = data.session?.started_at ? new Date(data.session.started_at).getTime() : null;
  const endedAt = data.session?.ended_at ? new Date(data.session.ended_at).getTime() : Date.now();
  const duration = startedAt ? formatDuration(endedAt - startedAt) : '—';

  root.innerHTML = `
    ${topbar(data, {
      badge: 'Finished',
      badgeClass: 'ended',
      subtitle: `${plural(data.participants.length, 'player')} · ${plural(data.total_questions, 'question')} · ${duration}`,
    })}
    <div class="results-hero">
      <span class="eyebrow teal">${icon('flag', { size: 14 })} Game complete</span>
      <h1>${escapeHtml(data.quiz.title)}</h1>
      <p>${state.solo ? 'Practice run finished.' : 'The host ended the game.'} Your final score is in.</p>
      <div class="results-meta">
        <span>${icon('key', { size: 14 })} Room ${escapeHtml(data.room.code)}</span>
        <span>${icon('clock', { size: 14 })} ${duration}</span>
        <span>${icon('users', { size: 14 })} ${plural(data.participants.length, 'player')}</span>
      </div>
    </div>
    ${rows.length ? podium(rows.slice(0, 3), { showTeams: teamMode }).outerHTML : ''}
    <div class="results-layout">
      <div class="results-col">
        <section class="result-card">
          <div class="result-card-head">
            <h2>${icon('trophy', { size: 18 })} Final standings</h2>
            <span class="badge badge-neutral">${rows.length} ranked</span>
          </div>
          <div class="result-card-body">
            ${
              rows.length
                ? `<div class="table-wrap"><table class="table result-table">
                    <thead><tr><th>Rank</th><th>Player</th>${teamMode ? '<th>Team</th>' : ''}<th class="num">Score</th></tr></thead>
                    <tbody>${rows
                      .map(
                        (row) => `<tr class="${row.id === state.participant.participantId ? 'me' : ''}">
                          <td class="rt-rank">#${row.rank}</td>
                          <td><div class="rt-player">${avatarHtml(row.name, row.avatar_url, 'avatar-sm')}<span>${escapeHtml(
                            row.name
                          )}</span></div></td>
                          ${teamMode ? `<td>${escapeHtml(row.team_name || '—')}</td>` : ''}
                          <td class="num">${formatNumber(row.score)}</td>
                        </tr>`
                      )
                      .join('')}</tbody>
                  </table></div>`
                : `<p class="text-muted" style="margin:0">No scores were recorded.</p>`
            }
          </div>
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
          <h3>Your result</h3>
          <div class="rv-rank">${mine ? `#${mine.rank}` : '—'}</div>
          <div class="rv-label">${mine ? `${formatNumber(mine.score)} points` : 'No score recorded'}</div>
          <div class="rv-stats">
            <div><strong>${me?.score ? formatNumber(me.score) : 0}</strong><span>Points</span></div>
            <div><strong>${rows.length}</strong><span>Players</span></div>
            <div><strong>${data.total_questions}</strong><span>Questions</span></div>
          </div>
        </section>
        <section class="result-card">
          <div class="result-card-body">
            ${
              data.results_url
                ? `<a class="btn btn-primary btn-block" href="${escapeHtml(resultsHref(data))}">${icon(
                    'chart-line',
                    { size: 16 }
                  )} Full results</a>`
                : ''
            }
            <a class="btn btn-outline btn-block" href="join.html" style="margin-top:8px">${icon(
              'play',
              { size: 16 }
            )} Join another game</a>
            <a class="btn btn-ghost btn-block" href="index.html" style="margin-top:8px">${icon(
              'home',
              { size: 16 }
            )} Home</a>
            <p class="text-xs text-muted" style="margin:12px 0 0;text-align:center">Opening the results page automatically…</p>
          </div>
        </section>
      </aside>
    </div>`;
}

/* ── Live patching (keeps short-answer input focused) ─────── */

function patchRoom() {
  const data = state.data;
  if (!data || !data.question) return;
  const board = qs('#play-leaderboard');
  if (board) board.innerHTML = leaderboardMarkup(data.leaderboard);
  const teams = qs('#play-teams');
  if (teams) teams.innerHTML = teamBoardMarkup(data.team_leaderboard);
  const answered = qs('#play-answered-count');
  if (answered) answered.textContent = String(data.answered_count);
  const score = qs('#play-score-value');
  if (score) score.textContent = formatNumber(data.my_participant?.score || 0);
}

function updateTimer() {
  const data = state.data;
  const question = data?.question;
  const timer = qs('#play-timer');
  if (!timer || !question) return;

  if (data.phase === 'paused') {
    timer.textContent = '—';
    timer.classList.remove('warn', 'danger');
    return;
  }
  if (question.status !== 'open') {
    timer.textContent = '0';
    timer.classList.remove('warn', 'danger');
    const fillDone = qs('#play-timer-fill');
    if (fillDone) {
      fillDone.style.width = '0%';
      fillDone.classList.remove('warn', 'danger');
    }
    return;
  }

  const remaining = new Date(question.ends_at).getTime() - (Date.now() + state.serverOffset);
  const total = Math.max(1000, (Number(question.time_limit) || 20) * 1000);
  const seconds = Math.max(0, Math.ceil(remaining / 1000));
  timer.textContent = String(seconds);
  const warn = remaining <= total * 0.4 && remaining > total * 0.2;
  const danger = remaining <= total * 0.2;
  timer.classList.toggle('warn', warn);
  timer.classList.toggle('danger', danger);
  const fill = qs('#play-timer-fill');
  if (fill) {
    fill.style.width = `${Math.max(0, Math.min(100, (remaining / total) * 100))}%`;
    fill.classList.toggle('warn', warn);
    fill.classList.toggle('danger', danger);
  }

  if (remaining <= 0 && !state.timeUpRefresh) {
    state.timeUpRefresh = true;
    setTimeout(() => refreshState(), 450);
  }
}

/* ── Actions ──────────────────────────────────────────────── */

function onClick(event) {
  const answer = event.target.closest('[data-answer]');
  if (answer) {
    if (answer.disabled) return;
    toggleOption(String(answer.dataset.answer));
    return;
  }
  const actionNode = event.target.closest('[data-action]');
  if (!actionNode) return;
  handleAction(actionNode.dataset.action, actionNode, event);
}

function toggleOption(optionId) {
  const question = state.data?.question;
  if (!question || state.answering || Boolean(question.my_answer) || question.revealed) return;
  if (state.selection.has(optionId)) state.selection.delete(optionId);
  else state.selection.add(optionId);

  root.querySelectorAll('[data-answer]').forEach((node) => {
    const selected = state.selection.has(String(node.dataset.answer));
    node.classList.toggle('selected', selected);
    node.setAttribute('aria-pressed', selected ? 'true' : 'false');
    const mark = node.querySelector('.ans-mark');
    if (mark) mark.innerHTML = selected ? icon('check', { size: 15 }) : '';
  });
  const submit = qs('#submit-options');
  if (submit) {
    submit.disabled = state.selection.size === 0;
    submit.innerHTML = `${icon('send', { size: 17 })} Lock in ${
      state.selection.size > 1 ? 'answers' : 'answer'
    }`;
  }
}

function onChange(event) {
  if (event.target.matches('[data-team-pick]')) {
    chooseTeam(event.target);
  }
}

function onSubmit(event) {
  if (event.target.id !== 'short-answer-form') return;
  event.preventDefault();
  const input = qs('#short-answer-input');
  const value = String(input?.value || '').trim();
  if (!value) {
    toastWarn('Type an answer first.');
    input?.focus();
    return;
  }
  submitShort(value);
}

async function submitOptions(button) {
  const question = state.data?.question;
  if (state.answering || !question || question.my_answer || question.revealed) return;
  const optionIds = [...state.selection];
  if (!optionIds.length) {
    toastWarn('Choose at least one answer first.');
    return;
  }
  state.answering = true;
  if (button) {
    button.disabled = true;
    button.innerHTML = '<span class="spinner"></span><span>Saving…</span>';
  }
  root.querySelectorAll('[data-answer]').forEach((node) => {
    node.disabled = true;
  });
  try {
    const result = await api.rooms.submit({
      roomId: state.roomId,
      participantId: state.participant.participantId,
      token: state.participant.token,
      answer: { option_ids: optionIds },
    });
    if (result?.late) {
      toastWarn('Time is up for this question.');
    } else {
      toastSuccess(result?.duplicate ? 'That answer was already saved.' : 'Answer locked in. Good luck!');
    }
    await refreshState();
  } catch (error) {
    submitError(error);
    await refreshState();
  } finally {
    state.answering = false;
  }
}

function submitError(error) {
  const code = error?.code;
  if (code === 'QUESTION_CLOSED' || code === 'LATE_ANSWER') {
    toastWarn('Time is up for this question.');
  } else if (code === 'PAUSED') {
    toastWarn('The game is paused right now.');
  } else {
    toastError(error?.message || 'Could not submit your answer.');
  }
}

async function submitShort(value) {
  if (state.answering || state.data?.question?.my_answer) return;
  state.answering = true;
  const form = qs('#short-answer-form');
  const button = form?.querySelector('[type="submit"]');
  if (button) {
    button.disabled = true;
    button.innerHTML = '<span class="spinner"></span><span>Saving…</span>';
  }
  try {
    const result = await api.rooms.submit({
      roomId: state.roomId,
      participantId: state.participant.participantId,
      token: state.participant.token,
      answer: { text: value },
    });
    if (result?.late) toastWarn('Time is up for this question.');
    else toastSuccess('Answer locked in. Good luck!');
    await refreshState();
  } catch (error) {
    submitError(error);
    await refreshState();
  } finally {
    state.answering = false;
  }
}

async function chooseTeam(select) {
  if (state.busy) return;
  state.busy = true;
  select.disabled = true;
  try {
    await api.rooms.chooseTeam({
      roomId: state.roomId,
      participantId: state.participant.participantId,
      token: state.participant.token,
      teamId: select.value,
    });
    await refreshState();
    toastSuccess('Team updated.');
  } catch (error) {
    toastError(error?.message || 'Could not switch teams.');
    await refreshState();
  } finally {
    state.busy = false;
    if (select.isConnected) select.disabled = false;
  }
}

async function toggleReady(button) {
  if (state.busy) return;
  const ready = !state.data?.my_participant?.ready;
  state.busy = true;
  if (button) button.disabled = true;
  try {
    await api.rooms.setReady({
      roomId: state.roomId,
      participantId: state.participant.participantId,
      token: state.participant.token,
      ready,
    });
    await refreshState();
  } catch (error) {
    toastError(error?.message || 'Could not update your ready status.');
  } finally {
    state.busy = false;
    if (button?.isConnected) button.disabled = false;
  }
}

async function advanceSolo(button) {
  if (state.busy) return;
  state.busy = true;
  if (button) {
    button.disabled = true;
    button.innerHTML = '<span class="spinner"></span><span>Loading…</span>';
  }
  try {
    const data = await api.solo.advance({
      roomId: state.roomId,
      participantId: state.participant.participantId,
      token: state.participant.token,
    });
    applyState(data, { force: true });
  } catch (error) {
    toastError(error?.message || 'Could not load the next question.');
  } finally {
    state.busy = false;
    if (button?.isConnected) button.disabled = false;
  }
}

async function leaveRoom() {
  const ok = await confirmDialog({
    title: state.solo ? 'Quit practice?' : 'Leave this room?',
    message: state.solo
      ? 'Your practice run will be closed and you can start again from the quiz page.'
      : 'You can rejoin with the same room code while the game is still open.',
    confirmText: state.solo ? 'Quit practice' : 'Leave room',
    danger: true,
  });
  if (!ok) return;
  try {
    await api.rooms.leave({
      roomId: state.roomId,
      participantId: state.participant.participantId,
      token: state.participant.token,
    });
  } catch {
    /* leaving should still work locally */
  }
  clearParticipant(state.roomId);
  window.location.href = state.solo ? 'explore.html' : 'join.html';
}

async function handleAction(action, button, event) {
  const data = state.data;
  switch (action) {
    case 'ready':
      await toggleReady(button);
      return;
    case 'submit-options':
      await submitOptions(button);
      return;
    case 'solo-next':
      await advanceSolo(button);
      return;
    case 'copy-code':
      if (!data?.room) return;
      await copyText(data.room.code);
      toastSuccess('Room code copied.');
      return;
    case 'copy-link':
      if (!data?.room) return;
      await copyText(invitationUrl(data.room.code));
      toastSuccess('Invite link copied.');
      return;
    case 'leave':
      event?.preventDefault();
      await leaveRoom();
      return;
    default:
      return;
  }
}

boot();
