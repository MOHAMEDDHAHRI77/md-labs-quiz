/** Page guards for authenticated routes. */
import { api } from './api.js';

export function safeNext(value, fallback = 'dashboard.html') {
  const next = String(value || '').trim();
  if (!next) return fallback;
  // Only allow same-site relative HTML destinations.
  if (/^https?:/i.test(next) || next.startsWith('//') || next.includes('..')) return fallback;
  if (!/^[a-z0-9-]+\.html(\?[^\s]*)?$/i.test(next)) return fallback;
  return next;
}

/** Redirect guests to login, preserving a safe return path. */
export async function requireAuth() {
  const user = await api.auth.getUser();
  if (!user) {
    const here = `${window.location.pathname.split('/').pop() || 'dashboard.html'}${window.location.search}`;
    window.location.replace(`login.html?next=${encodeURIComponent(safeNext(here))}`);
    return null;
  }
  return user;
}

export async function redirectIfAuthed(target = 'dashboard.html') {
  const user = await api.auth.getUser();
  if (user) {
    window.location.replace(target);
    return true;
  }
  return false;
}

export function showAuthError(error, fallback = 'Something went wrong. Please try again.') {
  return error?.message || fallback;
}
