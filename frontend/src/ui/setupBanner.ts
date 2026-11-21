/** Shown over the map when there is no usable Mapillary token. */
export function showSetupBanner(container: HTMLElement, reason: string): void {
  container.querySelector('.setup-banner')?.remove();
  const el = document.createElement('div');
  el.className = 'setup-banner';
  el.innerHTML = `
    <h2>Mapillary token needed</h2>
    <p class="setup-banner__reason"></p>
    <ol>
      <li>Sign up at <a href="https://www.mapillary.com" target="_blank" rel="noopener">mapillary.com</a> (free, no card).</li>
      <li>Dashboard → <b>Developers</b> → <b>Register application</b>.</li>
      <li>Copy the <b>Client Token</b> (starts with <code>MLY|</code>).</li>
      <li>In the repo root: <code>cp .env.example .env</code>, then set <code>VITE_MAPILLARY_TOKEN=MLY|…</code></li>
      <li>Restart <code>npm run dev</code>.</li>
    </ol>
    <p>Meanwhile, the <b>Local</b> source shows any panos already exported to <code>data/panos/</code>.</p>
    <button type="button" class="setup-banner__close">Dismiss</button>`;
  el.querySelector('.setup-banner__reason')!.textContent = reason;
  el.querySelector('button')!.addEventListener('click', () => el.remove());
  container.appendChild(el);
}
