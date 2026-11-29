/** Reusable UI pieces: avatars, quiz cards, empty states, stat tiles. */
import { el, escapeHtml, formatNumber, initials, avatarColor, safeImageUrl, timeAgo } from '../lib/dom.js';
import { icon } from './icons.js';

export function avatarNode(name = 'Player', url = '', { size = '', extra = '', ring = false } = {}) {
  const node = el('span', {
    class: `avatar ${size} ${extra} ${ring ? 'avatar-ring' : ''}`.trim(),
    title: name,
    style: { background: avatarColor(name) },
  });
  const safe = safeImageUrl(url);
  if (safe) {
    const image = el('img', { src: safe, alt: '', loading: 'lazy' });
    image.addEventListener('error', () => image.remove());
    node.append(image);
  }
  const fallback = el('span', { class: 'avatar-initials' }, initials(name));
  node.append(fallback);
  if (safe) node.classList.add('has-image');
  return node;
}

export function avatarHtml(name = 'Player', url = '', size = '') {
  const safe = safeImageUrl(url);
  const style = `background:${avatarColor(name)}`;
  return `<span class="avatar ${size} ${safe ? 'has-image' : ''}" style="${style}" title="${escapeHtml(name)}">
    ${safe ? `<img src="${escapeHtml(safe)}" alt="" loading="lazy" onerror="this.remove()">` : ''}
    <span class="avatar-initials">${escapeHtml(initials(name))}</span>
  </span>`;
}

export function coverNode(quiz, { className = '' } = {}) {
  const safe = safeImageUrl(quiz.cover_image);
  if (safe) {
    return el('img', {
      class: `quiz-cover ${className}`.trim(),
      src: safe,
      alt: `${quiz.title || 'Quiz'} cover`,
      loading: 'lazy',
    });
  }
  const fallback = el('div', {
    class: `quiz-cover quiz-cover-fallback ${className}`.trim(),
    style: { background: `linear-gradient(135deg, ${avatarColor(quiz.title || 'Quiz')}, #6c4cf1)` },
  });
  fallback.innerHTML = icon('sparkles', { size: 42 });
  return fallback;
}

export function quizCard(quiz, { showCreator = true } = {}) {
  const card = el('article', { class: 'quiz-card card card-hover' });
  const media = el('a', {
    class: 'quiz-card-media',
    href: `quiz.html?id=${encodeURIComponent(quiz.id)}`,
    'aria-label': `Open ${quiz.title}`,
  });
  media.append(coverNode(quiz));
  const top = el('div', { class: 'quiz-card-badges' });
  top.innerHTML = `<span class="badge badge-yellow">${escapeHtml(quiz.category || 'General')}</span>
    ${quiz.visibility === 'private' ? '<span class="badge badge-neutral">Private</span>' : ''}
    ${quiz.status === 'draft' ? '<span class="badge badge-orange">Draft</span>' : ''}`;
  media.append(top);
  const metaPill = el('div', { class: 'quiz-card-plays' });
  metaPill.innerHTML = `${icon('users', { size: 13 })} ${formatNumber(quiz.players || 0)}`;
  media.append(metaPill);

  const body = el('div', { class: 'quiz-card-body' });
  const heading = el('h3', { class: 'quiz-card-title' });
  heading.innerHTML = `<a href="quiz.html?id=${encodeURIComponent(quiz.id)}">${escapeHtml(quiz.title)}</a>`;
  body.append(heading);
  const desc = el('p', { class: 'quiz-card-desc' }, quiz.description || 'A live quiz ready to play.');
  body.append(desc);

  const facts = el('div', { class: 'quiz-card-facts' });
  facts.innerHTML = `
    <span>${icon('layers', { size: 14 })} ${quiz.question_count || 0} questions</span>
    <span>${icon('clock', { size: 14 })} ~${quiz.estimated_minutes || 1} min</span>`;
  body.append(facts);

  const foot = el('div', { class: 'quiz-card-foot' });
  const creator = el('div', { class: 'quiz-card-creator' });
  if (showCreator) {
    creator.innerHTML = `${avatarHtml(quiz.creator?.display_name || 'MD LABS', quiz.creator?.avatar_url, 'avatar-sm')}
      <span>${escapeHtml(quiz.creator?.display_name || 'MD LABS')}</span>`;
  }
  foot.append(creator);
  const play = el('a', {
    class: 'btn btn-soft btn-sm',
    href: `quiz.html?id=${encodeURIComponent(quiz.id)}`,
  });
  play.innerHTML = `${icon('play', { size: 14 })} Open`;
  foot.append(play);
  body.append(foot);
  card.append(media, body);
  return card;
}

export function emptyState({ iconName = 'compass', title, text, actionLabel, actionHref, onAction }) {
  const node = el('div', { class: 'empty-state' });
  const iconWrap = el('div', { class: 'empty-icon' });
  iconWrap.innerHTML = icon(iconName, { size: 28 });
  node.append(iconWrap, el('h3', {}, title));
  if (text) node.append(el('p', {}, text));
  if (actionLabel) {
    if (actionHref) node.append(el('a', { class: 'btn btn-primary btn-sm', href: actionHref }, actionLabel));
    else if (onAction) node.append(el('button', { class: 'btn btn-primary btn-sm', type: 'button', onClick: onAction }, actionLabel));
  }
  return node;
}

export function statTile({ label, value, iconName = 'chart', hint = '', tone = 'blue' }) {
  const tile = el('div', { class: `stat-tile stat-tile-${tone}` });
  tile.innerHTML = `
    <div class="stat-icon">${icon(iconName, { size: 20 })}</div>
    <div class="stat-copy">
      <span class="stat-label">${escapeHtml(label)}</span>
      <strong class="stat-value">${typeof value === 'string' ? value : formatNumber(value)}</strong>
      ${hint ? `<span class="stat-hint">${escapeHtml(hint)}</span>` : ''}
    </div>`;
  return tile;
}

export function questionTypeMeta(type) {
  return {
    mcq: { label: 'Multiple choice', icon: 'grid', short: 'Choice' },
    truefalse: { label: 'True / false', icon: 'check-circle', short: 'True / False' },
    short: { label: 'Short answer', icon: 'edit', short: 'Short' },
    image: { label: 'Image question', icon: 'image', short: 'Image' },
  }[type] || { label: 'Question', icon: 'help', short: 'Question' };
}

export function statusBadge(status) {
  if (status === 'published') return `<span class="badge badge-teal">${icon('check', { size: 12 })} Published</span>`;
  if (status === 'draft') return `<span class="badge badge-orange">${icon('edit', { size: 12 })} Draft</span>`;
  return `<span class="badge badge-neutral">${escapeHtml(status || 'Unknown')}</span>`;
}

export function skeletonCards(count = 3) {
  const wrap = el('div', { class: 'quiz-grid' });
  for (let i = 0; i < count; i += 1) {
    const card = el('div', { class: 'quiz-card card', 'aria-hidden': 'true' });
    card.innerHTML = `
      <div class="skeleton" style="height:170px;border-radius:22px 22px 0 0"></div>
      <div class="quiz-card-body">
        <div class="skeleton" style="height:18px;width:70%;margin-bottom:10px"></div>
        <div class="skeleton" style="height:12px;width:100%;margin-bottom:6px"></div>
        <div class="skeleton" style="height:12px;width:80%"></div>
      </div>`;
    wrap.append(card);
  }
  return wrap;
}

export function activityItem(item) {
  const iconMap = {
    quiz_created: 'plus',
    quiz_updated: 'edit',
    quiz_published: 'check-circle',
    quiz_deleted: 'trash',
    room_created: 'qr',
    room_joined: 'users',
    session_started: 'play',
    session_ended: 'flag',
    session_played: 'trophy',
    practice_started: 'target',
  };
  const row = el('div', { class: 'activity-item' });
  row.innerHTML = `
    <span class="activity-icon">${icon(iconMap[item.type] || 'sparkles', { size: 16 })}</span>
    <div class="grow">
      <p>${escapeHtml(item.message)}</p>
      <span class="text-xs text-muted">${escapeHtml(timeAgo(item.created_at))}</span>
    </div>`;
  return row;
}

export function liveDots() {
  return `<span class="live-dots" aria-hidden="true"><i></i><i></i><i></i></span>`;
}

export function podium(rows, { showTeams = false } = {}) {
  const winners = (rows || []).filter(Boolean);
  const wrap = el('div', {
    class: `podium ${winners.length === 1 ? 'podium-solo' : winners.length === 2 ? 'podium-pair' : ''}`.trim(),
  });
  if (!winners.length) return wrap;

  // Keep the familiar centre stage for first place, but never invent missing
  // winners. Tied ranks share the same medal and podium height.
  const displayOrder = winners.length >= 2
    ? [1, 0, 2].map((index) => winners[index]).filter(Boolean)
    : winners;

  displayOrder.forEach((row) => {
    const rank = Number(row.rank) || 0;
    const tier = rank === 1 ? 1 : rank === 2 ? 2 : rank === 3 ? 3 : 3;
    const medal = ['', '🥇', '🥈', '🥉'][tier];
    const step = el('div', { class: `podium-step podium-${tier}` });
    step.innerHTML = `
      <div class="podium-avatar">${avatarHtml(row.name, row.avatar_url, 'avatar-lg')}</div>
      <div class="podium-medal" aria-label="Rank ${rank || tier}">${medal}</div>
      <div class="podium-name">${escapeHtml(row.name)}</div>
      <div class="podium-score">${formatNumber(row.score)} pts</div>
      ${showTeams && row.team_name ? `<span class="badge badge-neutral">${escapeHtml(row.team_name)}</span>` : ''}
      <div class="podium-base"><span>${rank || tier}</span></div>`;
    wrap.append(step);
  });
  return wrap;
}
