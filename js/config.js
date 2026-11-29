/**
 * MD LABS QUIZ — runtime configuration.
 *
 * LOCAL DEVELOPMENT MODE (default)
 *   With no Supabase credentials the app runs fully against a labelled local
 *   backend (localStorage + BroadcastChannel) so every feature can be exercised
 *   on one machine / across tabs. It is clearly marked in the UI.
 *
 * SUPABASE MODE
 *   Fill in the public project values below (or set window.MDLABS_CONFIG before
 *   this module loads). The anon key is safe to expose; the service-role key is
 *   NEVER used in the browser. Deploy `supabase/migrations` and the Edge
 *   Functions, then set SITE_URL for QR invitation links.
 */
import { GENERATED } from './config.generated.js';

/**
 * Vite replaces `import.meta.env` at build time. This project has no bundler,
 * so the object is normally undefined and the generated/window config is used.
 * Supporting it here means the same source works if the app is ever bundled.
 */
const buildEnv = (() => {
  try {
    return import.meta.env || {};
  } catch {
    return {};
  }
})();

const runtime =
  (typeof window !== 'undefined' && window.MDLABS_CONFIG) ||
  GENERATED ||
  {};

const SUPABASE_URL = String(
  buildEnv.VITE_SUPABASE_URL || runtime.SUPABASE_URL || ''
).trim();
const SUPABASE_ANON_KEY = String(
  buildEnv.VITE_SUPABASE_ANON_KEY ||
    buildEnv.VITE_SUPABASE_PUBLISHABLE_KEY ||
    runtime.SUPABASE_ANON_KEY ||
    ''
).trim();

/** Anon keys are long JWTs; newer publishable keys use the sb_publishable_ prefix. */
function isPublicKey(key) {
  if (!key || /^sb_secret_/i.test(key)) return false;
  return key.startsWith('sb_publishable_') ? key.length > 30 : key.length > 40;
}

const looksValid =
  /^https:\/\/[a-z0-9-]+\.supabase\.co\/?$/i.test(SUPABASE_URL) &&
  isPublicKey(SUPABASE_ANON_KEY);

const fallbackOrigin =
  typeof window !== 'undefined' && window.location.origin.startsWith('http')
    ? window.location.origin
    : 'http://localhost:5173';

export const CONFIG = Object.freeze({
  APP_NAME: 'MD LABS QUIZ',
  SUPABASE_URL: SUPABASE_URL.replace(/\/$/, ''),
  SUPABASE_ANON_KEY,
  SUPABASE_SDK_URL:
    runtime.SUPABASE_SDK_URL ||
    'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm',
  SITE_URL: String(
    buildEnv.VITE_SITE_URL || runtime.SITE_URL || fallbackOrigin
  ).replace(/\/$/, ''),
  MODE: looksValid ? 'supabase' : 'local',
  /** Shown in the UI so local mode is never mistaken for production multiplayer. */
  MODE_LABEL: looksValid ? 'Supabase connected' : 'Local development mode',
  IS_LOCAL: !looksValid,
  VERSION: '1.0.0',
  STORAGE_BUCKET: 'quiz-assets',
  AVATAR_BUCKET: 'avatars',
  MAX_UPLOAD_BYTES: 2 * 1024 * 1024,
  ROOM_CODE_LENGTH: 6,
  REVEAL_MS: 5500,
});

export function invitationUrl(code) {
  const base = CONFIG.SITE_URL || fallbackOrigin;
  return `${base}/join.html?code=${encodeURIComponent(code)}`;
}
