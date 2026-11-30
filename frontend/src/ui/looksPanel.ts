import type { LookBlend, LooksView } from '../looks/LooksController';
import { LOOK_PRESETS, type Vibe } from '../looks/params';

export interface LooksPanelHandlers {
  onVibe: (v: Partial<Vibe>, generate?: boolean) => void;
  onShowLook: (on: boolean) => void;
  onBlend: (b: Partial<LookBlend>) => void;
  onGenerate: () => void;
  onCancel: () => void;
}

/**
 * The Looks card (opened from the top bar's wand): the three preset chips (Stage 5b), the
 * before/after toggle and the state of the look for the pano on screen; Options holds how
 * the look is drawn (strength, photo detail, weather effects).
 * It sits in the left column under the bar, like the settings menu.
 */
export class LooksPanel implements LooksView {
  readonly el: HTMLElement;
  private readonly chips: HTMLElement;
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
      <div class="looks__foot">
        <div class="looks__status" role="status"></div>
        <span class="looks__bar"><i></i></span>
        <button type="button" class="btn btn--primary looks__action" hidden></button>
      </div>
      <details class="fold">
        <summary>Options</summary>
        <div class="fold__body">
      <label class="field field--stack" title="How strongly the look shows over the photo"><span>Strength <b class="looks__amount-val"></b></span>
        <input type="range" class="looks__amount" min="0" max="100" step="5" />
      </label>
      <label class="field field--stack" title="Keep the photo's own windows, signs and textures under the look's colours and light"><span>Photo detail <b class="looks__detail-val"></b></span>
        <input type="range" class="looks__detail" min="0" max="100" step="5" />
      </label>
      <label class="check" title="Fog by real distance, wet ground with reflections, falling snow or rain (from depth)">
        <input type="checkbox" class="looks__effects" /> Weather effects
      </label>
        </div>
      </details>`;
    anchor.after(this.el);
    this.chips = this.el.querySelector('.looks__chips')!;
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
    const { vibe, status, online, showLook, blend, hosted } = state;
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

    const hasLook = status.kind !== 'none';
    this.before.disabled = this.after.disabled = !hasLook;
    this.before.classList.toggle('is-on', !hasLook || !showLook);
    this.after.classList.toggle('is-on', hasLook && showLook);

    let text = '';
    let action = '';
    let progress: number | null = null;
    switch (status.kind) {
      case 'none':
        if (!online) text = 'Start the backend to make new looks.';
        else if (!hosted.available)
          text = 'New looks need the Cloudflare keys in .env (see README).';
        else {
          const left = hosted.left === null ? '' : ` ${hosted.left} left today.`;
          text = `Pick a look. A new one takes about 10 s.${left}`;
        }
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
