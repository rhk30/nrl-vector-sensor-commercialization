import { createBriefing } from './briefing.js';
import { createComparison } from './imagery.js';

const byId = id => document.getElementById(id);
const icons = {
  briefing: 'M4 4h16v16H4z M8 8h8 M8 12h8 M8 16h4',
  compare: 'M12 2v20 M9 5H3v14h6 M15 5h6v14h-6 M4 16l4-5 1 1 M15 13l2-2 4 4',
  layers: 'M3 8l9-5 9 5-9 5z M3 12l9 5 9-5 M3 16l9 5 9-5',
  tools: 'M3 15L15 3l6 6L9 21z M7 11l3 3m0-6 2 2m1-5 3 3',
  streams: 'M8 7a7 7 0 0 0 0 10 M16 7a7 7 0 0 1 0 10 M5 4a11 11 0 0 0 0 16 M19 4a11 11 0 0 1 0 16 M10 12a2 2 0 1 0 4 0 2 2 0 1 0-4 0',
  reports: 'M5 3h14v18H5z M8 7h8v4H8z M8 15h8 M8 18h5',
  reset: 'M2 12a10 10 0 1 0 20 0 10 10 0 1 0-20 0 M2 12h20 M12 2q-8 10 0 20 8-10 0-20',
  share: 'M9 15l6-6 M8 10l-3 3a4 4 0 0 0 6 6l3-3 M10 8l3-3a4 4 0 0 1 6 6l-3 3',
  menu: 'M4 6h16M4 12h16M4 18h16',
};
function control(id, label, glyph, existing = byId(id)) {
  const button = existing || document.createElement('button');
  button.id = id;
  button.type = 'button';
  if (!button.title) button.title = label;
  if (!button.hasAttribute('aria-label')) button.setAttribute('aria-label', label);
  button.innerHTML = `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor"
    stroke-width="1.65" stroke-linejoin="round" stroke-linecap="round" aria-hidden="true"><path d="${icons[glyph]}"/></svg><span>${label}</span>`;
  return button;
}

function layerFilters() {
  const list = byId('data-toggles');
  const filters = document.createElement('div');
  filters.id = 'rhk-layer-filters';
  filters.innerHTML = `<input type="search" placeholder="Find a layer…" aria-label="Filter data layers">
    <select aria-label="Layer status"><option value="">All</option><option value="active">Active</option>
    <option value="issue">Issues</option></select><p hidden role="status">No matching layers</p>`;
  list.before(filters);
  const input = filters.querySelector('input');
  const select = filters.querySelector('select');
  const empty = filters.querySelector('p');
  function filter() {
    const query = input.value.trim().toLowerCase();
    let shown = 0;
    for (const row of list.querySelectorAll('.data-toggle-row[data-layer-id]')) {
      if (['chicago-live-cameras', 'chicago-street-activity'].includes(row.dataset.layerId)) continue;
      const toggle = row.querySelector('.data-toggle-btn');
      const name = row.querySelector('.data-name')?.textContent || '';
      const active = !!toggle?.classList.contains('active');
      const issue = ['degraded', 'unavailable', 'uncertain', 'fallback', 'stale', 'error'].includes(toggle?.dataset.feedState);
      const display = (name + ' ' + row.dataset.layerId).toLowerCase().includes(query) &&
        (!select.value || (select.value === 'active' ? active : issue));
      row.classList.toggle('rhk-filtered', !display);
      if (display) shown++;
    }
    empty.hidden = shown > 0 || (!query && !select.value);
  }
  input.addEventListener('input', filter);
  select.addEventListener('change', filter);
  // The manager rebuilds its rows and rewrites status attributes on refresh.
  new MutationObserver(records => {
    if (records.some(r => {
      if (r.target === list) return true;
      if (!select.value || !r.target.matches('.data-toggle-btn')) return false;
      if (r.attributeName === 'class') {
        return select.value === 'active' && !!r.oldValue?.split(/\s+/).includes('active') !== r.target.classList.contains('active');
      }
      return r.attributeName === 'data-feed-state' && select.value === 'issue' && r.oldValue !== r.target.dataset.feedState;
    })) filter();
  }).observe(list, { childList: true, subtree: true, attributeFilter: ['class', 'data-feed-state'], attributeOldValue: true });
}

// The upstream phone styles anchor multiple drawers to the same bottom edge.
// Keep their native collapse handlers and state, with one visible drawer at a time.
function phonePanels() {
  const phone = matchMedia('(max-width: 860px)');
  const bar = document.createElement('nav');
  bar.id = 'rhk-phone-panels';
  bar.setAttribute('aria-label', 'Map panels');
  const panels = [];
  for (const [id, name] of [['data-panel', 'Layers'], ['pp-toggles', 'Display'],
    ['cctv-panel', 'CCTV'], ['global-context-panel', 'Context']]) {
    const panel = byId(id);
    const toggle = panel?.querySelector('[data-collapse-target="' + id + '"]');
    if (!toggle) continue;
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = name;
    button.setAttribute('aria-controls', id);
    button.onclick = () => toggle.click();
    toggle.setAttribute('aria-label', 'Toggle ' + name);
    panels.push({ panel, toggle, button });
    bar.append(button);
  }
  if (panels.length !== 4) return;
  function sync(changes = []) {
    const visible = panels.filter(p => !p.panel.classList.contains('collapsed'));
    const current = changes.filter(c => !c.target.classList.contains('collapsed')).at(-1)?.target || visible[0]?.panel;
    if (phone.matches && !document.body.classList.contains('rhk-weather-mode')) {
      for (const p of visible) if (p.panel !== current) p.toggle.click();
    }
    for (const p of panels) p.button.setAttribute('aria-expanded', String(!p.panel.classList.contains('collapsed')));
  }
  const observer = new MutationObserver(sync);
  for (const p of panels) observer.observe(p.panel, { attributeFilter: ['class'] });
  phone.addEventListener('change', () => sync());
  document.body.append(bar);
  sync();
}

function install() {
  const nav = byId('top-center-actions');
  if (!nav || byId('rhk-brief-button')) return;
  const brief = control('rhk-brief-button', 'Briefing', 'briefing');
  const compare = control('rhk-compare-button', 'Compare', 'compare');
  const menu = control('rhk-menu-button', 'Menu', 'menu');
  const group = document.createElement('div');
  group.id = 'rhk-actions';
  const items = [
    ['rhk-analysis-tools-btn', 'Analysis', 'tools'],
    ['rhk-streams-btn', 'Streams', 'streams'],
    ['rhk-iran-toggle', 'Iran desk', 'reports'],
    ['reset-globe-view', 'Reset globe', 'reset'],
    ['share-btn', 'Share view', 'share'],
    ['clear-selected-layers', 'Clear layers', 'layers'],
  ];
  for (const args of items) {
    // Keep the original buttons and all native handlers, including share state.
    if (byId(args[0])) group.append(control(...args));
  }
  menu.setAttribute('aria-controls', group.id);
  nav.append(brief, compare, menu, group);
  const comparison = createComparison(compare);
  const briefing = createBriefing(brief, comparison);
  const mobile = matchMedia('(max-width: 960px)');
  const setMenu = open => {
    menu.setAttribute('aria-expanded', String(open));
    group.classList.toggle('is-open', open);
  };
  setMenu(false);
  menu.onclick = () => setMenu(!group.classList.contains('is-open'));
  mobile.addEventListener('change', () => setMenu(false));
  document.addEventListener('pointerdown', e => {
    if (!nav.contains(e.target)) setMenu(false);
  });
  nav.addEventListener('click', e => {
    const button = e.target.closest('button');
    if (!button || button === menu) return;
    setMenu(false);
    if (button !== brief && button !== compare && mobile.matches) menu.focus({ preventScroll: true });
  }, true);

  const panels = [briefing, comparison];
  for (const [id, close] of [['rhk-analysis-tools-panel', 'rhk-tools-close'],
    ['rhk-streams-panel', 'rhk-streams-close'], ['rhk-iran-monitor', 'rhk-ed-close']]) {
    if (byId(id)) panels.push({ drawer: byId(id), close: () => byId(close)?.click() });
  }
  // Keep programmatic opens and keyboard shortcuts in sync with toolbar actions.
  const exclusive = new MutationObserver(records => {
    const opened = records.filter(r => !r.target.hidden).at(-1)?.target;
    if (opened) for (const panel of panels) {
      if (panel.drawer !== opened && !panel.drawer.hidden) panel.close();
    }
  });
  for (const panel of panels) exclusive.observe(panel.drawer, { attributeFilter: ['hidden'] });
  const hideChrome = () => document.body.matches('.ui-clean-view,.cockpit-mode,.recording-mode');
  new MutationObserver(() => {
    if (!hideChrome()) return;
    setMenu(false);
    for (const panel of panels) panel.close();
  }).observe(document.body, { attributeFilter: ['class'] });

  window.addEventListener('keydown', e => {
    if (e.key !== 'Escape' || e.defaultPrevented || hideChrome()) return;
    if (document.querySelector('#rhk-asset-search:not([hidden]),#rhk-shortcuts-overlay:not([hidden]),#rhk-broadcast-viewer:not([hidden])')) return;
    if (group.classList.contains('is-open')) {
      setMenu(false);
      menu.focus();
    } else {
      const panel = panels.find(p => !p.drawer.hidden);
      if (!panel || (panel.drawer.id === 'rhk-analysis-tools-panel' && document.body.classList.contains('rhk-analysis-drawing'))) return;
      const active = nav.querySelector('button[aria-expanded="true"]');
      panel.close();
      (mobile.matches && group.contains(active) ? menu : active)?.focus();
    }
    e.preventDefault();
    e.stopPropagation();
  }, true);

  const clock = document.createElement('time');
  clock.id = 'rhk-utc';
  byId('style-indicator')?.prepend(clock);
  let clockTimer;
  function tick() {
    clearTimeout(clockTimer);
    if (document.hidden) return;
    const iso = new Date().toISOString();
    clock.dateTime = iso;
    clock.textContent = iso.slice(11, 16) + ' UTC';
    clockTimer = setTimeout(tick, 60000 - Date.now() % 60000);
  }
  tick();
  document.addEventListener('visibilitychange', tick);
  if (byId('data-toggles')) layerFilters();
  const radio = byId('context-radio-toggle-btn');
  if (radio) radio.innerHTML = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none"
    stroke="currentColor" stroke-width="1.6" aria-hidden="true"><path d="${icons.streams}"/></svg>`;
  phonePanels();
  document.documentElement.classList.add('rhk-shell');
}

if (document.readyState === 'complete') install();
else window.addEventListener('DOMContentLoaded', install, { once: true });
