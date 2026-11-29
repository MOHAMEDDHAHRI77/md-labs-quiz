/** Accessible modal + confirm dialogs. */
import { el, focusTrap, qs } from './dom.js';
import { icon } from '../ui/icons.js';

let openCount = 0;

/**
 * @param {object} options
 * @param {string} options.title
 * @param {string} [options.subtitle]
 * @param {Node|string} [options.body]
 * @param {Array<{label:string, variant?:string, onClick?:Function, close?:boolean, id?:string}>} [options.actions]
 */
export function openModal({
  title,
  subtitle = '',
  body = '',
  actions = [],
  size = '',
  onClose = null,
  closeOnBackdrop = true,
  labelledBy = 'modal-title',
} = {}) {
  const backdrop = el('div', { class: 'modal-backdrop', role: 'presentation' });
  const modal = el('div', {
    class: `modal ${size}`.trim(),
    role: 'dialog',
    'aria-modal': 'true',
    'aria-labelledby': labelledBy,
  });
  const head = el('div', { class: 'modal-head' });
  head.innerHTML = `
    <div>
      <h2 id="${labelledBy}">${escape(title)}</h2>
      ${subtitle ? `<p>${escape(subtitle)}</p>` : ''}
    </div>
    <button type="button" class="modal-close" aria-label="Close dialog">${icon('x', { size: 17 })}</button>`;
  const bodyNode = el('div', { class: 'modal-body' });
  if (body instanceof Node) bodyNode.append(body);
  else bodyNode.innerHTML = body;
  const foot = el('div', { class: 'modal-foot' });
  for (const action of actions) {
    const button = el(
      'button',
      {
        type: 'button',
        class: `btn ${action.variant || 'btn-primary'} ${action.id ? '' : ''}`.trim(),
        id: action.id || undefined,
      },
      action.icon ? icon(action.icon, { size: 17 }) : '',
      action.label
    );
    button.addEventListener('click', async () => {
      if (action.onClick) {
        const result = await action.onClick({ close, modal, body: bodyNode });
        if (result === false) return;
      }
      if (action.close !== false) close();
    });
    foot.append(button);
  }
  modal.append(head, bodyNode);
  if (actions.length) modal.append(foot);
  backdrop.append(modal);
  document.body.append(backdrop);
  document.body.classList.add('no-scroll');
  openCount += 1;

  const previousFocus = document.activeElement;
  const releaseTrap = focusTrap(modal);
  const close = () => {
    if (!backdrop.isConnected) return;
    backdrop.classList.remove('open');
    releaseTrap();
    openCount = Math.max(0, openCount - 1);
    if (openCount === 0) document.body.classList.remove('no-scroll');
    setTimeout(() => backdrop.remove(), 180);
    document.removeEventListener('keydown', onKey);
    if (previousFocus?.focus) previousFocus.focus();
    onClose?.();
  };
  const onKey = (event) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      close();
    }
  };
  document.addEventListener('keydown', onKey);
  qs('.modal-close', head).addEventListener('click', close);
  if (closeOnBackdrop) {
    backdrop.addEventListener('mousedown', (event) => {
      if (event.target === backdrop) close();
    });
  }
  requestAnimationFrame(() => {
    backdrop.classList.add('open');
    const focusTarget = qs('.modal-body input, .modal-body textarea, .modal-body select, .modal-foot .btn', modal);
    (focusTarget || qs('.modal-close', modal))?.focus();
  });
  return { close, modal, body: bodyNode, backdrop };
}

export function confirmDialog({
  title = 'Are you sure?',
  message = '',
  confirmText = 'Confirm',
  cancelText = 'Cancel',
  danger = false,
} = {}) {
  return new Promise((resolve) => {
    let decided = false;
    const { close } = openModal({
      title,
      size: 'modal-sm',
      body: `<p class="text-muted" style="margin:0">${escape(message)}</p>`,
      actions: [
        {
          label: cancelText,
          variant: 'btn-outline',
          onClick: () => {
            decided = true;
            resolve(false);
          },
        },
        {
          label: confirmText,
          variant: danger ? 'btn-danger' : 'btn-primary',
          onClick: () => {
            decided = true;
            resolve(true);
          },
        },
      ],
      onClose: () => {
        if (!decided) resolve(false);
      },
    });
    void close;
  });
}

function escape(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}
