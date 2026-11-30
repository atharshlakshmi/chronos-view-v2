import type { LookBlend, LooksView } from '../looks/LooksController';
import { LOOK_PRESETS, type LightMode, type Vibe } from '../looks/params';

export interface LooksPanelHandlers {
  onVibe: (v: Partial<Vibe>, generate?: boolean) => void;
  onShowLook: (on: boolean) => void;
  onBlend: (b: Partial<LookBlend>) => void;
  onGenerate: () => void;
  onCancel: () => void;
}

/**
 * The Looks card (opened from the top bar's wand): preset chips, a free-text prompt, the
 * light to use, the before/after toggle and the state of the look for the pano on screen.
 * It sits in the left column under the bar, like the settings menu.
 */
export class LooksPanel implements LooksView {
  readonly el: HTMLElement;
  private readonly chips: HTMLElement;
  private readonly prompt: HTMLInputElement;
  private readonly light: HTMLSelectElement;
  private readonly custom: HTMLElement;
  private readonly bearing: HTMLInputElement;
  private readonly altitude: HTMLInputElement;
  private readonly sunText: HTMLElement;
  private readonly size: HTMLSelectElement;
  private readonly amount: HTMLInputElement;
  private readonly detail: HTMLInputElement;
  private readonly effects: HTMLInputElement;
  private readonly status: HTMLElement;
  private readonly bar: HTMLElement;
  private readonly action: HTMLButtonElement;
  private readonly before: HTMLButtonElement;
  private readonly after: HTMLButtonElement;
  private last: Parameters<LooksView['render']>[0] | null = null;

  constructor(anchor: HTMLElement, h: LooksPanelHandlers) {
    this.el = document.createElement('section');
    this.el.className = 'looks glass';
    this.el.hidden = true;
    this.el.setAttribute('aria-label', 'Looks');
    this.el.innerHTML = `
      <div class="looks__head">
        <h2>Looks</h2>
        <div class="seg" role="group" aria-label="Before and after (B)">
          <button type="button" data-show="0" title="The photo (B)">Photo</button>
          <button type="button" data-show="1" title="The look (B)">Look</button>
        </div>
      </div>
      <div class="looks__chips" role="listbox" aria-label="Presets"></div>
      <form class="looks__prompt">
        <input type="text" maxlength="300" placeholder="Or describe a look…" aria-label="Describe a look" />
      </form>
      <div class="looks__foot">
        <div class="looks__status" role="status"></div>
        <span class="looks__bar"><i></i></span>
        <button type="button" class="btn btn--primary looks__action" hidden></button>
      </div>
      <details class="fold">
        <summary>Options</summary>
        <div class="fold__body">
      <label class="field"><span>Light</span>
        <select class="looks__light">
          <option value="photo">As photographed</option>
          <option value="capture">Sun at capture time</option>
          <option value="custom">Choose the sun…</option>
        </select>
      </label>
      <div class="looks__custom" hidden>
        <label class="field field--stack"><span>Sun direction <b class="looks__sun"></b></span>
          <input type="range" class="looks__bearing" min="0" max="355" step="5" />
        </label>
        <label class="field field--stack"><span>Sun height</span>
          <input type="range" class="looks__altitude" min="5" max="70" step="5" />
        </label>
      </div>
      <label class="field field--stack" title="How strongly the look shows over the photo"><span>Strength <b class="looks__amount-val"></b></span>
        <input type="range" class="looks__amount" min="0" max="100" step="5" />
      </label>
      <label class="field field--stack" title="Keep the photo's own windows, signs and textures under the look's colours and light"><span>Photo detail <b class="looks__detail-val"></b></span>
        <input type="range" class="looks__detail" min="0" max="100" step="5" />
      </label>
      <label class="check" title="Fog by real distance, wet ground with reflections, falling snow or rain (from depth)">
        <input type="checkbox" class="looks__effects" /> Weather effects
      </label>
      <label class="field"><span>Quality</span>
        <select class="looks__size">
          <option value="preview">Quick · ~30 s</option>
          <option value="standard">High quality · ~2 min</option>
        </select>
      </label>
        </div>
      </details>`;
    anchor.after(this.el);
    this.chips = this.el.querySelector('.looks__chips')!;
    this.prompt = this.el.querySelector('.looks__prompt input')!;
    this.light = this.el.querySelector('.looks__light')!;
    this.custom = this.el.querySelector('.looks__custom')!;
    this.bearing = this.el.querySelector('.looks__bearing')!;
    this.altitude = this.el.querySelector('.looks__altitude')!;
    this.sunText = this.el.querySelector('.looks__sun')!;
    this.size = this.el.querySelector('.looks__size')!;
    this.amount = this.el.querySelector('.looks__amount')!;
    this.detail = this.el.querySelector('.looks__detail')!;
    this.effects = this.el.querySelector('.looks__effects')!;
    const pct = (el: HTMLInputElement, cls: string): void => {
      this.el.querySelector(cls)!.textContent = `${el.value}%`;
    };
    this.amount.addEventListener('input', () => {
      pct(this.amount, '.looks__amount-val');
      h.onBlend({ amount: Number(this.amount.value) / 100 });
    });
    this.detail.addEventListener('input', () => {
      pct(this.detail, '.looks__detail-val');
      h.onBlend({ detail: Number(this.detail.value) / 100 });
    });
    this.effects.addEventListener('change', () => h.onBlend({ effects: this.effects.checked }));
    this.status = this.el.querySelector('.looks__status')!;
    this.bar = this.el.querySelector('.looks__bar i')!;
    this.action = this.el.querySelector('.looks__action')!;
    this.before = this.el.querySelector('[data-show="0"]')!;
    this.after = this.el.querySelector('[data-show="1"]')!;

    for (const p of [{ id: '', label: 'Original' }, ...LOOK_PRESETS]) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'chip';
      b.dataset.preset = p.id;
      b.textContent = p.label;
      b.setAttribute('role', 'option');
      b.addEventListener('click', () => {
        const current = this.last?.vibe.preset ?? '';
        if (p.id === '') return h.onVibe({ preset: null, prompt: '' });
        // Clicking the active preset again goes back to the photo.
        h.onVibe(current === p.id ? { preset: null, prompt: '' } : { preset: p.id, prompt: '' });
      });
      this.chips.append(b);
    }
    this.el.querySelector('form')!.addEventListener('submit', (e) => {
      e.preventDefault();
      const text = this.prompt.value.trim();
      if (text) h.onVibe({ preset: null, prompt: text });
    });
    this.light.addEventListener('change', () => h.onVibe({ light: this.light.value as LightMode }));
    const sun = (): void => {
      this.sunText.textContent = `${this.bearing.value}°`;
      h.onVibe(
        {
          customSun: { bearing: Number(this.bearing.value), altitude: Number(this.altitude.value) },
        },
        false,
      );
    };
    this.bearing.addEventListener('change', sun);
    this.altitude.addEventListener('change', sun);
    this.bearing.addEventListener(
      'input',
      () => (this.sunText.textContent = `${this.bearing.value}°`),
    );
    this.size.addEventListener('change', () =>
      h.onVibe({ size: this.size.value as Vibe['size'] }, false),
    );
    this.before.addEventListener('click', () => h.onShowLook(false));
    this.after.addEventListener('click', () => h.onShowLook(true));
    this.action.addEventListener('click', () =>
      this.last?.status.kind === 'working' ? h.onCancel() : h.onGenerate(),
    );
  }

  get open(): boolean {
    return !this.el.hidden;
  }

  setOpen(open: boolean): void {
    this.el.hidden = !open;
  }

  render(state: Parameters<LooksView['render']>[0]): void {
    this.last = state;
    const { vibe, status, online, showLook, blend } = state;
    if (document.activeElement !== this.amount) {
      this.amount.value = String(Math.round(blend.amount * 100));
    }
    if (document.activeElement !== this.detail) {
      this.detail.value = String(Math.round(blend.detail * 100));
    }
    this.el.querySelector('.looks__amount-val')!.textContent = `${this.amount.value}%`;
    this.el.querySelector('.looks__detail-val')!.textContent = `${this.detail.value}%`;
    this.effects.checked = blend.effects;
    for (const b of this.chips.querySelectorAll<HTMLButtonElement>('.chip')) {
      const on = (b.dataset.preset || null) === vibe.preset && (!!vibe.preset || !vibe.prompt);
      b.classList.toggle('is-on', on);
      b.setAttribute('aria-selected', String(on));
    }
    if (document.activeElement !== this.prompt) this.prompt.value = vibe.prompt;
    this.light.value = vibe.light;
    this.custom.hidden = vibe.light !== 'custom';
    this.bearing.value = String(vibe.customSun.bearing);
    this.altitude.value = String(vibe.customSun.altitude);
    this.sunText.textContent = `${vibe.customSun.bearing}°`;
    this.size.value = vibe.size;

    const hasLook = status.kind !== 'none';
    this.before.disabled = this.after.disabled = !hasLook;
    this.before.classList.toggle('is-on', !hasLook || !showLook);
    this.after.classList.toggle('is-on', hasLook && showLook);

    let text = '';
    let action = '';
    let progress: number | null = null;
    switch (status.kind) {
      case 'none':
        text = online ? '' : 'Start the backend to make new looks.';
        break;
      case 'ready':
        text =
          status.showing || !showLook
            ? `${status.label}: ready here.`
            : `${status.label}: loading…`;
        if (status.legacy) {
          text = `${status.label}: showing an older version that repaints everything.`;
          if (status.canGenerate) action = 'Make the weather version';
        }
        break;
      case 'missing':
        text = status.canGenerate
          ? `${status.label}: not made for this spot yet.`
          : `${status.label}: not made here. ${status.reason ?? ''}`;
        if (status.canGenerate) action = 'Make it here';
        break;
      case 'working':
        text = `${status.label}: ${status.message === 'queued' ? 'queued' : status.message || 'working'}…`;
        progress = status.progress;
        action = 'Cancel';
        break;
    }
    this.status.textContent = text;
    this.action.hidden = !action;
    this.action.textContent = action;
    this.action.classList.toggle('btn--primary', action !== 'Cancel');
    this.bar.parentElement!.hidden = progress === null;
    this.bar.style.width = `${Math.round((progress ?? 0) * 100)}%`;
    this.status.parentElement!.hidden = !text && !action && progress === null;
    this.el.dataset.online = String(online);
  }
}
