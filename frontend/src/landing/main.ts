import './landing.css';

/**
 * #VibeWalk landing page (frontend/landing/index.html, served at /landing/): the hero's
 * photo / Snow wipe follows the pointer or keyboard, and sways gently by itself until then;
 * the top bar turns solid once scrolled; sections fade in as they scroll into view.
 */
const wipe = document.querySelector<HTMLElement>('.wipe');
const range = document.querySelector<HTMLInputElement>('.wipe__range');
const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;

function setCut(pct: number): void {
  wipe?.style.setProperty('--cut', `${pct.toFixed(2)}%`);
  if (range) range.value = String(Math.round(pct));
}

if (wipe && range) {
  let touched = false;
  const take = (): void => {
    touched = true;
  };
  range.addEventListener('input', () => {
    take();
    setCut(Number(range.value));
  });
  wipe.addEventListener('pointermove', (e) => {
    const r = wipe.getBoundingClientRect();
    take();
    setCut(Math.min(100, Math.max(0, ((e.clientX - r.left) / r.width) * 100)));
  });
  wipe.addEventListener('pointerdown', take);

  if (!reduced) {
    const start = performance.now();
    const sway = (now: number): void => {
      if (touched) return;
      // Slow ease between ~30% and ~70% of the width, starting from the middle.
      setCut(50 + 20 * Math.sin((now - start) / 2600));
      requestAnimationFrame(sway);
    };
    requestAnimationFrame(sway);
  }
}

const nav = document.querySelector<HTMLElement>('.nav');
const solid = (): void => void nav?.classList.toggle('is-solid', window.scrollY > 24);
addEventListener('scroll', solid, { passive: true });
solid();

const sections = document.querySelectorAll<HTMLElement>('.reveal');
if (reduced || !('IntersectionObserver' in window)) {
  sections.forEach((s) => s.classList.add('is-in'));
} else {
  const io = new IntersectionObserver(
    (entries) => {
      for (const e of entries) {
        if (!e.isIntersecting) continue;
        e.target.classList.add('is-in');
        io.unobserve(e.target);
      }
    },
    { threshold: 0.12 },
  );
  sections.forEach((s) => io.observe(s));
}
