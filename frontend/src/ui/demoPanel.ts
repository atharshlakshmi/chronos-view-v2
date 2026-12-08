import { DEMO_ROUTE, DEMO_ROUTES, DEMOS, type DemoRouteId, type DemoSpec, type DemoState } from '../demo/DemoPlayer';
import { icons } from './icons';

/**
 * Stage 4c: the Demos list at the top of the Tour card (a row per demo; click again stops),
 * with the route they walk beside the label when there is more than one.
 */
export class DemoPanel {
  readonly el: HTMLElement;
  private readonly rows = new Map<DemoSpec['id'], HTMLButtonElement>();
  private readonly routes = new Map<DemoRouteId, HTMLButtonElement>();

  constructor(
    anchor: HTMLElement,
    h: { onPlay: (id: DemoSpec['id']) => void; onStop: () => void; onRoute: (id: DemoRouteId) => void },
  ) {
    this.el = document.createElement('div');
    this.el.className = 'tour__section demos';
    this.el.innerHTML = `<div class="tour__label">Demos <span class="seg demos__route" role="group" aria-label="Demo route"></span></div><div class="demos__list"></div>`;
    const seg = this.el.querySelector<HTMLElement>('.demos__route')!;
    // One route: no picker.
    if (DEMO_ROUTES.length < 2) seg.remove();
    for (const r of DEMO_ROUTES.length < 2 ? [] : DEMO_ROUTES) {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = r.label;
      b.title = `${r.title} · 20 steps`;
      b.addEventListener('click', () => h.onRoute(r.id));
      seg.append(b);
      this.routes.set(r.id, b);
    }
    const list = this.el.querySelector<HTMLElement>('.demos__list')!;
    for (const d of DEMOS) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'demo';
      b.title = d.title;
      b.innerHTML = `<span class="demo__icon"></span><span class="demo__text"><b></b><small></small></span><i class="demo__bar"></i>`;
      b.querySelector('b')!.textContent = d.label;
      b.addEventListener('click', () => (b.dataset.playing ? h.onStop() : h.onPlay(d.id)));
      list.append(b);
      this.rows.set(d.id, b);
    }
    anchor.after(this.el);
    this.render({ playing: null, route: DEMO_ROUTE, step: 0, steps: 0, preparing: false });
  }

  render(s: DemoState): void {
    for (const [id, b] of this.routes) b.classList.toggle('is-on', id === s.route);
    for (const d of DEMOS) {
      const b = this.rows.get(d.id)!;
      const on = s.playing === d.id;
      b.classList.toggle('is-on', on);
      if (on) b.dataset.playing = '1';
      else delete b.dataset.playing;
      b.querySelector('.demo__icon')!.innerHTML = on ? icons.stop : icons.play;
      b.querySelector('small')!.textContent = !on
        ? d.blurb
        : s.preparing
          ? 'Loading the stops…'
          : `Step ${s.step} of ${s.steps}`;
      b.querySelector<HTMLElement>('.demo__bar')!.style.width =
        on && !s.preparing && s.steps ? `${Math.round((s.step / s.steps) * 100)}%` : '0';
    }
  }
}
