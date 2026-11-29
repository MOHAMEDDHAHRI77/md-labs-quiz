/**
 * Shared Supabase browser client.
 *
 * This project has no bundler: the browser loads this ES module directly, so
 * the client is built on the vendored `@supabase/supabase-js` ESM bundle.
 * Credentials come from the public app configuration:
 *
 *   1. `VITE_SUPABASE_URL` / `VITE_SUPABASE_ANON_KEY` when a bundler injects
 *      `import.meta.env` (see js/config.js),
 *   2. `window.MDLABS_CONFIG`,
 *   3. `js/config.generated.js`, written by `npm run env:write` from `.env` or
 *      `.env.local`.
 *
 * Only the anon / publishable key ever reaches this file. The service-role /
 * secret key must stay in server-side environment variables.
 */
import { createClient } from '../vendor/supabase.mjs';
import { CONFIG } from '../config.js';

const url = String(CONFIG.SUPABASE_URL || '').trim().replace(/\/$/, '');
const anonKey = String(CONFIG.SUPABASE_ANON_KEY || '').trim();

export const isSupabaseConfigured =
  /^https:\/\/[a-z0-9-]+\.supabase\.co$/i.test(url) &&
  !/^sb_secret_/i.test(anonKey) &&
  (anonKey.startsWith('sb_publishable_') ? anonKey.length > 30 : anonKey.length > 40);

let client = null;

/** Lazily create (and reuse) the browser client. */
export function getSupabaseClient() {
  if (!isSupabaseConfigured) {
    throw new Error(
      'Supabase is not configured. Fill VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY in .env.local (or SUPABASE_URL / SUPABASE_ANON_KEY in .env), then run `npm run env:write`.'
    );
  }
  if (!client) {
    client = createClient(url, anonKey, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: true,
        storageKey: 'mdlabs:supabase:auth',
      },
      realtime: { params: { eventsPerSecond: 10 } },
      global: { headers: { 'x-application-name': 'md-labs-quiz' } },
    });
  }
  return client;
}

/** Ready-to-use singleton in Supabase mode; null in Local Development Mode. */
export const supabase = isSupabaseConfigured ? getSupabaseClient() : null;

/** Public project URL, or an empty string in Local Development Mode. */
export const SUPABASE_PROJECT_URL = isSupabaseConfigured ? url : '';
