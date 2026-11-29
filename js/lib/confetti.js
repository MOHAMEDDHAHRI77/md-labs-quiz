/** Lightweight confetti celebration (canvas, reduced-motion aware). */
import { prefersReducedMotion } from './dom.js';

const COLORS = ['#6c4cf1', '#ffc857', '#28c76f', '#ffb43d', '#8fbcff', '#ffd980', '#8ee0b1'];

export function celebrate({ count = 90, duration = 2600, originY = 0.32 } = {}) {
  if (prefersReducedMotion()) return () => {};
  const canvas = document.createElement('canvas');
  canvas.className = 'confetti-canvas';
  canvas.setAttribute('aria-hidden', 'true');
  Object.assign(canvas.style, {
    position: 'fixed',
    inset: '0',
    width: '100%',
    height: '100%',
    pointerEvents: 'none',
    zIndex: '350',
  });
  document.body.append(canvas);
  const ctx = canvas.getContext('2d');
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const width = window.innerWidth;
  const height = window.innerHeight;
  canvas.width = width * dpr;
  canvas.height = height * dpr;
  ctx.scale(dpr, dpr);

  const particles = Array.from({ length: count }, () => ({
    x: width * (0.15 + Math.random() * 0.7),
    y: height * originY * Math.random(),
    vx: (Math.random() - 0.5) * 5.5,
    vy: -Math.random() * 9 - 2,
    gravity: 0.18 + Math.random() * 0.12,
    size: 5 + Math.random() * 7,
    rotation: Math.random() * Math.PI,
    spin: (Math.random() - 0.5) * 0.24,
    color: COLORS[Math.floor(Math.random() * COLORS.length)],
    shape: Math.random() > 0.72 ? 'circle' : 'rect',
    opacity: 0.85 + Math.random() * 0.15,
  }));

  const start = performance.now();
  let raf = 0;
  const frame = (time) => {
    const elapsed = time - start;
    ctx.clearRect(0, 0, width, height);
    for (const particle of particles) {
      particle.vy += particle.gravity;
      particle.x += particle.vx;
      particle.y += particle.vy;
      particle.rotation += particle.spin;
      particle.vx *= 0.995;
      const fade = Math.max(0, 1 - Math.max(0, elapsed - duration * 0.55) / (duration * 0.45));
      ctx.save();
      ctx.globalAlpha = particle.opacity * fade;
      ctx.translate(particle.x, particle.y);
      ctx.rotate(particle.rotation);
      ctx.fillStyle = particle.color;
      if (particle.shape === 'circle') {
        ctx.beginPath();
        ctx.arc(0, 0, particle.size / 2, 0, Math.PI * 2);
        ctx.fill();
      } else {
        ctx.fillRect(-particle.size / 2, -particle.size / 4, particle.size, particle.size / 2);
      }
      ctx.restore();
    }
    if (elapsed < duration) raf = requestAnimationFrame(frame);
    else canvas.remove();
  };
  raf = requestAnimationFrame(frame);
  return () => {
    cancelAnimationFrame(raf);
    canvas.remove();
  };
}
