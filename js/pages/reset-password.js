/** Reset password — token validation and new password form. */
import { api, IS_LOCAL } from '../lib/api.js';
import { mountShell } from '../ui/shell.js';
import { icon } from '../ui/icons.js';
import { escapeHtml, qs, queryParam } from '../lib/dom.js';
import {
  hydrateIcons,
  passwordScore,
  setButtonLoading,
  showFormAlert,
  wirePasswordToggles,
} from '../lib/page-utils.js';
import { toastSuccess } from '../lib/toast.js';

const card = qs('#reset-card');
const alertBox = qs('#reset-alert');
const form = qs('#reset-form');
const submit = qs('#reset-submit');
const passwordInput = qs('#reset-password');
const confirmInput = qs('#reset-confirm');
const token = String(queryParam('token') || '').trim();

let busy = false;

function fatal(title, message) {
  if (!card) return;
  card.innerHTML = `
    <div class="auth-status">
      <div class="auth-status-icon danger">${icon('alert', { size: 30 })}</div>
      <h2>${escapeHtml(title)}</h2>
      <p>${escapeHtml(message)}</p>
      <div class="auth-status-actions">
        <a class="btn btn-primary btn-block" href="forgot-password.html">Request a new link</a>
        <a class="btn btn-outline btn-block" href="login.html">Back to sign in</a>
      </div>
    </div>`;
  hydrateIcons(card);
}

function successPanel(email) {
  if (!card) return;
  card.innerHTML = `
    <div class="auth-status">
      <div class="auth-status-icon success">${icon('check-circle', { size: 30 })}</div>
      <h2>Password updated</h2>
      <p>Your password has been changed${email ? ` for <b>${escapeHtml(email)}</b>` : ''}. Sign in with the new password.</p>
      <div class="auth-status-actions">
        <a class="btn btn-primary btn-block" href="login.html${email ? `?email=${encodeURIComponent(email)}` : ''}">Sign in</a>
      </div>
    </div>`;
  hydrateIcons(card);
}

async function boot() {
  await mountShell({ active: '' });
  hydrateIcons();

  if (!token) {
    // Supabase recovery links arrive with the recovery session in the URL hash;
    // the SDK consumes it automatically, so the form can be shown without a
    // ?token= value. Local mode always needs the explicit token.
    if (!IS_LOCAL) {
      const user = await api.auth.getUser().catch(() => null);
      if (!user) {
        fatal('Reset link missing', 'This page needs the token from your reset email. Request a fresh link to continue.');
        return;
      }
    } else {
      fatal('Reset link missing', 'This page needs the token from your reset email. Request a fresh link to continue.');
      return;
    }
  }

  wirePasswordToggles();

  passwordInput?.addEventListener('input', () => {
    const bars = passwordInput.closest('.field')?.querySelectorAll('.password-strength-bars i');
    if (!bars?.length) return;
    const score = passwordScore(passwordInput.value);
    bars.forEach((bar, index) => {
      bar.className = index < score ? `on-${score}` : '';
    });
  });

  form?.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (busy) return;
    const password = String(passwordInput.value || '');
    const confirm = String(confirmInput.value || '');
    if (password.length < 8 || !/[A-Za-z]/.test(password) || !/[0-9]/.test(password)) {
      showFormAlert(alertBox, 'Use at least 8 characters including a letter and a number.', { type: 'danger' });
      passwordInput.focus();
      return;
    }
    if (password !== confirm) {
      showFormAlert(alertBox, 'The two passwords do not match.', { type: 'danger' });
      confirmInput.classList.add('is-invalid');
      confirmInput.focus();
      return;
    }

    busy = true;
    setButtonLoading(submit, true, 'Updating…');
    alertBox.replaceChildren();
    try {
      const result = await api.auth.resetPassword(token, password);
      toastSuccess('Password updated. You can sign in now.');
      successPanel(result.email || '');
    } catch (error) {
      if (error?.code === 'INVALID_TOKEN' || error?.code === 'EXPIRED_TOKEN') {
        fatal('This link cannot be used', error.message || 'The reset link is invalid or has expired.');
        return;
      }
      showFormAlert(alertBox, error?.message || 'Could not update the password.', {
        type: 'danger',
        title: 'Update failed.',
      });
      setButtonLoading(submit, false);
      busy = false;
    }
  });
}

boot();
