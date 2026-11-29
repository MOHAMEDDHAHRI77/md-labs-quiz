/**
 * Local authentication — clearly labelled development mode.
 *
 * Passwords are still salted + PBKDF2-hashed with WebCrypto; sessions persist
 * in localStorage. Email verification and password-reset emails are written to
 * a local "outbox" that the UI exposes as a development tool. Production auth
 * is handled by Supabase Auth (see js/lib/api-supabase.js).
 */
import {
  readDb,
  updateDb,
  getAuthSession,
  setAuthSession,
  broadcastEvent,
  subscribeEvents,
} from './store.js';
import { DEMO_ACCOUNT } from '../data/seed.js';

const PBKDF2_ITERATIONS = 120_000;
const SESSION_DAYS = 30;
const VERIFY_TTL = 24 * 60 * 60 * 1000;
const RESET_TTL = 60 * 60 * 1000;

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

export class AuthError extends Error {
  constructor(message, code = 'AUTH_ERROR', extra = {}) {
    super(message);
    this.name = 'AuthError';
    this.code = code;
    Object.assign(this, extra);
  }
}

export function validateEmail(email) {
  return EMAIL_RE.test(String(email || '').trim());
}

export function validatePassword(password) {
  const value = String(password || '');
  if (value.length < 8) return 'Password must be at least 8 characters.';
  if (!/[A-Za-z]/.test(value)) return 'Password must include a letter.';
  if (!/[0-9]/.test(value)) return 'Password must include a number.';
  return '';
}

function randomHex(bytes = 24) {
  const data = new Uint8Array(bytes);
  crypto.getRandomValues(data);
  return [...data].map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function hashPassword(password, saltHex) {
  if (!globalThis.crypto?.subtle) {
    throw new AuthError(
      'Local authentication needs a secure context. Open the app through http://localhost (npm run dev) rather than a file:// URL.',
      'INSECURE_CONTEXT'
    );
  }
  const keyMaterial = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(password),
    'PBKDF2',
    false,
    ['deriveBits']
  );
  const bits = await crypto.subtle.deriveBits(
    {
      name: 'PBKDF2',
      salt: hexToBytes(saltHex),
      iterations: PBKDF2_ITERATIONS,
      hash: 'SHA-256',
    },
    keyMaterial,
    256
  );
  return bytesToHex(new Uint8Array(bits));
}

function hexToBytes(hex) {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i += 1) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}
function bytesToHex(bytes) {
  return [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export function publicProfile(user) {
  if (!user) return null;
  return {
    id: user.id,
    email: user.email,
    display_name: user.display_name,
    bio: user.bio || '',
    avatar_url: user.avatar_url || '',
    role: user.role || 'creator',
    theme_preference: user.theme_preference || 'system',
    email_verified: Boolean(user.email_verified),
    created_at: user.created_at,
    is_demo: Boolean(user.is_demo),
  };
}

export function getPublicUserById(id) {
  const db = readDb();
  return publicProfile(db.users.find((user) => user.id === id));
}

function addOutbox(db, message) {
  db.outbox.unshift({
    id: `mail_${randomHex(6)}`,
    created_at: new Date().toISOString(),
    ...message,
  });
  db.outbox = db.outbox.slice(0, 20);
}

function currentUserFromDb(db) {
  const session = getAuthSession();
  if (!session) return null;
  if (session.expiresAt && new Date(session.expiresAt).getTime() < Date.now()) {
    setAuthSession(null);
    return null;
  }
  return db.users.find((user) => user.id === session.userId) || null;
}

export async function getUser() {
  const db = readDb();
  return publicProfile(currentUserFromDb(db));
}

export function getRawUser() {
  const db = readDb();
  return currentUserFromDb(db);
}

export function isEmailVerified(email) {
  const user = readDb().users.find(
    (item) => item.email.toLowerCase() === String(email || '').trim().toLowerCase()
  );
  return Boolean(user?.email_verified);
}

export async function signUp({ email, password, displayName }) {
  const cleanEmail = String(email || '').trim().toLowerCase();
  const cleanName = String(displayName || '').trim();
  if (!cleanName || cleanName.length < 2) {
    throw new AuthError('Please enter a display name of at least 2 characters.', 'INVALID_NAME');
  }
  if (cleanName.length > 40) {
    throw new AuthError('Display name must be 40 characters or fewer.', 'INVALID_NAME');
  }
  if (!validateEmail(cleanEmail)) {
    throw new AuthError('Please enter a valid email address.', 'INVALID_EMAIL');
  }
  const passwordError = validatePassword(password);
  if (passwordError) throw new AuthError(passwordError, 'WEAK_PASSWORD');

  const db = readDb();
  if (db.users.some((user) => user.email.toLowerCase() === cleanEmail)) {
    throw new AuthError('An account with that email already exists. Try signing in instead.', 'EMAIL_TAKEN');
  }

  const salt = randomHex(16);
  const hash = await hashPassword(password, salt);
  const token = randomHex(24);
  const user = {
    id: `usr_${randomHex(8)}`,
    email: cleanEmail,
    display_name: cleanName,
    bio: '',
    avatar_url: '',
    role: 'creator',
    theme_preference: 'system',
    email_verified: false,
    password_salt: salt,
    password_hash: hash,
    verification_token: token,
    verification_expires_at: new Date(Date.now() + VERIFY_TTL).toISOString(),
    created_at: new Date().toISOString(),
  };

  await updateDb((draft) => {
    draft.users.push(user);
    addOutbox(draft, {
      to: cleanEmail,
      subject: 'Verify your MD LABS QUIZ email',
      kind: 'verify',
      link: `verify-email.html?token=${token}`,
      preview: 'Confirm your email address to activate your account.',
    });
  });

  return {
    user: publicProfile(user),
    needsVerification: true,
    devVerificationUrl: `verify-email.html?token=${token}`,
    message: 'Account created. Verify your email to sign in.',
  };
}

export async function resendVerification(email) {
  const cleanEmail = String(email || '').trim().toLowerCase();
  const db = readDb();
  const user = db.users.find((item) => item.email.toLowerCase() === cleanEmail);
  if (!user) return { sent: true };
  if (user.email_verified) return { sent: false, alreadyVerified: true };
  const token = randomHex(24);
  await updateDb((draft) => {
    const target = draft.users.find((item) => item.id === user.id);
    target.verification_token = token;
    target.verification_expires_at = new Date(Date.now() + VERIFY_TTL).toISOString();
    addOutbox(draft, {
      to: cleanEmail,
      subject: 'Your new MD LABS QUIZ verification link',
      kind: 'verify',
      link: `verify-email.html?token=${token}`,
      preview: 'Confirm your email address to activate your account.',
    });
  });
  return { sent: true, devVerificationUrl: `verify-email.html?token=${token}` };
}

export async function signIn({ email, password }) {
  const cleanEmail = String(email || '').trim().toLowerCase();
  const db = readDb();
  const user = db.users.find((item) => item.email.toLowerCase() === cleanEmail);
  if (!user || !user.password_hash) {
    throw new AuthError('Email or password is incorrect.', 'INVALID_CREDENTIALS');
  }
  const hash = await hashPassword(password, user.password_salt);
  if (hash !== user.password_hash) {
    throw new AuthError('Email or password is incorrect.', 'INVALID_CREDENTIALS');
  }
  if (!user.email_verified) {
    throw new AuthError(
      'Please verify your email address before signing in. You can resend the verification link below.',
      'EMAIL_NOT_VERIFIED',
      { email: user.email }
    );
  }
  setAuthSession({
    userId: user.id,
    createdAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + SESSION_DAYS * 86_400_000).toISOString(),
    mode: 'local',
  });
  return { user: publicProfile(user) };
}

export async function signInDemo() {
  return signIn({ email: DEMO_ACCOUNT.email, password: DEMO_ACCOUNT.password });
}

export async function signOut() {
  setAuthSession(null);
  broadcastEvent({ type: 'auth:changed' });
}

export async function verifyEmail(token) {
  const cleanToken = String(token || '').trim();
  if (!cleanToken) throw new AuthError('Verification link is missing a token.', 'INVALID_TOKEN');
  const db = readDb();
  const user = db.users.find((item) => item.verification_token === cleanToken);
  if (!user) throw new AuthError('This verification link is invalid or has already been used.', 'INVALID_TOKEN');
  if (user.verification_expires_at && new Date(user.verification_expires_at).getTime() < Date.now()) {
    throw new AuthError('This verification link has expired. Request a new one.', 'EXPIRED_TOKEN');
  }
  await updateDb((draft) => {
    const target = draft.users.find((item) => item.id === user.id);
    target.email_verified = true;
    target.verification_token = null;
    target.verification_expires_at = null;
  });
  setAuthSession({
    userId: user.id,
    createdAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + SESSION_DAYS * 86_400_000).toISOString(),
    mode: 'local',
  });
  return { user: publicProfile({ ...user, email_verified: true }) };
}

export async function requestPasswordReset(email) {
  const cleanEmail = String(email || '').trim().toLowerCase();
  if (!validateEmail(cleanEmail)) throw new AuthError('Enter a valid email address.', 'INVALID_EMAIL');
  const db = readDb();
  const user = db.users.find((item) => item.email.toLowerCase() === cleanEmail);
  if (user) {
    const token = randomHex(24);
    await updateDb((draft) => {
      const target = draft.users.find((item) => item.id === user.id);
      target.reset_token = token;
      target.reset_expires_at = new Date(Date.now() + RESET_TTL).toISOString();
      addOutbox(draft, {
        to: cleanEmail,
        subject: 'Reset your MD LABS QUIZ password',
        kind: 'reset',
        link: `reset-password.html?token=${token}`,
        preview: 'This link expires in 60 minutes.',
      });
    });
    return {
      sent: true,
      devResetUrl: `reset-password.html?token=${token}`,
      message: 'If an account exists for that email, a reset link has been sent.',
    };
  }
  return { sent: true, message: 'If an account exists for that email, a reset link has been sent.' };
}

export async function resetPassword(token, newPassword) {
  const passwordError = validatePassword(newPassword);
  if (passwordError) throw new AuthError(passwordError, 'WEAK_PASSWORD');
  const cleanToken = String(token || '').trim();
  const db = readDb();
  const user = db.users.find((item) => item.reset_token === cleanToken);
  if (!user) throw new AuthError('This reset link is invalid or has already been used.', 'INVALID_TOKEN');
  if (user.reset_expires_at && new Date(user.reset_expires_at).getTime() < Date.now()) {
    throw new AuthError('This reset link has expired. Request a new one.', 'EXPIRED_TOKEN');
  }
  const salt = randomHex(16);
  const hash = await hashPassword(newPassword, salt);
  await updateDb((draft) => {
    const target = draft.users.find((item) => item.id === user.id);
    target.password_salt = salt;
    target.password_hash = hash;
    target.reset_token = null;
    target.reset_expires_at = null;
    target.email_verified = true;
  });
  return { email: user.email };
}

export async function changePassword(currentPassword, newPassword) {
  const db = readDb();
  const user = currentUserFromDb(db);
  if (!user) throw new AuthError('You need to be signed in.', 'UNAUTHENTICATED');
  const passwordError = validatePassword(newPassword);
  if (passwordError) throw new AuthError(passwordError, 'WEAK_PASSWORD');
  const currentHash = await hashPassword(currentPassword, user.password_salt);
  if (currentHash !== user.password_hash) {
    throw new AuthError('Your current password is incorrect.', 'INVALID_CREDENTIALS');
  }
  const salt = randomHex(16);
  const hash = await hashPassword(newPassword, salt);
  await updateDb((draft) => {
    const target = draft.users.find((item) => item.id === user.id);
    target.password_salt = salt;
    target.password_hash = hash;
  });
  return true;
}

export async function updateProfile(patch) {
  const db = readDb();
  const user = currentUserFromDb(db);
  if (!user) throw new AuthError('You need to be signed in.', 'UNAUTHENTICATED');
  const updates = {};
  if ('display_name' in patch) {
    const name = String(patch.display_name || '').trim();
    if (name.length < 2 || name.length > 40) {
      throw new AuthError('Display name must be between 2 and 40 characters.', 'INVALID_NAME');
    }
    updates.display_name = name;
  }
  if ('bio' in patch) {
    const bio = String(patch.bio || '').trim();
    if (bio.length > 280) throw new AuthError('Bio must be 280 characters or fewer.', 'INVALID_BIO');
    updates.bio = bio;
  }
  if ('avatar_url' in patch) updates.avatar_url = String(patch.avatar_url || '').slice(0, 500_000);
  if ('theme_preference' in patch) {
    const theme = String(patch.theme_preference || 'system');
    if (!['light', 'dark', 'system'].includes(theme)) {
      throw new AuthError('Unknown theme preference.', 'INVALID_THEME');
    }
    updates.theme_preference = theme;
  }
  const updated = await updateDb((draft) => {
    const target = draft.users.find((item) => item.id === user.id);
    Object.assign(target, updates, { updated_at: new Date().toISOString() });
    return target;
  });
  return publicProfile(updated);
}

export async function deleteAccount() {
  const db = readDb();
  const user = currentUserFromDb(db);
  if (!user) throw new AuthError('You need to be signed in.', 'UNAUTHENTICATED');
  const ownedQuizIds = db.quizzes.filter((quiz) => quiz.owner_id === user.id).map((quiz) => quiz.id);
  await updateDb((draft) => {
    draft.users = draft.users.filter((item) => item.id !== user.id);
    draft.quizzes = draft.quizzes.filter((quiz) => !ownedQuizIds.includes(quiz.id));
    draft.questions = draft.questions.filter((question) => !ownedQuizIds.includes(question.quiz_id));
    const hostedRoomIds = draft.rooms.filter((room) => room.host_id === user.id).map((room) => room.id);
    draft.rooms = draft.rooms.filter((room) => !hostedRoomIds.includes(room.id));
    draft.participants = draft.participants.filter((p) => !hostedRoomIds.includes(p.room_id));
    const sessionIds = draft.sessions.filter((s) => s.host_id === user.id).map((s) => s.id);
    draft.sessions = draft.sessions.filter((s) => !sessionIds.includes(s.id));
    draft.session_questions = draft.session_questions.filter((sq) => !sessionIds.includes(sq.session_id));
    draft.answers = draft.answers.filter((a) => !sessionIds.includes(a.session_id));
    draft.results = draft.results.filter((r) => !sessionIds.includes(r.session_id));
    draft.activity = draft.activity.filter((a) => a.user_id !== user.id);
  });
  setAuthSession(null);
  return true;
}

export function getOutbox() {
  return readDb().outbox.slice(0, 10);
}

export function onAuthChange(handler) {
  return subscribeEvents((event) => {
    if (event.type === 'auth:changed') handler();
  });
}
