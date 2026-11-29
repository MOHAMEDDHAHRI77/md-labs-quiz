/**
 * QR test: generate codes with our wrapper and decode them with the independent
 * jsQR decoder. jsQR is vendored under tests/vendor so the suite runs from a
 * clean checkout with no install step.
 */
import { buildQr } from '../js/lib/qr.js';
import jsQR from './vendor/jsqr.cjs';

const decode = jsQR.default || jsQR;

const payloads = [
  'http://localhost:5173/join.html?code=ABC123',
  'https://mdlabsquiz.example.com/join.html?code=ZXCV99',
  'https://mdlabs-quiz.netlify.app/join.html?code=Q7M4KP',
  'http://192.168.1.20:5173/join.html?code=TEST42',
  'https://example.com/join.html?code=ÄÖÜ123&note=café',
];

const levels = ['L', 'M', 'Q', 'H'];
let passed = 0;
let failed = 0;

function renderModules(modules, scale = 6, margin = 4) {
  const count = modules.length;
  const size = (count + margin * 2) * scale;
  const data = new Uint8ClampedArray(size * size * 4);
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const row = Math.floor(y / scale) - margin;
      const col = Math.floor(x / scale) - margin;
      const dark =
        row >= 0 && row < count && col >= 0 && col < count ? modules[row][col] : false;
      const value = dark ? 0 : 255;
      const offset = (y * size + x) * 4;
      data[offset] = value;
      data[offset + 1] = value;
      data[offset + 2] = value;
      data[offset + 3] = 255;
    }
  }
  return { data, size };
}

for (const payload of payloads) {
  for (const level of levels) {
    try {
      const { modules, size } = buildQr(payload, { ecc: level });
      const { data, size: pixels } = renderModules(modules);
      const result = decode(data, pixels, pixels);
      if (!result || result.data !== payload) {
        failed += 1;
        console.error(`FAIL [${level}] ${payload} → ${result?.data ?? 'no decode'} (modules ${size})`);
      } else {
        passed += 1;
      }
    } catch (error) {
      failed += 1;
      console.error(`ERROR [${level}] ${payload}:`, error.message);
    }
  }
}

// Also verify room-code invitation helpers produce a scannable join URL.
const { invitationUrl } = await import('../js/config.js');
const invite = invitationUrl('ABC123');
if (!invite.includes('/join.html?code=ABC123')) {
  failed += 1;
  console.error('FAIL invitationUrl did not contain join path');
}

console.log(`\nQR tests: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
