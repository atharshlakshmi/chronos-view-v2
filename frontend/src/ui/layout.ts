/**
 * Keeps the left column (top bar + cards) clear of the bottom bars: its height stops above
 * any bottom element it would cover (years bar, activity pill, credits), and the column
 * scrolls instead. Recomputed when those elements change size, appear or disappear.
 */
const GAP = 10;

export function keepColumnClear(column: HTMLElement, bottoms: () => (HTMLElement | null)[]): void {
  const update = (): void => {
    const col = column.getBoundingClientRect();
    let limit = window.innerHeight - GAP;
    for (const el of bottoms()) {
      if (!el) continue;
      const r = el.getBoundingClientRect();
      if (r.height === 0) continue; // hidden
      if (r.right <= col.left || r.left >= col.right) continue; // beside the column
      limit = Math.min(limit, r.top - GAP);
    }
    column.style.maxHeight = `${Math.max(120, Math.floor(limit - col.top))}px`;
  };
  const ro = new ResizeObserver(update);
  const watch = (): void => {
    ro.disconnect();
    for (const el of bottoms()) if (el) ro.observe(el);
  };
  watch();
  // Bottom elements can be created later (the years bar, the activity pill).
  new MutationObserver(() => {
    watch();
    update();
  }).observe(column.parentElement ?? document.body, { childList: true });
  window.addEventListener('resize', update);
  update();
}
