import './style.css';
import { PerspectiveCamera, REVISION, Scene, WebGLRenderer } from 'three';
import { loadConfig } from './core/config';
import { fetchHealth } from './backend/client';

const config = loadConfig();

function el<T extends HTMLElement>(selector: string): T {
  const node = document.querySelector<T>(selector);
  if (!node) throw new Error(`Missing element ${selector}`);
  return node;
}

const mapPane = el<HTMLElement>('#map-pane');
const viewerPane = el<HTMLElement>('#viewer-pane');

// Stage 0 placeholders. Stage 1 replaces the map pane with MapLibre and the viewer with the pano viewer.
mapPane.innerHTML = `
  <div class="placeholder">
    <h2>Map</h2>
    <p>Start: ${config.start.lat.toFixed(4)}, ${config.start.lng.toFixed(4)}</p>
    <p>Mapillary token: ${
      config.mapillaryToken
        ? '<span class="ok">set</span>'
        : '<span class="bad">missing (see README)</span>'
    }</p>
  </div>`;

const renderer = new WebGLRenderer({ antialias: true });
renderer.setPixelRatio(window.devicePixelRatio);
renderer.setClearColor(0x15171c);
viewerPane.appendChild(renderer.domElement);

const scene = new Scene();
const camera = new PerspectiveCamera(75, 1, 0.1, 1000);
new ResizeObserver(() => {
  const { clientWidth: w, clientHeight: h } = viewerPane;
  renderer.setSize(w, h);
  camera.aspect = w / Math.max(1, h);
  camera.updateProjectionMatrix();
  renderer.render(scene, camera);
}).observe(viewerPane);

const overlay = document.createElement('div');
overlay.className = 'placeholder overlay';
overlay.innerHTML = `<h2>Viewer</h2><p>three.js r${REVISION}</p><p id="backend-status">Backend: checking…</p>`;
viewerPane.appendChild(overlay);

el<HTMLElement>('#attribution').textContent =
  'Imagery © Mapillary contributors, CC-BY-SA 4.0 · Map © OpenStreetMap contributors, OpenFreeMap';

// Fail soft: the page never waits on the backend.
const status = el<HTMLElement>('#backend-status');
fetchHealth(config.backendUrl)
  .then((h) => {
    status.innerHTML = `Backend: <span class="ok">online</span> (device: ${h.device})`;
  })
  .catch(() => {
    status.innerHTML = 'Backend: <span class="bad">offline</span> (ML features disabled)';
  });
