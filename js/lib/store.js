/**
 * Local development store.
 *
 * Persists a small relational database in localStorage and broadcasts change
 * events to other tabs with BroadcastChannel. This is ONLY the fallback used
 * when Supabase credentials are absent — the UI labels it "Local development
 * mode" everywhere. Production multiplayer runs on Supabase Realtime + Postgres.
 */
import { buildSeed } from '../data/seed.js';

const DB_KEY = 'mdlabs:db:v1';
const AUTH_KEY = 'mdlabs:auth:v1';
const SEED_VERSION = 3;
const CHANNEL_NAME = 'mdlabs:events';

const listeners = new Set();
let channel = null;

try {
  channel = new BroadcastChannel(CHANNEL_NAME);
  channel.onmessage = (event) => {
    if (event.data?.type === 'db:changed') emit(event.data, false);
  };
} catch {
  channel = null;
}

if (typeof window !== 'undefined') {
  window.addEventListener('storage', (event) => {
    if (event.key === DB_KEY && event.newValue) {
      emit({ type: 'db:changed', roomId: null, source: 'storage' }, false);
    }
    if (event.key === AUTH_KEY) {
      emit({ type: 'auth:changed', source: 'storage' }, false);
    }
  });
}

function emit(payload, broadcast = true) {
  if (broadcast) {
    try {
      channel?.postMessage(payload);
    } catch {
      /* channel closed — same-tab listeners still work */
    }
  }
  for (const listener of listeners) {
    try {
      listener(payload);
    } catch (error) {
      console.error('[MD LABS] realtime listener failed', error);
    }
  }
}

export function subscribeEvents(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function broadcastEvent(payload) {
  emit(payload, true);
}

export function emptyDb() {
  return {
    seed_version: SEED_VERSION,
    users: [],
    quizzes: [],
    questions: [],
    rooms: [],
    participants: [],
    teams: [],
    sessions: [],
    session_questions: [],
    answers: [],
    results: [],
    activity: [],
    templates: [],
    outbox: [],
  };
}

export function readDb() {
  if (typeof localStorage === 'undefined') return emptyDb();
  const raw = localStorage.getItem(DB_KEY);
  if (!raw) {
    const seeded = buildSeed(emptyDb());
    localStorage.setItem(DB_KEY, JSON.stringify(seeded));
    return seeded;
  }
  try {
    const db = JSON.parse(raw);
    if (!db || typeof db !== 'object') throw new Error('Corrupt local database');
    for (const key of Object.keys(emptyDb())) if (!(key in db)) db[key] = emptyDb()[key];
    return db;
  } catch (error) {
    console.error('[MD LABS] local database was unreadable, reseeding.', error);
    const seeded = buildSeed(emptyDb());
    localStorage.setItem(DB_KEY, JSON.stringify(seeded));
    return seeded;
  }
}

export function writeDb(db, meta = {}) {
  db.updated_at = new Date().toISOString();
  try {
    localStorage.setItem(DB_KEY, JSON.stringify(db));
  } catch (error) {
    if (error?.name === 'QuotaExceededError') {
      throw new Error(
        'Local browser storage is full. Remove large images from quizzes or reset local data in Settings.'
      );
    }
    throw error;
  }
  emit({ type: 'db:changed', at: Date.now(), ...meta });
  return db;
}

const DB_LOCK = 'mdlabs:db:lock';

/**
 * Apply a read-modify-write transaction to the local database.
 *
 * Several tabs can answer the same question at the same moment. Without
 * serialisation each tab would read the same snapshot and the last write would
 * silently drop the other answers. The Web Locks API gives us one exclusive
 * writer per origin, and the lock is released even if the mutator throws.
 */
export async function updateDb(mutator, meta = {}) {
  const run = () => {
    const db = readDb();
    const result = mutator(db);
    writeDb(db, meta);
    return result;
  };

  if (typeof navigator !== 'undefined' && navigator.locks?.request) {
    return navigator.locks.request(DB_LOCK, { mode: 'exclusive' }, run);
  }

  // Fallback for browsers without Web Locks: serialise inside this tab.
  return run();
}

export function resetDb() {
  localStorage.removeItem(DB_KEY);
  const db = readDb();
  emit({ type: 'db:reset' });
  return db;
}

export function getAuthSession() {
  try {
    const raw = localStorage.getItem(AUTH_KEY);
    if (!raw) return null;
    const session = JSON.parse(raw);
    if (!session?.userId) return null;
    return session;
  } catch {
    return null;
  }
}

export function setAuthSession(session) {
  if (session) localStorage.setItem(AUTH_KEY, JSON.stringify(session));
  else localStorage.removeItem(AUTH_KEY);
  emit({ type: 'auth:changed' });
}

export function notifyAuthChanged() {
  emit({ type: 'auth:changed' });
}

export const LOCAL_KEYS = { DB_KEY, AUTH_KEY };
