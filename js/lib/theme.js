/** Theme switcher with persistence + system preference support. */
const KEY = 'mdlabs:theme';
const media = window.matchMedia?.('(prefers-color-scheme: dark)');

export function storedTheme() {
  try {
    const value = localStorage.getItem(KEY);
    return ['light', 'dark', 'system'].includes(value) ? value : 'system';
  } catch {
    return 'system';
  }
}

export function resolveTheme(preference = storedTheme()) {
  if (preference === 'system') return media?.matches ? 'dark' : 'light';
  return preference === 'dark' ? 'dark' : 'light';
}

export function applyTheme(preference = storedTheme(), { persist = true } = {}) {
  const resolved = resolveTheme(preference);
  document.documentElement.dataset.theme = resolved;
  document.documentElement.dataset.themePreference = preference;
  document.documentElement.style.colorScheme = resolved;
  if (persist) {
    try {
      localStorage.setItem(KEY, preference);
    } catch {
      /* storage disabled — theme still applies for this page */
    }
  }
  document.dispatchEvent(new CustomEvent('mdlabs:theme', { detail: { preference, resolved } }));
  return resolved;
}

export function setThemePreference(preference) {
  const clean = ['light', 'dark', 'system'].includes(preference) ? preference : 'system';
  return applyTheme(clean);
}

export function toggleTheme() {
  const current = resolveTheme();
  return applyTheme(current === 'dark' ? 'light' : 'dark');
}

export function initTheme() {
  applyTheme(storedTheme(), { persist: false });
  media?.addEventListener?.('change', () => {
    if (storedTheme() === 'system') applyTheme('system', { persist: false });
  });
  document.addEventListener('mdlabs:theme', syncToggleIcons);
  syncToggleIcons();
}

export function syncToggleIcons() {
  const resolved = resolveTheme();
  document.querySelectorAll('[data-theme-toggle]').forEach((button) => {
    button.setAttribute('aria-label', resolved === 'dark' ? 'Switch to light theme' : 'Switch to dark theme');
    button.setAttribute('title', resolved === 'dark' ? 'Light theme' : 'Dark theme');
    button.dataset.resolvedTheme = resolved;
    const sun = button.querySelector('[data-icon-sun], .theme-icon-sun');
    const moon = button.querySelector('[data-icon-moon], .theme-icon-moon');
    if (sun) sun.classList.toggle('hidden', resolved === 'dark');
    if (moon) moon.classList.toggle('hidden', resolved !== 'dark');
  });
}

export function wireThemeToggle(button) {
  if (!button) return;
  button.addEventListener('click', () => {
    toggleTheme();
    syncToggleIcons();
  });
  syncToggleIcons();
}

// Apply immediately on import so there is no flash before shell mounts.
if (typeof document !== 'undefined') applyTheme(storedTheme(), { persist: false });
