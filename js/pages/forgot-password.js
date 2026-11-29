/** Forgot password — always generic, with a development reset link when local. */
import { api } from '../lib/api.js';
import { mountShell } from '../ui/shell.js';
import { icon } from '../ui/icons.js';
import { escapeHtml, qs } from '../lib/dom.js';
import { hydrateIcons, setButtonLoading, showFormAlert } from '../lib/page-utils.js';

const form = qs('#forgot-form');
const alertBox = qs('#forgot-alert');
const submit = qs('#forgot-submit');
const emailInput = qs('#forgot-email');
const card = qs('.auth-card');

let busy = false;

function successPanel(email, devUrl) {
  if (!card) return;
  card.innerHTML = `
    <div class="auth-status">
      <div class="auth-status-icon success">${icon('send', { size: 30 })}</div>
      <h2>Check your email</h2>
      <p>If an account exists for <b>${escapeHtml(email)}</b>, a reset link is on its way. The link expires in 60 minutes.</p>
      ${
        devUrl
          ? `<div class="dev-link" style="margin-bottom:14px">
              <strong>${icon('link', { size: 13 })} Local development mode</strong>
              Email delivery is not connected, so use this one-click reset link:
              <a href="${escapeHtml(devUrl)}">Reset your password</a>
            </div>`
          : ''
      }
      <div class="auth-status-actions">
        <a class="btn btn-primary btn-block" href="login.html">Back to sign in</a>
        <button class="btn btn-outline btn-block" type="button" data-try-again>Use a different email</button>
      </div>
      <p class="auth-footnote">Didn't arrive? Check spam, or try again in a minute.</p>
    </div>`;
  hydrateIcons(card);
  qs('[data-try-again]', card)?.addEventListener('click', () => window.location.reload());
}

async function boot() {
  await mountShell({ active: '' });
  hydrateIcons();

  form?.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (busy) return;
    const email = String(emailInput.value || '').trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) {
      showFormAlert(alertBox, 'Enter a valid email address.', { type: 'danger' });
      emailInput.focus();
      return;
    }
    busy = true;
    setButtonLoading(submit, true, 'Preparing link…');
    alertBox.replaceChildren();
    try {
      const result = await api.auth.requestPasswordReset(email);
      successPanel(email, result.devResetUrl || '');
    } catch (error) {
      showFormAlert(alertBox, error?.message || 'Could not prepare a reset link.', {
        type: 'danger',
        title: 'Request failed.',
      });
      setButtonLoading(submit, false);
      busy = false;
    }
  });
}

boot();
