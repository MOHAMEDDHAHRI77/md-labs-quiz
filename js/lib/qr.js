/**
 * Real QR code generation for room invitations.
 *
 * Uses the vendored, MIT-licensed qrcode-generator encoder (js/vendor) and adds
 * SVG/Canvas rendering, PNG download and invitation helpers. The encoded payload
 * is always the live join URL, so a phone camera opens join.html?code=…
 */
import qrcode from '../vendor/qrcode.mjs';
import { invitationUrl } from '../config.js';

// Make the encoder UTF-8 safe for any site URL.
qrcode.stringToBytes = (value) => Array.from(new TextEncoder().encode(value));

export function buildQr(text, { ecc = 'M', version = 0 } = {}) {
  const payload = String(text || '').trim();
  if (!payload) throw new Error('QR payload is empty.');
  const qr = qrcode(version, ecc);
  qr.addData(payload);
  qr.make();
  const count = qr.getModuleCount();
  const modules = Array.from({ length: count }, (_, row) =>
    Array.from({ length: count }, (_, col) => qr.isDark(row, col))
  );
  return { modules, size: count, payload };
}

export function invitationQr(code, options = {}) {
  return buildQr(invitationUrl(code), options);
}

function escapeXml(value) {
  return String(value).replace(/[<>&"']/g, (char) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' }[char]));
}

/**
 * Render a crisp SVG QR code (no raster blur). Includes the mandatory quiet zone.
 */
export function qrSvg(text, { size = 240, margin = 4, dark = '#2b1b6e', light = '#ffffff', ecc = 'M', label = '' } = {}) {
  const { modules, size: count } = buildQr(text, { ecc });
  const total = count + margin * 2;
  let path = '';
  for (let row = 0; row < count; row += 1) {
    for (let col = 0; col < count; col += 1) {
      if (modules[row][col]) path += `M${col + margin} ${row + margin}h1v1h-1z`;
    }
  }
  const labelHeight = label ? Math.round(size * 0.1) : 0;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size + labelHeight}" viewBox="0 0 ${total} ${total + (label ? 4 : 0)}" role="img" aria-label="QR code to join the quiz room">
    <rect width="${total}" height="${total + (label ? 4 : 0)}" fill="${light}"/>
    <path d="${path}" fill="${dark}" shape-rendering="crispEdges"/>
    ${label ? `<text x="${total / 2}" y="${total + 2.4}" text-anchor="middle" font-family="Segoe UI, Arial, sans-serif" font-size="2.6" font-weight="700" fill="${dark}">${escapeXml(label)}</text>` : ''}
  </svg>`;
}

/** Draw the QR onto an existing canvas at device-pixel resolution. */
export function drawQr(canvas, text, { size = 280, margin = 4, dark = '#2b1b6e', light = '#ffffff', ecc = 'M' } = {}) {
  if (!(canvas instanceof HTMLCanvasElement)) throw new Error('drawQr needs a canvas element.');
  const { modules, size: count } = buildQr(text, { ecc });
  const dpr = Math.min(3, window.devicePixelRatio || 1);
  const total = count + margin * 2;
  const cell = Math.max(1, Math.floor((size * dpr) / total));
  const pixels = total * cell;
  canvas.width = pixels;
  canvas.height = pixels;
  canvas.style.width = `${size}px`;
  canvas.style.height = `${size}px`;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = light;
  ctx.fillRect(0, 0, pixels, pixels);
  ctx.fillStyle = dark;
  for (let row = 0; row < count; row += 1) {
    for (let col = 0; col < count; col += 1) {
      if (modules[row][col]) {
        ctx.fillRect((col + margin) * cell, (row + margin) * cell, cell, cell);
      }
    }
  }
  return canvas;
}

export function qrDataUrl(text, { size = 720, margin = 4, dark = '#2b1b6e', light = '#ffffff', ecc = 'M' } = {}) {
  if (typeof document === 'undefined') throw new Error('qrDataUrl is browser-only.');
  const canvas = document.createElement('canvas');
  drawQr(canvas, text, { size, margin, dark, light, ecc });
  return canvas.toDataURL('image/png');
}

export async function downloadQrPng(text, filename = 'md-labs-quiz-room.png', options = {}) {
  const canvas = document.createElement('canvas');
  drawQr(canvas, text, { size: 1024, margin: 4, ...options });
  const blob = await new Promise((resolve, reject) => {
    canvas.toBlob((result) => (result ? resolve(result) : reject(new Error('PNG export failed.'))), 'image/png');
  });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
  return blob;
}

export async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.append(area);
    area.select();
    let ok = false;
    try {
      ok = document.execCommand('copy');
    } catch {
      ok = false;
    }
    area.remove();
    return ok;
  }
}

export { invitationUrl };
