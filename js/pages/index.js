/** Homepage — live stats, featured quizzes, real QR and a playable mini quiz. */
import { api } from '../lib/api.js';
import { CONFIG } from '../config.js';
import { mountShell } from '../ui/shell.js';
import { quizCard, skeletonCards, emptyState } from '../ui/components.js';
import { icon } from '../ui/icons.js';
import { qrSvg } from '../lib/qr.js';
import { animateCount, escapeHtml, formatNumber, qs, prefersReducedMotion } from '../lib/dom.js';
import { hydrateIcons } from '../lib/page-utils.js';

const MINI_QUESTIONS = [
  {
    prompt: 'Which planet is known as the Red Planet?',
    options: ['Venus', 'Mars', 'Jupiter', 'Mercury'],
    correct: 1,
    explanation: 'Iron oxide (rust) on the surface gives Mars its red colour.',
  },
  {
    prompt: 'What does the “S” in HTTPS stand for?',
    options: ['Standard', 'Secure', 'Server', 'Session'],
    correct: 1,
    explanation: 'HTTPS is HTTP over TLS — the connection is encrypted and verified.',
  },
  {
    prompt: 'Which country has the most time zones?',
    options: ['Russia', 'United States', 'France', 'China'],
    correct: 2,
    explanation: 'France has 12 time zones when its overseas territories are included.',
  },
  {
    prompt: 'In JavaScript, what is `typeof null`?',
    options: ['"null"', '"object"', '"undefined"', '"boolean"'],
    correct: 1,
    explanation: 'It has been "object" since the first version of JavaScript — a historic quirk.',
  },
  {
    prompt: 'How many players are on the pitch per football team?',
    options: ['9', '10', '11', '12'],
    correct: 2,
    explanation: 'Eleven players per team, including the goalkeeper.',
  },
];

const MINI_TIME_MS = 15_000;

function renderStats(stats) {
  const cells = [
    { icon: 'layers', value: stats.quizzes, label: 'Published quizzes' },
    { icon: 'target', value: stats.questions, label: 'Questions ready' },
    { icon: 'users', value: stats.players, label: 'Creators on board' },
    { icon: 'play', value: stats.games, label: 'Live games played' },
  ];
  const band = qs('#home-stats');
  if (band) {
    band.innerHTML = cells
      .map(
        (cell) => `<div class="stat-band-cell">
          <span class="stat-band-icon">${icon(cell.icon, { size: 20 })}</span>
          <div><strong data-stat-value="${cell.value}">0</strong><span>${escapeHtml(cell.label)}</span></div>
        </div>`
      )
      .join('');
    band.querySelectorAll('[data-stat-value]').forEach((node) => {
      animateCount(node, Number(node.dataset.statValue), { duration: 900 });
    });
  }
  document.querySelectorAll('#hero-trust [data-count]').forEach((node) => {
    const key = node.dataset.count;
    const value = key === 'players' ? stats.players : stats[key];
    animateCount(node, Number(value) || 0, { duration: 1100 });
  });
}

function renderMarquee(stats) {
  const track = qs('#marquee-track');
  if (!track) return;
  const items = [
    ['zap', `${formatNumber(stats.questions)} questions ready to play`],
    ['users', `${formatNumber(stats.players)} creators building quizzes`],
    ['qr', 'Scan a QR code to join instantly'],
    ['trophy', 'Live leaderboards after every question'],
    ['shield', 'Server-side scoring and timing'],
    ['layers', `${formatNumber(stats.categories)} categories to explore`],
    ['play', 'Solo practice or live multiplayer'],
  ];
  const html = items
    .map(([name, text]) => `<span class="marquee-item">${icon(name, { size: 15 })}${escapeHtml(text)}</span>`)
    .join('');
  track.innerHTML = html + html;
}

function renderFeatures() {
  const grid = qs('#feature-grid');
  if (!grid) return;
  const features = [
    ['zap', 'Speed-based scoring', 'Every question is timed. Answer correctly and early to bank a bigger share of the points.'],
    ['users', 'Real multiplayer rooms', 'One room code, unlimited devices. Players join from a phone browser with no app install.'],
    ['qr', 'Scannable invitations', 'The host screen renders a genuine QR code and a downloadable PNG for printing or sharing.'],
    ['chart-line', 'Honest analytics', 'Completion, accuracy per question, score spread and session history — computed from real plays.'],
    ['shield', 'Server-authoritative rules', 'Correct answers stay off the player device until reveal. Late or duplicate submissions are rejected.'],
    ['layers', 'Four question types', 'Multiple choice, true/false, short answer and image rounds in the same quiz.'],
  ];
  grid.innerHTML = features
    .map(
      ([name, title, text]) => `<article class="feature-card">
        <div class="feature-icon">${icon(name, { size: 23 })}</div>
        <h3>${escapeHtml(title)}</h3>
        <p>${escapeHtml(text)}</p>
      </article>`
    )
    .join('');
}

function renderSteps() {
  const steps = qs('#how-steps');
  if (!steps) return;
  const data = [
    ['01', 'Build the quiz', 'Add multiple-choice, true/false, short-answer or image questions. Set the clock and points, then publish.'],
    ['02', 'Open a room', 'Host a live game and share the six-character code or let players scan the QR code on screen.'],
    ['03', 'Play and review', 'Questions open together, scores update live, and every session is saved for analytics.'],
  ];
  steps.innerHTML = data
    .map(
      ([num, title, text]) => `<div class="step">
        <div class="step-num">${num}</div>
        <h3>${escapeHtml(title)}</h3>
        <p>${escapeHtml(text)}</p>
      </div>`
    )
    .join('');
}

function renderCategories(categories = []) {
  const grid = qs('#category-grid');
  if (!grid) return;
  const icons = {
    Geography: 'globe',
    Science: 'target',
    Technology: 'code',
    Sports: 'trophy',
    Entertainment: 'sparkles',
    Mathematics: 'chart',
    'Art & Design': 'image',
    Languages: 'message-circle',
  };
  const list = categories.length
    ? categories
    : [
        'Geography',
        'Science',
        'Technology',
        'Sports',
        'Entertainment',
        'Mathematics',
        'Art & Design',
        'Languages',
      ].map((name) => ({ name, count: 0 }));
  grid.innerHTML = list
    .map(
      (category) => `<a class="category-card" href="explore.html?category=${encodeURIComponent(category.name)}">
        <span class="cat-icon">${icon(icons[category.name] || 'grid', { size: 19 })}</span>
        <div><strong>${escapeHtml(category.name)}</strong><span>${category.count} quiz${category.count === 1 ? '' : 'zes'}</span></div>
      </a>`
    )
    .join('');
}

function renderQr() {
  const target = qs('#home-qr');
  if (!target) return;
  try {
    target.innerHTML = qrSvg(`${CONFIG.SITE_URL}/join.html`, { size: 250, margin: 4 });
  } catch (error) {
    console.warn('[MD LABS] QR render failed', error);
    target.textContent = 'QR unavailable';
  }
}

/* ── Mini game ───────────────────────────────────────────── */
function mountMiniGame() {
  const root = qs('#mini-game');
  if (!root) return;
  let index = 0;
  let score = 0;
  let answered = false;
  let startedAt = 0;
  let timer = null;
  let remaining = MINI_TIME_MS;

  const stopTimer = () => {
    if (timer) clearInterval(timer);
    timer = null;
  };

  function shell(content) {
    root.innerHTML = content;
    hydrateIcons(root);
  }

  function start() {
    index = 0;
    score = 0;
    answered = false;
    renderQuestion();
  }

  function renderStart() {
    stopTimer();
    shell(`
      <div class="mini-start">
        <div class="mini-orb" aria-hidden="true">?</div>
        <h2>Try a live-style round</h2>
        <p>Five questions. Fifteen seconds each. Speed earns bonus points — just like the real game.</p>
        <button class="btn btn-primary btn-block" type="button" data-mini-start>Start mini quiz</button>
        <span class="mini-note">Runs in this page · no account needed</span>
      </div>`);
    root.querySelector('[data-mini-start]').addEventListener('click', start);
  }

  function renderProgress() {
    return `<div class="mini-progress" aria-hidden="true">${MINI_QUESTIONS.map(
      (_q, i) => `<i class="${i < index ? 'done' : i === index ? 'current' : ''}"></i>`
    ).join('')}</div>`;
  }

  function renderQuestion() {
    const question = MINI_QUESTIONS[index];
    answered = false;
    remaining = MINI_TIME_MS;
    startedAt = performance.now();
    shell(`
      <div class="mini-head">
        <span class="mini-badge">${icon('zap', { size: 12 })} Live demo</span>
        <span class="mini-meta">${icon('clock', { size: 12 })} <span data-mini-timer>15s</span></span>
      </div>
      ${renderProgress()}
      <div class="mini-question">
        <div class="mini-q-index">Question ${index + 1} of ${MINI_QUESTIONS.length}</div>
        <div class="mini-q-text">${escapeHtml(question.prompt)}</div>
        <div class="mini-options" role="group" aria-label="Answer options">
          ${question.options
            .map(
              (option, i) => `<button class="mini-option" type="button" data-mini-option="${i}">
                <span class="mini-letter">${String.fromCharCode(65 + i)}</span>
                <span>${escapeHtml(option)}</span>
              </button>`
            )
            .join('')}
        </div>
      </div>`);
    root.querySelectorAll('[data-mini-option]').forEach((button) => {
      button.addEventListener('click', () => answer(Number(button.dataset.miniOption)));
    });
    startTimer();
  }

  function startTimer() {
    stopTimer();
    const tick = () => {
      remaining = Math.max(0, MINI_TIME_MS - (performance.now() - startedAt));
      const node = root.querySelector('[data-mini-timer]');
      if (node) node.textContent = `${Math.ceil(remaining / 1000)}s`;
      if (remaining <= 0) {
        stopTimer();
        if (!answered) answer(-1);
      }
    };
    tick();
    timer = setInterval(tick, 200);
  }

  function answer(choice) {
    if (answered) return;
    answered = true;
    stopTimer();
    const question = MINI_QUESTIONS[index];
    const isCorrect = choice === question.correct;
    const elapsed = Math.min(MINI_TIME_MS, performance.now() - startedAt);
    const bonus = isCorrect ? Math.round(50 * (1 - elapsed / MINI_TIME_MS)) : 0;
    if (isCorrect) score += 100 + bonus;

    root.querySelectorAll('[data-mini-option]').forEach((button) => {
      const value = Number(button.dataset.miniOption);
      button.disabled = true;
      if (value === question.correct) button.classList.add('correct');
      else if (value === choice) button.classList.add('wrong');
      else button.classList.add('dim');
    });

    const feedback = document.createElement('div');
    feedback.className = 'mini-feedback';
    feedback.innerHTML = `
      <div class="mini-feedback-icon ${isCorrect ? 'good' : 'bad'}">${icon(isCorrect ? 'check' : 'x', { size: 26 })}</div>
      <h3>${isCorrect ? (bonus > 30 ? 'Lightning fast!' : 'Correct!') : choice === -1 ? 'Time is up' : 'Not quite'}</h3>
      <p>${isCorrect ? `+${100 + bonus} points` : 'The correct answer is highlighted.'}</p>
      <div class="mini-explanation">${escapeHtml(question.explanation)}</div>
      <button class="btn btn-primary btn-block" type="button" data-mini-next>${
        index + 1 < MINI_QUESTIONS.length ? 'Next question' : 'See my result'
      }</button>`;
    root.querySelector('.mini-question').append(feedback);
    feedback.querySelector('[data-mini-next]').addEventListener('click', next);
  }

  function next() {
    if (index + 1 < MINI_QUESTIONS.length) {
      index += 1;
      renderQuestion();
    } else {
      renderDone();
    }
  }

  function renderDone() {
    const max = MINI_QUESTIONS.length * 150;
    const pct = Math.round((score / max) * 100);
    shell(`
      <div class="mini-done">
        <div class="mini-score-ring" style="--score:${pct}">
          <div class="mini-score-inner"><strong>${formatNumber(score)}</strong><span>points</span></div>
        </div>
        <h3>${pct >= 80 ? 'Quiz machine!' : pct >= 50 ? 'Solid round' : 'Warm-up complete'}</h3>
        <p>You scored ${formatNumber(score)} of ${formatNumber(max)} possible points in this mini round.</p>
        <div class="mini-done-actions">
          <button class="btn btn-primary" type="button" data-mini-restart>Play again</button>
          <a class="btn btn-outline" href="join.html">Join a real game</a>
        </div>
        <span class="mini-note">This demo scores locally. Real games use the room engine.</span>
      </div>`);
    root.querySelector('[data-mini-restart]').addEventListener('click', start);
    if (pct >= 50 && !prefersReducedMotion()) {
      import('../lib/confetti.js')
        .then(({ celebrate }) => celebrate({ count: 40 }))
        .catch(() => {});
    }
  }

  renderStart();
}

async function boot() {
  await mountShell({ active: 'home' });
  hydrateIcons();
  mountMiniGame();
  renderQr();
  renderFeatures();
  renderSteps();

  const grid = qs('#featured-grid');
  if (grid) grid.replaceChildren(skeletonCards(3));

  try {
    const [stats, featured, publicList] = await Promise.all([
      api.stats.public(),
      api.stats.featured(3),
      api.quizzes.listPublic({ limit: 1 }),
    ]);
    renderStats(stats);
    renderMarquee(stats);
    renderCategories(publicList.categories);
    if (grid) {
      grid.replaceChildren();
      if (!featured.length) {
        grid.append(
          emptyState({
            iconName: 'compass',
            title: 'No published quizzes yet',
            text: 'Be the first to publish one — it will appear here immediately.',
            actionLabel: 'Create a quiz',
            actionHref: 'builder.html',
          })
        );
      } else {
        featured.forEach((quiz) => grid.append(quizCard(quiz)));
      }
    }
  } catch (error) {
    console.error('[MD LABS] homepage data failed', error);
    renderStats({ quizzes: 0, questions: 0, players: 0, games: 0, categories: 0 });
    renderCategories([]);
    if (grid) {
      grid.replaceChildren(
        emptyState({
          iconName: 'alert',
          title: 'Could not load featured quizzes',
          text: error.message || 'Please refresh the page.',
          actionLabel: 'Explore quizzes',
          actionHref: 'explore.html',
        })
      );
    }
  }
}

boot();
