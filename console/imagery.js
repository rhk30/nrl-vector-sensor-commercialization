const DAY = 86400000;
const MIN_DATE = '2019-01-01';
const date = ms => new Date(ms).toISOString().slice(0, 10);
const base = 'https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/VIIRS_NOAA20_CorrectedReflectance_TrueColor/default/';

export function tileURL(day) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !Number.isFinite(Date.parse(day)) ||
      date(Date.parse(day)) !== day || day < MIN_DATE || day > date(Date.now()))
    throw new RangeError('Choose a date from 2019 through today (UTC).');
  return base + day + '/GoogleMapsCompatible_Level9/{z}/{y}/{x}.jpeg';
}

// Remove only imagery owned by this session. The base map and existing overlays
// stay in the same order and the scene's original divider is restored.
export function mountPair(viewer, C, days, onError) {
  if (!viewer?.scene.globe?.show) throw new Error('Select a globe map source in Visual presets first.');
  const scene = viewer.scene;
  const original = scene.splitPosition;
  const layers = [];
  const detach = [];
  let active = true;
  function stop() {
    if (!active) return;
    active = false;
    for (const remove of detach) remove();
    if (viewer.isDestroyed()) return;
    for (const layer of layers) viewer.imageryLayers.remove(layer, true);
    scene.splitPosition = original;
    scene.requestRender();
  }
  function move(fraction) {
    if (!active || !Number.isFinite(fraction)) return;
    scene.splitPosition = Math.min(1, Math.max(0, fraction));
    scene.requestRender();
  }
  try {
    days.forEach((day, i) => {
      const provider = new C.UrlTemplateImageryProvider({
        url: tileURL(day), maximumLevel: 9, enablePickFeatures: false,
        credit: 'NASA GIBS / EOSDIS · NOAA-20 VIIRS · ' + day,
      });
      detach.push(provider.errorEvent.addEventListener(error => {
        if (!active) return;
        if (error.timesRetried === 0) error.retry = true;
        else onError(day);
      }));
      const layer = viewer.imageryLayers.addImageryProvider(provider);
      layers.push(layer);
      layer.splitDirection = i ? C.SplitDirection.RIGHT : C.SplitDirection.LEFT;
    });
    move(0.5);
    return { move, stop };
  } catch (error) {
    stop();
    throw error;
  }
}

export function createComparison(trigger) {
  const panel = document.createElement('section');
  panel.id = 'rhk-compare';
  panel.hidden = true;
  panel.setAttribute('aria-label', 'Satellite comparison');
  trigger.setAttribute('aria-expanded', 'false');
  trigger.setAttribute('aria-controls', panel.id);
  panel.innerHTML = `
    <div class="compare-head"><strong>Satellite comparison</strong>
      <a href="https://worldview.earthdata.nasa.gov/" target="_blank" rel="noopener noreferrer">NASA Worldview ↗</a>
      <button type="button" class="compare-close" aria-label="Close comparison">×</button>
    </div>
    <div class="compare-dates">
      <label>Left<input type="date" aria-label="Left image date"></label>
      <label>Right<input type="date" aria-label="Right image date"></label>
    </div>
    <div class="compare-slider"><input type="range" min="0" max="100" value="50" aria-label="Satellite image split"></div>
    <p role="status"></p>
    <button type="button" class="compare-retry" hidden>Retry imagery</button>
    <small>NASA GIBS · NOAA-20 VIIRS · UTC. Clouds and gaps can obscure changes. Other layers keep their own dates.</small>`;
  const divider = document.createElement('div');
  divider.id = 'rhk-divider';
  divider.hidden = true;
  divider.setAttribute('aria-hidden', 'true');
  divider.innerHTML = '<span>‹ ›</span>';
  document.body.append(panel, divider);
  const handle = divider.firstChild;
  const inputs = panel.querySelectorAll('input[type=date]');
  const range = panel.querySelector('input[type=range]');
  const message = panel.querySelector('p');
  const retry = panel.querySelector('.compare-retry');
  retry.onclick = apply;
  let pair = null;
  const move = percent => {
    range.value = String(Math.round(Math.max(0, Math.min(100, percent))));
    divider.style.left = range.value + '%';
    pair?.move(+range.value / 100);
  };
  function reset() {
    pair?.stop();
    pair = null;
    divider.hidden = true;
    range.disabled = true;
  }
  function close() {
    reset();
    panel.hidden = true;
    trigger.setAttribute('aria-expanded', 'false');
  }
  function fail(reason, retryable = false) {
    retry.hidden = !retryable;
    reset();
    message.textContent = reason;
    message.className = 'warn';
  }
  function apply() {
    reset();
    retry.hidden = true;
    message.textContent = '';
    message.className = '';
    const days = [...inputs].map(input => input.value);
    if (days[0] === days[1]) return fail('Select two different dates.');
    const app = window.__godsEyeView;
    if (!app?.viewer || !window.Cesium) return fail('Globe unavailable. Try again after it loads.');
    try {
      const current = mountPair(app.viewer, window.Cesium, days, day => {
        // A tile failure must not let the base map masquerade as dated imagery.
        queueMicrotask(() => {
          if (pair === current && !panel.hidden) fail('Tile unavailable for ' + day + '. Comparison paused.', true);
        });
      });
      pair = current;
      divider.hidden = false;
      range.disabled = false;
      move(+range.value);
      message.textContent = 'Drag the divider to compare true-color imagery.';
    } catch (error) { fail(error.message); }
  }
  function open(at = Date.now() - DAY) {
    panel.hidden = false;
    trigger.setAttribute('aria-expanded', 'true');
    inputs.forEach((input, i) => {
      input.min = MIN_DATE;
      input.max = date(Date.now());
      input.value = date(at - (i ? 0 : 7 * DAY));
    });
    range.value = '50';
    apply();
    panel.querySelector('.compare-close').focus({ preventScroll: true });
  }
  inputs.forEach(input => input.addEventListener('change', apply));
  range.oninput = () => move(+range.value);
  handle.onpointerdown = e => {
    handle.setPointerCapture(e.pointerId);
    e.preventDefault();
  };
  handle.onpointermove = e => {
    if (handle.hasPointerCapture(e.pointerId)) move(e.clientX * 100 / window.innerWidth);
  };
  trigger.onclick = () => panel.hidden ? open() : close();
  panel.querySelector('.compare-close').onclick = () => { close(); trigger.focus(); };
  window.addEventListener('gev:map-stack-changed', () => { if (!panel.hidden) apply(); });
  return { open, close, drawer: panel };
}
