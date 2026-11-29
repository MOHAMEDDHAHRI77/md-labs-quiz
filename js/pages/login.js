/** Sign-in screen — password auth, demo account and verification recovery. */
import { api, IS_LOCAL } from '../lib/api.js';
import { mountShell } from '../ui/shell.js';
import { icon } from '../ui/icons.js';
import { escapeHtml, qs, queryParam } from '../lib/dom.js';
import { safeNext } from '../lib/guard.js';
import {
  hydrateIcons,
  setButtonLoading,
  showFormAlert,
  wirePasswordToggles,
} from '../lib/page-utils.js';
import { toastSuccess, toastError } from '../lib/toast.js';

const next = safeNext(queryParam('next'), 'dashboard.html');
const form = qs('#login-form');
const alertBox = qs('#login-alert');
const submit = qs('#login-submit');
const emailInput = qs('#login-email');
const passwordInput = qs('#login-password');
const demoButton = qs('#demo-login');

let busy = false;

function resendMarkup(email) {
  return `<div class="alert alert-warn" style="margin-bottom:16px">
    ${icon('mail', { size: 18 })}
    <div class="grow">
      <strong>Verify your email first.</strong>
      <p style="margin:4px 0 8px">We sent a verification link to <b>${escapeHtml(email)}</b>. Open it, then sign in.</p>
      <button class="btn btn-outline btn-sm" type="button" data-resend>${icon('send', { size: 14 })} Resend link</button>
      <div data-resend-result></div>
    </div>
  </div>`;
}

async function resend(email) {
  try {
    const result = await api.auth.resendVerification(email);
    if (result.alreadyVerified) {
      toastSuccess('That email is already verified. Try signing in again.');
      return;
    }
    const host = qs('[data-resend-result]');
    if (host) {
      host.innerHTML = result.devVerificationUrl
        ? `<div class="dev-link" style="margin-top:10px"><strong>${icon('link', { size: 13 })} Development link</strong><a href="${escapeHtml(
            result.devVerificationUrl
          )}">Open the verification link</a></div>`
        : `<p class="text-xs" style="margin:8px 0 0">A new verification email is on its way.</p>`;
    }
    toastSuccess('Verification email sent.');
  } catch (error) {
    toastError(error.message || 'Could not resend the verification email.');
  }
}

function showError(error) {
  if (error?.code === 'EMAIL_NOT_VERIFIED') {
    const email = error.email || emailInput.value.trim();
    alertBox.innerHTML = resendMarkup(email);
    alertBox.querySelector('[data-resend]')?.addEventListener('click', () => resend(email));
    return;
  }
  showFormAlert(alertBox, error?.message || 'Sign-in failed. Please try again.', {
    type: 'danger',
    title: 'Could not sign in.',
  });
}

async function signIn(email, password) {
  if (busy) return;
  busy = true;
  setButtonLoading(submit, true, 'Signing in…');
  alertBox.replaceChildren();
  try {
    await api.auth.signIn({ email, password });
    toastSuccess('Signed in. Loading your dashboard…');
    window.location.href = next;
  } catch (error) {
    showError(error);
    setButtonLoading(submit, false);
    busy = false;
  }
}

async function boot() {
  await mountShell({ active: '' });
  hydrateIcons();
  wirePasswordToggles();

  const presetEmail = queryParam('email');
  if (presetEmail && emailInput) emailInput.value = presetEmail;
  if (emailInput) emailInput.focus({ preventScroll: true });

  try {
    const user = await api.auth.getUser();
    if (user) {
      window.location.replace(next);
      return;
    }
  } catch {
    /* continue to the form */
  }

  form?.addEventListener('submit', (event) => {
    event.preventDefault();
    const email = String(emailInput.value || '').trim();
    const password = String(passwordInput.value || '');
    if (!email) {
      showFormAlert(alertBox, 'Enter the email address on your account.', { type: 'danger' });
      emailInput.focus();
      return;
    }
    if (!password) {
      showFormAlert(alertBox, 'Enter your password.', { type: 'danger' });
      passwordInput.focus();
      return;
    }
    signIn(email, password);
  });

  demoButton?.addEventListener('click', async () => {
    if (busy) return;
    busy = true;
    setButtonLoading(demoButton, true, 'Opening demo…');
    alertBox.replaceChildren();
    try {
      await api.auth.signInDemo();
      toastSuccess('Signed in to the demo account.');
      window.location.href = next;
    } catch (error) {
      showError(error);
      setButtonLoading(demoButton, false);
      busy = false;
    }
  });

  if (!IS_LOCAL) {
    demoButton?.classList.add('hidden');
  }
}

boot();
