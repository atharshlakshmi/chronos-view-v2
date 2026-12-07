import type { LookBlend, LooksView } from '../looks/LooksController';
import { effectsFor, hasEffects } from '../looks/effects';
import { isArtistic, LOOK_PRESETS, MAX_PROMPT, type Vibe } from '../looks/params';

const TYPED = '__typed';

export interface LooksPanelHandlers {
  onVibe: (v: Partial<Vibe>, generate?: boolean) => void;
  onShowLook: (on: boolean) => void;
  onBlend: (b: Partial<LookBlend>) => void;
  onGenerate: () => void;
  onCancel: () => void;
}

/**
 * The Looks card (opened from the top bar's wand): the preset menu (12-07, was chips), a box to describe your
 * own look (sent on Enter or Make, never while typing), the before/after toggle and the
 * state of the look for the pano on screen; Options holds how the look is drawn (Strength,
 * Photo detail, Weather effects).
 * It sits in the left column under the bar, like the settings menu.
 */
export class LooksPanel implements LooksView {
  readonly el: HTMLElement;
  private readonly pick: HTMLSelectElement;
  private readonly prompt: HTMLInputElement;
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
      <select class="looks__pick" aria-label="Look" title="Pick a look (Original = the photo)"></select>
      <form class="looks__prompt">
        <input type="text" maxlength="${MAX_PROMPT}" placeholder="Your own look…" aria-label="Describe your own look" enterkeyhint="go" />
        <button type="submit" class="btn">Make</button>
      </form>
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
      <label class="check" title="Fog by real distance, falling snow or rain (from depth)">
        <input type="checkbox" class="looks__effects" /> Weather effects
      </label>
        </div>
      </details>`;
    anchor.after(this.el);
    this.pick = this.el.querySelector('.looks__pick')!;
    this.prompt = this.el.querySelector('.looks__prompt input')!;
    this.el.querySelector('form')!.addEventListener('submit', (e) => {
      e.preventDefault();
      const text = this.prompt.value.trim();
      if (text) h.onVibe({ preset: null, prompt: text });
    });
    // Emptying the field drops the typed look (and its status) and goes back to the photo.
    this.prompt.addEventListener('input', () => {
      const vibe = this.last?.vibe;
      if (!this.prompt.value.trim() && vibe && !vibe.preset && vibe.prompt) {
        h.onVibe({ preset: null, prompt: '' });
      }
    });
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

    const option = (value: string, label: string): HTMLOptionElement => {
      const o = document.createElement('option');
      o.value = value;
      o.textContent = label;
      return o;
    };
    this.pick.append(option('', 'Original'));
    // Typed looks: shown as picked, never offered in the list.
    const typed = option(TYPED, 'Your own look');
    typed.hidden = typed.disabled = true;
    this.pick.append(typed);
    for (const [label, painted] of [['Photographic', false], ['Painted', true]] as const) {
      const group = document.createElement('optgroup');
      group.label = label;
      for (const p of LOOK_PRESETS) {
        if (isArtistic({ preset: p.id, prompt: '' }) === painted) group.append(option(p.id, p.label));
      }
      this.pick.append(group);
    }
    this.pick.addEventListener('change', () => {
      const id = this.pick.value;
      h.onVibe(id && id !== TYPED ? { preset: id, prompt: '' } : { preset: null, prompt: '' });
    });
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
    // Painterly looks are shown as made: the photo's detail never goes over a painting.
    const painted = isArtistic(vibe);
    this.detail.disabled = painted;
    this.detail.title = painted ? 'Not used for painted looks' : '';
    if (document.activeElement !== this.prompt) this.prompt.value = vibe.preset ? '' : vibe.prompt;
    this.pick.value = vibe.preset ?? (vibe.prompt ? TYPED : '');
    this.pick.classList.toggle('is-on', !!vibe.preset || !!vibe.prompt);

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
        } else if (status.borrowed) {
          // 12-01: baked from the looks nearby, so it matches them; the AI can make its own.
          text = `${status.label}: taken from the looks nearby (no AI call).`;
          if (status.canGenerate) action = 'Make it here';
        }
        break;
      case 'missing': {
        // Stage 5c: the instant grade stays on as the preset's light version (if it has one).
        const light = blend.effects && hasEffects(effectsFor(vibe));
        const shown = light ? 'showing a light version' : 'showing the photo';
        text = status.canGenerate
          ? `${status.label}: not made for this spot yet; ${shown}.`
          : `${status.label}: not made here; ${shown}. ${status.reason ?? ''}`;
        if (status.canGenerate) action = 'Make it here';
        break;
      }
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
