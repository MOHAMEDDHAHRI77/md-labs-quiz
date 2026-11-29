/**
 * Unified API facade.
 *
 * Local Development Mode → js/lib/backend-local.js (fully functional fallback)
 * Supabase Mode         → js/lib/backend-supabase.js (Auth, Postgres, Realtime,
 *                          Storage and Edge Functions)
 *
 * Pages only ever import this module. The chosen mode is shown in the UI.
 */
import { CONFIG } from '../config.js';

let implementation = null;
let loading = null;

export async function getBackend() {
  if (implementation) return implementation;
  if (!loading) {
    loading = (async () => {
      if (CONFIG.IS_LOCAL) {
        const { backend } = await import('./backend-local.js');
        implementation = backend;
      } else {
        const { backend } = await import('./backend-supabase.js');
        implementation = backend;
      }
      return implementation;
    })();
  }
  return loading;
}

export const IS_LOCAL = CONFIG.IS_LOCAL;
export const MODE = CONFIG.MODE;
export const MODE_LABEL = CONFIG.MODE_LABEL;

const NAMESPACES = [
  'auth',
  'quizzes',
  'stats',
  'profile',
  'analytics',
  'activity',
  'notifications',
  'templates',
  'rooms',
  'solo',
  'results',
  'upload',
  'dev',
];

/** Proxy that lazily binds every method to the selected backend. */
export const api = new Proxy(
  {},
  {
    get(_target, namespace) {
      if (!NAMESPACES.includes(namespace)) return undefined;
      return new Proxy(
        {},
        {
          get(_t, method) {
            return async (...args) => {
              const backend = await getBackend();
              const group = backend[namespace];
              if (!group || typeof group[method] !== 'function') {
                throw new Error(`[MD LABS] ${String(namespace)}.${String(method)} is not available.`);
              }
              return group[method](...args);
            };
          },
          has(_t, method) {
            return Boolean(implementation?.[namespace]?.[method]);
          },
        }
      );
    },
  }
);

/** Resolve mode before pages mount. */
export async function ready() {
  return getBackend();
}
