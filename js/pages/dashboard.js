/** Dashboard — real quiz/session stats, library shortcuts and activity. */
import { api } from '../lib/api.js';
import { mountShell } from '../ui/shell.js';
import { statTile, activityItem, emptyState, avatarHtml } from '../ui/components.js';
import { icon } from '../ui/icons.js';
import {
  el,
  escapeHtml,
  formatNumber,
  qs,
  timeAgo,
  safeImageUrl,
} from '../lib/dom.js';
import { requireAuth } from '../lib/guard.js';
import { hydrateIcons, showPageError, shortTime } from '../lib/page-utils.js';
import { toastError } from '../lib/toast.js';

const root = qs('#dash-root');

function greeting() {
  const hour = new Date().getHours();
  if (hour < 12) return 'Good morning';
  if (hour < 18) return 'Good afternoon';
  return 'Good evening';
}

function thumb(quiz) {
  const safe = safeImageUrl(quiz.cover_image);
  if (safe) return `<img class="recent-quiz-thumb" src="${escapeHtml(safe)}" alt="" loading="lazy" />`;
  return `<span class="recent-quiz-thumb" style="display:grid;place-items:center;color:var(--primary)">${icon('sparkles', { size: 18 })}</span>`;
}

function recentQuizRow(quiz) {
  return `<a class="recent-quiz-row" href="builder.html?id=${encodeURIComponent(quiz.id)}">
    ${thumb(quiz)}
    <div class="recent-quiz-info">
      <strong>${escapeHtml(quiz.title)}</strong>
      <span>${quiz.status === 'published' ? 'Published' : 'Draft'} · ${quiz.question_count} questions · updated ${timeAgo(quiz.updated_at)}</span>
    </div>
    <span class="badge ${quiz.status === 'published' ? 'badge-teal' : 'badge-orange'}">${quiz.status === 'published' ? 'Live' : 'Draft'}</span>
    <div class="recent-quiz-actions">${icon('chevron-right', { size: 16 })}</div>
  </a>`;
}

function sessionRow(session) {
  return `<a class="session-row" href="results.html?session=${encodeURIComponent(session.id)}">
    <span class="session-icon">${icon(session.status === 'ended' ? 'flag' : 'play', { size: 18 })}</span>
    <div class="grow">
      <strong>${escapeHtml(session.quiz_title)}</strong>
      <span>${shortTime(session.started_at)} · ${session.participant_count} player${session.participant_count === 1 ? '' : 's'}${session.top_score ? ` · top ${formatNumber(session.top_score)} pts` : ''}</span>
    </div>
    <span class="badge ${session.status === 'ended' ? 'badge-neutral' : 'badge-live'}">${session.status === 'ended' ? 'Finished' : 'Live'}</span>
  </a>`;
}

function render(data, templates) {
  const { profile, stats, recentQuizzes, recentSessions, activity } = data;
  const firstName = (profile.display_name || 'there').split(' ')[0];

  root.innerHTML = `
    <section class="dash-hero">
      <div>
        <span class="eyebrow">${escapeHtml(greeting())}, ${escapeHtml(firstName)}</span>
        <h1>Ready for another round?</h1>
        <p>${stats.quizzes
          ? `You have ${stats.quizzes} quiz${stats.quizzes === 1 ? '' : 'zes'} — ${stats.published} published and ${stats.drafts} in draft.`
          : 'Create your first quiz, then host it live or practise solo.'}</p>
      </div>
      <div class="dash-hero-actions">
        <a class="btn btn-yellow" href="builder.html">${icon('plus', { size: 17 })} Create quiz</a>
        <a class="btn btn-outline" href="join.html">${icon('play', { size: 16 })} Join a game</a>
      </div>
    </section>

    <div class="stat-grid" style="margin-top:22px" id="dash-stats"></div>

    <div class="dash-grid">
      <div class="dash-col">
        <section class="card" style="padding:20px">
          <div class="dash-section-head">
            <h2>Your quizzes</h2>
            <a href="explore.html">Explore library ${icon('arrow-right', { size: 13 })}</a>
          </div>
          <div id="dash-quizzes"></div>
        </section>

        <section class="card" style="padding:20px">
          <div class="dash-section-head">
            <h2>Recent sessions</h2>
            <a href="analytics.html">All analytics ${icon('arrow-right', { size: 13 })}</a>
          </div>
          <div id="dash-sessions"></div>
        </section>

        <section class="card" style="padding:20px">
          <div class="dash-section-head">
            <h2>Start from a template</h2>
            <span class="text-xs text-muted">Pre-filled drafts you can edit</span>
          </div>
          <div class="quick-actions" id="dash-templates"></div>
        </section>
      </div>

      <div class="dash-col">
        <section class="card" style="padding:20px">
          <div class="dash-section-head"><h2>Quick actions</h2></div>
          <div class="quick-actions">
            <a class="quick-action" href="builder.html">
              <span class="quick-action-icon">${icon('plus', { size: 19 })}</span>
              <div><strong>New quiz</strong><span>Start from a blank canvas</span></div>
              ${icon('chevron-right', { size: 16 })}
            </a>
            <a class="quick-action" href="host.html">
              <span class="quick-action-icon">${icon('qr', { size: 19 })}</span>
              <div><strong>Host a live room</strong><span>Share a code or QR invitation</span></div>
              ${icon('chevron-right', { size: 16 })}
            </a>
            <a class="quick-action" href="settings.html">
              <span class="quick-action-icon">${icon('settings', { size: 19 })}</span>
              <div><strong>Profile &amp; settings</strong><span>Avatar, password, theme</span></div>
              ${icon('chevron-right', { size: 16 })}
            </a>
          </div>
        </section>

        <section class="card" style="padding:20px">
          <div class="dash-section-head"><h2>Activity</h2></div>
          <div class="activity-list" id="dash-activity"></div>
        </section>

        <section class="card" style="padding:20px">
          <div class="dash-section-head"><h2>Your profile</h2></div>
          <div class="flex items-center gap-3">
            ${avatarHtml(profile.display_name, profile.avatar_url, 'avatar-lg')}
            <div class="grow" style="min-width:0">
              <strong style="display:block">${escapeHtml(profile.display_name)}</strong>
              <span class="text-xs text-muted">${escapeHtml(profile.email || '')}</span>
            </div>
          </div>
          <div class="flex gap-2 flex-wrap" style="margin-top:14px">
            <a class="btn btn-outline btn-sm" href="profile.html?id=${encodeURIComponent(profile.id)}">${icon('user', { size: 14 })} View profile</a>
            <a class="btn btn-ghost btn-sm" href="settings.html">${icon('edit', { size: 14 })} Edit</a>
          </div>
        </section>
      </div>
    </div>
  `;

  const statGrid = qs('#dash-stats');
  statGrid.append(
    statTile({ label: 'Quizzes', value: stats.quizzes, iconName: 'layers', hint: `${stats.drafts} draft${stats.drafts === 1 ? '' : 's'}`, tone: 'blue' }),
    statTile({ label: 'Published', value: stats.published, iconName: 'check-circle', hint: 'Ready to host', tone: 'teal' }),
    statTile({ label: 'Sessions hosted', value: stats.sessions, iconName: 'play', hint: `${formatNumber(stats.answers)} answers`, tone: 'yellow' }),
    statTile({ label: 'Avg. accuracy', value: `${stats.avg_accuracy}%`, iconName: 'target', hint: `${formatNumber(stats.participants)} players reached`, tone: 'orange' })
  );

  const quizHost = qs('#dash-quizzes');
  if (recentQuizzes.length) {
    quizHost.innerHTML = recentQuizzes.map(recentQuizRow).join('');
  } else {
    quizHost.append(
      emptyState({
        iconName: 'edit',
        title: 'No quizzes yet',
        text: 'Create a quiz and it will show up here with its live performance.',
        actionLabel: 'Create your first quiz',
        actionHref: 'builder.html',
      })
    );
  }

  const sessionHost = qs('#dash-sessions');
  if (recentSessions.length) {
    sessionHost.innerHTML = recentSessions.map(sessionRow).join('');
  } else {
    sessionHost.append(
      emptyState({
        iconName: 'play',
        title: 'No sessions recorded',
        text: 'Host a live room or run a solo practice to start collecting results.',
        actionLabel: 'Host a game',
        actionHref: 'host.html',
      })
    );
  }

  const templateHost = qs('#dash-templates');
  if (templates.length) {
    templates.slice(0, 3).forEach((template) => {
      const row = el('button', { class: 'quick-action', type: 'button' });
      row.innerHTML = `
        <span class="quick-action-icon">${icon('layers', { size: 18 })}</span>
        <div><strong>${escapeHtml(template.title)}</strong><span>${escapeHtml(template.category)} · ${template.questions.length} questions</span></div>
        ${icon('arrow-right', { size: 16 })}`;
      row.addEventListener('click', async () => {
        row.disabled = true;
        try {
          const quiz = await api.templates.createFrom(template.id);
          window.location.href = `builder.html?id=${encodeURIComponent(quiz.id)}`;
        } catch (error) {
          row.disabled = false;
          toastError(error.message || 'Could not create the template draft.');
        }
      });
      templateHost.append(row);
    });
  } else {
    templateHost.append(el('p', { class: 'text-sm text-muted' }, 'No templates available in this workspace.'));
  }

  const activityHost = qs('#dash-activity');
  if (activity.length) {
    activity.forEach((item) => activityHost.append(activityItem(item)));
  } else {
    activityHost.innerHTML = `<div class="lb-empty">Your quiz and room activity will appear here.</div>`;
  }

  hydrateIcons(root);
}

async function boot() {
  await mountShell({ active: 'dashboard' });
  hydrateIcons();
  const user = await requireAuth();
  if (!user) return;
  try {
    const [data, templates] = await Promise.all([api.stats.dashboard(), api.templates.list()]);
    render(data, templates || []);
  } catch (error) {
    console.error('[MD LABS] dashboard failed', error);
    showPageError(root, {
      title: 'Dashboard unavailable',
      message: error.message || 'Could not load your dashboard. Please refresh.',
      actionHref: 'index.html',
      actionLabel: 'Back home',
    });
  }
}

boot();
