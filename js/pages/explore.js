/** Explore — real search, category filters, sorting and paging. */
import { api, IS_LOCAL, MODE_LABEL } from '../lib/api.js';
import { mountShell } from '../ui/shell.js';
import { quizCard, emptyState, skeletonCards } from '../ui/components.js';
import { escapeHtml, debounce, qs, queryParam, setQueryParam } from '../lib/dom.js';
import { hydrateIcons } from '../lib/page-utils.js';
import { icon } from '../ui/icons.js';

const PAGE_SIZE = 12;
const state = {
  search: '',
  category: 'all',
  sort: 'popular',
  offset: 0,
  total: 0,
  hasMore: false,
  items: [],
  categories: [],
  loading: false,
};

const grid = qs('#explore-grid');
const moreWrap = qs('#explore-more-wrap');
const moreButton = qs('#explore-more');
const countLabel = qs('#explore-count');
const categoryScroll = qs('#explore-categories');
const searchInput = qs('#explore-search');
const categorySelect = qs('#explore-category');
const sortSelect = qs('#explore-sort');
const resetButton = qs('#explore-reset');

function plural(count, word) {
  if (count === 1) return `${count} ${word}`;
  if (word === 'quiz') return `${count} quizzes`;
  return `${count} ${word}s`;
}

function renderCategories() {
  if (!categoryScroll) return;
  const total = state.categories.reduce((sum, item) => sum + item.count, 0);
  const entries = [{ name: 'all', label: 'All categories', count: total }, ...state.categories];
  categoryScroll.innerHTML = entries
    .map(
      (entry) => `<button class="badge ${state.category === entry.name ? 'badge-yellow' : 'badge-neutral'}" type="button" data-category="${escapeHtml(entry.name)}" style="cursor:pointer;padding:8px 14px;font-size:0.78rem;border:1px solid ${state.category === entry.name ? 'var(--yellow-400)' : 'var(--border)'}">
        ${escapeHtml(entry.label || entry.name)} <span style="opacity:.65">${entry.count}</span>
      </button>`
    )
    .join('');
  categoryScroll.querySelectorAll('[data-category]').forEach((button) => {
    button.addEventListener('click', () => {
      state.category = button.dataset.category;
      state.offset = 0;
      syncUrl();
      renderCategories();
      load(true);
    });
  });
  if (categorySelect) {
    const current = state.category;
    categorySelect.innerHTML =
      `<option value="all">All categories</option>` +
      state.categories
        .map((entry) => `<option value="${escapeHtml(entry.name)}">${escapeHtml(entry.name)} (${entry.count})</option>`)
        .join('');
    categorySelect.value = current;
  }
}

function syncUrl() {
  setQueryParam('search', state.search);
  setQueryParam('category', state.category === 'all' ? '' : state.category);
  setQueryParam('sort', state.sort === 'popular' ? '' : state.sort);
}

function renderResults() {
  if (!grid) return;
  if (state.loading && state.offset === 0) {
    grid.replaceChildren(skeletonCards(6));
    countLabel.textContent = 'Loading quizzes…';
    moreWrap?.classList.add('hidden');
    return;
  }
  if (!state.items.length) {
    grid.replaceChildren(
      emptyState({
        iconName: 'compass',
        title: 'No quizzes match that search',
        text: state.search
          ? `Nothing matched “${state.search}”. Try a different phrase or clear the filters.`
          : 'There are no published quizzes in this category yet.',
        actionLabel: 'Clear filters',
        onAction: resetFilters,
      })
    );
    countLabel.textContent = 'No quizzes found';
    moreWrap?.classList.add('hidden');
    return;
  }
  grid.innerHTML = '';
  state.items.forEach((quiz) => grid.append(quizCard(quiz)));
  countLabel.textContent = `Showing ${state.items.length} of ${plural(state.total, 'quiz')}`;
  moreWrap?.classList.toggle('hidden', !state.hasMore);
}

async function load(reset = false) {
  if (state.loading) return;
  state.loading = true;
  if (reset) {
    state.offset = 0;
    state.items = [];
  }
  renderResults();
  try {
    const result = await api.quizzes.listPublic({
      search: state.search,
      category: state.category,
      sort: state.sort,
      limit: PAGE_SIZE,
      offset: state.offset,
    });
    state.total = result.total;
    state.hasMore = result.hasMore;
    state.categories = result.categories || [];
    state.items = reset ? result.items : [...state.items, ...result.items];
    if (reset) renderCategories();
  } catch (error) {
    console.error('[MD LABS] explore failed', error);
    grid.replaceChildren(
      emptyState({
        iconName: 'alert',
        title: 'Could not load quizzes',
        text: error.message || 'Please refresh the page and try again.',
        actionLabel: 'Retry',
        onAction: () => load(true),
      })
    );
    countLabel.textContent = 'Load failed';
    return;
  } finally {
    state.loading = false;
  }
  renderResults();
}

function resetFilters() {
  state.search = '';
  state.category = 'all';
  state.sort = 'popular';
  state.offset = 0;
  if (searchInput) searchInput.value = '';
  if (categorySelect) categorySelect.value = 'all';
  if (sortSelect) sortSelect.value = 'popular';
  syncUrl();
  renderCategories();
  load(true);
}

function boot() {
  const initialSearch = queryParam('search') || '';
  const initialCategory = queryParam('category') || 'all';
  const initialSort = queryParam('sort') || 'popular';
  state.search = initialSearch;
  state.category = initialCategory;
  state.sort = ['popular', 'latest', 'az', 'questions'].includes(initialSort) ? initialSort : 'popular';

  if (searchInput) searchInput.value = state.search;
  if (sortSelect) sortSelect.value = state.sort;
  if (categorySelect) {
    categorySelect.value = 'all';
    categorySelect.addEventListener('change', () => {
      state.category = categorySelect.value;
      state.offset = 0;
      syncUrl();
      renderCategories();
      load(true);
    });
  }
  if (sortSelect) {
    sortSelect.addEventListener('change', () => {
      state.sort = sortSelect.value;
      state.offset = 0;
      syncUrl();
      load(true);
    });
  }
  if (searchInput) {
    searchInput.addEventListener(
      'input',
      debounce(() => {
        state.search = searchInput.value.trim();
        state.offset = 0;
        syncUrl();
        load(true);
      }, 260)
    );
  }
  resetButton?.addEventListener('click', resetFilters);
  moreButton?.addEventListener('click', () => {
    state.offset += PAGE_SIZE;
    load(false);
  });

  const note = qs('#explore-mode-note');
  if (note) note.textContent = IS_LOCAL ? `${MODE_LABEL} · quizzes stored in this browser` : MODE_LABEL;

  mountShell({ active: 'explore' }).then(() => {
    hydrateIcons();
    load(true);
  });
}

boot();
