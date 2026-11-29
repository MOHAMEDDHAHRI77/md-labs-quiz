/** Join screen — room code lookup, QR deep links and participant sessions. */
import { api } from '../lib/api.js';
import { mountShell } from '../ui/shell.js';
import { icon } from '../ui/icons.js';
import { escapeHtml, qs, queryParam, debounce, safeImageUrl } from '../lib/dom.js';
import { hydrateIcons, saveParticipant, setButtonLoading, showFormAlert } from '../lib/page-utils.js';
import { toastSuccess, toastError } from '../lib/toast.js';

const RECENT_KEY = 'mdlabs:recent-rooms';
const form = qs('#join-form');
const codeInput = qs('#join-code');
const nameInput = qs('#join-name');
const submit = qs('#join-submit');
const alertBox = qs('#join-alert');
const previewHost = qs('#join-preview');
const recentWrap = qs('#join-recent');
const recentList = qs('#join-recent-list');

const state = {
  user: null,
  room: null,
  lookupCode: '',
  busy: false,
  autoJoin: queryParam('auto') === '1',
};

function signInUrl() {
  const target = `join.html?code=${encodeURIComponent(normalizeCode(queryParam('code')))}&auto=1`;
  return `login.html?next=${encodeURIComponent(target)}`;
}

function normalizeCode(value) {
  return String(value || '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, 8);
}

function readRecent() {
  try {
    const parsed = JSON.parse(localStorage.getItem(RECENT_KEY) || '[]');
    return Array.isArray(parsed) ? parsed.filter((item) => item && item.code).slice(0, 4) : [];
  } catch {
    return [];
  }
}

function rememberRoom(room) {
  try {
    const rows = readRecent().filter((item) => item.code !== room.code);
    rows.unshift({ code: room.code, title: room.quiz_title || 'Quiz', at: new Date().toISOString() });
    localStorage.setItem(RECENT_KEY, JSON.stringify(rows.slice(0, 4)));
  } catch {
    /* storage unavailable — recent rooms are a convenience only */
  }
}

function renderRecent() {
  if (!recentWrap || !recentList) return;
  const rows = readRecent();
  recentWrap.hidden = rows.length === 0;
  recentList.innerHTML = rows
    .map(
      (row) => `<div class="join-recent-item">
        <span class="room-code">${escapeHtml(row.code)}</span>
        <span class="text-muted">${escapeHtml(row.title)}</span>
        <a href="join.html?code=${encodeURIComponent(row.code)}">Use code</a>
      </div>`
    )
    .join('');
}

function previewMarkup(room) {
  const statusLabel = {
    lobby: 'Lobby open',
    active: 'In progress',
    paused: 'Paused',
    ended: 'Finished',
  }[room.status] || room.status;
  const badgeClass =
    room.status === 'lobby'
      ? 'badge-yellow'
      : room.status === 'ended'
        ? 'badge-neutral'
        : 'badge-live';
  const isHost = state.user && room.host_id === state.user.id;
  return `<div class="join-preview">
    <span class="jp-icon">${icon(room.status === 'ended' ? 'flag' : 'play', { size: 20 })}</span>
    <div class="grow" style="min-width:0">
      <strong>${escapeHtml(room.quiz_title)}</strong>
      <span>${room.participant_count} player${room.participant_count === 1 ? '' : 's'} · room ${escapeHtml(room.code)}</span>
    </div>
    <span class="badge ${badgeClass}">${escapeHtml(statusLabel)}</span>
  </div>
  ${
    isHost
      ? `<div class="alert alert-warn" style="margin-top:10px">
          ${icon('info', { size: 18 })}
          <div class="grow">You are hosting this room. Open the host screen to run the game.
            <a class="btn btn-outline btn-sm" style="margin-left:8px" href="host.html?room=${encodeURIComponent(room.id)}">Host screen</a>
          </div>
        </div>`
      : ''
  }
  ${
    room.status === 'ended'
      ? `<div class="alert alert-danger" style="margin-top:10px">${icon('alert', { size: 18 })}<div class="grow">This game has already ended. Ask the host for a new room code.</div></div>`
      : ''
  }`;
}

async function lookup(code, { quiet = false } = {}) {
  const clean = normalizeCode(code);
  state.lookupCode = clean;
  state.room = null;
  if (previewHost) previewHost.innerHTML = '';
  if (clean.length < 4) return;

  if (previewHost && !quiet) {
    previewHost.innerHTML = `<div class="join-preview"><span class="spinner"></span><div class="grow"><span>Looking up ${escapeHtml(clean)}…</span></div></div>`;
  }
  try {
    const room = await api.rooms.getByCode(clean);
    if (state.lookupCode !== clean) return;
    if (!room) {
      if (previewHost) {
        previewHost.innerHTML = `<div class="alert alert-danger">${icon('alert', { size: 18 })}<div class="grow"><strong>No live room with that code.</strong> Check the host screen and try again.</div></div>`;
      }
      return;
    }
    state.room = room;
    if (previewHost) previewHost.innerHTML = previewMarkup(room);
    hydrateIcons(previewHost);
  } catch (error) {
    if (previewHost) {
      previewHost.innerHTML = `<div class="alert alert-danger">${icon('alert', { size: 18 })}<div class="grow">${escapeHtml(error.message || 'Could not look up that code.')}</div></div>`;
    }
  }
}

const debouncedLookup = debounce((value) => lookup(value), 320);

async function joinGame({ auto = false } = {}) {
  if (state.busy) return;
  const code = normalizeCode(codeInput.value);
  const profileName = String(state.user?.display_name || '').trim().slice(0, 24);
  const name = String(nameInput.value || profileName).trim();

  if (code.length < 4) {
    if (!auto) showFormAlert(alertBox, 'Enter the room code shown on the host screen.', { type: 'danger' });
    if (!auto) codeInput.focus();
    return;
  }
  if (name.length < 2 || name.length > 24) {
    if (!auto) {
      showFormAlert(alertBox, 'Enter a display name between 2 and 24 characters.', { type: 'danger' });
      nameInput.classList.add('is-invalid');
      nameInput.focus();
    }
    return;
  }
  if (state.room?.status === 'ended') {
    showFormAlert(alertBox, 'This game has already ended. Ask the host for a new code.', { type: 'danger' });
    return;
  }

  state.busy = true;
  setButtonLoading(submit, true, 'Joining…');
  showFormAlert(alertBox, '');
  try {
    const result = await api.rooms.join({ code, displayName: name });
    saveParticipant(result.roomId, {
      participantId: result.participantId,
      token: result.token,
      name: result.name,
      roomCode: result.roomCode,
      joinedAt: new Date().toISOString(),
    });
    rememberRoom({ code: result.roomCode, quiz_title: state.room?.quiz_title || 'Quiz' });
    toastSuccess(result.rejoin ? 'Rejoined your game.' : 'You are in. Loading the room…');
    window.location.href = `play.html?room=${encodeURIComponent(result.roomId)}`;
  } catch (error) {
    if (error?.code === 'IS_HOST' && state.room?.id) {
      showFormAlert(alertBox, '', {
        type: 'warn',
        html: `You are hosting this room. <a href="host.html?room=${encodeURIComponent(state.room.id)}">Open the host screen</a>.`,
      });
    } else if (error?.code === 'ROOM_NOT_FOUND') {
      showFormAlert(alertBox, 'That room code does not match a live room. Check the code and try again.', {
        type: 'danger',
        title: 'Room not found.',
      });
    } else if (error?.code === 'UNAUTHENTICATED' || /sign in|authentication/i.test(error?.message || '')) {
      showFormAlert(alertBox, '', {
        type: 'warn',
        html: `This room requires a signed-in account. <a href="${signInUrl()}">Sign in to join</a>.`,
      });
    } else {
      showFormAlert(alertBox, error?.message || 'Could not join the room.', {
        type: 'danger',
        title: 'Could not join.',
      });
    }
    setButtonLoading(submit, false);
    state.busy = false;
  }
}

async function boot() {
  await mountShell({ active: '' });
  hydrateIcons();
  renderRecent();

  try {
    state.user = await api.auth.getUser();
  } catch {
    state.user = null;
  }
  const profileName = String(state.user?.display_name || '').trim().slice(0, 24);
  if (profileName) nameInput.value = profileName;

  const preset = normalizeCode(queryParam('code'));
  if (preset) {
    codeInput.value = preset;
    await lookup(preset, { quiet: false });
    const canAutoJoin =
      state.autoJoin &&
      profileName.length >= 2 &&
      state.room &&
      state.room.status !== 'ended' &&
      !(state.user && state.room.host_id === state.user.id);
    if (canAutoJoin) {
      nameInput.value = profileName;
      showFormAlert(alertBox, `Joining as ${profileName}…`, { type: 'warn' });
      await joinGame({ auto: true });
      return;
    }
    if (state.autoJoin && profileName.length >= 2 && state.room?.host_id === state.user?.id) {
      showFormAlert(alertBox, '', {
        type: 'warn',
        html: `You are hosting this room. <a href="host.html?room=${encodeURIComponent(state.room.id)}">Open the host screen</a>.`,
      });
      return;
    }
    if (state.autoJoin && !profileName) {
      showFormAlert(alertBox, 'Confirm your display name to join this room.', { type: 'warn' });
    }
    nameInput.focus({ preventScroll: true });
  } else {
    codeInput.focus({ preventScroll: true });
  }

  codeInput.addEventListener('input', () => {
    const clean = normalizeCode(codeInput.value);
    if (codeInput.value !== clean) codeInput.value = clean;
    codeInput.classList.remove('is-invalid');
    debouncedLookup(clean);
  });

  codeInput.addEventListener('blur', () => {
    if (normalizeCode(codeInput.value).length >= 4) lookup(codeInput.value, { quiet: true });
  });

  nameInput.addEventListener('input', () => nameInput.classList.remove('is-invalid'));

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    joinGame();
  });

  // Show a helpful error if the QR link carries an invalid code.
  if (queryParam('code') && !preset) {
    showFormAlert(alertBox, 'The invitation link has an invalid room code. Ask the host to show the QR again.', {
      type: 'danger',
    });
  }
}

boot();
