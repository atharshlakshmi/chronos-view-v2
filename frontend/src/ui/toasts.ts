import type { UserMessage } from './errorMessages';

let root: HTMLElement | null = null;

/** Non-blocking notifications (bottom of the viewer). */
export function toast(msg: UserMessage | string, timeoutMs = 5000): void {
  if (!root) {
    root = document.createElement('div');
    root.className = 'toasts';
    root.setAttribute('role', 'status');
    root.setAttribute('aria-live', 'polite');
    document.body.appendChild(root);
  }
  const m = typeof msg === 'string' ? { text: msg, kind: 'info' as const } : msg;
  // Collapse repeats (e.g. several clicks on an empty area).
  for (const el of root.children) if (el.textContent === m.text) el.remove();
  const el = document.createElement('div');
  el.className = `toast toast--${m.kind}`;
  el.textContent = m.text;
  el.addEventListener('click', () => el.remove());
  root.appendChild(el);
  setTimeout(() => el.remove(), m.kind === 'error' ? timeoutMs * 1.6 : timeoutMs);
}
