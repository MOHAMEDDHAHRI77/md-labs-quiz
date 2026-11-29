/** Shared site header/footer, auth-aware navigation and theme controls. */
import { api, IS_LOCAL, MODE_LABEL } from '../lib/api.js';
import { CONFIG } from '../config.js';
import { icon } from './icons.js';
import { avatarHtml } from './components.js';
import { initTheme, wireThemeToggle, applyTheme, storedTheme } from '../lib/theme.js';
import { toast, toastError } from '../lib/toast.js';
import { qs } from '../lib/dom.js';

const NAV = [
  { label: 'Home', href: 'index.html', icon: 'home', key: 'home' },
  { label: 'Explore', href: 'explore.html', icon: 'compass', key: 'explore' },
  { label: 'Dashboard', href: 'dashboard.html', icon: 'grid', key: 'dashboard', auth: true },
  { label: 'Create', href: 'builder.html', icon: 'plus', key: 'builder', auth: true },
];

let currentUser = null;
let authUnsubscribe = null;
let mounted = false;
let outsideClickBound = false;

function brandMarkup() {
  return `
    <a class="brand" href="index.html" aria-label="MD LABS QUIZ home">
      <span class="brand-mark">
        <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <path d="M5 4h11a3 3 0 0 1 3 3v5a3 3 0 0 1-3 3h-5l-4 3v-3H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2Z" fill="currentColor"/>
          <path d="M9 8.2h6M9 11.4h4" stroke="#6c4cf1" stroke-width="1.7" stroke-linecap="round"/>
          <circle cx="18.4" cy="17.6" r="3.4" fill="#ffc857"/>
          <path d="m16.9 17.6 1 1 1.7-1.8" stroke="#5a3d00" stroke-width="1.2" fill="none" stroke-linecap="round"/>
        </svg>
      </span>
      <span class="brand-text">
        <span class="brand-name">MD LABS <span class="accent">QUIZ</span></span>
        <span class="brand-tag">Play · Learn · Win</span>
      </span>
    </a>`;
}

function navMarkup(active, mobile = false) {
  return NAV.filter((item) => !item.auth || currentUser)
    .map(
      (item) => `<a class="nav-link ${active === item.key ? 'active' : ''}" href="${item.href}" ${
        active === item.key ? 'aria-current="page"' : ''
      }>${icon(item.icon, { size: mobile ? 19 : 17 })}<span>${item.label}</span></a>`
    )
    .join('');
}

function themeButton() {
  return `<button class="theme-toggle" type="button" data-theme-toggle aria-label="Toggle theme" title="Toggle theme">
    ${icon('sun', { size: 18, className: 'theme-icon-sun' })}
    ${icon('moon', { size: 18, className: 'theme-icon-moon' })}
  </button>`;
}

function userMarkup() {
  if (!currentUser) {
    return `
      <a class="btn btn-ghost btn-sm header-signin" href="login.html">Sign in</a>
      <a class="btn btn-primary btn-sm header-signup" href="signup.html">Get started ${icon('arrow-right', { size: 15 })}</a>`;
  }
  return `
    <div class="dropdown header-user-wrap">
      <button class="header-user" type="button" data-user-menu aria-haspopup="menu" aria-expanded="false" aria-label="Open account menu">
        <span class="user-meta">
          <span class="user-name">${escape(currentUser.display_name)}</span>
          <span class="user-role">Creator</span>
        </span>
        ${avatarHtml(currentUser.display_name, currentUser.avatar_url, '')}
        ${icon('chevron-down', { size: 15 })}
      </button>
      <div class="dropdown-menu" role="menu">
        <div class="dropdown-head">
          <strong>${escape(currentUser.display_name)}</strong>
          <span>${escape(currentUser.email || '')}</span>
        </div>
        <div class="dropdown-sep"></div>
        <a class="dropdown-item" role="menuitem" href="dashboard.html">${icon('grid', { size: 17 })} Dashboard</a>
        <a class="dropdown-item" role="menuitem" href="profile.html">${icon('user', { size: 17 })} Profile</a>
        <a class="dropdown-item" role="menuitem" href="analytics.html">${icon('chart-line', { size: 17 })} Analytics</a>
        <a class="dropdown-item" role="menuitem" href="settings.html">${icon('settings', { size: 17 })} Settings</a>
        <div class="dropdown-sep"></div>
        <button class="dropdown-item danger" type="button" role="menuitem" data-logout>${icon('logout', { size: 17 })} Sign out</button>
      </div>
    </div>`;
}

function headerMarkup(active) {
  return `
    <div class="container header-inner">
      ${brandMarkup()}
      <nav class="main-nav" aria-label="Main navigation">${navMarkup(active)}</nav>
      <div class="header-actions">
        <a class="btn btn-outline btn-sm btn-join-header" href="join.html">${icon('play', { size: 15 })} Join game</a>
        ${themeButton()}
        <span class="header-divider" aria-hidden="true"></span>
        ${userMarkup()}
        <button class="menu-toggle" type="button" aria-label="Open menu" aria-expanded="false" aria-controls="mobile-nav" data-menu-toggle>
          ${icon('menu', { size: 20 })}
        </button>
      </div>
    </div>
    <nav class="mobile-nav" id="mobile-nav" aria-label="Mobile navigation">
      ${navMarkup(active, true)}
      <a class="nav-link" href="join.html">${icon('play', { size: 19 })}<span>Join a game</span></a>
      <a class="nav-link" href="host.html">${icon('qr', { size: 19 })}<span>Host a quiz</span></a>
      <div class="mobile-actions">
        ${
          currentUser
            ? `<div class="mobile-user">
                ${avatarHtml(currentUser.display_name, currentUser.avatar_url, 'avatar-sm')}
                <div><strong>${escape(currentUser.display_name)}</strong><br><span class="text-xs text-muted">${escape(currentUser.email || '')}</span></div>
              </div>
              <a class="btn btn-outline btn-block" href="profile.html">${icon('user', { size: 17 })} Profile</a>
              <a class="btn btn-outline btn-block" href="settings.html">${icon('settings', { size: 17 })} Settings</a>
              <button class="btn btn-ghost btn-block" type="button" data-logout>${icon('logout', { size: 17 })} Sign out</button>`
            : `<a class="btn btn-outline btn-block" href="login.html">Sign in</a>
               <a class="btn btn-primary btn-block" href="signup.html">Create free account</a>`
        }
      </div>
    </nav>`;
}

function footerMarkup() {
  return `
    <div class="container">
      <div class="footer-top">
        <div class="footer-brand">
          ${brandMarkup()}
          <p>A bright, real-time quiz arena for classrooms, teams, friends and anyone who likes learning with a scoreboard.</p>
          <span class="footer-badge">${icon('sparkles', { size: 13 })} Built for live multiplayer</span>
        </div>
        <div class="footer-col">
          <h3>Product</h3>
          <ul>
            <li><a href="index.html#features">Features</a></li>
            <li><a href="explore.html">Explore quizzes</a></li>
            <li><a href="builder.html">Quiz builder</a></li>
            <li><a href="host.html">Host a game</a></li>
          </ul>
        </div>
        <div class="footer-col">
          <h3>Play</h3>
          <ul>
            <li><a href="join.html">Join with a code</a></li>
            <li><a href="index.html#how-it-works">How it works</a></li>
            <li><a href="index.html#multiplayer">Multiplayer</a></li>
            <li><a href="dashboard.html">Your dashboard</a></li>
          </ul>
        </div>
        <div class="footer-col footer-join">
          <h3>Got a room code?</h3>
          <p>Jump straight into the lobby from any device.</p>
          <form class="input-group" data-footer-join novalidate>
            <label class="sr-only" for="footer-code">Room code</label>
            <input class="input" id="footer-code" name="code" placeholder="e.g. Q7M4KP" maxlength="8" autocomplete="off" spellcheck="false" />
            <button class="btn btn-yellow" type="submit">Join</button>
          </form>
        </div>
      </div>
      <div class="footer-bottom">
        <span>© <span data-year>${new Date().getFullYear()}</span> MD LABS QUIZ. Crafted for curious minds.</span>
        <span class="legal-links">
          <a href="setup.html">Supabase setup</a>
          <a href="README.md">README</a>
          <a href="docs/TESTING.md">Testing checklist</a>
        </span>
        <span class="footer-mode ${IS_LOCAL ? '' : 'supabase'}" title="Current data backend">
          ${MODE_LABEL}
        </span>
      </div>
    </div>`;
}

function escape(value) {
  return String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function renderModeBanner(container) {
  if (!IS_LOCAL) return;
  const dismissed = sessionStorage.getItem('mdlabs:mode-banner-dismissed');
  if (dismissed === '1') return;
  const banner = document.createElement('div');
  banner.className = 'mode-banner';
  banner.innerHTML = `
    <div class="container mode-banner-inner">
      <span class="mode-banner-icon">${icon('info', { size: 16 })}</span>
      <p><strong>Local development mode.</strong> Accounts, quizzes and live games are stored in this browser only. Cross-device multiplayer switches on when Supabase is connected.</p>
      <a class="mode-banner-link" href="setup.html">Connect Supabase</a>
      <button class="mode-banner-close" type="button" aria-label="Dismiss development mode notice">${icon('x', { size: 15 })}</button>
    </div>`;
  banner.querySelector('.mode-banner-close').addEventListener('click', () => {
    sessionStorage.setItem('mdlabs:mode-banner-dismissed', '1');
    banner.remove();
  });
  container.after(banner);
}

function wireHeader(active) {
  const header = document.getElementById('site-header');
  const user = currentUser;

  header.querySelectorAll('[data-theme-toggle]').forEach(wireThemeToggle);

  const menuToggle = header.querySelector('[data-menu-toggle]');
  const mobileNav = header.querySelector('.mobile-nav');
  menuToggle?.addEventListener('click', () => {
    const open = mobileNav.classList.toggle('open');
    menuToggle.setAttribute('aria-expanded', String(open));
    menuToggle.innerHTML = icon(open ? 'x' : 'menu', { size: 20 });
  });

  const userButton = header.querySelector('[data-user-menu]');
  const dropdown = header.querySelector('.header-user-wrap');
  userButton?.addEventListener('click', (event) => {
    event.stopPropagation();
    const open = dropdown.classList.toggle('open');
    userButton.setAttribute('aria-expanded', String(open));
  });
  // Bind the outside-click handler once; header re-renders would otherwise stack listeners.
  if (!outsideClickBound) {
    outsideClickBound = true;
    document.addEventListener('click', (event) => {
      document.querySelectorAll('.header-user-wrap.open').forEach((wrap) => {
        if (!wrap.contains(event.target)) {
          wrap.classList.remove('open');
          wrap.querySelector('[data-user-menu]')?.setAttribute('aria-expanded', 'false');
        }
      });
    });
  }

  header.querySelectorAll('[data-logout]').forEach((button) => {
    button.addEventListener('click', async () => {
      try {
        await api.auth.signOut();
        toast('Signed out', { type: 'success', title: 'See you soon' });
        setTimeout(() => {
          window.location.href = 'index.html';
        }, 350);
      } catch (error) {
        toastError(error.message || 'Could not sign out.');
      }
    });
  });

  // Keep the user menu keyboard accessible.
  userButton?.addEventListener('keydown', (event) => {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      dropdown?.classList.add('open');
      dropdown?.querySelector('.dropdown-item')?.focus();
    }
  });
  void user;
  void active;
}

async function refreshAuthUi(active) {
  try {
    const user = await api.auth.getUser();
    currentUser = user;
    if (user && storedTheme() === 'system' && user.theme_preference && user.theme_preference !== 'system') {
      // Respect the saved profile preference when no explicit local choice exists.
      const local = localStorage.getItem('mdlabs:theme');
      if (!local) applyTheme(user.theme_preference, { persist: false });
    }
  } catch (error) {
    console.warn('[MD LABS] could not read auth state', error);
    currentUser = null;
  }
  const header = document.getElementById('site-header');
  if (header) {
    header.innerHTML = headerMarkup(active);
    wireHeader(active);
  }
  document.querySelectorAll('[data-auth-only]').forEach((node) => {
    node.classList.toggle('hidden', !currentUser);
  });
  document.querySelectorAll('[data-guest-only]').forEach((node) => {
    node.classList.toggle('hidden', Boolean(currentUser));
  });
}

function wireFooter() {
  const footer = document.getElementById('site-footer');
  if (!footer) return;
  footer.innerHTML = footerMarkup();
  const year = footer.querySelector('[data-year]');
  if (year) year.textContent = String(new Date().getFullYear());
  const form = footer.querySelector('[data-footer-join]');
  form?.addEventListener('submit', (event) => {
    event.preventDefault();
    const input = form.querySelector('input[name="code"]');
    const code = String(input.value || '').trim().toUpperCase();
    if (!/^[A-Z0-9]{4,8}$/.test(code)) {
      input.classList.add('is-invalid');
      input.focus();
      toast('Enter the room code shown on the host screen.', { type: 'warn' });
      return;
    }
    window.location.href = `join.html?code=${encodeURIComponent(code)}`;
  });
}

export async function mountShell({ active = '' } = {}) {
  if (mounted) return;
  mounted = true;
  initTheme();
  const header = document.getElementById('site-header');
  if (header) {
    header.className = 'site-header';
    header.innerHTML = headerMarkup(active);
    wireHeader(active);
    renderModeBanner(header);
    const onScroll = () => header.classList.toggle('scrolled', window.scrollY > 8);
    window.addEventListener('scroll', onScroll, { passive: true });
    onScroll();
  }
  wireFooter();
  // Local-mode-only affordances (demo account, development links) never show
  // when a real Supabase project is connected.
  if (!IS_LOCAL) {
    document.querySelectorAll('[data-local-only]').forEach((node) => node.classList.add('hidden'));
  }
  await refreshAuthUi(active);
  try {
    const unsubscribe = await api.auth.onAuthChange(() => refreshAuthUi(active));
    if (typeof unsubscribe === 'function') authUnsubscribe = unsubscribe;
  } catch {
    /* realtime auth listener is optional */
  }
  window.addEventListener('beforeunload', () => {
    try {
      authUnsubscribe?.();
    } catch {
      /* ignore */
    }
  });
  // Expose a tiny API for pages that need to refresh nav after profile edits.
  window.MDLABS_SHELL = { refresh: () => refreshAuthUi(active) };
}

export function getUser() {
  return currentUser;
}

export function renderLoading(container, label = 'Loading…') {
  container.innerHTML = `<div class="loading-block"><span class="spinner spinner-lg"></span><span>${escape(label)}</span></div>`;
}

export { escape };
