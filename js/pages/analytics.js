/**
 * Analytics — real participation, accuracy and question-level insights.
 *
 * ?quiz=<id>  → per-quiz analytics (creator only)
 * no query    → overall creator analytics
 */
import { api } from '../lib/api.js';
import { mountShell } from '../ui/shell.js';
import { statTile, emptyState, avatarHtml } from '../ui/components.js';
import { icon } from '../ui/icons.js';
import { escapeHtml, formatNumber, qs, safeImageUrl, queryParam } from '../lib/dom.js';
import { requireAuth } from '../lib/guard.js';
import {
  formatDuration,
  hydrateIcons,
  showPageError,
  showPageLoading,
  shortTime,
} from '../lib/page-utils.js';
import { lineChart, barChart, donutChart } from '../lib/charts.js';
import { toastError } from '../lib/toast.js';

const root = qs('#analytics-root');

function plural(count, word, pluralWord = `${word}s`) {
  return `${formatNumber(count)} ${Number(count) === 1 ? word : pluralWord}`;
}

function dateLabel(value) {
  if (!value) return '—';
  const date = new Date(value.length <= 10 ? `${value}T00:00:00` : value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

function secondsLabel(ms) {
  const seconds = (Number(ms) || 0) / 1000;
  return seconds ? `${seconds.toFixed(seconds < 10 ? 1 : 0)}s` : '—';
}

function thumb(quiz) {
  const safe = safeImageUrl(quiz.cover_image);
  if (safe) return `<img class="thumb" src="${escapeHtml(safe)}" alt="" loading="lazy" />`;
  return `<span class="thumb" style="display:grid;place-items:center;color:var(--primary)">${icon('sparkles', {
    size: 18,
  })}</span>`;
}

function quizSelect(quizzes, selectedId) {
  if (!quizzes.length) return '';
  return `<label class="analytics-select">
    <span>Quiz</span>
    <select id="analytics-quiz-select" class="input">
      <option value="">All quizzes</option>
      ${quizzes
        .map(
          (quiz) =>
            `<option value="${escapeHtml(quiz.id)}" ${quiz.id === selectedId ? 'selected' : ''}>${escapeHtml(
              quiz.title
            )}</option>`
        )
        .join('')}
    </select>
  </label>`;
}

function hero({ eyebrow, title, text, quizzes, selectedId, backHref = '' }) {
  return `<section class="analytics-head page-head">
    <div>
      <span class="eyebrow">${icon('chart-line', { size: 14 })} ${escapeHtml(eyebrow)}</span>
      <h1>${escapeHtml(title)}</h1>
      <p>${escapeHtml(text)}</p>
    </div>
    <div class="analytics-head-actions">
      ${quizSelect(quizzes, selectedId)}
      ${
        backHref
          ? `<a class="btn btn-outline btn-sm" href="${escapeHtml(backHref)}">${icon('arrow-left', {
              size: 15,
            })} All analytics</a>`
          : ''
      }
    </div>
  </section>`;
}

function chartCard(id, title, text, badge = '') {
  return `<section class="chart-card">
    <div class="chart-card-head">
      <div><h3>${escapeHtml(title)}</h3>${text ? `<p>${escapeHtml(text)}</p>` : ''}</div>
      ${badge ? `<span class="badge badge-neutral">${escapeHtml(badge)}</span>` : ''}
    </div>
    <div id="${id}"></div>
  </section>`;
}

/* ── Per-quiz analytics ──────────────────────────────────── */

function renderQuiz(data, quizzes) {
  const quiz = data.quiz;
  const totals = data.totals;
  const noSessions = !totals.sessions;

  root.innerHTML = `
    ${hero({
      eyebrow: 'Quiz analytics',
      title: quiz.title,
      text: `${plural(quiz.question_count, 'question')} · ${escapeHtml(quiz.category || 'General')} · ${
        quiz.status === 'published' ? 'Published' : 'Draft'
      }`,
      quizzes,
      selectedId: quiz.id,
      backHref: 'analytics.html',
    })}
    <div class="analytics-quiz-banner card">
      ${thumb(quiz)}
      <div class="grow">
        <strong>${escapeHtml(quiz.title)}</strong>
        <span>${plural(totals.sessions, 'session')} · ${plural(totals.participants, 'player')} reached · avg accuracy ${formatNumber(
          totals.avg_accuracy
        )}%</span>
      </div>
      <div class="flex gap-1 flex-wrap">
        <a class="btn btn-primary btn-sm" href="host.html?quiz=${encodeURIComponent(quiz.id)}">${icon('play', {
          size: 15,
        })} Host live</a>
        <a class="btn btn-outline btn-sm" href="quiz.html?id=${encodeURIComponent(quiz.id)}">${icon('eye', {
          size: 15,
        })} View quiz</a>
        <a class="btn btn-ghost btn-sm" href="builder.html?id=${encodeURIComponent(quiz.id)}">${icon('edit', {
          size: 15,
        })} Edit</a>
      </div>
    </div>
    <div class="stat-grid" id="an-stats"></div>
    ${
      noSessions
        ? `<div class="analytics-empty">${emptyState({
            iconName: 'chart-line',
            title: 'No live sessions yet',
            text: 'Analytics are collected from real hosted games. Host this quiz once and every participant answer will show up here.',
            actionLabel: 'Host this quiz',
            actionHref: `host.html?quiz=${encodeURIComponent(quiz.id)}`,
          }).outerHTML}</div>`
        : `<div class="analytics-grid">
            <div class="span-2">${chartCard(
              'chart-timeline',
              'Average score over time',
              'Completed sessions grouped by day.',
              `${data.timeline.length} day${data.timeline.length === 1 ? '' : 's'}`
            )}</div>
            ${chartCard('chart-questions', 'Question accuracy', 'Share of correct answers for each question.', plural(totals.answers, 'answer'))}
            <section class="chart-card">
              <div class="chart-card-head">
                <div><h3>Completion</h3><p>Hosted sessions that finished.</p></div>
                <span class="badge badge-teal">${formatNumber(totals.completed_sessions)}/${formatNumber(
                  totals.sessions
                )}</span>
              </div>
              <div class="analytics-split">
                <div id="chart-completion"></div>
                <div class="analytics-metric-row">
                  <div class="mini-metric"><span>Avg score</span><strong>${formatNumber(totals.avg_score)}</strong></div>
                  <div class="mini-metric"><span>Avg accuracy</span><strong>${formatNumber(totals.avg_accuracy)}%</strong></div>
                  <div class="mini-metric"><span>Avg time</span><strong>${secondsLabel(totals.avg_time_ms)}</strong></div>
                  <div class="mini-metric"><span>Answers</span><strong>${formatNumber(totals.answers)}</strong></div>
                </div>
              </div>
            </section>
            ${chartCard('chart-distribution', 'Score distribution', 'How players scored across all sessions.')}
            <div class="span-2">${chartCard('chart-players', 'Top players', 'Highest scoring participants across sessions.')}</div>
            <div class="span-2">
              <section class="chart-card">
                <div class="chart-card-head">
                  <div><h3>Recent sessions</h3><p>Latest hosted games for this quiz.</p></div>
                  <span class="badge badge-neutral">${plural(data.sessions.length, 'session')}</span>
                </div>
                ${sessionsTable(data.sessions)}
              </section>
            </div>
          </div>`
    }`;

  const statsHost = qs('#an-stats', root);
  [
    statTile({ label: 'Sessions', value: totals.sessions, iconName: 'play', hint: `${totals.completed_sessions} completed`, tone: 'blue' }),
    statTile({ label: 'Players reached', value: totals.participants, iconName: 'users', hint: 'Unique participants', tone: 'teal' }),
    statTile({ label: 'Avg. score', value: formatNumber(totals.avg_score), iconName: 'trophy', hint: 'Across all results', tone: 'yellow' }),
    statTile({ label: 'Avg. accuracy', value: `${formatNumber(totals.avg_accuracy)}%`, iconName: 'target', hint: `${formatNumber(totals.answers)} answers`, tone: 'orange' }),
  ].forEach((tile) => statsHost.append(tile));

  hydrateIcons(root);
  if (noSessions) return;

  lineChart(
    qs('#chart-timeline', root),
    data.timeline.map((point) => ({ label: dateLabel(point.date), value: point.avg_score })),
    { color: '#6c4cf1', valueLabel: 'Average score', format: (value) => formatNumber(Math.round(value)) }
  );
  barChart(
    qs('#chart-questions', root),
    data.question_stats.map((question) => ({
      label: `Q${question.index + 1} · ${question.prompt}`,
      value: question.accuracy,
      meta: question.answers
        ? `${question.correct}/${question.answers} correct`
        : 'No answers',
    })),
    { color: '#28c76f', suffix: '%', emptyMessage: 'No answers recorded yet.' }
  );
  donutChart(qs('#chart-completion', root), totals.completion_rate, {
    label: 'Completed',
    color: '#6c4cf1',
  });
  barChart(
    qs('#chart-distribution', root),
    data.score_distribution.map((bucket) => ({ label: bucket.label, value: bucket.count })),
    {
      max: Math.max(1, ...data.score_distribution.map((bucket) => bucket.count)),
      color: '#ffc857',
      suffix: ' players',
      emptyMessage: 'No completed results yet.',
    }
  );

  const playersHost = qs('#chart-players', root);
  if (!data.top_participants.length) {
    playersHost.innerHTML = `<div class="chart-empty">No player results yet.</div>`;
  } else {
    playersHost.innerHTML = `<div class="table-wrap">
      <table class="table">
        <thead><tr><th>#</th><th>Player</th><th class="num">Score</th><th class="num">Joined</th><th></th></tr></thead>
        <tbody>
          ${data.top_participants
            .map(
              (player, index) => `<tr>
                <td class="rt-rank">#${index + 1}</td>
                <td><div class="rt-player">${avatarHtml(player.name, player.avatar_url, 'avatar-sm')}<span>${escapeHtml(
                  player.name
                )}</span></div></td>
                <td class="num"><strong>${formatNumber(player.score)}</strong></td>
                <td class="num">${escapeHtml(shortTime(player.joined_at))}</td>
                <td class="num"><a class="btn btn-ghost btn-sm" href="results.html?session=${encodeURIComponent(
                  player.session_id
                )}">Results</a></td>
              </tr>`
            )
            .join('')}
        </tbody>
      </table>
    </div>`;
  }
}

function sessionsTable(sessions) {
  if (!sessions.length) return `<div class="chart-empty">No sessions recorded.</div>`;
  return `<div class="table-wrap">
    <table class="table">
      <thead><tr><th>Date</th><th>Players</th><th>Winner</th><th class="num">Top score</th><th>Status</th><th></th></tr></thead>
      <tbody>
        ${sessions
          .map(
            (session) => `<tr>
              <td>${escapeHtml(shortTime(session.started_at))}</td>
              <td>${formatNumber(session.participants)}</td>
              <td>${escapeHtml(session.winner_name)}</td>
              <td class="num">${formatNumber(session.winner_score)}</td>
              <td><span class="badge ${
                session.status === 'ended' ? 'badge-neutral' : 'badge-live'
              }">${session.status === 'ended' ? 'Finished' : 'Live'}</span></td>
              <td class="num"><a class="btn btn-ghost btn-sm" href="results.html?session=${encodeURIComponent(
                session.id
              )}">Open</a></td>
            </tr>`
          )
          .join('')}
      </tbody>
    </table>
  </div>`;
}

/* ── Overall analytics ───────────────────────────────────── */

function renderOverview(data, quizzes) {
  const totals = data.totals;
  const hasQuizzes = quizzes.length > 0;

  root.innerHTML = `
    ${hero({
      eyebrow: 'Creator analytics',
      title: 'Performance, measured.',
      text: 'Every number here is calculated from your real quizzes, rooms and completed sessions.',
      quizzes,
      selectedId: '',
    })}
    <div class="stat-grid" id="an-stats"></div>
    ${
      hasQuizzes
        ? `<div class="analytics-grid">
            <div class="span-2">${chartCard(
              'chart-timeline',
              'Sessions over time',
              'Games you hosted, grouped by day.',
              `${data.timeline.length} day${data.timeline.length === 1 ? '' : 's'}`
            )}</div>
            ${chartCard('chart-quiz-sessions', 'Sessions by quiz', 'Which quizzes get played the most.')}
            <section class="chart-card">
              <div class="chart-card-head">
                <div><h3>Overall accuracy</h3><p>Average across all completed player results.</p></div>
                <span class="badge badge-teal">${formatNumber(totals.avg_accuracy)}%</span>
              </div>
              <div class="analytics-split">
                <div id="chart-accuracy"></div>
                <div class="analytics-metric-row">
                  <div class="mini-metric"><span>Quizzes</span><strong>${formatNumber(totals.quizzes)}</strong></div>
                  <div class="mini-metric"><span>Published</span><strong>${formatNumber(totals.published)}</strong></div>
                  <div class="mini-metric"><span>Players</span><strong>${formatNumber(totals.participants)}</strong></div>
                  <div class="mini-metric"><span>Answers</span><strong>${formatNumber(totals.answers)}</strong></div>
                </div>
              </div>
            </section>
            <div class="span-2">
              <section class="chart-card">
                <div class="chart-card-head">
                  <div><h3>Your quizzes</h3><p>Open a quiz for question-level analytics.</p></div>
                  <span class="badge badge-neutral">${plural(quizzes.length, 'quiz', 'quizzes')}</span>
                </div>
                <div class="quiz-analytics-list">
                  ${data.per_quiz
                    .map(
                      (quiz) => `<a class="quiz-analytics-row" href="analytics.html?quiz=${encodeURIComponent(quiz.id)}">
                        ${thumb(quiz)}
                        <div class="grow">
                          <strong>${escapeHtml(quiz.title)}</strong>
                          <span>${plural(quiz.session_count, 'session')} · ${plural(
                            quiz.participant_count,
                            'player'
                          )} · ${formatNumber(quiz.avg_accuracy)}% accuracy</span>
                        </div>
                        <span class="badge ${quiz.status === 'published' ? 'badge-teal' : 'badge-orange'}">${
                          quiz.status === 'published' ? 'Published' : 'Draft'
                        }</span>
                        <div class="score"><strong>${formatNumber(quiz.avg_accuracy)}%</strong><span>accuracy</span></div>
                      </a>`
                    )
                    .join('')}
                </div>
              </section>
            </div>
          </div>`
        : `<div class="analytics-empty">${emptyState({
            iconName: 'layers',
            title: 'No quizzes to analyse yet',
            text: 'Create and host a quiz to start collecting real participation and accuracy data.',
            actionLabel: 'Create your first quiz',
            actionHref: 'builder.html',
          }).outerHTML}</div>`
    }`;

  const statsHost = qs('#an-stats', root);
  [
    statTile({ label: 'Quizzes', value: totals.quizzes, iconName: 'layers', hint: `${totals.published} published`, tone: 'blue' }),
    statTile({ label: 'Sessions hosted', value: totals.sessions, iconName: 'play', hint: `${formatNumber(totals.answers)} answers`, tone: 'teal' }),
    statTile({ label: 'Players reached', value: totals.participants, iconName: 'users', hint: 'Unique participants', tone: 'yellow' }),
    statTile({ label: 'Avg. accuracy', value: `${formatNumber(totals.avg_accuracy)}%`, iconName: 'target', hint: 'Across all results', tone: 'orange' }),
  ].forEach((tile) => statsHost.append(tile));

  hydrateIcons(root);
  if (!hasQuizzes) return;

  lineChart(
    qs('#chart-timeline', root),
    data.timeline.map((point) => ({ label: dateLabel(point.date), value: point.sessions })),
    { color: '#6c4cf1', valueLabel: 'Sessions', format: (value) => formatNumber(Math.round(value)) }
  );
  barChart(
    qs('#chart-quiz-sessions', root),
    data.per_quiz.map((quiz) => ({
      label: quiz.title,
      value: quiz.session_count,
      meta: `${quiz.participant_count} players`,
    })),
    {
      max: Math.max(1, ...data.per_quiz.map((quiz) => quiz.session_count)),
      color: '#ffb43d',
      suffix: ' sessions',
      emptyMessage: 'No sessions hosted yet.',
    }
  );
  donutChart(qs('#chart-accuracy', root), totals.avg_accuracy, {
    label: 'Accuracy',
    color: '#28c76f',
  });
}

/* ── Boot ────────────────────────────────────────────────── */

async function init() {
  await mountShell({ active: '' });
  const user = await requireAuth();
  if (!user) return;
  showPageLoading(root, 'Loading analytics…');

  const quizId = queryParam('quiz') || '';
  try {
    const quizzes = await api.quizzes.listMine();
    if (quizId) {
      const data = await api.analytics.quiz(quizId);
      renderQuiz(data, quizzes);
    } else {
      const data = await api.analytics.user();
      renderOverview(data, quizzes);
    }
  } catch (error) {
    const forbidden = /creator|forbidden|permission/i.test(error?.message || '');
    showPageError(root, {
      title: forbidden ? 'Analytics are private' : 'Could not load analytics',
      message: forbidden
        ? 'Only the creator of this quiz can view its analytics.'
        : error?.message || 'Something went wrong while loading analytics.',
      actionHref: forbidden ? 'analytics.html' : 'dashboard.html',
      actionLabel: forbidden ? 'Back to analytics' : 'Go to dashboard',
    });
    if (!forbidden) toastError(error?.message || 'Could not load analytics.');
  }

  root.addEventListener('change', (event) => {
    if (event.target?.id !== 'analytics-quiz-select') return;
    const value = event.target.value;
    window.location.href = value ? `analytics.html?quiz=${encodeURIComponent(value)}` : 'analytics.html';
  });
}

init();
