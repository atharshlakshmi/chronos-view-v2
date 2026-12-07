import { LOOK_PRESETS } from '../looks/params';
import type { Place } from '../map/search';
import { MAX_STOPS, type TourState, type TourView } from '../tour/TourController';
import { icons } from './icons';

export interface TourPanelHandlers {
  onSearch: (q: string) => Promise<Place[]>;
  onPlace: (p: Place) => void;
  onOpenRoute: (id: string | null) => void;
  onRecord: (on: boolean) => void;
  onFollow: () => void;
  onClear: () => void;
  onPickLook: (preset: string | null) => void;
  onGenerate: () => void;
  onCancel: () => void;
  onStep: (dir: 1 | -1) => void;
  onPlay: () => void;
}

/**
 * The Tour card (route icon in the top bar): find a place, build or open a route, make the
 * Looks card's vibe for every stop, and play the route back. Lives in the left column.
 */
export class TourPanel implements TourView {
  readonly el: HTMLElement;
  private readonly results: HTMLElement;
  private readonly searchInput: HTMLInputElement;
  private readonly routeSelect: HTMLSelectElement;
  private readonly routeInfo: HTMLElement;
  private readonly recordBtn: HTMLButtonElement;
  private readonly followBtn: HTMLButtonElement;
  private readonly clearBtn: HTMLButtonElement;
  private readonly lookSelect: HTMLSelectElement;
  private readonly genBtn: HTMLButtonElement;
  private readonly genNote: HTMLElement;
  private readonly bar: HTMLElement;
  private readonly track: HTMLElement;
  private readonly prev: HTMLButtonElement;
  private readonly play: HTMLButtonElement;
  private readonly next: HTMLButtonElement;
  private readonly where: HTMLElement;
  private last: TourState | null = null;

  constructor(anchor: HTMLElement, h: TourPanelHandlers) {
    this.el = document.createElement('section');
    this.el.className = 'tour glass';
    this.el.hidden = true;
    this.el.setAttribute('aria-label', 'Tour');
    this.el.innerHTML = `
      <div class="tour__head">
        <h2>Tour</h2>
        <form class="tour__search">${icons.search}
          <input type="search" placeholder="Find a place" aria-label="Find a place" />
        </form>
      </div>
      <ul class="tour__results" hidden></ul>
      <div class="tour__section">
        <div class="tour__label">Route <span class="tour__info"></span></div>
        <div class="tour__routerow">
          <select class="tour__route" aria-label="Route"><option value="">None</option></select>
          <button type="button" class="icon-btn tour__clear" aria-label="Close the route" title="Close the route">${icons.close}</button>
        </div>
        <div class="tour__chips">
          <button type="button" class="chip tour__record">${icons.record}<span>Record walk</span></button>
          <button type="button" class="chip tour__follow" title="Step along the street in the view direction">${icons.follow}<span>Follow street</span></button>
        </div>
      </div>
      <div class="tour__section tour__make">
        <div class="tour__label">Look</div>
        <select class="tour__look" aria-label="Look" title="One look shared along the whole route: a building looks the same from every stop"><option value="">Photo</option>${LOOK_PRESETS.map((p) => `<option value="${p.id}">${p.label}</option>`).join('')}</select>
        <div class="tour__status">
          <span class="tour__meter"><i class="tour__bar"></i></span>
          <span class="tour__note"></span>
        </div>
        <button type="button" class="btn btn--primary tour__gen"></button>
      </div>
      <div class="tour__play">
        <button type="button" class="icon-btn tour__prev" aria-label="Previous stop" title="Previous stop">${icons.prev}</button>
        <button type="button" class="icon-btn tour__playbtn" aria-label="Play">${icons.play}</button>
        <button type="button" class="icon-btn tour__next" aria-label="Next stop" title="Next stop">${icons.next}</button>
        <span class="tour__track"><i></i></span>
        <span class="tour__where"></span>
      </div>`;
    anchor.after(this.el);
    const q = <T extends HTMLElement>(sel: string): T => this.el.querySelector<T>(sel)!;
    this.searchInput = q('.tour__search input');
    this.results = q('.tour__results');
    this.routeSelect = q('.tour__route');
    this.routeInfo = q('.tour__info');
    this.recordBtn = q('.tour__record');
    this.followBtn = q('.tour__follow');
    this.clearBtn = q('.tour__clear');
    this.lookSelect = q('.tour__look');
    this.genBtn = q('.tour__gen');
    this.genNote = q('.tour__note');
    this.bar = q('.tour__bar');
    this.track = q('.tour__track i');
    this.prev = q('.tour__prev');
    this.play = q('.tour__playbtn');
    this.next = q('.tour__next');
    this.where = q('.tour__where');

    q<HTMLFormElement>('.tour__search').addEventListener('submit', (e) => {
      e.preventDefault();
      void this.search(h);
    });
    this.routeSelect.addEventListener('change', () =>
      h.onOpenRoute(this.routeSelect.value || null),
    );
    this.recordBtn.addEventListener('click', () => h.onRecord(!this.last?.recording));
    this.followBtn.addEventListener('click', () => h.onFollow());
    this.clearBtn.addEventListener('click', () => h.onClear());
    this.lookSelect.addEventListener('change', () => h.onPickLook(this.lookSelect.value || null));
    this.genBtn.addEventListener('click', () => (this.last?.job ? h.onCancel() : h.onGenerate()));
    this.prev.addEventListener('click', () => h.onStep(-1));
    this.next.addEventListener('click', () => h.onStep(1));
    this.play.addEventListener('click', () => h.onPlay());
  }

  get open(): boolean {
    return !this.el.hidden;
  }

  setOpen(open: boolean): void {
    this.el.hidden = !open;
    if (open) this.searchInput.focus();
  }

  private async search(h: TourPanelHandlers): Promise<void> {
    const text = this.searchInput.value;
    this.results.hidden = false;
    this.results.innerHTML = '<li class="tour__hint">Searching…</li>';
    try {
      const places = await h.onSearch(text);
      this.results.innerHTML = '';
      if (!places.length) {
        this.results.innerHTML = '<li class="tour__hint">No places found.</li>';
        return;
      }
      for (const p of places) {
        const li = document.createElement('li');
        const b = document.createElement('button');
        b.type = 'button';
        b.innerHTML = `<span></span><small></small>`;
        b.querySelector('span')!.textContent = p.name.split(',').slice(0, 2).join(',');
        b.querySelector('small')!.textContent = [p.kind, ...p.name.split(',').slice(2, 4)]
          .filter(Boolean)
          .join(' · ');
        b.addEventListener('click', () => {
          this.results.hidden = true;
          h.onPlace(p);
        });
        li.append(b);
        this.results.append(li);
      }
      const credit = document.createElement('li');
      credit.className = 'tour__hint';
      credit.innerHTML =
        'Search: <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">© OpenStreetMap contributors</a> (Nominatim)';
      this.results.append(credit);
    } catch (err) {
      this.results.innerHTML = '';
      const li = document.createElement('li');
      li.className = 'tour__hint';
      li.textContent = err instanceof Error ? err.message : 'Search failed.';
      this.results.append(li);
    }
  }

  render(s: TourState): void {
    this.last = s;
    // Routes
    const want = s.route?.id ?? '';
    const options = [
      `<option value="">${s.route && !s.routes.some((r) => r.id === s.route!.id) ? 'Unsaved route' : 'None'}</option>`,
      ...s.routes.map((r) => `<option value="${r.id}"></option>`),
    ];
    if (this.routeSelect.dataset.sig !== JSON.stringify(s.routes)) {
      this.routeSelect.innerHTML = options.join('');
      s.routes.forEach((r, i) => {
        // "Helsinki Market Square (demo walk, 20 steps)" → "Helsinki Market Square · 21 stops"
        this.routeSelect.options[i + 1]!.textContent = `${r.name.replace(/\s*\(.*\)\s*$/, '')} · ${r.stops} stops`;
        this.routeSelect.options[i + 1]!.title = r.name;
      });
      this.routeSelect.dataset.sig = JSON.stringify(s.routes);
    }
    this.routeSelect.value = s.routes.some((r) => r.id === want) ? want : '';

    const n = s.route?.stops.length ?? 0;
    this.routeInfo.textContent = s.route
      ? `${n} stop${n === 1 ? '' : 's'} · ${Math.round(s.lengthM)} m${s.recording ? ` · recording (max ${MAX_STOPS})` : ''}`
      : '';
    this.recordBtn.querySelector('span')!.textContent = s.recording ? 'Stop recording' : 'Record walk';
    this.recordBtn.classList.toggle('chip--rec', s.recording);
    this.clearBtn.hidden = !s.route;
    // Looks and playback only mean something once there is a route.
    this.el.querySelector<HTMLElement>('.tour__make')!.hidden = !s.route;
    this.el.querySelector<HTMLElement>('.tour__play')!.hidden = !s.route;

    // The picked look (always shared along the route, owner 12-07) and whether this route has it yet
    this.lookSelect.value = s.preset ?? '';
    const ready = s.readyStops;
    const made = s.activeLook && s.activeLook.id !== 'pending' ? s.activeLook : null;
    const share = s.job ? s.job.progress : n ? ready / n : 0;
    this.genBtn.textContent = s.job
      ? 'Cancel'
      : ready === 0
        ? `Make ${s.vibeLabel || 'a look'} for all stops`
        : `Finish the other ${n - ready}`;
    this.genBtn.classList.toggle('btn--primary', !s.job);
    this.genBtn.hidden = !s.preset || (!s.job && (ready >= n || !s.canGenerate));
    const status = this.el.querySelector<HTMLElement>('.tour__status')!;
    status.hidden = !s.preset;
    status.dataset.state = s.job ? 'busy' : ready >= n && n > 0 ? 'done' : ready > 0 ? 'part' : 'none';
    this.genNote.textContent = s.job
      ? `Making… ${s.job.done} of ${n}${s.job.message === 'queued' ? ' (queued)' : ''}`
      : ready >= n && n > 0
        ? `Ready on all ${n} stops`
        : ready > 0
          ? `Ready on ${ready} of ${n} stops`
          : s.online
            ? 'Not made for this route yet'
            : 'Not made yet · start the backend to make it';
    status.title = s.job
      ? 'Finished stops show their look already: walk ahead'
      : made?.meanWarpError != null
        ? `Warp error ${made.meanWarpError} (how much neighbouring stops differ; lower is steadier)`
        : '';
    this.bar.style.width = `${Math.round(share * 100)}%`;

    // Playback
    this.prev.disabled = !s.route || s.index <= 0;
    this.next.disabled = !s.route || s.index >= n - 1;
    this.play.disabled = !s.route || n < 2;
    this.play.innerHTML = s.playing ? icons.pause : icons.play;
    this.play.setAttribute('aria-label', s.playing ? 'Pause' : 'Play');
    this.play.classList.toggle('icon-btn--on', s.playing);
    this.where.textContent = s.route ? (s.index >= 0 ? `${s.index + 1} / ${n}` : 'off route') : '';
    this.track.style.width = `${s.index >= 0 && n > 1 ? Math.round((s.index / (n - 1)) * 100) : 0}%`;
  }
}
