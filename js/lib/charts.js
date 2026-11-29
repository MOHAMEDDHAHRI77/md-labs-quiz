/** Dependency-free responsive SVG charts used on analytics screens. */
import { el, formatNumber } from './dom.js';

const SVG_NS = 'http://www.w3.org/2000/svg';

function svgEl(tag, attrs = {}) {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, String(value));
  return node;
}

export function emptyChart(container, message = 'No data yet') {
  container.replaceChildren(
    el('div', { class: 'chart-empty' }, message)
  );
}

/**
 * Line/area chart.
 * @param {HTMLElement} container
 * @param {Array<{label:string, value:number}>} points
 */
export function lineChart(container, points, { color = '#6c4cf1', height = 250, format = formatNumber, valueLabel = 'Value' } = {}) {
  if (!points || points.length === 0) {
    emptyChart(container, 'No sessions recorded yet. Play a game to populate this chart.');
    return;
  }
  const width = 720;
  const pad = { top: 22, right: 22, bottom: 42, left: 46 };
  const innerW = width - pad.left - pad.right;
  const innerH = height - pad.top - pad.bottom;
  const values = points.map((p) => Number(p.value) || 0);
  const max = Math.max(1, ...values);
  const min = 0;
  const x = (index) => pad.left + (points.length === 1 ? innerW / 2 : (index / (points.length - 1)) * innerW);
  const y = (value) => pad.top + innerH - ((value - min) / (max - min || 1)) * innerH;

  const svg = svgEl('svg', {
    viewBox: `0 0 ${width} ${height}`,
    role: 'img',
    'aria-label': `${valueLabel} chart with ${points.length} data points`,
    class: 'chart-svg',
  });
  const defs = svgEl('defs');
  const gradientId = `grad-${Math.random().toString(36).slice(2, 8)}`;
  const gradient = svgEl('linearGradient', { id: gradientId, x1: 0, y1: 0, x2: 0, y2: 1 });
  gradient.append(
    svgEl('stop', { offset: '0%', 'stop-color': color, 'stop-opacity': 0.28 }),
    svgEl('stop', { offset: '100%', 'stop-color': color, 'stop-opacity': 0.02 })
  );
  defs.append(gradient);
  svg.append(defs);

  for (let i = 0; i <= 4; i += 1) {
    const value = (max / 4) * i;
    const lineY = y(value);
    svg.append(svgEl('line', { x1: pad.left, x2: width - pad.right, y1: lineY, y2: lineY, class: 'chart-grid' }));
    const label = svgEl('text', { x: pad.left - 10, y: lineY + 4, 'text-anchor': 'end', class: 'chart-axis' });
    label.textContent = format(value);
    svg.append(label);
  }

  const linePath = points
    .map((point, index) => `${index === 0 ? 'M' : 'L'}${x(index).toFixed(2)} ${y(point.value).toFixed(2)}`)
    .join(' ');
  const areaPath = `${linePath} L${x(points.length - 1).toFixed(2)} ${pad.top + innerH} L${x(0).toFixed(2)} ${pad.top + innerH} Z`;
  svg.append(svgEl('path', { d: areaPath, fill: `url(#${gradientId})` }));
  svg.append(svgEl('path', { d: linePath, fill: 'none', stroke: color, 'stroke-width': 3, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }));

  points.forEach((point, index) => {
    const circle = svgEl('circle', {
      cx: x(index),
      cy: y(point.value),
      r: 4.5,
      fill: color,
      stroke: 'var(--surface)',
      'stroke-width': 2.5,
      class: 'chart-dot',
    });
    const title = svgEl('title');
    title.textContent = `${point.label}: ${format(point.value)}`;
    circle.append(title);
    svg.append(circle);
    const showLabel =
      points.length <= 8 || index === 0 || index === points.length - 1 || index % Math.ceil(points.length / 6) === 0;
    if (showLabel) {
      const label = svgEl('text', { x: x(index), y: height - 16, 'text-anchor': 'middle', class: 'chart-axis' });
      label.textContent = point.label;
      svg.append(label);
    }
  });

  container.replaceChildren(svg);
}

/**
 * Horizontal bar chart, ideal for question accuracy.
 * @param {HTMLElement} container
 * @param {Array<{label:string, value:number, meta?:string}>} items
 */
export function barChart(container, items, { max = 100, color = '#28c76f', suffix = '%', emptyMessage = 'No answers recorded yet.' } = {}) {
  if (!items || items.length === 0) {
    emptyChart(container, emptyMessage);
    return;
  }
  const list = el('div', { class: 'hbar-chart' });
  items.forEach((item, index) => {
    const value = Number(item.value) || 0;
    const width = Math.max(2, Math.min(100, (value / (max || 1)) * 100));
    const row = el('div', { class: 'hbar-row' });
    row.innerHTML = `
      <div class="hbar-label" title="${escapeAttr(item.label)}">
        <span class="hbar-index">${index + 1}</span>
        <span>${escapeHtml(item.label)}</span>
      </div>
      <div class="hbar-track" role="img" aria-label="${escapeAttr(item.label)}: ${value}${suffix}">
        <span class="hbar-fill" style="width:${width}%;background:${color}"></span>
      </div>
      <div class="hbar-value">${value}${suffix}${item.meta ? `<small>${escapeHtml(item.meta)}</small>` : ''}</div>`;
    list.append(row);
  });
  container.replaceChildren(list);
}

/** Circular completion meter. */
export function donutChart(container, percent, { label = 'Completion', color = '#6c4cf1', size = 150 } = {}) {
  const value = Math.max(0, Math.min(100, Math.round(Number(percent) || 0)));
  const radius = 54;
  const circumference = 2 * Math.PI * radius;
  const offset = circumference - (value / 100) * circumference;
  const wrapper = el('div', { class: 'donut-chart' });
  wrapper.innerHTML = `
    <svg viewBox="0 0 140 140" width="${size}" height="${size}" role="img" aria-label="${escapeAttr(label)}: ${value}%">
      <circle cx="70" cy="70" r="${radius}" fill="none" stroke="var(--surface-3)" stroke-width="14"/>
      <circle cx="70" cy="70" r="${radius}" fill="none" stroke="${color}" stroke-width="14" stroke-linecap="round"
        stroke-dasharray="${circumference}" stroke-dashoffset="${offset}" transform="rotate(-90 70 70)"/>
    </svg>
    <div class="donut-center">
      <strong>${value}%</strong>
      <span>${escapeHtml(label)}</span>
    </div>`;
  container.replaceChildren(wrapper);
}

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function escapeAttr(value) {
  return escapeHtml(value);
}
