/**
 * Results page — final podium, leaderboard, team standings, question accuracy.
 *
 * Works for ended sessions and shows a live, auto-refreshing view while a game
 * is still running. The optional `p` query parameter highlights one participant
 * (used by the play screen when it redirects here).
 */
import { api } from '../lib/api.js';
import { mountShell } from '../ui/shell.js';
import { icon } from '../ui/icons.js';
import { avatarHtml, podium, questionTypeMeta } from '../ui/components.js';
import { escapeHtml, formatNumber, queryParam } from '../lib/dom.js';
import {
  formatDuration,
  hydrateIcons,
  showPageError,
  showPageLoading,
  shortTime,
} from '../lib/page-utils.js';
import { copyText } from '../lib/qr.js';
import { toastError, toastSuccess } from '../lib/toast.js';
import { celebrate } from '../lib/confetti.js';

const root = document.getElementById('results-root');

const state = {
  sessionId: '',
  participantId: '',
  data: null,
  signature: '',
  timer: null,
  celebrated: false,
};

function plural(count, word, pluralWord = `${word}s`) {
  return `${formatNumber(count)} ${Number(count) === 1 ? word : pluralWord}`;
}

function secondsLabel(ms) {
  const seconds = (Number(ms) || 0) / 1000;
  if (!seconds) return '—';
  return `${seconds.toFixed(seconds < 10 ? 1 : 0)}s`;
}

function modeLabel(mode) {
  return mode === 'team' ? 'Team mode' : 'Individual mode';
}

function teamNameMap(data) {
  const map = new Map();
  (data.team_leaderboard || []).forEach((team) => map.set(team.team_id, team.name));
  return map;
}

function leaderboardRows(data) {
  const names = teamNameMap(data);
  return (data.leaderboard || []).map((row) => ({
    ...row,
    team_name: row.team_name || names.get(row.team_id) || '',
  }));
}

function resultsUrl() {
  return `results.html?session=${encodeURIComponent(state.sessionId)}`;
}

function quizHref(data) {
  const id = data?.quiz?.id;
  return id ? `quiz.html?id=${encodeURIComponent(id)}` : 'explore.html';
}

function statusPill(data) {
  if (data.session.status === 'ended') {
    return `<span class="badge badge-teal">${icon('flag', { size: 12 })} Final results</span>`;
  }
  return `<span class="badge badge-yellow">${icon('zap', { size: 12 })} Live results</span>`;
}

/* ── Rendering ───────────────────────────────────────────── */

function renderResults() {
  const data = state.data;
  if (!data) return;

  const rows = leaderboardRows(data);
  const teams = data.team_leaderboard || [];
  const teamMode = data.session.mode === 'team' || teams.length > 0;
  const viewer = data.viewer
    ? rows.find((row) => row.participant_id === data.viewer.participant_id) || data.viewer
    : state.participantId
      ? rows.find((row) => row.participant_id === state.participantId) || null
      : null;
  const top = rows.slice(0, 3);
  const totals = data.totals || {};
  const ended = data.session.status === 'ended';
  const duration = data.session.duration_ms
    ? formatDuration(data.session.duration_ms)
    : ended
      ? '—'
      : 'In progress';

  root.innerHTML = `
    <div class="results-hero">
      <span class="eyebrow teal">${statusPill(data)}</span>
      <h1>${escapeHtml(data.quiz.title || 'Quiz results')}</h1>
      <p>${teamMode ? 'Team' : 'Individual'} game · ${plural(totals.questions || 0, 'question')} · ${plural(
        totals.players || 0,
        'player'
      )}</p>
      <div class="results-meta">
        <span>${icon('calendar', { size: 14 })} ${escapeHtml(
          shortTime(data.session.ended_at || data.session.started_at)
        )}</span>
        <span>${icon('clock', { size: 14 })} ${escapeHtml(duration)}</span>
        ${data.room ? `<span>${icon('key', { size: 14 })} Room ${escapeHtml(data.room.code)}</span>` : ''}
        <span>${icon('target', { size: 14 })} ${formatNumber(totals.avg_accuracy || 0)}% average accuracy</span>
      </div>
      <div class="results-actions">
        <button class="btn btn-outline btn-sm" type="button" data-action="share">${icon('share', {
          size: 15,
        })} Share results</button>
        <button class="btn btn-outline btn-sm" type="button" data-action="csv" ${
          rows.length ? '' : 'disabled'
        }>${icon('download', { size: 15 })} Download CSV</button>
        <a class="btn btn-ghost btn-sm" href="${escapeHtml(quizHref(data))}">${icon('play', {
          size: 15,
        })} View quiz</a>
      </div>
    </div>
    ${
      ended
        ? ''
        : `<div class="alert alert-info results-live-note">${icon('info', { size: 18 })}<div class="grow"><strong>This game is still running.</strong> Results refresh automatically as players answer. ${
            data.room
              ? `<a href="play.html?room=${encodeURIComponent(data.room.id)}">Open the play screen</a>`
              : ''
          }</div></div>`
    }
    ${top.length ? podium(top, { showTeams: teamMode }).outerHTML : ''}
    <div class="results-layout">
      <div class="results-col">
        <section class="result-card">
          <div class="result-card-head">
            <h2>${icon('trophy', { size: 18 })} Final leaderboard</h2>
            <span class="badge badge-neutral">${plural(rows.length, 'player')}</span>
          </div>
          <div class="result-card-body">
            ${rows.length ? leaderboardTable(rows, { teamMode, viewerId: viewer?.participant_id }) : emptyBoard()}
          </div>
        </section>
        ${
          teamMode
            ? `<section class="result-card">
                <div class="result-card-head">
                  <h2>${icon('users', { size: 18 })} Team standings</h2>
                  <span class="badge badge-neutral">${plural(teams.length, 'team')}</span>
                </div>
                <div class="result-card-body">${teamBoard(teams)}</div>
              </section>`
            : ''
        }
        <section class="result-card">
          <div class="result-card-head">
            <h2>${icon('chart-line', { size: 18 })} Question breakdown</h2>
            <span class="badge badge-neutral">${plural(data.question_stats?.length || 0, 'question')}</span>
          </div>
          <div class="result-card-body">
            ${questionStats(data.question_stats || [])}
          </div>
        </section>
      </div>
      <aside class="results-col">
        ${viewer ? viewerCard(viewer, rows.length, data) : summaryCard(data, { isHost: data.is_host, totals, teams, teamMode })}
        ${factsCard(data, { duration, teamMode, rows, totals })}
        <section class="result-card">
          <div class="result-card-body">
            ${
              data.is_host
                ? `<a class="btn btn-primary btn-block" href="host.html">${icon('play', {
                    size: 16,
                  })} Host another quiz</a>`
                : `<a class="btn btn-primary btn-block" href="explore.html">${icon('compass', {
                    size: 16,
                  })} Find a quiz to play</a>`
            }
            <a class="btn btn-outline btn-block" href="dashboard.html" style="margin-top:8px">${icon('grid', {
              size: 16,
            })} Back to dashboard</a>
          </div>
        </section>
      </aside>
    </div>`;

  hydrateIcons(root);
  if (ended && viewer?.rank === 1 && !state.celebrated) {
    state.celebrated = true;
    celebrate({ count: 70 });
  }
}

function leaderboardTable(rows, { teamMode, viewerId }) {
  return `<div class="table-wrap">
      <table class="table result-table">
        <thead>
          <tr>
            <th>Rank</th>
            <th>Player</th>
            ${teamMode ? '<th>Team</th>' : ''}
            <th class="num">Correct</th>
            <th class="num">Accuracy</th>
            <th class="num">Avg time</th>
            <th class="num">Score</th>
          </tr>
        </thead>
        <tbody>
          ${rows
            .map(
              (row) => `<tr class="${row.participant_id === viewerId ? 'me' : ''}">
                <td class="rt-rank">#${row.rank}</td>
                <td><div class="rt-player">${avatarHtml(row.name, row.avatar_url, 'avatar-sm')}<span>${escapeHtml(
                  row.name
                )}</span>${row.participant_id === viewerId ? '<span class="badge badge-yellow">You</span>' : ''}</div></td>
                ${teamMode ? `<td>${escapeHtml(row.team_name || '—')}</td>` : ''}
                <td class="num">${formatNumber(row.correct_count)}/${formatNumber(row.total_questions)}</td>
                <td class="num">${formatNumber(row.accuracy)}%</td>
                <td class="num">${secondsLabel(row.avg_time_ms)}</td>
                <td class="num"><strong>${formatNumber(row.score)}</strong></td>
              </tr>`
            )
            .join('')}
        </tbody>
      </table>
    </div>`;
}

function emptyBoard() {
  return `<div class="empty-state">
    <div class="empty-icon">${icon('users', { size: 28 })}</div>
    <h3>No players joined this game</h3>
    <p>The host finished the session before anyone answered. Start a new room and share the code or QR to play.</p>
    <a class="btn btn-primary btn-sm" href="host.html">${icon('play', { size: 15 })} Host a quiz</a>
  </div>`;
}

function teamBoard(teams) {
  if (!teams.length) {
    return `<p class="text-muted" style="margin:0">No teams were assigned in this game.</p>`;
  }
  return `<div class="team-board">${teams
    .map(
      (team) => `<div class="team-board-row">
        <span class="rt-rank">#${team.rank || '—'}</span>
        <span class="team-board-dot" style="background:${escapeHtml(team.color || '#6c4cf1')}"></span>
        <span>${escapeHtml(team.name)}</span>
        <span class="text-xs text-muted">${plural(team.members || 0, 'player')}</span>
        <strong>${formatNumber(team.score)}</strong>
      </div>`
    )
    .join('')}</div>`;
}

function questionStats(stats) {
  if (!stats.length) {
    return `<p class="text-muted" style="margin:0">No question data was recorded for this session.</p>`;
  }
  return `<div class="qstat-list">${stats
    .map((question) => {
      const meta = questionTypeMeta(question.type);
      const accuracy = Number(question.accuracy) || 0;
      const answer =
        question.correct_option ||
        (question.accepted_answers || []).join(' / ') ||
        'Not recorded';
      return `<article class="qstat-row">
        <div class="qstat-head">
          <span class="qstat-index">Q${question.index + 1}</span>
          <span class="qstat-prompt">${escapeHtml(question.prompt)}</span>
          <span class="badge badge-neutral">${escapeHtml(meta.short)}</span>
        </div>
        <div class="qstat-meta">
          <span><strong>${accuracy}%</strong> correct</span>
          <span>${plural(question.answers || 0, 'answer')}</span>
          <span>avg ${secondsLabel(question.avg_time_ms)}</span>
        </div>
        <div class="progress" role="progressbar" aria-label="Accuracy for question ${question.index + 1}" aria-valuenow="${accuracy}" aria-valuemin="0" aria-valuemax="100">
          <div class="progress-bar ${accuracy >= 60 ? 'teal' : accuracy >= 30 ? 'yellow' : ''}" style="width:${Math.min(
            100,
            Math.max(0, accuracy)
          )}%"></div>
        </div>
        <p class="qstat-answer">Correct answer: <strong>${escapeHtml(answer)}</strong></p>
      </article>`;
    })
    .join('')}</div>`;
}

function viewerCard(viewer, totalPlayers, data) {
  return `<section class="results-viewer">
    <h3>Your result</h3>
    <div class="rv-rank">#${viewer.rank}</div>
    <div class="rv-label">of ${plural(totalPlayers, 'player')} · ${formatNumber(viewer.score)} points</div>
    <div class="rv-stats">
      <div><strong>${formatNumber(viewer.correct_count)}/${formatNumber(viewer.total_questions)}</strong><span>Correct</span></div>
      <div><strong>${formatNumber(viewer.accuracy)}%</strong><span>Accuracy</span></div>
      <div><strong>${secondsLabel(viewer.avg_time_ms)}</strong><span>Avg time</span></div>
    </div>
    <a class="btn btn-outline btn-sm btn-block" href="${escapeHtml(
      quizHref(data)
    )}" style="margin-top:14px">${icon('play', { size: 15 })} Practice this quiz</a>
  </section>`;
}

function summaryCard(data, { isHost, totals, teams, teamMode }) {
  if (isHost) {
    return `<section class="results-viewer">
      <h3>Host summary</h3>
      <div class="rv-rank">${formatNumber(totals.avg_score || 0)}</div>
      <div class="rv-label">Average score across ${plural(totals.players || 0, 'player')}</div>
      <div class="rv-stats">
        <div><strong>${formatNumber(totals.questions || 0)}</strong><span>Questions</span></div>
        <div><strong>${formatNumber(totals.answers || 0)}</strong><span>Answers</span></div>
        <div><strong>${teamMode ? formatNumber(teams.length) : '—'}</strong><span>Teams</span></div>
      </div>
    </section>`;
  }
  return `<section class="results-viewer">
    <h3>Want to play too?</h3>
    <div class="rv-rank">${formatNumber(totals.avg_accuracy || 0)}%</div>
    <div class="rv-label">Average accuracy in this game</div>
    <p class="text-sm text-muted" style="margin:0 0 14px">This link shows the public results. Join a live room or practise any quiz solo to get your own score.</p>
    <div class="flex gap-1 justify-center flex-wrap">
      <a class="btn btn-primary btn-sm" href="join.html">${icon('key', { size: 15 })} Join a room</a>
      <a class="btn btn-outline btn-sm" href="explore.html">${icon('compass', { size: 15 })} Explore</a>
    </div>
  </section>`;
}

function factsCard(data, { duration, teamMode, rows, totals }) {
  return `<section class="result-card">
    <div class="result-card-head"><h2>${icon('info', { size: 18 })} Session details</h2></div>
    <div class="result-card-body">
      <dl class="results-facts">
        <div><dt>Status</dt><dd>${data.session.status === 'ended' ? 'Finished' : 'In progress'}</dd></div>
        <div><dt>Mode</dt><dd>${modeLabel(teamMode ? 'team' : data.session.mode)}</dd></div>
        <div><dt>Players</dt><dd>${formatNumber(rows.length)}</dd></div>
        <div><dt>Questions</dt><dd>${formatNumber(totals.questions || 0)}</dd></div>
        <div><dt>Answers</dt><dd>${formatNumber(totals.answers || 0)}</dd></div>
        <div><dt>Avg score</dt><dd>${formatNumber(totals.avg_score || 0)}</dd></div>
        <div><dt>Avg time</dt><dd>${secondsLabel(totals.avg_time_ms)}</dd></div>
        <div><dt>Duration</dt><dd>${escapeHtml(duration)}</dd></div>
        <div><dt>Started</dt><dd>${escapeHtml(shortTime(data.session.started_at))}</dd></div>
        <div><dt>Ended</dt><dd>${escapeHtml(shortTime(data.session.ended_at))}</dd></div>
      </dl>
      ${
        data.room
          ? `<button class="btn btn-outline btn-sm btn-block" type="button" data-action="copy-code" data-code="${escapeHtml(
              data.room.code
            )}" style="margin-top:12px">${icon('copy', { size: 15 })} Copy room code</button>`
          : ''
      }
    </div>
  </section>`;
}

/* ── Data ────────────────────────────────────────────────── */

function signatureOf(data) {
  return [
    data.session.status,
    data.session.ended_at || '',
    (data.leaderboard || [])
      .map(
        (row) =>
          `${row.participant_id}:${row.score}:${row.rank}:${row.correct_count}:${row.answered_count}`
      )
      .join(','),
    (data.team_leaderboard || []).map((team) => `${team.team_id}:${team.score}`).join(','),
    (data.question_stats || [])
      .map((question) => `${question.index}:${question.answers}:${question.correct}`)
      .join(','),
    data.viewer?.participant_id || '',
  ].join('|');
}

async function load({ initial = false } = {}) {
  if (initial) showPageLoading(root, 'Loading results…');
  try {
    const data = await api.results.get(state.sessionId, {
      participantId: state.participantId || null,
    });
    const nextSignature = signatureOf(data);
    const changed = nextSignature !== state.signature;
    state.data = data;
    state.signature = nextSignature;
    if (changed || initial) renderResults();
    if (data.session.status !== 'ended') startPolling();
    else stopPolling();
  } catch (error) {
    stopPolling();
    if (initial) {
      const notFound = /not found/i.test(error?.message || '');
      showPageError(root, {
        title: notFound ? 'Results not found' : 'Could not load results',
        message: notFound
          ? 'This results link is invalid, or the session was removed. Open your dashboard to see your latest games.'
          : error?.message || 'Something went wrong while loading this session.',
        actionHref: 'dashboard.html',
        actionLabel: 'Go to dashboard',
      });
    } else {
      toastError(error?.message || 'Could not refresh results.');
    }
  }
}

function startPolling() {
  if (state.timer) return;
  state.timer = setInterval(() => {
    if (!document.hidden) load({ initial: false });
  }, 5000);
}

function stopPolling() {
  if (!state.timer) return;
  clearInterval(state.timer);
  state.timer = null;
}

/* ── Actions ─────────────────────────────────────────────── */

function downloadCsv() {
  const data = state.data;
  if (!data) return;
  const rows = leaderboardRows(data);
  if (!rows.length) {
    toastError('There are no player results to download yet.');
    return;
  }
  const teamMode = data.session.mode === 'team' || (data.team_leaderboard || []).length > 0;
  const header = ['Rank', 'Player', ...(teamMode ? ['Team'] : []), 'Score', 'Correct', 'Answered', 'Accuracy %', 'Avg time (s)'];
  const body = rows.map((row) => [
    row.rank,
    row.name,
    ...(teamMode ? [row.team_name || ''] : []),
    row.score,
    row.correct_count,
    row.answered_count,
    row.accuracy,
    ((Number(row.avg_time_ms) || 0) / 1000).toFixed(1),
  ]);
  const csv = [header, ...body]
    .map((line) =>
      line
        .map((cell) => {
          const value = String(cell ?? '');
          return /[",\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
        })
        .join(',')
    )
    .join('\r\n');
  const blob = new Blob([`\ufeff${csv}`], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  const slug = String(data.quiz.title || 'quiz')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  link.href = url;
  link.download = `md-labs-quiz-${slug || 'results'}-${state.sessionId}.csv`;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
  toastSuccess('CSV downloaded.');
}

async function shareResults() {
  const data = state.data;
  const url = `${location.origin}${location.pathname}${location.search}`;
  const title = data ? `${data.quiz.title} — MD LABS QUIZ results` : 'MD LABS QUIZ results';
  if (navigator.share) {
    try {
      await navigator.share({ title, text: 'See the final leaderboard and question breakdown.', url });
      return;
    } catch (error) {
      if (error?.name === 'AbortError') return;
    }
  }
  const ok = await copyText(url);
  if (ok) toastSuccess('Results link copied.');
  else toastError('Could not copy the link. Copy it from the address bar instead.');
}

root.addEventListener('click', async (event) => {
  const button = event.target.closest('[data-action]');
  if (!button) return;
  const action = button.dataset.action;
  if (action === 'share') await shareResults();
  else if (action === 'csv') downloadCsv();
  else if (action === 'copy-code') {
    const ok = await copyText(button.dataset.code || '');
    if (ok) toastSuccess('Room code copied.');
    else toastError('Could not copy the room code.');
  }
});

window.addEventListener('beforeunload', stopPolling);

async function init() {
  await mountShell({ active: '' });
  state.sessionId = queryParam('session') || '';
  state.participantId = queryParam('p') || '';
  if (!state.sessionId) {
    showPageError(root, {
      title: 'No session selected',
      message: 'Open a game from your dashboard, or use the results link shared by the host.',
      actionHref: 'dashboard.html',
      actionLabel: 'Go to dashboard',
    });
    return;
  }
  // Keep the viewer parameter in the canonical results URL so refreshing keeps
  // the highlighted row.
  if (state.participantId && !queryParam('p')) {
    const url = new URL(location.href);
    url.searchParams.set('p', state.participantId);
    history.replaceState(null, '', url);
  }
  await load({ initial: true });
}

init();
