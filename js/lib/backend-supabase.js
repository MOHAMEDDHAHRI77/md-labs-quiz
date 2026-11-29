/**
 * Supabase backend adapter.
 *
 * Auth            → Supabase Auth
 * Data            → Postgres RPCs (see supabase/migrations)
 * Live rooms      → Postgres RPC state + Realtime `rooms` change signal + polling
 * Uploads         → Supabase Storage (`quiz-assets`, `avatars`)
 * Account removal → `delete-account` Edge Function (service role)
 *
 * Authoritative game rules (timers, scoring, duplicate answers, host checks)
 * live in Postgres, never in this file or in page code.
 */
import { getSupabaseClient } from './supabase.js';
import { CONFIG } from '../config.js';
import { compressImage, fileToAvatar } from './media.js';
import { validateEmail, validatePassword, publicProfile } from './auth-local.js';

const EMAIL_REDIRECT_VERIFY = `${CONFIG.SITE_URL}/verify-email.html`;
const EMAIL_REDIRECT_RESET = `${CONFIG.SITE_URL}/reset-password.html`;

function sb() {
  return getSupabaseClient();
}

/* ══════════════════════════════════════════════════════════════
   Errors
   ══════════════════════════════════════════════════════════════ */

function apiError(message, code = 'API_ERROR') {
  const error = new Error(message);
  error.code = code;
  return error;
}

const MESSAGE_CODES = [
  [/invalid login credentials/i, 'INVALID_CREDENTIALS'],
  [/email not confirmed/i, 'EMAIL_NOT_VERIFIED'],
  [/user already registered|already been registered|already exists/i, 'EMAIL_TAKEN'],
  [/that room code does not match/i, 'ROOM_NOT_FOUND'],
  [/you are hosting this room/i, 'IS_HOST'],
  [/you are not in this room/i, 'NOT_IN_ROOM'],
  [/participant session is invalid/i, 'INVALID_PARTICIPANT'],
  [/game is paused/i, 'PAUSED'],
  [/question has already closed/i, 'QUESTION_CLOSED'],
  [/time is up for this question/i, 'LATE_ANSWER'],
  [/already started/i, 'ROOM_STARTED'],
  [/already ended/i, 'ROOM_ENDED'],
  [/publish the quiz/i, 'QUIZ_DRAFT'],
  [/no questions/i, 'QUIZ_EMPTY'],
  [/at least one player/i, 'NO_PLAYERS'],
  [/link is invalid|invalid or has already been used/i, 'INVALID_TOKEN'],
  [/expired/i, 'EXPIRED_TOKEN'],
  [/rate limit|too many requests/i, 'RATE_LIMIT'],
  [/password should be at least|weak password/i, 'WEAK_PASSWORD'],
  [/only the|permission|creator can|host can/i, 'FORBIDDEN'],
  [/private or not published|not available for practice/i, 'NOT_FOUND'],
];

function mapError(error, fallback = 'Something went wrong. Please try again.') {
  const message = String(error?.message || fallback).replace(/^.*?:\s*/, '');
  for (const [pattern, code] of MESSAGE_CODES) {
    if (pattern.test(message)) return apiError(message, code);
  }
  if (error?.code === 'P0002') return apiError(message, 'NOT_FOUND');
  if (error?.code === '42501') return apiError(message, 'FORBIDDEN');
  if (error?.code === '28000') return apiError(message, 'UNAUTHENTICATED');
  if (error?.code === '55000') return apiError(message, 'CONFLICT');
  if (error?.code === '22023') return apiError(message, 'VALIDATION');
  return apiError(message, error?.code || 'API_ERROR');
}

async function rpc(name, params = {}) {
  const { data, error } = await sb().rpc(name, params);
  if (error) throw mapError(error);
  return data;
}

/* ══════════════════════════════════════════════════════════════
   Auth
   ══════════════════════════════════════════════════════════════ */

async function loadProfile(authUser) {
  if (!authUser) return null;
  const { data, error } = await sb()
    .from('profiles')
    .select('*')
    .eq('id', authUser.id)
    .maybeSingle();
  if (error) throw mapError(error);
  if (data) return data;

  // The database trigger normally creates this row. Repair it if a project
  // was created before the trigger existed.
  const fallbackName = String(
    authUser.user_metadata?.display_name || authUser.email?.split('@')[0] || 'Quiz creator'
  ).slice(0, 40);
  const { data: created, error: insertError } = await sb()
    .from('profiles')
    .insert({
      id: authUser.id,
      email: authUser.email || '',
      display_name: fallbackName,
      email_verified: Boolean(authUser.email_confirmed_at),
    })
    .select('*')
    .single();
  if (insertError) throw mapError(insertError);
  return created;
}

async function getUser() {
  const { data, error } = await sb().auth.getSession();
  if (error) throw mapError(error);
  const authUser = data?.session?.user;
  if (!authUser) return null;
  try {
    const profile = await loadProfile(authUser);
    return publicProfile(profile);
  } catch {
    return null;
  }
}

async function signUp({ email, password, displayName }) {
  const cleanEmail = String(email || '').trim().toLowerCase();
  const cleanName = String(displayName || '').trim();
  if (!cleanName || cleanName.length < 2) {
    throw apiError('Please enter a display name of at least 2 characters.', 'INVALID_NAME');
  }
  if (cleanName.length > 40) {
    throw apiError('Display name must be 40 characters or fewer.', 'INVALID_NAME');
  }
  if (!validateEmail(cleanEmail)) {
    throw apiError('Please enter a valid email address.', 'INVALID_EMAIL');
  }
  const passwordError = validatePassword(password);
  if (passwordError) throw apiError(passwordError, 'WEAK_PASSWORD');

  const { data, error } = await sb().auth.signUp({
    email: cleanEmail,
    password,
    options: {
      data: { display_name: cleanName },
      emailRedirectTo: EMAIL_REDIRECT_VERIFY,
    },
  });
  if (error) throw mapError(error);

  const needsVerification = !data.session;
  return {
    user: needsVerification ? null : await getUser(),
    needsVerification,
    message: needsVerification
      ? 'Account created. Check your inbox to verify your email, then sign in.'
      : 'Account created. You are signed in.',
  };
}

async function resendVerification(email) {
  const cleanEmail = String(email || '').trim().toLowerCase();
  if (!validateEmail(cleanEmail)) {
    throw apiError('Enter a valid email address.', 'INVALID_EMAIL');
  }
  const { error } = await sb().auth.resend({
    type: 'signup',
    email: cleanEmail,
    options: { emailRedirectTo: EMAIL_REDIRECT_VERIFY },
  });
  if (error) {
    if (/already confirmed|already verified/i.test(error.message || '')) {
      return { sent: false, alreadyVerified: true };
    }
    throw mapError(error);
  }
  return { sent: true };
}

async function signIn({ email, password }) {
  const cleanEmail = String(email || '').trim().toLowerCase();
  const { data, error } = await sb().auth.signInWithPassword({
    email: cleanEmail,
    password: String(password || ''),
  });
  if (error) throw mapError(error);
  const profile = await loadProfile(data.user);
  return { user: publicProfile(profile) };
}

async function signInDemo() {
  throw apiError(
    'The demo account is only available in Local Development Mode. Create a free account to use Supabase mode.',
    'LOCAL_ONLY'
  );
}

async function signOut() {
  const { error } = await sb().auth.signOut();
  if (error) throw mapError(error);
}

async function verifyEmail(token) {
  const cleanToken = String(token || '').trim();
  if (cleanToken) {
    const { data, error } = await sb().auth.verifyOtp({
      token_hash: cleanToken,
      type: 'signup',
    });
    if (error) throw mapError(error);
    const profile = await loadProfile(data.user);
    return { user: publicProfile(profile) };
  }
  // The default Supabase confirmation link is handled by detectSessionInUrl.
  const user = await getUser();
  if (!user) {
    throw apiError('This verification link is invalid or has already been used.', 'INVALID_TOKEN');
  }
  return { user };
}

async function requestPasswordReset(email) {
  const cleanEmail = String(email || '').trim().toLowerCase();
  if (!validateEmail(cleanEmail)) {
    throw apiError('Enter a valid email address.', 'INVALID_EMAIL');
  }
  const { error } = await sb().auth.resetPasswordForEmail(cleanEmail, {
    redirectTo: EMAIL_REDIRECT_RESET,
  });
  if (error) throw mapError(error);
  return {
    sent: true,
    message: 'If an account exists for that email, a reset link has been sent.',
  };
}

async function resetPassword(token, newPassword) {
  const passwordError = validatePassword(newPassword);
  if (passwordError) throw apiError(passwordError, 'WEAK_PASSWORD');

  const cleanToken = String(token || '').trim();
  if (cleanToken) {
    const { error: verifyError } = await sb().auth.verifyOtp({
      token_hash: cleanToken,
      type: 'recovery',
    });
    if (verifyError) throw mapError(verifyError);
  }

  const { data, error } = await sb().auth.updateUser({ password: newPassword });
  if (error) throw mapError(error);
  return { email: data.user?.email || '' };
}

async function changePassword(currentPassword, newPassword) {
  const passwordError = validatePassword(newPassword);
  if (passwordError) throw apiError(passwordError, 'WEAK_PASSWORD');

  const { data: sessionData } = await sb().auth.getSession();
  const email = sessionData?.session?.user?.email;
  if (!email) throw apiError('You need to be signed in.', 'UNAUTHENTICATED');

  const { error: verifyError } = await sb().auth.signInWithPassword({
    email,
    password: String(currentPassword || ''),
  });
  if (verifyError) {
    if (/invalid login credentials/i.test(verifyError.message || '')) {
      throw apiError('Your current password is incorrect.', 'INVALID_CREDENTIALS');
    }
    throw mapError(verifyError);
  }

  const { error } = await sb().auth.updateUser({ password: newPassword });
  if (error) throw mapError(error);
  return true;
}

async function updateProfile(patch) {
  const { data: sessionData } = await sb().auth.getSession();
  const authUser = sessionData?.session?.user;
  if (!authUser) throw apiError('You need to be signed in.', 'UNAUTHENTICATED');

  const updates = {};
  if ('display_name' in patch) {
    const name = String(patch.display_name || '').trim();
    if (name.length < 2 || name.length > 40) {
      throw apiError('Display name must be between 2 and 40 characters.', 'INVALID_NAME');
    }
    updates.display_name = name;
  }
  if ('bio' in patch) {
    const bio = String(patch.bio || '').trim();
    if (bio.length > 280) throw apiError('Bio must be 280 characters or fewer.', 'INVALID_BIO');
    updates.bio = bio;
  }
  if ('avatar_url' in patch) updates.avatar_url = String(patch.avatar_url || '').slice(0, 500_000);
  if ('theme_preference' in patch) {
    const theme = String(patch.theme_preference || 'system');
    if (!['light', 'dark', 'system'].includes(theme)) {
      throw apiError('Unknown theme preference.', 'INVALID_THEME');
    }
    updates.theme_preference = theme;
  }
  if (!Object.keys(updates).length) return publicProfile(await loadProfile(authUser));

  const { data, error } = await sb()
    .from('profiles')
    .update(updates)
    .eq('id', authUser.id)
    .select('*')
    .single();
  if (error) throw mapError(error);
  return publicProfile(data);
}

async function deleteAccount() {
  const { data, error } = await sb().functions.invoke('delete-account', { body: {} });
  if (error) {
    if (error.status === 404) {
      throw apiError(
        'Account deletion needs the delete-account Edge Function. Deploy it with `supabase functions deploy delete-account`, or delete the user from the Supabase dashboard.',
        'FUNCTION_MISSING'
      );
    }
    throw mapError(error, 'Could not delete your account.');
  }
  if (data?.error) throw apiError(String(data.error), 'DELETE_FAILED');
  await sb().auth.signOut();
  return true;
}

function onAuthChange(handler) {
  const { data } = sb().auth.onAuthStateChange((event) => {
    Promise.resolve(handler(event)).catch(() => {});
  });
  return () => data?.subscription?.unsubscribe?.();
}

/* ══════════════════════════════════════════════════════════════
   Storage uploads
   ══════════════════════════════════════════════════════════════ */

function dataUrlToBlob(dataUrl) {
  const [meta, base64] = String(dataUrl).split(',');
  const mime = /data:([^;]+)/.exec(meta)?.[1] || 'image/webp';
  const binary = atob(base64 || '');
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return new Blob([bytes], { type: mime });
}

async function uploadDataUrl(dataUrl, bucket) {
  const { data: sessionData } = await sb().auth.getSession();
  const user = sessionData?.session?.user;
  if (!user) throw apiError('You need to be signed in to upload images.', 'UNAUTHENTICATED');

  const blob = dataUrlToBlob(dataUrl);
  if (blob.size > CONFIG.MAX_UPLOAD_BYTES) {
    throw apiError('That image is still too large after compression. Try a smaller file.', 'FILE_TOO_LARGE');
  }
  const extension = (blob.type.split('/')[1] || 'webp').replace('jpeg', 'jpg');
  const path = `${user.id}/${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${extension}`;
  const { error } = await sb()
    .storage.from(bucket)
    .upload(path, blob, { contentType: blob.type, cacheControl: '31536000', upsert: false });
  if (error) throw mapError(error);
  const { data } = sb().storage.from(bucket).getPublicUrl(path);
  return data.publicUrl;
}

/* ══════════════════════════════════════════════════════════════
   Rooms: realtime signal + polling
   ══════════════════════════════════════════════════════════════ */

function subscribeRoom(roomId, handler) {
  const channel = sb()
    .channel(`mdlabs-room-${roomId}`)
    .on(
      'postgres_changes',
      { event: '*', schema: 'public', table: 'rooms', filter: `id=eq.${roomId}` },
      (payload) => handler({ type: 'db:changed', roomId, payload })
    )
    .subscribe();
  return () => {
    try {
      sb().removeChannel(channel);
    } catch {
      /* ignore */
    }
  };
}

/* ══════════════════════════════════════════════════════════════
   Public backend shape (mirrors backend-local.js)
   ══════════════════════════════════════════════════════════════ */

export const backend = {
  mode: 'supabase',
  auth: {
    getUser,
    signUp,
    signIn,
    signInDemo,
    signOut,
    resendVerification,
    verifyEmail,
    requestPasswordReset,
    resetPassword,
    changePassword,
    updateProfile,
    deleteAccount,
    onAuthChange,
    validateEmail,
    validatePassword,
  },
  quizzes: {
    listPublic: (options = {}) =>
      rpc('list_public_quizzes', {
        p_search: options.search || '',
        p_category: options.category || 'all',
        p_sort: options.sort || 'popular',
        p_limit: options.limit ?? 12,
        p_offset: options.offset ?? 0,
      }),
    listMine: () => rpc('list_my_quizzes'),
    get: (quizId) => rpc('get_quiz', { p_quiz_id: quizId }),
    save: (payload) => rpc('save_quiz', { p_payload: payload }),
    delete: (quizId) => rpc('delete_quiz', { p_quiz_id: quizId }),
    setStatus: (quizId, status) =>
      rpc('set_quiz_status', { p_quiz_id: quizId, p_status: status }),
    duplicate: (quizId) => rpc('duplicate_quiz', { p_quiz_id: quizId }),
  },
  stats: {
    public: () => rpc('public_stats'),
    dashboard: () => rpc('dashboard_data'),
    featured: async (limit = 3) => {
      const result = await rpc('list_public_quizzes', {
        p_search: '',
        p_category: 'all',
        p_sort: 'popular',
        p_limit: 24,
        p_offset: 0,
      });
      return (result?.items || []).slice(0, limit);
    },
  },
  profile: {
    get: (userId) => rpc('get_profile', { p_user_id: userId }),
  },
  analytics: {
    quiz: (quizId) => rpc('quiz_analytics', { p_quiz_id: quizId }),
    user: () => rpc('user_analytics'),
  },
  activity: {
    feed: (limit = 10) => rpc('activity_feed', { p_limit: limit }),
  },
  notifications: {
    list: (limit = 20, { unreadOnly = false } = {}) =>
      rpc('list_notifications', {
        p_limit: limit,
        p_unread_only: Boolean(unreadOnly),
      }),
    unreadCount: () => rpc('unread_notification_count'),
    markRead: (notificationId) =>
      rpc('mark_notification_read', { p_notification_id: notificationId }),
    markAllRead: () => rpc('mark_all_notifications_read'),
  },
  templates: {
    list: () => rpc('list_templates'),
    createFrom: (templateId) =>
      rpc('create_quiz_from_template', { p_template_id: templateId }),
  },
  rooms: {
    create: ({ quizId, settings = {} }) =>
      rpc('create_room', { p_quiz_id: quizId, p_settings: settings }),
    updateSettings: (roomId, settings) =>
      rpc('update_room_settings', { p_room_id: roomId, p_settings: settings }),
    getByCode: (code) => rpc('get_room_by_code', { p_code: code }),
    join: ({ code = null, roomId = null, displayName = null } = {}) =>
      rpc('join_room', {
        p_code: code,
        p_room_id: roomId,
        p_display_name: displayName,
      }),
    rejoin: ({ roomId, participantId, token }) =>
      rpc('rejoin_room', {
        p_room_id: roomId,
        p_participant_id: participantId,
        p_token: token,
      }),
    heartbeat: ({ roomId, participantId, token }) =>
      rpc('heartbeat', {
        p_room_id: roomId,
        p_participant_id: participantId,
        p_token: token,
      }),
    leave: ({ roomId, participantId, token }) =>
      rpc('leave_room', {
        p_room_id: roomId,
        p_participant_id: participantId,
        p_token: token,
      }),
    setReady: ({ roomId, participantId, token, ready }) =>
      rpc('set_ready', {
        p_room_id: roomId,
        p_participant_id: participantId,
        p_token: token,
        p_ready: Boolean(ready),
      }),
    chooseTeam: ({ roomId, participantId, token, teamId }) =>
      rpc('choose_team', {
        p_room_id: roomId,
        p_participant_id: participantId,
        p_token: token,
        p_team_id: teamId,
      }),
    assignTeam: ({ roomId, participantId, teamId }) =>
      rpc('assign_participant_team', {
        p_room_id: roomId,
        p_participant_id: participantId,
        p_team_id: teamId || null,
      }),
    createTeam: ({ roomId, name, color }) =>
      rpc('create_team', { p_room_id: roomId, p_name: name, p_color: color }),
    removeParticipant: ({ roomId, participantId }) =>
      rpc('remove_participant', {
        p_room_id: roomId,
        p_participant_id: participantId,
      }),
    start: (roomId) => rpc('start_game', { p_room_id: roomId }),
    pause: (roomId) => rpc('pause_game', { p_room_id: roomId }),
    resume: (roomId) => rpc('resume_game', { p_room_id: roomId }),
    advance: (roomId) => rpc('advance_question', { p_room_id: roomId }),
    closeQuestion: (roomId) => rpc('close_question_early', { p_room_id: roomId }),
    end: (roomId) => rpc('end_game', { p_room_id: roomId }),
    state: (roomId, { participantId = null, token = null } = {}) =>
      rpc('get_room_state', {
        p_room_id: roomId,
        p_participant_id: participantId,
        p_viewer_token: token,
      }),
    submit: async ({ roomId, participantId, token, answer }) => {
      // Multi-select answers travel as a JSON object; short answers remain text.
      const payload =
        answer && typeof answer === 'object' && !Array.isArray(answer)
          ? answer
          : Array.isArray(answer)
            ? { option_ids: answer.map(String) }
            : { text: String(answer ?? '') };
      const result = await rpc('submit_answer', {
        p_room_id: roomId,
        p_participant_id: participantId,
        p_token: token,
        p_answer: payload,
      });
      // SQL persists the close and returns a structured late result instead of
      // raising (a raise would roll back the close). Keep the browser-facing
      // error compatible with the local backend.
      if (result?.late) throw apiError('Time is up for this question.', 'LATE_ANSWER');
      return result;
    },
    subscribe: subscribeRoom,
  },
  solo: {
    start: (quizId, displayName) =>
      rpc('start_solo', { p_quiz_id: quizId, p_display_name: displayName || null }),
    advance: ({ roomId, participantId, token }) =>
      rpc('solo_advance', {
        p_room_id: roomId,
        p_participant_id: participantId,
        p_token: token,
      }),
  },
  results: {
    get: (sessionId, { participantId = null, token = null } = {}) =>
      rpc('get_session_results', {
        p_session_id: sessionId,
        p_participant_id: participantId,
        p_viewer_token: token,
      }),
    history: () => rpc('session_history'),
  },
  upload: {
    quizImage: async (file) => uploadDataUrl(await compressImage(file), CONFIG.STORAGE_BUCKET),
    avatar: async (file) => uploadDataUrl(await fileToAvatar(file), CONFIG.AVATAR_BUCKET),
  },
  dev: {
    storageInfo: () => ({ kb: 0, mode: 'supabase' }),
    resetLocalData: () => {
      throw apiError('Local data reset is only available in Local Development Mode.', 'LOCAL_ONLY');
    },
    outbox: () => [],
    counts: async () => {
      const stats = await rpc('public_stats');
      return stats || {};
    },
  },
};
