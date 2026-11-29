/** Email verification — exchanges the token for a verified session. */
import { api, IS_LOCAL } from '../lib/api.js';
import { mountShell } from '../ui/shell.js';
import { icon } from '../ui/icons.js';
import { escapeHtml, qs, queryParam } from '../lib/dom.js';
import { hydrateIcons, setButtonLoading, showFormAlert } from '../lib/page-utils.js';
import { toastSuccess, toastError } from '../lib/toast.js';

const status = qs('#verify-status');
const card = qs('.auth-card');
const token = String(queryParam('token') || '').trim();

function render(html) {
  if (!status) return;
  status.innerHTML = html;
  hydrateIcons(status);
}

function success() {
  render(`
    <div class="auth-status-icon success">${icon('check-circle', { size: 32 })}</div>
    <h2>Email verified</h2>
    <p>Your account is active and you are signed in. Redirecting to your dashboard in <b data-countdown>5</b>s.</p>
    <div class="auth-status-actions">
      <a class="btn btn-primary btn-block" href="dashboard.html">Go to dashboard</a>
      <a class="btn btn-outline btn-block" href="explore.html">Explore quizzes</a>
    </div>`);
  let left = 5;
  const timer = setInterval(() => {
    left -= 1;
    const node = status.querySelector('[data-countdown]');
    if (node) node.textContent = String(Math.max(0, left));
    if (left <= 0) {
      clearInterval(timer);
      window.location.href = 'dashboard.html';
    }
  }, 1000);
}

function resendPanel(message = '') {
  render(`
    <div class="auth-status-icon warn">${icon('mail', { size: 30 })}</div>
    <h2>Request a new link</h2>
    <p>${escapeHtml(message || 'Verification links expire after 24 hours. Enter your email to get a fresh one.')}</p>
    <div id="verify-alert" style="text-align:left"></div>
    <form class="auth-form" id="verify-form" novalidate style="text-align:left">
      <div class="field">
        <label class="field-label" for="verify-email">Email address</label>
        <input class="input" id="verify-email" type="email" autocomplete="email" required placeholder="you@example.com" />
      </div>
      <button class="btn btn-primary auth-submit" type="submit" id="verify-submit">Send verification link</button>
    </form>
    <div class="auth-status-actions" style="margin-top:12px">
      <a class="btn btn-outline btn-block" href="login.html">Back to sign in</a>
    </div>`);

  const form = qs('#verify-form');
  const alertBox = qs('#verify-alert');
  const submit = qs('#verify-submit');
  form?.addEventListener('submit', async (event) => {
    event.preventDefault();
    const email = String(qs('#verify-email').value || '').trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) {
      showFormAlert(alertBox, 'Enter a valid email address.', { type: 'danger' });
      return;
    }
    setButtonLoading(submit, true, 'Sending…');
    try {
      const result = await api.auth.resendVerification(email);
      if (result.alreadyVerified) {
        toastSuccess('That email is already verified. You can sign in.');
        window.location.href = `login.html?email=${encodeURIComponent(email)}`;
        return;
      }
      if (result.devVerificationUrl) {
        showFormAlert(alertBox, '', {
          type: 'success',
          html: `Development link ready: <a href="${escapeHtml(result.devVerificationUrl)}">open the verification link</a>.`,
        });
      } else {
        showFormAlert(alertBox, 'A new verification email has been sent.', { type: 'success' });
      }
      setButtonLoading(submit, false);
    } catch (error) {
      toastError(error.message || 'Could not resend the link.');
      setButtonLoading(submit, false);
    }
  });
}

async function boot() {
  await mountShell({ active: '' });
  hydrateIcons();

  if (!token) {
    // Supabase confirmation links land here with the session in the URL hash,
    // which the SDK consumes automatically. Local mode always uses ?token=.
    if (!IS_LOCAL) {
      const user = await api.auth.getUser().catch(() => null);
      if (user) {
        toastSuccess('Email verified. Welcome aboard!');
        success();
        return;
      }
    }
    resendPanel('This page needs the token from your verification email. Request a new link below.');
    return;
  }

  try {
    await api.auth.verifyEmail(token);
    toastSuccess('Email verified. Welcome aboard!');
    success();
  } catch (error) {
    if (error?.code === 'EXPIRED_TOKEN') {
      resendPanel('That verification link has expired. Request a fresh one below.');
      return;
    }
    render(`
      <div class="auth-status-icon danger">${icon('alert', { size: 30 })}</div>
      <h2>Link not valid</h2>
      <p>${escapeHtml(error?.message || 'This verification link is invalid or has already been used.')}</p>
      <div class="auth-status-actions">
        <a class="btn btn-primary btn-block" href="login.html">Try signing in</a>
        <button class="btn btn-outline btn-block" type="button" data-resend-again>Send a new link</button>
      </div>`);
    qs('[data-resend-again]', card)?.addEventListener('click', () => resendPanel());
  }
}

boot();
