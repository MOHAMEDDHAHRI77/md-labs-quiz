/**
 * Profile — public creator page with real quiz library and hosting stats.
 * profile.html            → your own profile (requires sign-in)
 * profile.html?id=<id>    → any creator profile
 */
import { api } from '../lib/api.js';
import { mountShell } from '../ui/shell.js';
import { avatarHtml, quizCard, emptyState } from '../ui/components.js';
import { icon } from '../ui/icons.js';
import { escapeHtml, formatDate, formatNumber, qs, queryParam } from '../lib/dom.js';
import { showPageError, showPageLoading, hydrateIcons } from '../lib/page-utils.js';
import { copyText } from '../lib/qr.js';
import { toastError, toastSuccess } from '../lib/toast.js';

const root = qs('#profile-root');

function statBlock(label, value) {
  return `<div class="profile-stat"><strong>${formatNumber(value)}</strong><span>${escapeHtml(label)}</span></div>`;
}

function render(profile, { isOwn }) {
  const stats = profile.stats || {};
  document.title = `${profile.display_name || 'Creator'} — MD LABS QUIZ`;
  root.innerHTML = `
    <div class="flex items-center justify-between gap-2 flex-wrap" style="margin-bottom:16px">
      <a class="btn btn-ghost btn-sm" href="${isOwn ? 'dashboard.html' : 'explore.html'}">${icon('arrow-left', {
        size: 15,
      })} ${isOwn ? 'Back to dashboard' : 'Back to explore'}</a>
      <button class="btn btn-outline btn-sm" type="button" data-action="copy-profile">${icon('share', {
        size: 15,
      })} Copy profile link</button>
    </div>
    <section class="profile-hero">
      ${avatarHtml(profile.display_name, profile.avatar_url, 'avatar-xl')}
      <div class="profile-identity">
        <h1>${escapeHtml(profile.display_name || 'Quiz creator')}</h1>
        <div class="handle">${
          isOwn && profile.email
            ? escapeHtml(profile.email)
            : `${escapeHtml(profile.role || 'creator')} · joined ${escapeHtml(formatDate(profile.created_at))}`
        }</div>
        <p>${escapeHtml(profile.bio || 'This creator has not added a bio yet.')}</p>
        <div class="profile-badges">
          <span class="badge badge-teal">${icon('check-circle', { size: 12 })} ${
            profile.email_verified ? 'Verified creator' : 'Creator'
          }</span>
          ${profile.is_demo ? '<span class="badge badge-yellow">Demo account</span>' : ''}
          ${
            isOwn
              ? `<span class="badge badge-neutral">${icon('calendar', { size: 12 })} Joined ${escapeHtml(
                  formatDate(profile.created_at)
                )}</span>`
              : ''
          }
        </div>
        ${
          isOwn
            ? `<div class="flex gap-2 flex-wrap" style="margin-top:16px">
                <a class="btn btn-primary btn-sm" href="settings.html">${icon('settings', { size: 15 })} Edit profile</a>
                <a class="btn btn-outline btn-sm" href="analytics.html">${icon('chart-line', { size: 15 })} Analytics</a>
                <a class="btn btn-ghost btn-sm" href="builder.html">${icon('plus', { size: 15 })} New quiz</a>
              </div>`
            : `<div class="flex gap-2 flex-wrap" style="margin-top:16px">
                <a class="btn btn-primary btn-sm" href="explore.html">${icon('compass', { size: 15 })} Explore quizzes</a>
              </div>`
        }
      </div>
      <div class="profile-stats">
        ${statBlock('Quizzes', stats.quizzes || 0)}
        ${statBlock('Public', stats.public_quizzes || 0)}
        ${statBlock('Sessions', stats.hosted_sessions || 0)}
        ${statBlock('Players', stats.participants || 0)}
      </div>
    </section>

    <section style="margin-top:28px">
      <div class="dash-section-head">
        <h2>Public quizzes</h2>
        <span class="text-xs text-muted">${(profile.public_quizzes || []).length} published</span>
      </div>
      <div class="quiz-grid" id="profile-quizzes"></div>
    </section>`;

  const grid = qs('#profile-quizzes', root);
  const quizzes = profile.public_quizzes || [];
  if (quizzes.length) {
    quizzes.forEach((quiz) => grid.append(quizCard(quiz)));
  } else {
    grid.append(
      emptyState({
        iconName: 'layers',
        title: isOwn ? 'No published quizzes yet' : 'No public quizzes yet',
        text: isOwn
          ? 'Publish a quiz and it will appear on your public creator page.'
          : 'This creator has not published a public quiz yet. Check back later.',
        actionLabel: isOwn ? 'Publish a quiz' : 'Explore other quizzes',
        actionHref: isOwn ? 'dashboard.html' : 'explore.html',
      })
    );
  }
  hydrateIcons(root);
}

async function init() {
  await mountShell({ active: '' });
  const me = await api.auth.getUser().catch(() => null);
  const id = queryParam('id') || me?.id || '';
  if (!id) {
    window.location.replace(`login.html?next=${encodeURIComponent('profile.html')}`);
    return;
  }
  showPageLoading(root, 'Loading profile…');
  try {
    const profile = await api.profile.get(id);
    render(profile, { isOwn: Boolean(me && me.id === profile.id) });
  } catch (error) {
    showPageError(root, {
      title: 'Profile not found',
      message: error?.message || 'This creator profile does not exist.',
      actionHref: 'explore.html',
      actionLabel: 'Explore quizzes',
    });
  }

  root.addEventListener('click', async (event) => {
    if (!event.target.closest('[data-action="copy-profile"]')) return;
    const ok = await copyText(location.href);
    if (ok) toastSuccess('Profile link copied.');
    else toastError('Could not copy the link.');
  });
}

init();
