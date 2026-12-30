import { providers, source, earthquakes, compare, selectRecords, toGeoJSON } from './records.js';
import { globe } from './globe.js';

const stamp = ms => new Date(ms).toISOString().slice(5, 16).replace('T', ' ');
const coords = p => [p.lat.toFixed(2) + '°', p.lon.toFixed(2) + '°'].join(', ');
const storageKey = 'rhkearth:briefing:seen:1';
const el = (tag, text, name) => {
  const node = document.createElement(tag);
  node.textContent = text;
  if (name) node.className = name;
  return node;
};

async function read(path) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12000);
  try {
    const res = await fetch('/experimental-data/' + path, { cache: 'no-store', signal: controller.signal });
    if (!res.ok) return null;
    return await res.json();
  } catch { return null; }
  finally { clearTimeout(timer); }
}

export function createBriefing(trigger, comparison) {
  const drawer = el('section', '');
  drawer.id = 'rhk-briefing';
  drawer.hidden = true;
  drawer.setAttribute('aria-labelledby', 'brief-title');
  trigger.setAttribute('aria-controls', drawer.id);
  trigger.setAttribute('aria-expanded', 'false');
  drawer.innerHTML = `
    <header>
      <div><small>RHKEARTH / PUBLIC SOURCES</small><h2 id="brief-title">Global briefing</h2></div>
      <button id="brief-list-toggle" hidden>Show list</button>
      <button id="brief-refresh" type="button">Refresh</button>
      <button id="brief-close" type="button" aria-label="Close briefing">×</button>
    </header>
    <div class="brief-scroll">
      <div class="brief-filters">
        <input id="brief-search" aria-label="Search reports" type="search" placeholder="Search place, event or alert level…">
        <div class="brief-row">
          <select id="brief-source" aria-label="Filter by source">
            <option value="">All sources</option><option value="gdacs">GDACS</option>
            <option value="eonet">NASA EONET</option><option value="usgs">USGS</option>
          </select>
          <div id="brief-period" role="group" aria-label="Time window">
            <button data-hours="24" aria-pressed="false">24h</button>
            <button data-hours="72" aria-pressed="false">72h</button>
            <button data-hours="168" aria-pressed="true">7d</button>
          </div>
        </div>
        <div class="brief-row">
          <button id="brief-area" aria-pressed="false">Near map center</button>
          <button id="brief-changes" aria-pressed="false" disabled>Since last visit</button>
        </div>
        <p id="brief-area-label" hidden></p>
      </div>
      <section class="brief-history" aria-label="Timeline">
        <div class="brief-row">
          <strong id="brief-count" role="status"></strong>
          <button id="brief-reset">Reset filters</button>
        </div>
        <div id="brief-bars" role="group" aria-label="Filter by time interval"></div>
        <div class="brief-row" id="brief-range"></div>
      </section>
      <details id="brief-health">
        <summary id="brief-summary">Checking sources…</summary>
        <div id="brief-sources"></div>
        <p>Global Disaster Awareness and Coordination System, GDACS. Alert levels are provider estimates. Confirm with local authorities.</p>
        <p>NASA EONET shows the last reported point of each open event. USGS covers M2.5+ earthquakes in its past-day snapshot only. Sources can describe the same event.</p>
        <p>“Since last visit” compares IDs and timestamps in this browser. Older snapshots are marked stale after two hours or a failed refresh.</p>
      </details>
      <div id="brief-list"></div>
      <button id="brief-more" hidden>Show more</button>
    </div>
    <footer>
      <div id="brief-note" role="status"></div>
      <div class="brief-row"><button id="brief-plot" aria-pressed="false">Plot results</button>
        <button id="brief-export">Export GeoJSON</button></div>
    </footer>`;
  document.body.append(drawer);
  const $ = id => drawer.querySelector('#brief-' + id);
  const map = globe();
  const filters = { hours: 168 };
  let now, feeds = [], changes = new Map(), results = [], previous, loaded = 0, limit, loading = false;
  try { previous = JSON.parse(localStorage.getItem(storageKey)); } catch { /* optional */ }
  const pressed = id => $(id).getAttribute('aria-pressed') === 'true';
  const press = (id, on) => $(id).setAttribute('aria-pressed', String(on));
  const note = text => { $('note').textContent = text; };

  function mapMode(on) {
    drawer.classList.toggle('map-mode', on);
    $('list-toggle').hidden = !on;
    $('refresh').hidden = on;
    $('title').textContent = on ? results.length + (results.length === 1 ? ' point' : ' points') : 'Global briefing';
  }
  $('list-toggle').onclick = () => {
    mapMode(false);
    $('plot').focus({ preventScroll: true });
  };

  function close() {
    mapMode(false);
    drawer.hidden = true;
    trigger.setAttribute('aria-expanded', 'false');
    press('plot', false);
    $('plot').textContent = 'Plot results';
    map.clear();
  }

  function health() {
    const issues = feeds.filter(f => f.status !== 'ok');
    $('summary').textContent = issues.length
      ? issues.map(f => providers[f.key].name + ' ' + f.status).join(' · ')
      : 'Source details · 3 snapshots';
    $('summary').classList.toggle('warn', !!issues.length);
    $('sources').replaceChildren();
    for (const f of feeds) {
      const line = el('p', '', 'brief-origin');
      line.style.setProperty('--provider', providers[f.key].color);
      line.append(el('b', providers[f.key].name), el('span', f.status +
        (f.fetched ? ' · ' + stamp(f.fetched) + ' UTC' : '') +
        (f.limited ? ' · capped' : '') + (f.skipped ? ' · ' + f.skipped + ' skipped' : '')));
      $('sources').append(line);
    }
  }

  async function refresh() {
    if (loading) return;
    loading = true;
    $('refresh').disabled = true;
    note('Reading source snapshots…');
    try {
      const [bundle, quakes] = await Promise.all([read('weather/briefing.json'), read('earthquakes.json')]);
      now = Date.now();
      const snapshots = bundle?.schemaVersion === 1 ? bundle.sources : null;
      const incoming = [source('gdacs', snapshots?.gdacs, now), source('eonet', snapshots?.eonet, now),
        earthquakes(quakes, now)];
      feeds = incoming.map(f => {
        const last = feeds.find(old => old.key === f.key);
        return last?.fetched && (!f.fetched || f.fetched < last.fetched) ? { ...last, status: 'stale' } : f;
      });
      loaded = now;
      const comparison = compare(feeds, previous);
      changes = comparison.changes;
      $('changes').disabled = !comparison.comparable;
      if (!comparison.comparable) press('changes', false);
      note('');
      try {
        if (!drawer.hidden) localStorage.setItem(storageKey, JSON.stringify(comparison.next));
      } catch { note('Private storage unavailable. Visit comparisons are off.'); }
      health();
      render();
    } finally {
      loading = false;
      $('refresh').disabled = false;
    }
  }

  function showRows() {
    const list = $('list');
    list.replaceChildren();
    const available = feeds.some(f => f.fetched && (!filters.provider || filters.provider === f.key));
    if (!results.length) list.append(el('p', !loaded ? 'Loading records…' : !available
      ? 'No source snapshot available. Retry later or change sources.'
      : 'No matching records in the available snapshots. Try a wider search.', 'brief-empty'));
    for (const row of results.slice(0, limit)) {
      const item = el('article', '');
      const provider = providers[row.key];
      item.style.setProperty('--provider', provider.color);
      const head = el('div', '', 'brief-origin');
      head.append(el('b', provider.name));
      const state = feeds.find(f => f.key === row.key).status;
      if (state === 'stale') head.append(el('em', 'Stale'));
      if (changes.has(row.uid)) head.append(el('em', changes.get(row.uid)));
      const time = el('time', row.basis + ' ' + stamp(row.time) + ' UTC');
      time.dateTime = row.at;
      head.append(time);
      const title = el('a', row.title);
      title.href = row.url;
      title.target = '_blank';
      title.rel = 'noopener noreferrer';
      const info = el('div', '', 'brief-row');
      const subtitle = [row.kind, row.level && row.level + ' alert',
        row.distance !== null && Math.round(row.distance) + ' km'].filter(Boolean).join(' · ');
      const locate = el('button', 'Locate');
      locate.title = 'Center globe on ' + coords(row);
      locate.setAttribute('aria-label', 'Locate ' + row.title);
      locate.onclick = () => {
        if (!map.locate(row, matchMedia('(prefers-reduced-motion: reduce)').matches)) {
          note('Globe unavailable. Position ' + coords(row));
          return;
        }
        press('plot', false);
        $('plot').textContent = 'Plot results';
        note('Located at ' + coords(row) + ' · marked for 12 seconds.');
        if (matchMedia('(max-width: 900px)').matches) {
          drawer.hidden = true;
          trigger.setAttribute('aria-expanded', 'false');
          trigger.focus({ preventScroll: true });
        }
      };
      const compareButton = el('button', 'Compare');
      compareButton.title = 'Compare satellite imagery with seven days earlier';
      compareButton.setAttribute('aria-label', 'Compare imagery for ' + row.title);
      compareButton.onclick = () => {
        if (!map.locate(row, matchMedia('(prefers-reduced-motion: reduce)').matches)) {
          note('Globe unavailable. Position ' + coords(row));
          return;
        }
        close();
        comparison.open(row.time);
      };
      info.append(el('span', subtitle), compareButton, locate);
      item.append(head, title, info);
      list.append(item);
    }
    $('more').hidden = results.length <= limit;
  }

  function updatePlot() {
    if (pressed('plot') && results.length) {
      if (!map.plot(results)) {
        press('plot', false);
        note('The globe is still loading.');
      }
    } else {
      press('plot', false);
      map.clear();
    }
    $('plot').textContent = pressed('plot') ? 'Hide points' : 'Plot results';
    if (drawer.classList.contains('map-mode')) mapMode(pressed('plot'));
  }

  function render(keepBin = false) {
    if (!keepBin) filters.bin = null;
    filters.changes = pressed('changes') ? changes : null;
    filters.query = $('search').value;
    filters.provider = $('source').value;
    for (const b of $('period').children) b.setAttribute('aria-pressed', String(+b.dataset.hours === filters.hours));
    $('area-label').hidden = !filters.center;
    $('area-label').textContent = filters.center ? 'Within 1,000 km of ' + coords(filters.center) : '';
    const selection = selectRecords(feeds, filters, now || Date.now());
    const { bins, start, width } = selection;
    results = selection.rows;
    $('count').textContent = results.length + (results.length === 1 ? ' record' : ' records');
    const max = Math.max(1, ...bins);
    $('bars').replaceChildren();
    bins.forEach((count, i) => {
      const bar = el('button', '');
      const interval = stamp(start + i * width) + ' – ' + stamp(start + (i + 1) * width) + ' UTC';
      bar.title = interval + ' · ' + count + ' records';
      bar.setAttribute('aria-label', bar.title);
      bar.setAttribute('aria-pressed', String(filters.bin === i));
      bar.disabled = count === 0;
      const fill = el('i', '');
      fill.style.height = count ? Math.max(8, count / max * 100) + '%' : '2px';
      bar.append(fill);
      bar.onclick = () => {
        filters.bin = filters.bin === i ? null : i;
        render(true);
        $('bars').children[i].focus({ preventScroll: true });
      };
      $('bars').append(bar);
    });
    const from = start + (filters.bin || 0) * width;
    $('range').replaceChildren(el('span', stamp(from)), el('span', stamp(filters.bin === null ? start + width * 12 : from + width) + ' UTC'));
    $('plot').disabled = $('export').disabled = !results.length;
    limit = 30;
    showRows();
    updatePlot();
  }

  $('search').oninput = $('source').onchange = () => render();
  $('period').onclick = event => {
    if (event.target.dataset.hours) {
      filters.hours = +event.target.dataset.hours;
      render();
    }
  };
  $('area').onclick = () => {
    note('');
    filters.center = filters.center ? null : map.center();
    if (!filters.center && !pressed('area')) note('Point the center of the view at the globe first.');
    press('area', !!filters.center);
    render();
  };
  $('changes').onclick = () => { press('changes', !pressed('changes')); render(); };
  $('reset').onclick = () => {
    press('changes', false);
    press('area', false);
    $('search').value = $('source').value = '';
    filters.center = null;
    filters.hours = 168;
    note('');
    render();
  };
  $('more').onclick = () => { limit += 30; showRows(); };
  $('plot').onclick = () => {
    note('');
    press('plot', !pressed('plot'));
    updatePlot();
    if (pressed('plot') && matchMedia('(max-width: 900px)').matches) {
      mapMode(true);
      $('list-toggle').focus({ preventScroll: true });
    }
  };
  $('export').onclick = () => {
    const blob = new Blob([JSON.stringify(toGeoJSON(results, feeds))], { type: 'application/geo+json' });
    const link = el('a', '');
    link.download = 'rhkearth-' + new Date(now).toISOString().slice(0, 10) + '.geojson';
    link.href = URL.createObjectURL(blob);
    drawer.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  };
  $('refresh').onclick = refresh;
  $('close').onclick = () => { close(); trigger.focus({ preventScroll: true }); };
  trigger.addEventListener('click', () => {
    if (!drawer.hidden) return close();
    drawer.hidden = false;
    trigger.setAttribute('aria-expanded', 'true');
    $('close').focus({ preventScroll: true });
    if (Date.now() - loaded > 300000 || !feeds.some(f => f.fetched)) refresh();
  });
  // Keep an open desk honest without changing filters or moving a selected bin.
  function checkAge() {
    if (!loaded || loading || drawer.hidden || document.hidden) return;
    const stale = feeds.filter(f => f.fetched && f.status !== 'stale' && Date.now() - f.fetched > 7200000);
    if (!stale.length) return;
    for (const feed of stale) feed.status = 'stale';
    health();
    showRows();
    note('Some snapshots are over two hours old. Refresh to check for updates.');
  }
  setInterval(checkAge, 60000);
  document.addEventListener('visibilitychange', checkAge);
  return { drawer, close };
}
