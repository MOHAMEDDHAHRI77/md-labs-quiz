/** Quiz builder — full CRUD, reordering, drafts, publishing and validation. */
import { api } from '../lib/api.js';
import { mountShell } from '../ui/shell.js';
import { icon } from '../ui/icons.js';
import { questionTypeMeta, statusBadge } from '../ui/components.js';
import { confirmDialog } from '../lib/modal.js';
import { toastSuccess, toastError } from '../lib/toast.js';
import { requireAuth } from '../lib/guard.js';
import { hydrateIcons, setButtonLoading, showPageError } from '../lib/page-utils.js';
import { CATEGORY_LIST } from '../data/seed.js';
import { el, escapeHtml, qs, queryParam, safeImageUrl } from '../lib/dom.js';

const TYPES = [
  { type: 'mcq', label: 'Choice', icon: 'grid', hint: '2–6 options' },
  { type: 'truefalse', label: 'True / false', icon: 'check-circle', hint: 'Two fixed answers' },
  { type: 'short', label: 'Short answer', icon: 'edit', hint: 'Typed response' },
  { type: 'image', label: 'Image', icon: 'image', hint: 'Picture + options' },
];

const state = {
  quiz: null,
  activeIndex: 0,
  dirty: false,
  saving: false,
};

const root = qs('#builder-root');

function esc(value) {
  return escapeHtml(String(value ?? ''));
}

function defaultSettings(settings = {}) {
  const manual = settings.manual_progression === true;
  return {
    mode: settings.mode === 'team' ? 'team' : 'individual',
    team_count: Math.min(4, Math.max(2, Number(settings.team_count) || 2)),
    manual_progression: manual,
    auto_advance: settings.auto_advance !== false && !manual,
    show_leaderboard: settings.show_leaderboard !== false,
    allow_late_join: settings.allow_late_join !== false,
    default_time_limit: Math.min(120, Math.max(5, Number(settings.default_time_limit) || 20)),
    lang: settings.lang || '',
    verify_answers: settings.verify_answers === true,
  };
}

function blankQuestion(type = 'mcq') {
  const question = {
    id: null,
    type,
    prompt: '',
    image_url: '',
    time_limit: state.quiz?.settings?.default_time_limit || 20,
    points: 1000,
    options: [],
    accepted_answers: [],
    explanation: '',
  };
  applyTypeDefaults(question);
  return question;
}

function applyTypeDefaults(question) {
  if (question.type === 'truefalse') {
    const current = question.options || [];
    question.options = [
      { text: 'True', is_correct: Boolean(current[0]?.is_correct ?? true) },
      { text: 'False', is_correct: Boolean(current[1]?.is_correct ?? false) },
    ];
  } else if (question.type === 'short') {
    question.options = [];
  } else if (!question.options || question.options.length < 2) {
    question.options = [
      { text: '', is_correct: true },
      { text: '', is_correct: false },
      { text: '', is_correct: false },
      { text: '', is_correct: false },
    ];
  }
}

function normalizeQuestion(question) {
  const type = ['mcq', 'truefalse', 'short', 'image'].includes(question.type) ? question.type : 'mcq';
  const normalized = {
    id: question.id || null,
    type,
    prompt: String(question.prompt || ''),
    image_url: String(question.image_url || ''),
    time_limit: Math.min(120, Math.max(5, Number(question.time_limit) || 20)),
    points: Math.min(2000, Math.max(100, Number(question.points) || 1000)),
    options: (question.options || []).map((option) => ({
      id: option.id || null,
      text: String(option.text || ''),
      is_correct: Boolean(option.is_correct),
    })),
    accepted_answers: (question.accepted_answers || []).map((value) => String(value)),
    explanation: String(question.explanation || ''),
  };
  applyTypeDefaults(normalized);
  if (!normalized.options.some((option) => option.is_correct) && normalized.options.length) {
    normalized.options[0].is_correct = true;
  }
  return normalized;
}

function blankQuiz() {
  return {
    id: null,
    title: '',
    description: '',
    category: 'General',
    cover_image: '',
    visibility: 'public',
    status: 'draft',
    settings: defaultSettings(),
    questions: [],
  };
}

function activeQuestion() {
  return state.quiz.questions[state.activeIndex] || null;
}

function markDirty() {
  state.dirty = true;
  updateTopbar();
}

/* ── Shell ──────────────────────────────────────────────── */
function renderShell() {
  root.innerHTML = `
    <div class="builder-topbar">
      <a class="btn btn-ghost btn-sm" href="dashboard.html" data-exit>${icon('arrow-left', { size: 16 })} Dashboard</a>
      <input class="title-input" id="b-title" type="text" maxlength="120" placeholder="Untitled quiz" aria-label="Quiz title" />
      <div class="builder-topbar-actions">
        <span id="b-status" class="flex items-center gap-2"></span>
        <button class="btn btn-outline btn-sm" type="button" data-preview>${icon('eye', { size: 15 })} Preview</button>
        <button class="btn btn-outline btn-sm" type="button" data-save>${icon('download', { size: 15 })} Save draft</button>
        <button class="btn btn-primary btn-sm" type="button" data-publish>${icon('check-circle', { size: 15 })} Publish</button>
      </div>
    </div>
    <div class="builder-shell">
      <aside class="builder-sidebar" id="b-sidebar"></aside>
      <section class="builder-editor" id="b-editor" aria-live="polite"></section>
    </div>`;

  qs('#b-title').value = state.quiz.title;
  qs('#b-title').addEventListener('input', (event) => {
    state.quiz.title = event.target.value;
    markDirty();
  });

  qs('[data-save]').addEventListener('click', (event) => save('draft', { button: event.currentTarget }));
  qs('[data-publish]').addEventListener('click', (event) => save('published', { button: event.currentTarget }));
  qs('[data-preview]').addEventListener('click', preview);
  qs('[data-exit]').addEventListener('click', async (event) => {
    if (!state.dirty) return;
    event.preventDefault();
    const confirmed = await confirmDialog({
      title: 'Leave the builder?',
      message: 'You have unsaved changes. Save a draft first if you want to keep them.',
      confirmText: 'Leave without saving',
      danger: true,
    });
    if (confirmed) window.location.href = 'dashboard.html';
  });

  document.addEventListener('keydown', (event) => {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
      event.preventDefault();
      save('draft');
    }
  });

  renderSidebar();
  renderEditor();
  updateTopbar();
}

function updateTopbar() {
  const title = qs('#b-title');
  if (title && document.activeElement !== title) title.value = state.quiz.title;
  const status = qs('#b-status');
  if (status) {
    status.innerHTML = `${statusBadge(state.quiz.status)}${state.dirty ? '<span class="text-xs text-muted"><span class="unsaved-dot"></span>Unsaved</span>' : ''}`;
  }
  const publish = qs('[data-publish]');
  if (publish) {
    publish.innerHTML = state.quiz.status === 'published'
      ? `${icon('check-circle', { size: 15 })} Update published`
      : `${icon('check-circle', { size: 15 })} Publish`;
  }
}

/* ── Sidebar ────────────────────────────────────────────── */
function renderSidebar() {
  const sidebar = qs('#b-sidebar');
  const settings = state.quiz.settings;
  sidebar.innerHTML = `
    <div class="builder-panel">
      <h3>Quiz details</h3>
      <div class="field">
        <label class="field-label" for="b-category">Category</label>
        <select class="select" id="b-category">
          ${CATEGORY_LIST.map((name) => `<option value="${esc(name)}" ${name === state.quiz.category ? 'selected' : ''}>${esc(name)}</option>`).join('')}
        </select>
      </div>
      <div class="field">
        <label class="field-label" for="b-visibility">Visibility</label>
        <select class="select" id="b-visibility">
          <option value="public" ${state.quiz.visibility === 'public' ? 'selected' : ''}>Public — anyone can find and play it</option>
          <option value="private" ${state.quiz.visibility === 'private' ? 'selected' : ''}>Private — only you can open it</option>
        </select>
      </div>
      <div class="field" style="margin-bottom:0">
        <label class="field-label" for="b-description">Description</label>
        <textarea class="textarea" id="b-description" maxlength="600" placeholder="What is this quiz about?">${esc(state.quiz.description)}</textarea>
        <span class="hint">Shown on the quiz card and detail page. Max 600 characters.</span>
      </div>
    </div>

    <div class="builder-panel">
      <h3>Game settings</h3>
      <div class="field">
        <label class="field-label" for="b-mode">Mode</label>
        <select class="select" id="b-mode">
          <option value="individual" ${settings.mode === 'individual' ? 'selected' : ''}>Individual players</option>
          <option value="team" ${settings.mode === 'team' ? 'selected' : ''}>Teams</option>
        </select>
      </div>
      <div class="field ${settings.mode === 'team' ? '' : 'hidden'}" id="b-teamcount-field">
        <label class="field-label" for="b-teamcount">Number of teams</label>
        <select class="select" id="b-teamcount">
          ${[2, 3, 4].map((count) => `<option value="${count}" ${settings.team_count === count ? 'selected' : ''}>${count} teams</option>`).join('')}
        </select>
      </div>
      <div class="field">
        <label class="field-label" for="b-default-time">Default question timer</label>
        <input class="input" id="b-default-time" type="number" min="5" max="120" step="5" value="${settings.default_time_limit}" />
        <span class="hint">New questions start with this timer. Each question can override it.</span>
      </div>
      <div class="settings-list">
        <div class="setting-row">
          <div><strong>Host-controlled progression</strong><span>Questions wait for the host to choose Next</span></div>
          <label class="switch"><input type="checkbox" id="b-manual" ${settings.manual_progression ? 'checked' : ''} /><span class="switch-track"></span></label>
        </div>
        <div class="setting-row">
          <div><strong>Auto-advance</strong><span>Move to the next question automatically</span></div>
          <label class="switch"><input type="checkbox" id="b-auto" ${settings.auto_advance && !settings.manual_progression ? 'checked' : ''} ${settings.manual_progression ? 'disabled' : ''} /><span class="switch-track"></span></label>
        </div>
        <div class="setting-row">
          <div><strong>Show leaderboard</strong><span>Players see live standings between questions</span></div>
          <label class="switch"><input type="checkbox" id="b-leaderboard" ${settings.show_leaderboard ? 'checked' : ''} /><span class="switch-track"></span></label>
        </div>
        <div class="setting-row">
          <div><strong>Allow late joining</strong><span>Players can join after the first question</span></div>
          <label class="switch"><input type="checkbox" id="b-latejoin" ${settings.allow_late_join ? 'checked' : ''} /><span class="switch-track"></span></label>
        </div>
      </div>
    </div>

    <div class="builder-panel">
      <h3>Cover image</h3>
      <div id="b-cover"></div>
    </div>

    <div class="builder-panel">
      <div class="flex items-center justify-between gap-2" style="margin-bottom:12px">
        <h3 style="margin:0">Questions</h3>
        <span class="badge badge-neutral" id="b-qcount">0</span>
      </div>
      <div class="question-list" id="b-questions"></div>
      <button class="btn btn-outline btn-block" type="button" id="b-add" style="margin-top:12px">${icon('plus', { size: 15 })} Add question</button>
      ${state.quiz.id ? `<button class="btn btn-ghost btn-block btn-sm" type="button" id="b-delete-quiz" style="margin-top:6px;color:var(--danger)">${icon('trash', { size: 14 })} Delete quiz</button>` : ''}
    </div>`;

  qs('#b-category').addEventListener('change', (event) => {
    state.quiz.category = event.target.value;
    markDirty();
  });
  qs('#b-visibility').addEventListener('change', (event) => {
    state.quiz.visibility = event.target.value;
    markDirty();
  });
  qs('#b-description').addEventListener('input', (event) => {
    state.quiz.description = event.target.value;
    markDirty();
  });
  qs('#b-mode').addEventListener('change', (event) => {
    state.quiz.settings.mode = event.target.value === 'team' ? 'team' : 'individual';
    qs('#b-teamcount-field').classList.toggle('hidden', state.quiz.settings.mode !== 'team');
    markDirty();
  });
  qs('#b-teamcount').addEventListener('change', (event) => {
    state.quiz.settings.team_count = Number(event.target.value) || 2;
    markDirty();
  });
  qs('#b-default-time').addEventListener('change', (event) => {
    const value = Math.min(120, Math.max(5, Number(event.target.value) || 20));
    event.target.value = String(value);
    state.quiz.settings.default_time_limit = value;
    markDirty();
  });
  qs('#b-manual').addEventListener('change', (event) => {
    state.quiz.settings.manual_progression = event.target.checked;
    state.quiz.settings.auto_advance = !event.target.checked;
    const auto = qs('#b-auto');
    if (auto) {
      auto.checked = state.quiz.settings.auto_advance;
      auto.disabled = event.target.checked;
    }
    markDirty();
  });
  qs('#b-auto').addEventListener('change', (event) => {
    state.quiz.settings.auto_advance = event.target.checked && !state.quiz.settings.manual_progression;
    event.target.checked = state.quiz.settings.auto_advance;
    markDirty();
  });
  qs('#b-leaderboard').addEventListener('change', (event) => {
    state.quiz.settings.show_leaderboard = event.target.checked;
    markDirty();
  });
  qs('#b-latejoin').addEventListener('change', (event) => {
    state.quiz.settings.allow_late_join = event.target.checked;
    markDirty();
  });
  qs('#b-add').addEventListener('click', addQuestion);
  qs('#b-delete-quiz')?.addEventListener('click', deleteQuiz);

  renderCover();
  renderQuestionList();
  hydrateIcons(sidebar);
}

function renderCover() {
  const host = qs('#b-cover');
  if (!host) return;
  const safe = safeImageUrl(state.quiz.cover_image);
  host.innerHTML = `
    <div class="cover-drop ${safe ? 'has-image' : ''}" id="cover-drop" role="button" tabindex="0" aria-label="Upload cover image">
      ${safe ? `<img src="${esc(safe)}" alt="Quiz cover preview" />` : ''}
      <div class="cover-drop-copy">
        ${icon('image', { size: 24 })}
        <span>${safe ? 'Replace cover' : 'Upload cover'}</span>
        <small>PNG, JPG, WebP or SVG</small>
      </div>
      ${safe ? `<button class="cover-remove" type="button" id="cover-remove" aria-label="Remove cover">${icon('x', { size: 15 })}</button>` : ''}
    </div>
    <input type="file" id="cover-input" accept="image/png,image/jpeg,image/webp,image/gif,image/svg+xml" class="hidden" />`;

  const drop = qs('#cover-drop');
  const input = qs('#cover-input');
  const openPicker = () => input.click();
  drop.addEventListener('click', (event) => {
    if (event.target.closest('#cover-remove')) return;
    openPicker();
  });
  drop.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      openPicker();
    }
  });
  input.addEventListener('change', async () => {
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    try {
      drop.classList.add('has-image');
      state.quiz.cover_image = await api.upload.quizImage(file);
      markDirty();
      renderCover();
      toastSuccess('Cover image added.');
    } catch (error) {
      toastError(error.message || 'Could not read that image.');
      renderCover();
    }
  });
  qs('#cover-remove')?.addEventListener('click', (event) => {
    event.stopPropagation();
    state.quiz.cover_image = '';
    markDirty();
    renderCover();
  });
  hydrateIcons(host);
}

function renderQuestionList() {
  const host = qs('#b-questions');
  if (!host) return;
  const count = qs('#b-qcount');
  if (count) count.textContent = String(state.quiz.questions.length);

  if (!state.quiz.questions.length) {
    host.innerHTML = `<p class="text-xs text-muted" style="padding:8px 2px">No questions yet. Add one to get started.</p>`;
    return;
  }

  host.innerHTML = state.quiz.questions
    .map((question, index) => {
      const meta = questionTypeMeta(question.type);
      return `<div class="question-list-item ${index === state.activeIndex ? 'active' : ''}" data-q="${index}" role="button" tabindex="0" aria-current="${index === state.activeIndex ? 'true' : 'false'}">
        <span class="q-number">${index + 1}</span>
        <span class="q-list-copy">
          <strong>${esc(question.prompt || 'Untitled question')}</strong>
          <span>${icon(meta.icon, { size: 12 })} ${esc(meta.short)} · ${question.time_limit}s</span>
        </span>
        <span class="q-move">
          <button type="button" data-move="up" data-index="${index}" aria-label="Move question up" ${index === 0 ? 'disabled' : ''}>${icon('chevron-up', { size: 12 })}</button>
          <button type="button" data-move="down" data-index="${index}" aria-label="Move question down" ${index === state.quiz.questions.length - 1 ? 'disabled' : ''}>${icon('chevron-down', { size: 12 })}</button>
        </span>
      </div>`;
    })
    .join('');

  host.querySelectorAll('[data-q]').forEach((item) => {
    const select = () => {
      state.activeIndex = Number(item.dataset.q);
      renderQuestionList();
      renderEditor();
    };
    item.addEventListener('click', (event) => {
      if (event.target.closest('[data-move]')) return;
      select();
    });
    item.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        select();
      }
    });
  });
  host.querySelectorAll('[data-move]').forEach((button) => {
    button.addEventListener('click', (event) => {
      event.stopPropagation();
      moveQuestion(Number(button.dataset.index), button.dataset.move === 'up' ? -1 : 1);
    });
  });
  hydrateIcons(host);
}

function addQuestion() {
  state.quiz.questions.push(blankQuestion('mcq'));
  state.activeIndex = state.quiz.questions.length - 1;
  markDirty();
  renderQuestionList();
  renderEditor();
}

function moveQuestion(index, direction) {
  const target = index + direction;
  if (target < 0 || target >= state.quiz.questions.length) return;
  const [item] = state.quiz.questions.splice(index, 1);
  state.quiz.questions.splice(target, 0, item);
  if (state.activeIndex === index) state.activeIndex = target;
  else if (state.activeIndex === target) state.activeIndex = index;
  markDirty();
  renderQuestionList();
  renderEditor();
}

async function deleteQuiz() {
  const confirmed = await confirmDialog({
    title: 'Delete this quiz?',
    message: 'The quiz and every question in it will be removed. Results from sessions already played keep their snapshot.',
    confirmText: 'Delete quiz',
    danger: true,
  });
  if (!confirmed) return;
  try {
    await api.quizzes.delete(state.quiz.id);
    state.dirty = false;
    toastSuccess('Quiz deleted.');
    window.location.href = 'dashboard.html';
  } catch (error) {
    toastError(error.message || 'Could not delete the quiz.');
  }
}

/* ── Editor ─────────────────────────────────────────────── */
function renderEditor() {
  const editor = qs('#b-editor');
  if (!editor) return;

  if (!state.quiz.questions.length) {
    editor.innerHTML = `
      <div class="builder-empty">
        <div class="empty-icon">${icon('edit', { size: 28 })}</div>
        <h2>Add your first question</h2>
        <p>Choose a type, write the prompt and mark the correct answer. You can reorder questions at any time.</p>
        <button class="btn btn-primary" type="button" id="b-first">${icon('plus', { size: 16 })} Add question</button>
      </div>`;
    qs('#b-first').addEventListener('click', addQuestion);
    hydrateIcons(editor);
    return;
  }

  state.activeIndex = Math.min(state.activeIndex, state.quiz.questions.length - 1);
  const question = activeQuestion();
  const meta = questionTypeMeta(question.type);
  const total = state.quiz.questions.length;

  editor.innerHTML = `
    <div class="editor-head">
      <div>
        <span class="eyebrow">Question ${state.activeIndex + 1} of ${total}</span>
        <h2>${question.prompt ? esc(question.prompt.slice(0, 70)) : 'New question'}</h2>
      </div>
      <div class="flex items-center gap-2">
        <button class="btn btn-outline btn-sm" type="button" data-dup>${icon('copy', { size: 14 })} Duplicate</button>
        <button class="btn btn-danger btn-sm" type="button" data-del>${icon('trash', { size: 14 })} Delete</button>
      </div>
    </div>

    <div class="field">
      <label class="field-label">Question type</label>
      <div class="type-grid">
        ${TYPES.map(
          (type) => `<button class="type-card ${question.type === type.type ? 'active' : ''}" type="button" data-type="${type.type}">
            ${icon(type.icon, { size: 20 })}
            ${type.label}
            <small>${type.hint}</small>
          </button>`
        ).join('')}
      </div>
    </div>

    <div class="field">
      <label class="field-label" for="q-prompt">Question prompt <span class="req">*</span></label>
      <textarea class="textarea" id="q-prompt" maxlength="300" placeholder="Ask a clear question…">${esc(question.prompt)}</textarea>
      <span class="hint"><span id="q-prompt-count">${question.prompt.length}</span>/300 characters</span>
    </div>

    <div id="q-image-region"></div>

    <div class="field" id="q-options-field">
      <label class="field-label">Answer options <span class="req">*</span></label>
      <div id="q-options"></div>
      <div class="flex items-center justify-between gap-2 flex-wrap">
        <button class="btn btn-ghost btn-sm" type="button" id="q-add-option">${icon('plus', { size: 14 })} Add option</button>
        <span class="hint" id="q-options-hint">${question.type === 'truefalse' ? 'True / false has exactly one correct answer.' : 'Tap any circle to mark or unmark a correct answer. More than one can be correct.'}</span>
      </div>
    </div>

    <div class="field hidden" id="q-short-field">
      <label class="field-label" for="q-accepted">Accepted answers <span class="req">*</span></label>
      <textarea class="textarea" id="q-accepted" placeholder="One accepted answer per line&#10;e.g. Paris&#10;e.g. City of Paris">${esc(question.accepted_answers.join('\n'))}</textarea>
      <span class="hint">Matching ignores capitals, punctuation and accents. Add every acceptable spelling.</span>
    </div>

    <div class="form-grid">
      <div class="field">
        <label class="field-label" for="q-time">Time limit (seconds)</label>
        <input class="input" id="q-time" type="number" min="5" max="120" step="5" value="${question.time_limit}" />
      </div>
      <div class="field">
        <label class="field-label" for="q-points">Points</label>
        <input class="input" id="q-points" type="number" min="100" max="2000" step="50" value="${question.points}" />
      </div>
    </div>

    <div class="field">
      <label class="field-label" for="q-explanation">Explanation <span class="hint">(optional)</span></label>
      <textarea class="textarea" id="q-explanation" maxlength="500" placeholder="Shown after the answer is revealed…" style="min-height:80px">${esc(question.explanation)}</textarea>
    </div>

    <div class="editor-footer">
      <div class="builder-meta-row">
        <span>${icon(meta.icon, { size: 12 })} ${esc(meta.label)}</span>
        <span>${icon('clock', { size: 12 })} ${question.time_limit}s</span>
        <span>${icon('target', { size: 12 })} ${question.points} pts</span>
      </div>
      <div class="flex gap-2">
        <button class="btn btn-outline btn-sm" type="button" data-prev ${state.activeIndex === 0 ? 'disabled' : ''}>${icon('arrow-left', { size: 14 })} Previous</button>
        <button class="btn btn-outline btn-sm" type="button" data-next ${state.activeIndex === total - 1 ? 'disabled' : ''}>Next ${icon('arrow-right', { size: 14 })}</button>
      </div>
    </div>`;

  /* Type switching */
  editor.querySelectorAll('[data-type]').forEach((button) => {
    button.addEventListener('click', () => {
      const nextType = button.dataset.type;
      if (question.type === nextType) return;
      question.type = nextType;
      applyTypeDefaults(question);
      markDirty();
      renderQuestionList();
      renderEditor();
    });
  });

  /* Prompt */
  const prompt = qs('#q-prompt');
  prompt.addEventListener('input', () => {
    question.prompt = prompt.value;
    const count = qs('#q-prompt-count');
    if (count) count.textContent = String(prompt.value.length);
    const listTitle = qs(`[data-q="${state.activeIndex}"] .q-list-copy strong`);
    if (listTitle) listTitle.textContent = prompt.value || 'Untitled question';
    const heading = qs('.editor-head h2');
    if (heading) heading.textContent = prompt.value ? prompt.value.slice(0, 70) : 'New question';
    markDirty();
  });

  /* Time and points */
  qs('#q-time').addEventListener('change', (event) => {
    const value = Math.min(120, Math.max(5, Number(event.target.value) || 20));
    event.target.value = String(value);
    question.time_limit = value;
    renderQuestionList();
    updateMetaRow(question);
    markDirty();
  });
  qs('#q-points').addEventListener('change', (event) => {
    const value = Math.min(2000, Math.max(100, Number(event.target.value) || 1000));
    event.target.value = String(value);
    question.points = value;
    renderQuestionList();
    updateMetaRow(question);
    markDirty();
  });

  qs('#q-explanation').addEventListener('input', (event) => {
    question.explanation = event.target.value;
    markDirty();
  });

  /* Short answers */
  const accepted = qs('#q-accepted');
  accepted?.addEventListener('input', () => {
    question.accepted_answers = accepted.value
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean);
    markDirty();
  });

  /* Image upload */
  renderQuestionImage(question);

  /* Options */
  renderOptions(question);

  /* Footer actions */
  qs('[data-prev]').addEventListener('click', () => {
    if (state.activeIndex === 0) return;
    state.activeIndex -= 1;
    renderQuestionList();
    renderEditor();
  });
  qs('[data-next]').addEventListener('click', () => {
    if (state.activeIndex >= total - 1) return;
    state.activeIndex += 1;
    renderQuestionList();
    renderEditor();
  });
  qs('[data-dup]').addEventListener('click', () => {
    const clone = normalizeQuestion(JSON.parse(JSON.stringify(question)));
    clone.id = null;
    state.quiz.questions.splice(state.activeIndex + 1, 0, clone);
    state.activeIndex += 1;
    markDirty();
    renderQuestionList();
    renderEditor();
    toastSuccess('Question duplicated.');
  });
  qs('[data-del]').addEventListener('click', async () => {
    const confirmed = await confirmDialog({
      title: 'Delete this question?',
      message: 'This removes the question from the quiz. This cannot be undone after you save.',
      confirmText: 'Delete question',
      danger: true,
    });
    if (!confirmed) return;
    state.quiz.questions.splice(state.activeIndex, 1);
    state.activeIndex = Math.max(0, Math.min(state.activeIndex, state.quiz.questions.length - 1));
    markDirty();
    renderQuestionList();
    renderEditor();
  });

  hydrateIcons(editor);
}

function updateMetaRow(question) {
  const pills = qs('#b-editor .builder-meta-row');
  if (!pills) return;
  const meta = questionTypeMeta(question.type);
  pills.innerHTML = `
    <span>${icon(meta.icon, { size: 12 })} ${esc(meta.label)}</span>
    <span>${icon('clock', { size: 12 })} ${question.time_limit}s</span>
    <span>${icon('target', { size: 12 })} ${question.points} pts</span>`;
  hydrateIcons(pills);
}

function renderQuestionImage(question) {
  const region = qs('#q-image-region');
  if (!region) return;
  if (question.type !== 'image') {
    region.innerHTML = '';
    return;
  }
  const safe = safeImageUrl(question.image_url);
  region.innerHTML = `
    <div class="field">
      <label class="field-label">Question image <span class="req">*</span></label>
      <div class="cover-drop ${safe ? 'has-image' : ''}" id="q-image-drop" role="button" tabindex="0" aria-label="Upload question image" style="aspect-ratio:16/7">
        ${safe ? `<img src="${esc(safe)}" alt="Question image preview" />` : ''}
        <div class="cover-drop-copy">
          ${icon('image', { size: 22 })}
          <span>${safe ? 'Replace image' : 'Upload an image'}</span>
          <small>PNG, JPG, WebP or SVG</small>
        </div>
        ${safe ? `<button class="cover-remove" type="button" id="q-image-remove" aria-label="Remove image">${icon('x', { size: 15 })}</button>` : ''}
      </div>
      <input type="file" id="q-image-input" accept="image/png,image/jpeg,image/webp,image/gif,image/svg+xml" class="hidden" />
    </div>`;

  const drop = qs('#q-image-drop');
  const input = qs('#q-image-input');
  drop.addEventListener('click', (event) => {
    if (event.target.closest('#q-image-remove')) return;
    input.click();
  });
  drop.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      input.click();
    }
  });
  input.addEventListener('change', async () => {
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    try {
      question.image_url = await api.upload.quizImage(file);
      markDirty();
      renderQuestionImage(question);
      toastSuccess('Question image added.');
    } catch (error) {
      toastError(error.message || 'Could not read that image.');
    }
  });
  qs('#q-image-remove')?.addEventListener('click', (event) => {
    event.stopPropagation();
    question.image_url = '';
    markDirty();
    renderQuestionImage(question);
  });
  hydrateIcons(region);
}

function renderOptions(question) {
  const field = qs('#q-options-field');
  const shortField = qs('#q-short-field');
  const host = qs('#q-options');
  if (!field || !host) return;

  if (question.type === 'short') {
    field.classList.add('hidden');
    shortField?.classList.remove('hidden');
    return;
  }
  field.classList.remove('hidden');
  shortField?.classList.add('hidden');

  host.innerHTML = question.options
    .map((option, index) => {
      const readonly = question.type === 'truefalse';
      return `<div class="option-row ${option.is_correct ? 'correct' : ''}" data-option-row="${index}">
        <span class="option-letter">${String.fromCharCode(65 + index)}</span>
        <button class="option-correct" type="button" data-correct="${index}" aria-label="${option.is_correct ? 'Unmark' : 'Mark'} option ${String.fromCharCode(65 + index)} ${option.is_correct ? '' : 'as correct'}" aria-pressed="${option.is_correct}">${icon('check', { size: 15 })}</button>
        <input class="input" type="text" maxlength="160" data-option-text="${index}" value="${esc(option.text)}" placeholder="Answer option ${index + 1}" ${readonly ? 'readonly' : ''} />
        <button class="option-remove" type="button" data-remove="${index}" aria-label="Remove option ${String.fromCharCode(65 + index)}" ${question.options.length <= 2 || readonly ? 'disabled' : ''}>${icon('x', { size: 15 })}</button>
      </div>`;
    })
    .join('');

  host.querySelectorAll('[data-correct]').forEach((button) => {
    button.addEventListener('click', () => {
      const index = Number(button.dataset.correct);
      const option = question.options[index];
      if (!option) return;
      if (question.type === 'truefalse') {
        question.options.forEach((item, optionIndex) => {
          item.is_correct = optionIndex === index;
        });
      } else {
        option.is_correct = !option.is_correct;
        if (!question.options.some((item) => item.is_correct)) option.is_correct = true;
      }
      host.querySelectorAll('[data-option-row]').forEach((row, rowIndex) => {
        const correct = Boolean(question.options[rowIndex]?.is_correct);
        row.classList.toggle('correct', correct);
        row.querySelector('[data-correct]')?.setAttribute('aria-pressed', String(correct));
      });
      markDirty();
    });
  });

  host.querySelectorAll('[data-option-text]').forEach((input) => {
    input.addEventListener('input', () => {
      question.options[Number(input.dataset.optionText)].text = input.value;
      markDirty();
    });
  });

  host.querySelectorAll('[data-remove]').forEach((button) => {
    button.addEventListener('click', () => {
      if (question.options.length <= 2) return;
      const index = Number(button.dataset.remove);
      question.options.splice(index, 1);
      if (!question.options.some((option) => option.is_correct)) question.options[0].is_correct = true;
      markDirty();
      renderOptions(question);
    });
  });

  qs('#q-add-option')?.addEventListener('click', () => {
    if (question.options.length >= 6) {
      toastError('A question can have at most 6 options.');
      return;
    }
    question.options.push({ text: '', is_correct: false });
    markDirty();
    renderOptions(question);
  });

  hydrateIcons(host);
}

/* ── Save / publish / preview ───────────────────────────── */
function buildPayload(status) {
  return {
    id: state.quiz.id || undefined,
    title: state.quiz.title.trim(),
    description: state.quiz.description.trim(),
    category: state.quiz.category,
    cover_image: state.quiz.cover_image,
    visibility: state.quiz.visibility,
    status,
    settings: state.quiz.settings,
    questions: state.quiz.questions.map((question) => ({
      id: question.id || undefined,
      type: question.type,
      prompt: question.prompt,
      image_url: question.image_url,
      time_limit: question.time_limit,
      points: question.points,
      options:
        question.type === 'short'
          ? []
          : question.options.map((option) => ({
              id: option.id || undefined,
              text: option.text,
              is_correct: Boolean(option.is_correct),
            })),
      accepted_answers: question.type === 'short' ? question.accepted_answers : [],
      explanation: question.explanation,
    })),
  };
}

function adoptSaved(saved) {
  state.quiz = {
    id: saved.id,
    title: saved.title,
    description: saved.description,
    category: saved.category,
    cover_image: saved.cover_image,
    visibility: saved.visibility,
    status: saved.status,
    settings: defaultSettings(saved.settings),
    questions: (saved.questions || []).map(normalizeQuestion),
  };
  state.activeIndex = Math.max(0, Math.min(state.activeIndex, state.quiz.questions.length - 1));
  state.dirty = false;
  const url = new URL(window.location.href);
  url.searchParams.set('id', saved.id);
  window.history.replaceState(null, '', url);
  updateTopbar();
  renderQuestionList();
  renderEditor();
}

async function save(status, { silent = false, button = null } = {}) {
  if (state.saving) return false;
  const title = state.quiz.title.trim();
  if (title.length < 3) {
    toastError('Give the quiz a title of at least 3 characters before saving.');
    qs('#b-title')?.focus();
    return false;
  }

  state.saving = true;
  const targetButton = button || qs(status === 'published' ? '[data-publish]' : '[data-save]');
  setButtonLoading(targetButton, true, status === 'published' ? 'Publishing…' : 'Saving…');
  try {
    const saved = await api.quizzes.save(buildPayload(status));
    adoptSaved(saved);
    if (!silent) {
      toastSuccess(
        status === 'published'
          ? 'Quiz published. It is now visible in Explore and ready to host.'
          : 'Draft saved to your library.'
      );
    }
    return true;
  } catch (error) {
    const message = error?.errors?.length ? error.errors.join(' • ') : error?.message;
    toastError(message || 'Could not save the quiz.');
    return false;
  } finally {
    state.saving = false;
    setButtonLoading(targetButton, false);
  }
}

async function preview() {
  const popup = window.open('', '_blank');
  const ok = state.dirty || !state.quiz.id ? await save('draft', { silent: true }) : true;
  if (!ok || !state.quiz.id) {
    popup?.close();
    return;
  }
  const url = `quiz.html?id=${encodeURIComponent(state.quiz.id)}`;
  if (popup) popup.location.href = url;
  else window.open(url, '_blank', 'noopener');
}

/* ── Boot ───────────────────────────────────────────────── */
async function boot() {
  await mountShell({ active: 'builder' });
  hydrateIcons();
  const user = await requireAuth();
  if (!user) return;

  const id = queryParam('id');
  try {
    if (id) {
      const quiz = await api.quizzes.get(id);
      if (quiz.owner_id !== user.id) {
        showPageError(root, {
          title: 'You cannot edit this quiz',
          message: 'Only the creator can open a quiz in the builder. You can still play it from Explore.',
          actionHref: `quiz.html?id=${encodeURIComponent(id)}`,
          actionLabel: 'Open quiz',
        });
        return;
      }
      state.quiz = {
        id: quiz.id,
        title: quiz.title,
        description: quiz.description || '',
        category: quiz.category || 'General',
        cover_image: quiz.cover_image || '',
        visibility: quiz.visibility,
        status: quiz.status,
        settings: defaultSettings(quiz.settings),
        questions: (quiz.questions || []).map(normalizeQuestion),
      };
      state.activeIndex = 0;
    } else {
      state.quiz = blankQuiz();
      state.quiz.questions.push(blankQuestion('mcq'));
      state.activeIndex = 0;
      state.dirty = false;
    }
    renderShell();
  } catch (error) {
    console.error('[MD LABS] builder failed', error);
    showPageError(root, {
      title: 'Quiz could not be opened',
      message: error.message || 'It may have been deleted, or you may not have access.',
      actionHref: 'dashboard.html',
      actionLabel: 'Back to dashboard',
    });
  }
}

window.addEventListener('beforeunload', (event) => {
  if (!state.dirty) return;
  event.preventDefault();
  event.returnValue = '';
});

boot();
