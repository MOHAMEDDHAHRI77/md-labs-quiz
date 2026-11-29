/** Sign-up screen — validation, password meter and dev verification link. */
import { api, IS_LOCAL } from '../lib/api.js';
import { mountShell } from '../ui/shell.js';
import { icon } from '../ui/icons.js';
import { escapeHtml, qs } from '../lib/dom.js';
import { safeNext } from '../lib/guard.js';
import { queryParam } from '../lib/dom.js';
import {
  hydrateIcons,
  passwordScore,
  setButtonLoading,
  showFormAlert,
  wirePasswordToggles,
} from '../lib/page-utils.js';
import { toastSuccess, toastError } from '../lib/toast.js';

const form = qs('#signup-form');
const alertBox = qs('#signup-alert');
const submit = qs('#signup-submit');
const nameInput = qs('#signup-name');
const emailInput = qs('#signup-email');
const passwordInput = qs('#signup-password');
const confirmInput = qs('#signup-confirm');
const termsInput = qs('#signup-terms');
const meter = qs('#password-strength');
const card = qs('.auth-card');
const next = safeNext(queryParam('next'), 'dashboard.html');

let busy = false;

const STRENGTH_LABELS = [
  'Use 8+ characters with a number and a capital letter.',
  'Too weak — keep going.',
  'Getting there — add length or symbols.',
  'Good password.',
  'Strong password.',
];

function paintMeter(value) {
  if (!meter) return;
  const score = passwordScore(value);
  meter.querySelectorAll('.password-strength-bars i').forEach((bar, index) => {
    bar.className = index < score ? `on-${score}` : '';
  });
  const label = meter.querySelector('span');
  if (label) label.textContent = value ? STRENGTH_LABELS[score] : STRENGTH_LABELS[0];
}

function successPanel({ email, devUrl, needsVerification }) {
  if (!card) return;
  card.innerHTML = `
    <div class="auth-status">
      <div class="auth-status-icon success">${icon('mail', { size: 30 })}</div>
      <h2>${needsVerification ? 'Check your inbox' : 'Account ready'}</h2>
      <p>${
        needsVerification
          ? `We sent a verification link to <b>${escapeHtml(email)}</b>. Open it to activate your account, then sign in.`
          : 'Your account has been created. You can sign in now.'
      }</p>
      ${
        devUrl
          ? `<div class="dev-link" style="margin-bottom:14px">
              <strong>${icon('link', { size: 13 })} Local development mode</strong>
              Email delivery is not connected, so use this one-click verification link:
              <a href="${escapeHtml(devUrl)}">Verify ${escapeHtml(email)}</a>
            </div>`
          : ''
      }
      <div class="auth-status-actions">
        <a class="btn btn-primary btn-block" href="login.html${email ? `?email=${encodeURIComponent(email)}` : ''}">Go to sign in</a>
        <a class="btn btn-outline btn-block" href="index.html">Back to home</a>
      </div>
      <p class="auth-footnote">Didn't get the email? Sign in with this address and use “Resend link”.</p>
    </div>`;
  hydrateIcons(card);
}

async function boot() {
  await mountShell({ active: '' });
  hydrateIcons();
  wirePasswordToggles();

  try {
    const user = await api.auth.getUser();
    if (user) {
      window.location.replace(next);
      return;
    }
  } catch {
    /* continue */
  }

  passwordInput?.addEventListener('input', () => paintMeter(passwordInput.value));
  paintMeter('');

  form?.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (busy) return;

    const displayName = String(nameInput.value || '').trim();
    const email = String(emailInput.value || '').trim().toLowerCase();
    const password = String(passwordInput.value || '');
    const confirm = String(confirmInput.value || '');

    if (displayName.length < 2 || displayName.length > 40) {
      showFormAlert(alertBox, 'Display name must be between 2 and 40 characters.', { type: 'danger' });
      nameInput.focus();
      return;
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) {
      showFormAlert(alertBox, 'Enter a valid email address.', { type: 'danger' });
      emailInput.focus();
      return;
    }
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
    if (termsInput && !termsInput.checked) {
      showFormAlert(alertBox, 'Please confirm that published quizzes are public.', { type: 'danger' });
      termsInput.focus();
      return;
    }

    busy = true;
    setButtonLoading(submit, true, 'Creating account…');
    alertBox.replaceChildren();
    try {
      const result = await api.auth.signUp({ email, password, displayName });
      toastSuccess('Account created.');
      successPanel({
        email,
        devUrl: result.devVerificationUrl || '',
        needsVerification: result.needsVerification !== false,
      });
    } catch (error) {
      showFormAlert(alertBox, error?.message || 'Could not create the account.', {
        type: 'danger',
        title: 'Sign-up failed.',
      });
      setButtonLoading(submit, false);
      busy = false;
      if (error?.code === 'EMAIL_TAKEN') emailInput.focus();
    }
  });

  if (!IS_LOCAL) {
    const note = qs('.auth-footnote');
    if (note) note.textContent = 'We only ask for a display name and email. Verify your address to activate the account.';
  }
}

boot();
