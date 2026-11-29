/** Accessible toast notifications. */
import { el } from './dom.js';
import { icon } from '../ui/icons.js';

let stack = null;

function ensureStack() {
  if (stack && document.body.contains(stack)) return stack;
  stack = el('div', {
    class: 'toast-stack',
    role: 'region',
    'aria-live': 'polite',
    'aria-label': 'Notifications',
  });
  document.body.append(stack);
  return stack;
}

const TITLES = {
  success: 'Success',
  error: 'Something went wrong',
  warn: 'Heads up',
  info: 'Notice',
};

const ICONS = { success: 'check-circle', error: 'alert', warn: 'alert', info: 'info' };

export function toast(message, { title, type = 'info', duration = 4200 } = {}) {
  const host = ensureStack();
  const node = el('div', { class: `toast toast-${type}`, role: 'status' });
  node.innerHTML = `
    ${icon(ICONS[type] || 'info', { size: 19 })}
    <div class="grow">
      <strong>${escape(title || TITLES[type] || 'Notice')}</strong>
      <p>${escape(message)}</p>
    </div>
    <button class="toast-close" type="button" aria-label="Dismiss notification">
      ${icon('x', { size: 15 })}
    </button>`;
  host.append(node);
  let timer = null;
  const remove = () => {
    if (!node.isConnected) return;
    clearTimeout(timer);
    node.classList.add('leaving');
    setTimeout(() => node.remove(), 220);
  };
  node.querySelector('.toast-close').addEventListener('click', remove);
  node.addEventListener('mouseenter', () => clearTimeout(timer));
  node.addEventListener('mouseleave', () => {
    timer = setTimeout(remove, 1800);
  });
  if (duration > 0) timer = setTimeout(remove, duration);
  return remove;
}

export const toastSuccess = (message, options = {}) => toast(message, { ...options, type: 'success' });
export const toastError = (message, options = {}) => toast(message, { ...options, type: 'error' });
export const toastWarn = (message, options = {}) => toast(message, { ...options, type: 'warn' });

function escape(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}
