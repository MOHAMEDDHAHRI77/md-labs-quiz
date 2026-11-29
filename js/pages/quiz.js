/** Quiz detail — preview, solo practice, live hosting and owner controls. */
import { api, IS_LOCAL } from '../lib/api.js';
import { CONFIG } from '../config.js';
import { mountShell } from '../ui/shell.js';
import { avatarHtml, statusBadge, questionTypeMeta } from '../ui/components.js';
import { icon } from '../ui/icons.js';
import { openModal, confirmDialog } from '../lib/modal.js';
import { toastError, toastSuccess, toastWarn } from '../lib/toast.js';
import { copyText } from '../lib/qr.js';
import {
  el,
  escapeHtml,
  formatDate,
  formatNumber,
  qs,
  queryParam,
  safeImageUrl,
} from '../lib/dom.js';
import { showPageError, hydrateIcons, saveParticipant, setButtonLoading } from '../lib/page-utils.js';

const root = qs('#quiz-root');
let currentUser = null;
let quiz = null;

function render(quizData) {
  quiz = quizData;
  const isOwner = Boolean(currentUser && currentUser.id === quiz.owner_id);
  const cover = safeImageUrl(quiz.cover_image);
  const shareUrl = `${CONFIG.SITE_URL}/quiz.html?id=${encodeURIComponent(quiz.id)}`;

  root.innerHTML = `
    <div class="breadcrumbs">
      <a href="index.html">Home</a>${icon('chevron-right', { size: 12 })}
      <a href="explore.html">Explore</a>${icon('chevron-right', { size: 12 })}
      <span aria-current="page">${escapeHtml(quiz.title)}</span>
    </div>

    <section class="quiz-hero">
      <div>
        <div class="flex items-center gap-2 flex-wrap">
          <span class="badge badge-yellow">${escapeHtml(quiz.category)}</span>
          ${statusBadge(quiz.status)}
          ${quiz.visibility === 'private' ? '<span class="badge badge-neutral">Private</span>' : ''}
          ${isOwner ? '<span class="badge badge-teal">Your quiz</span>' : ''}
        </div>
        <h1>${escapeHtml(quiz.title)}</h1>
        <p class="quiz-hero-desc">${escapeHtml(quiz.description || 'No description yet.')}</p>
        <div class="quiz-hero-meta">
          <span>${icon('layers', { size: 15 })} ${quiz.question_count} questions</span>
          <span>${icon('clock', { size: 15 })} ~${quiz.estimated_minutes} min</span>
          <span>${icon('target', { size: 15 })} ${formatNumber(quiz.total_points)} points</span>
          <span>${icon('users', { size: 15 })} ${formatNumber(quiz.players)} players</span>
        </div>
        <div class="quiz-creator-chip">
          ${avatarHtml(quiz.creator?.display_name || 'MD LABS', quiz.creator?.avatar_url, 'avatar-sm')}
          <span>${escapeHtml(quiz.creator?.display_name || 'MD LABS')}</span>
        </div>
        <div class="quiz-actions" style="margin-top:22px">
          <button class="btn btn-primary btn-lg" type="button" id="practice-btn">${icon('play', { size: 18 })} Practise solo</button>
          <a class="btn btn-yellow btn-lg" id="host-btn" href="host.html?quiz=${encodeURIComponent(quiz.id)}">${icon('users', { size: 18 })} Host live</a>
          <button class="btn btn-outline btn-lg" type="button" id="share-btn">${icon('share', { size: 17 })} Share</button>
        </div>
        <div class="quiz-actions" style="margin-top:10px" id="owner-actions"></div>
      </div>
      <div class="quiz-hero-cover">
        ${cover ? `<img src="${escapeHtml(cover)}" alt="${escapeHtml(quiz.title)} cover" />` : `<div class="quiz-cover-fallback" style="height:100%;display:grid;place-items:center">${icon('sparkles', { size: 54 })}</div>`}
      </div>
    </section>

    <section style="margin-top:44px">
      <div class="dash-section-head">
        <h2>Question preview</h2>
        <span class="text-xs text-muted">${isOwner ? 'Answers are visible to you as the creator' : 'Answers stay hidden until the live reveal'}</span>
      </div>
      <div class="question-preview-list" id="question-list"></div>
    </section>
  `;

  hydrateIcons(root);

  const list = qs('#question-list', root);
  if (!quiz.questions?.length) {
    list.innerHTML = `<div class="empty-state"><div class="empty-icon">${icon('edit', { size: 26 })}</div><h3>No questions yet</h3><p>${isOwner ? 'Open the builder to add the first question.' : 'This quiz is still being prepared.'}</p>${isOwner ? '<a class="btn btn-primary btn-sm" href="builder.html?id=' + encodeURIComponent(quiz.id) + '">Open builder</a>' : ''}</div>`;
  } else {
    quiz.questions.forEach((question, index) => {
      const meta = questionTypeMeta(question.type);
      const item = el('div', { class: 'question-preview-item' });
      const correct = (question.options || []).filter((option) => option.is_correct);
      item.innerHTML = `
        <span class="q-index">${index + 1}</span>
        <div class="grow">
          <strong>${escapeHtml(question.prompt)}</strong>
          <span>${escapeHtml(meta.label)} · ${question.time_limit}s · ${formatNumber(question.points)} pts</span>
          ${
            isOwner
              ? `<div class="text-xs text-muted" style="margin-top:4px">Correct: ${
                  question.type === 'short'
                    ? escapeHtml((question.accepted_answers || []).join(' / ') || '—')
                    : escapeHtml(correct.map((option) => option.text).join(' / ') || '—')
                }</div>`
              : ''
          }
        </div>
        <span class="badge badge-neutral">${escapeHtml(meta.short)}</span>`;
      list.append(item);
    });
  }

  const ownerActions = qs('#owner-actions', root);
  if (isOwner) {
    ownerActions.innerHTML = `
      <a class="btn btn-outline btn-sm" href="builder.html?id=${encodeURIComponent(quiz.id)}">${icon('edit', { size: 15 })} Edit quiz</a>
      <a class="btn btn-outline btn-sm" href="analytics.html?quiz=${encodeURIComponent(quiz.id)}">${icon('chart-line', { size: 15 })} Analytics</a>
      <button class="btn btn-outline btn-sm" type="button" id="toggle-status">${icon(quiz.status === 'published' ? 'eye-off' : 'check-circle', { size: 15 })} ${quiz.status === 'published' ? 'Unpublish' : 'Publish'}</button>
      <button class="btn btn-outline btn-sm" type="button" id="duplicate-btn">${icon('copy', { size: 15 })} Duplicate</button>
      <button class="btn btn-danger btn-sm" type="button" id="delete-btn">${icon('trash', { size: 15 })} Delete</button>`;
  } else {
    ownerActions.innerHTML = `<span class="text-xs text-muted">Created ${escapeHtml(formatDate(quiz.published_at || quiz.created_at))} · ${IS_LOCAL ? 'Local development mode' : 'Supabase mode'}</span>`;
  }

  wireActions(isOwner, shareUrl);
}

function wireActions(isOwner, shareUrl) {
  qs('#practice-btn', root)?.addEventListener('click', startPractice);
  qs('#share-btn', root)?.addEventListener('click', async () => {
    const ok = await copyText(shareUrl);
    if (ok) toastSuccess('Quiz link copied to your clipboard.');
    else toastWarn('Could not copy automatically. Select the address bar to copy the link.');
  });

  const hostButton = qs('#host-btn', root);
  if (hostButton && !currentUser) {
    hostButton.addEventListener('click', (event) => {
      event.preventDefault();
      window.location.href = `login.html?next=${encodeURIComponent(`host.html?quiz=${quiz.id}`)}`;
    });
  }

  if (!isOwner) return;

  qs('#toggle-status', root)?.addEventListener('click', async (event) => {
    const button = event.currentTarget;
    const next = quiz.status === 'published' ? 'draft' : 'published';
    setButtonLoading(button, true, next === 'published' ? 'Publishing…' : 'Unpublishing…');
    try {
      await api.quizzes.setStatus(quiz.id, next);
      toastSuccess(next === 'published' ? 'Quiz published.' : 'Quiz moved back to draft.');
      const fresh = await api.quizzes.get(quiz.id);
      render(fresh);
    } catch (error) {
      toastError(error.message || 'Could not update the quiz.');
      setButtonLoading(button, false);
    }
  });

  qs('#duplicate-btn', root)?.addEventListener('click', async (event) => {
    const button = event.currentTarget;
    setButtonLoading(button, true, 'Duplicating…');
    try {
      const result = await api.quizzes.duplicate(quiz.id);
      toastSuccess('A private draft copy was created.');
      window.location.href = `builder.html?id=${encodeURIComponent(result.id)}`;
    } catch (error) {
      toastError(error.message || 'Could not duplicate the quiz.');
      setButtonLoading(button, false);
    }
  });

  qs('#delete-btn', root)?.addEventListener('click', async () => {
    const confirmed = await confirmDialog({
      title: 'Delete this quiz?',
      message: 'The quiz and all of its questions will be removed. Sessions already recorded keep their snapshot results.',
      confirmText: 'Delete quiz',
      danger: true,
    });
    if (!confirmed) return;
    try {
      await api.quizzes.delete(quiz.id);
      toastSuccess('Quiz deleted.');
      window.location.href = 'dashboard.html';
    } catch (error) {
      toastError(error.message || 'Could not delete the quiz.');
    }
  });
}

function askName() {
  return new Promise((resolve) => {
    const form = el('form', { class: 'auth-form' });
    form.innerHTML = `
      <div class="field">
        <label class="field-label" for="solo-name">Display name</label>
        <input class="input" id="solo-name" name="name" maxlength="24" minlength="2" required
          value="${escapeHtml(currentUser?.display_name || '')}" placeholder="How should we call you?" />
        <span class="hint">Shown on the results screen. 2–24 characters.</span>
      </div>`;
    const { close } = openModal({
      title: 'Practise this quiz',
      subtitle: 'Play through every question at your own pace. Scores are saved to your history.',
      body: form,
      actions: [
        { label: 'Cancel', variant: 'btn-outline' },
        {
          label: 'Start practice',
          variant: 'btn-primary',
          onClick: () => {
            const value = String(form.querySelector('#solo-name').value || '').trim();
            if (value.length < 2 || value.length > 24) {
              form.querySelector('#solo-name').classList.add('is-invalid');
              form.querySelector('#solo-name').focus();
              return false;
            }
            resolve(value);
            return true;
          },
        },
      ],
      onClose: () => resolve(null),
    });
    void close;
  });
}

async function startPractice() {
  const button = qs('#practice-btn', root);
  const name = await askName();
  if (!name) return;
  setButtonLoading(button, true, 'Starting…');
  try {
    const session = await api.solo.start(quiz.id, name);
    saveParticipant(session.roomId, {
      participantId: session.participantId,
      token: session.token,
      name: session.name,
      solo: true,
      sessionId: session.sessionId,
    });
    window.location.href = `play.html?room=${encodeURIComponent(session.roomId)}&solo=1`;
  } catch (error) {
    toastError(error.message || 'Could not start practice.');
    setButtonLoading(button, false);
  }
}

async function boot() {
  await mountShell({ active: 'explore' });
  hydrateIcons();
  const id = queryParam('id');
  if (!id) {
    showPageError(root, {
      title: 'No quiz selected',
      message: 'Open a quiz from the explore page to see its details.',
      actionHref: 'explore.html',
      actionLabel: 'Browse quizzes',
    });
    return;
  }
  try {
    currentUser = await api.auth.getUser();
    const data = await api.quizzes.get(id);
    render(data);
  } catch (error) {
    showPageError(root, {
      title: 'Quiz not available',
      message: error.message || 'This quiz may be private or deleted.',
      actionHref: 'explore.html',
      actionLabel: 'Browse quizzes',
    });
  }
}

boot();
