/** Shared helpers used by page modules (not part of the backend). */
import { el, escapeHtml, formatNumber, formatTime } from './dom.js';
import { icon } from '../ui/icons.js';

/** Replace every `[data-icon]` placeholder with its inline SVG. */
export function hydrateIcons(root = document) {
  root.querySelectorAll('[data-icon]').forEach((node) => {
    const name = node.getAttribute('data-icon');
    if (!name || node.querySelector('svg')) return;
    node.innerHTML = icon(name, { size: Number(node.dataset.iconSize) || 20 });
  });
}

const PARTICIPANT_PREFIX = 'mdlabs:participant:';

export function participantKey(roomId) {
  return `${PARTICIPANT_PREFIX}${roomId}`;
}

export function saveParticipant(roomId, data) {
  try {
    sessionStorage.setItem(participantKey(roomId), JSON.stringify(data));
  } catch {
    /* sessionStorage unavailable — the page will ask the player to rejoin */
  }
}

export function getParticipant(roomId) {
  try {
    const raw = sessionStorage.getItem(participantKey(roomId));
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return parsed && parsed.participantId ? parsed : null;
  } catch {
    return null;
  }
}

export function clearParticipant(roomId) {
  try {
    sessionStorage.removeItem(participantKey(roomId));
  } catch {
    /* ignore */
  }
}

export function formatDuration(ms) {
  const total = Math.max(0, Math.round((Number(ms) || 0) / 1000));
  if (total < 60) return `${total}s`;
  const mins = Math.floor(total / 60);
  const secs = total % 60;
  return secs ? `${mins}m ${secs}s` : `${mins}m`;
}

export function shortTime(value) {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function answerLetter(index) {
  return String.fromCharCode(65 + index);
}

export function showPageError(container, { title = 'Something went wrong', message = '', actionHref = '', actionLabel = 'Go back' } = {}) {
  const node = el('div', { class: 'empty-state page-error' });
  node.innerHTML = `
    <div class="empty-icon">${icon('alert', { size: 28 })}</div>
    <h3>${escapeHtml(title)}</h3>
    <p>${escapeHtml(message)}</p>
    ${actionHref ? `<a class="btn btn-primary btn-sm" href="${escapeHtml(actionHref)}">${escapeHtml(actionLabel)}</a>` : ''}`;
  container.replaceChildren(node);
  return node;
}

export function showPageLoading(container, label = 'Loading…') {
  container.innerHTML = `<div class="loading-block"><span class="spinner spinner-lg"></span><span>${escapeHtml(label)}</span></div>`;
}

/** Wire every show/hide password button inside a form. */
export function wirePasswordToggles(root = document) {
  root.querySelectorAll('[data-toggle-password]').forEach((button) => {
    if (button.dataset.wired === '1') return;
    button.dataset.wired = '1';
    if (!button.querySelector('svg')) button.innerHTML = icon('eye', { size: 18 });
    button.addEventListener('click', () => {
      const field = button.closest('.password-field')?.querySelector('input');
      if (!field) return;
      const show = field.type === 'password';
      field.type = show ? 'text' : 'password';
      button.setAttribute('aria-label', show ? 'Hide password' : 'Show password');
      button.innerHTML = icon(show ? 'eye-off' : 'eye', { size: 18 });
      field.focus({ preventScroll: true });
    });
  });
}

/** Inline alert used by auth and form screens. */
export function showFormAlert(container, message, { type = 'danger', title = '', html = '' } = {}) {
  if (!container) return;
  if (!message && !html) {
    container.replaceChildren();
    return;
  }
  const iconName = type === 'success' ? 'check-circle' : 'alert';
  container.innerHTML = `<div class="alert alert-${type}">${icon(iconName, { size: 18 })}<div class="grow">${
    title ? `<strong>${escapeHtml(title)}</strong> ` : ''
  }${html || escapeHtml(message)}</div></div>`;
}

/** Rough password strength used by the signup meter (0–4). */
export function passwordScore(value) {
  const text = String(value || '');
  let score = 0;
  if (text.length >= 8) score += 1;
  if (text.length >= 12) score += 1;
  if (/[a-z]/i.test(text) && /[0-9]/.test(text)) score += 1;
  if (/[A-Z]/.test(text) && /[^A-Za-z0-9]/.test(text)) score += 1;
  if (!text) score = 0;
  return Math.min(4, score);
}

export function setButtonLoading(button, loading, label) {
  if (!button) return;
  if (loading) {
    button.dataset.originalHtml = button.innerHTML;
    button.disabled = true;
    button.innerHTML = `<span class="spinner"></span><span>${escapeHtml(label || 'Working…')}</span>`;
  } else {
    button.disabled = false;
    if (button.dataset.originalHtml) {
      button.innerHTML = button.dataset.originalHtml;
      delete button.dataset.originalHtml;
    }
  }
}

export function numberOr(value, fallback = 0) {
  const number = Number(value);
  return Number.isFinite(number) ? number : fallback;
}

export function percent(part, total) {
  const p = Number(part) || 0;
  const t = Number(total) || 0;
  return t ? Math.round((p / t) * 100) : 0;
}

export function scoreLabel(value) {
  return `${formatNumber(value)} pts`;
}

export function clockLabel(ms) {
  return formatTime(Math.max(0, Math.ceil((Number(ms) || 0) / 1000)));
}

export function statusText(status) {
  return {
    lobby: 'Lobby',
    active: 'Live',
    paused: 'Paused',
    ended: 'Finished',
  }[status] || status || 'Unknown';
}

export function scrollIntoViewSoft(node) {
  if (!node) return;
  try {
    node.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  } catch {
    /* ignore */
  }
}

export function safeNumber(value) {
  return Number.isFinite(Number(value)) ? Number(value) : 0;
}
