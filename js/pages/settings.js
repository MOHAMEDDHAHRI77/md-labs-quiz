/**
 * Settings — profile, appearance, password and account data.
 */
import { api, IS_LOCAL } from '../lib/api.js';
import { mountShell } from '../ui/shell.js';
import { avatarHtml } from '../ui/components.js';
import { icon } from '../ui/icons.js';
import { escapeHtml, formatNumber, qs, qsa } from '../lib/dom.js';
import { requireAuth } from '../lib/guard.js';
import {
  hydrateIcons,
  passwordScore,
  setButtonLoading,
  showFormAlert,
  showPageError,
  showPageLoading,
  wirePasswordToggles,
} from '../lib/page-utils.js';
import { IMAGE_ACCEPT, validateImageFile } from '../lib/media.js';
import { setThemePreference, storedTheme } from '../lib/theme.js';
import { confirmDialog } from '../lib/modal.js';
import { toastError, toastSuccess } from '../lib/toast.js';

const root = qs('#settings-root');

const state = {
  user: null,
  pendingAvatar: undefined,
  theme: storedTheme(),
};

function avatarPreview() {
  const url = state.pendingAvatar === undefined ? state.user?.avatar_url : state.pendingAvatar;
  return avatarHtml(state.user?.display_name || 'You', url || '', 'avatar-xl');
}

function paintAvatar() {
  const host = qs('#avatar-preview', root);
  if (host) host.innerHTML = avatarPreview();
}

function themeCard(preference, label, hint, swatches) {
  return `<button class="theme-card ${state.theme === preference ? 'active' : ''}" type="button" data-theme="${preference}">
    <span class="theme-swatch" aria-hidden="true">${swatches}</span>
    <strong>${escapeHtml(label)}</strong>
    <span>${escapeHtml(hint)}</span>
  </button>`;
}

function render() {
  const user = state.user;
  const isDemo = Boolean(user.is_demo);
  root.innerHTML = `
    <section class="page-head">
      <span class="eyebrow">${icon('settings', { size: 14 })} Account</span>
      <h1>Settings</h1>
      <p>Update your public profile, choose a theme and manage the data stored with your account.</p>
    </section>
    <div class="settings-layout">
      <nav class="settings-nav" aria-label="Settings sections">
        <button type="button" data-tab="profile" class="active">${icon('user', { size: 17 })} Profile</button>
        <button type="button" data-tab="appearance">${icon('sun', { size: 17 })} Appearance</button>
        <button type="button" data-tab="security">${icon('lock', { size: 17 })} Security</button>
        <button type="button" data-tab="data">${icon('shield', { size: 17 })} Data &amp; account</button>
      </nav>
      <div class="settings-content">
        <section class="settings-panel active" data-panel="profile">
          <form id="profile-form" class="card" style="padding:22px" novalidate>
            <div class="settings-section">
              <h3>Avatar</h3>
              <p>A square image works best. Files are resized before they are stored.</p>
              <div class="avatar-uploader">
                <span id="avatar-preview">${avatarPreview()}</span>
                <div class="flex gap-2 flex-wrap items-center">
                  <label class="btn btn-outline btn-sm" for="avatar-file">${icon('upload', { size: 15 })} Upload image</label>
                  <input id="avatar-file" class="hidden" type="file" accept="${IMAGE_ACCEPT}" />
                  <button class="btn btn-ghost btn-sm" type="button" data-action="remove-avatar">${icon('trash', {
                    size: 15,
                  })} Remove</button>
                </div>
              </div>
            </div>
            <div class="field">
              <label for="display-name">Display name</label>
              <input class="input" id="display-name" name="display_name" maxlength="40" required value="${escapeHtml(
                user.display_name || ''
              )}" autocomplete="nickname" />
              <span class="text-xs text-muted">2–40 characters. Shown on your quizzes and leaderboards.</span>
            </div>
            <div class="field">
              <label for="bio">Bio <span class="hint">optional</span></label>
              <textarea class="textarea" id="bio" name="bio" rows="3" maxlength="280" placeholder="Tell players a little about yourself.">${escapeHtml(
                user.bio || ''
              )}</textarea>
              <span class="text-xs text-muted"><span id="bio-count">${(user.bio || '').length}</span>/280 characters</span>
            </div>
            <div class="field">
              <label for="email-readonly">Email</label>
              <input class="input" id="email-readonly" value="${escapeHtml(user.email || '')}" disabled />
              <span class="text-xs text-muted">${
                user.email_verified ? 'Verified' : 'Not verified yet'
              } · email changes are handled by your auth provider.</span>
            </div>
            <div id="profile-alert"></div>
            <button class="btn btn-primary" type="submit" id="profile-save">${icon('check', { size: 16 })} Save profile</button>
          </form>
        </section>

        <section class="settings-panel" data-panel="appearance">
          <div class="card" style="padding:22px">
            <div class="settings-section">
              <h3>Theme</h3>
              <p>Pick a look for the interface. Your choice is saved to this browser and your profile.</p>
              <div class="theme-cards" id="theme-cards">
                ${themeCard(
                  'light',
                  'Light',
                  'Bright purple daylight',
                  '<i style="background:#f7f7fc"></i><i style="background:#f0edff"></i><i style="background:#6c4cf1"></i>'
                )}
                ${themeCard(
                  'dark',
                  'Dark',
                  'Midnight purple',
                  '<i style="background:#14122b"></i><i style="background:#1d1a38"></i><i style="background:#9277f7"></i>'
                )}
                ${themeCard(
                  'system',
                  'System',
                  'Match your device',
                  '<i style="background:#f7f7fc"></i><i style="background:#14122b"></i><i style="background:#28c76f"></i>'
                )}
              </div>
            </div>
            <p class="text-sm text-muted" id="theme-note" style="margin:0">Currently using the <strong>${
              state.theme
            }</strong> preference.</p>
          </div>
        </section>

        <section class="settings-panel" data-panel="security">
          <form id="password-form" class="card" style="padding:22px" novalidate>
            <div class="settings-section">
              <h3>Change password</h3>
              <p>Use at least 8 characters with a letter and a number. Your current password is required.</p>
            </div>
            ${
              isDemo
                ? `<div class="alert alert-warning" style="margin-bottom:18px">${icon('info', {
                    size: 18,
                  })}<div class="grow">This is the shared demo account. Changing its password only affects this browser — reset local data to restore the documented demo credentials.</div></div>`
                : ''
            }
            <div class="field">
              <label for="current-password">Current password</label>
              <div class="password-field">
                <input class="input" id="current-password" name="current_password" type="password" autocomplete="current-password" required />
                <button class="password-toggle" type="button" data-toggle-password aria-label="Show password"></button>
              </div>
            </div>
            <div class="field">
              <label for="new-password">New password</label>
              <div class="password-field">
                <input class="input" id="new-password" name="new_password" type="password" autocomplete="new-password" required />
                <button class="password-toggle" type="button" data-toggle-password aria-label="Show password"></button>
              </div>
              <div class="password-strength" id="password-strength">
                <div class="password-strength-bars"><i></i><i></i><i></i><i></i></div>
                <span>Use 8+ characters with a letter and a number.</span>
              </div>
            </div>
            <div class="field">
              <label for="confirm-password">Confirm new password</label>
              <div class="password-field">
                <input class="input" id="confirm-password" name="confirm_password" type="password" autocomplete="new-password" required />
                <button class="password-toggle" type="button" data-toggle-password aria-label="Show password"></button>
              </div>
            </div>
            <div id="password-alert"></div>
            <button class="btn btn-primary" type="submit" id="password-save">${icon('lock', { size: 16 })} Update password</button>
          </form>
        </section>

        <section class="settings-panel" data-panel="data">
          <div class="card" style="padding:22px">
            <div class="settings-section">
              <h3>Export your data</h3>
              <p>Download a JSON copy of your profile, quizzes, sessions and activity.</p>
              <button class="btn btn-outline" type="button" id="export-data">${icon('download', {
                size: 16,
              })} Export my data</button>
            </div>
            ${
              IS_LOCAL
                ? `<div class="settings-section" style="margin-top:26px">
                    <h3>Local storage</h3>
                    <p>Local Development Mode stores accounts, quizzes and games in this browser. Nothing leaves this device.</p>
                    <div class="mini-metric" style="max-width:260px"><span>Used by MD LABS QUIZ</span><strong id="storage-used">—</strong></div>
                    <button class="btn btn-ghost btn-sm" type="button" id="reset-local" style="margin-top:12px">${icon(
                      'refresh',
                      { size: 15 }
                    )} Reset local data</button>
                  </div>`
                : ''
            }
            <div class="danger-zone" style="margin-top:28px">
              <h3>${icon('alert', { size: 17 })} Delete account</h3>
              <p>This permanently removes your profile, your quizzes and their session history. This cannot be undone.</p>
              <button class="btn btn-danger" type="button" id="delete-account">${icon('trash', {
                size: 16,
              })} Delete my account</button>
            </div>
          </div>
        </section>
      </div>
    </div>`;

  hydrateIcons(root);
  wirePasswordToggles(root);
  paintStorage();
  activateTab(location.hash.replace('#', '') || 'profile', { push: false });
}

function activateTab(tab, { push = true } = {}) {
  const allowed = ['profile', 'appearance', 'security', 'data'];
  const next = allowed.includes(tab) ? tab : 'profile';
  qsa('[data-tab]', root).forEach((button) => {
    const active = button.dataset.tab === next;
    button.classList.toggle('active', active);
    button.setAttribute('aria-current', active ? 'true' : 'false');
  });
  qsa('[data-panel]', root).forEach((panel) => {
    panel.classList.toggle('active', panel.dataset.panel === next);
  });
  if (push) history.replaceState(null, '', `#${next}`);
}

async function paintStorage() {
  if (!IS_LOCAL) return;
  const host = qs('#storage-used', root);
  if (!host) return;
  try {
    const info = await api.dev.storageInfo();
    host.textContent = `${formatNumber(info.kb)} KB`;
  } catch {
    host.textContent = 'Unavailable';
  }
}

function updateStrength() {
  const value = qs('#new-password', root)?.value || '';
  const score = passwordScore(value);
  const bars = qsa('#password-strength .password-strength-bars i', root);
  bars.forEach((bar, index) => {
    bar.className = index < score ? `on-${Math.max(1, score)}` : '';
  });
  const label = qs('#password-strength span', root);
  if (label) {
    label.textContent = value
      ? ['Too short', 'Weak', 'Fair', 'Good', 'Strong'][score] || 'Strong'
      : 'Use 8+ characters with a letter and a number.';
  }
}

function wireProfileForm() {
  const form = qs('#profile-form', root);
  if (!form) return;
  const bio = qs('#bio', root);
  bio?.addEventListener('input', () => {
    const count = qs('#bio-count', root);
    if (count) count.textContent = String(bio.value.length);
  });

  qs('#avatar-file', root)?.addEventListener('change', async (event) => {
    const file = event.target.files?.[0];
    if (!file) return;
    const error = validateImageFile(file);
    if (error) {
      toastError(error);
      event.target.value = '';
      return;
    }
    try {
      const dataUrl = await api.upload.avatar(file);
      state.pendingAvatar = dataUrl;
      paintAvatar();
      toastSuccess('Avatar ready — save your profile to apply it.');
    } catch (uploadError) {
      toastError(uploadError?.message || 'Could not read that image.');
    } finally {
      event.target.value = '';
    }
  });

  qs('[data-action="remove-avatar"]', root)?.addEventListener('click', () => {
    state.pendingAvatar = '';
    paintAvatar();
    toastSuccess('Avatar removed — save your profile to apply it.');
  });

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const button = qs('#profile-save', root);
    const name = qs('#display-name', root).value.trim();
    const bioValue = qs('#bio', root).value.trim();
    showFormAlert(qs('#profile-alert', root), '');
    if (name.length < 2 || name.length > 40) {
      showFormAlert(qs('#profile-alert', root), 'Display name must be between 2 and 40 characters.');
      return;
    }
    if (bioValue.length > 280) {
      showFormAlert(qs('#profile-alert', root), 'Bio must be 280 characters or fewer.');
      return;
    }
    const patch = { display_name: name, bio: bioValue };
    if (state.pendingAvatar !== undefined) patch.avatar_url = state.pendingAvatar;
    setButtonLoading(button, true, 'Saving…');
    try {
      const updated = await api.auth.updateProfile(patch);
      state.user = { ...state.user, ...updated };
      state.pendingAvatar = undefined;
      paintAvatar();
      window.MDLABS_SHELL?.refresh?.();
      showFormAlert(qs('#profile-alert', root), 'Profile saved.', { type: 'success' });
      toastSuccess('Profile updated.');
    } catch (error) {
      showFormAlert(qs('#profile-alert', root), error?.message || 'Could not save your profile.');
    } finally {
      setButtonLoading(button, false);
    }
  });
}

function wireAppearance() {
  qs('#theme-cards', root)?.addEventListener('click', async (event) => {
    const card = event.target.closest('[data-theme]');
    if (!card) return;
    const preference = card.dataset.theme;
    state.theme = preference;
    setThemePreference(preference);
    qsa('.theme-card', root).forEach((node) =>
      node.classList.toggle('active', node.dataset.theme === preference)
    );
    const note = qs('#theme-note', root);
    if (note) note.innerHTML = `Currently using the <strong>${escapeHtml(preference)}</strong> preference.`;
    try {
      const updated = await api.auth.updateProfile({ theme_preference: preference });
      state.user = { ...state.user, ...updated };
    } catch (error) {
      toastError(error?.message || 'Theme applied locally, but could not save the preference.');
    }
  });
}

function wireSecurity() {
  const form = qs('#password-form', root);
  if (!form) return;
  qs('#new-password', root)?.addEventListener('input', updateStrength);
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const alertHost = qs('#password-alert', root);
    const button = qs('#password-save', root);
    const current = qs('#current-password', root).value;
    const next = qs('#new-password', root).value;
    const confirm = qs('#confirm-password', root).value;
    showFormAlert(alertHost, '');
    if (!current) {
      showFormAlert(alertHost, 'Enter your current password.');
      return;
    }
    if (next.length < 8 || !/[A-Za-z]/.test(next) || !/[0-9]/.test(next)) {
      showFormAlert(alertHost, 'New password must be at least 8 characters and include a letter and a number.');
      return;
    }
    if (next !== confirm) {
      showFormAlert(alertHost, 'The new passwords do not match.');
      return;
    }
    if (next === current) {
      showFormAlert(alertHost, 'Choose a password that is different from your current one.');
      return;
    }
    setButtonLoading(button, true, 'Updating…');
    try {
      await api.auth.changePassword(current, next);
      form.reset();
      updateStrength();
      showFormAlert(alertHost, 'Password updated. Use it the next time you sign in.', { type: 'success' });
      toastSuccess('Password updated.');
    } catch (error) {
      showFormAlert(alertHost, error?.message || 'Could not update your password.');
    } finally {
      setButtonLoading(button, false);
    }
  });
}

function downloadJson(filename, payload) {
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

function wireData() {
  qs('#export-data', root)?.addEventListener('click', async (event) => {
    const button = event.currentTarget;
    setButtonLoading(button, true, 'Preparing…');
    try {
      const [profile, dashboard, quizzes, analytics, activity] = await Promise.all([
        api.profile.get(state.user.id),
        api.stats.dashboard(),
        api.quizzes.listMine(),
        api.analytics.user(),
        api.activity.feed(100),
      ]);
      downloadJson(`md-labs-quiz-export-${new Date().toISOString().slice(0, 10)}.json`, {
        exported_at: new Date().toISOString(),
        mode: IS_LOCAL ? 'local-development' : 'supabase',
        profile,
        dashboard,
        quizzes,
        analytics,
        activity,
      });
      toastSuccess('Your data export has been downloaded.');
    } catch (error) {
      toastError(error?.message || 'Could not build the data export.');
    } finally {
      setButtonLoading(button, false);
    }
  });

  qs('#reset-local', root)?.addEventListener('click', async () => {
    const confirmed = await confirmDialog({
      title: 'Reset all local data?',
      message:
        'This deletes every account, quiz, room and result stored in this browser and restores the demo workspace. This cannot be undone.',
      confirmText: 'Reset local data',
      danger: true,
    });
    if (!confirmed) return;
    try {
      await api.dev.resetLocalData();
      toastSuccess('Local data reset. Reloading the demo workspace…');
      setTimeout(() => window.location.replace('index.html'), 600);
    } catch (error) {
      toastError(error?.message || 'Could not reset local data.');
    }
  });

  qs('#delete-account', root)?.addEventListener('click', async () => {
    const confirmed = await confirmDialog({
      title: 'Delete your account?',
      message:
        'Your profile, quizzes and hosted session history will be permanently deleted. This cannot be undone.',
      confirmText: 'Delete account',
      danger: true,
    });
    if (!confirmed) return;
    try {
      await api.auth.deleteAccount();
      toastSuccess('Your account has been deleted.');
      setTimeout(() => window.location.replace('index.html'), 500);
    } catch (error) {
      toastError(error?.message || 'Could not delete your account.');
    }
  });
}

async function init() {
  await mountShell({ active: '' });
  const user = await requireAuth();
  if (!user) return;
  state.user = user;
  state.theme = storedTheme();
  render();

  root.addEventListener('click', (event) => {
    const button = event.target.closest('[data-tab]');
    if (button) activateTab(button.dataset.tab);
  });

  wireProfileForm();
  wireAppearance();
  wireSecurity();
  wireData();
}

init();
