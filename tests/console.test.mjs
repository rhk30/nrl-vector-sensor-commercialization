import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { HOUR, source, earthquakes, compare, selectRecords, distanceKm, toGeoJSON } from '../console/records.js';
import { tileURL, mountPair } from '../console/imagery.js';
import { globe } from '../console/globe.js';

const now = Date.parse('2026-08-01T12:00:00Z');
const iso = time => new Date(time).toISOString();
const row = { id: 'TC-123', title: 'Cyclone off Fiji', kind: 'Cyclone', lon: -179, lat: 0,
  at: iso(now - HOUR), basis: 'Updated', level: 'orange', url: 'https://www.gdacs.org/resources.aspx?eventid=123&eventtype=TC' };
const feed = (items = [row], fetchedAt = iso(now)) => source('gdacs', { status: 'ok', fetchedAt, items }, now);

test('both routes use the same module with the original canvas and no redirect', () => {
  for (const path of ['index.html', 'experimental/index.html']) {
    const html = readFileSync(path, 'utf8');
    assert.equal(html.match(/src="\/console\/shell.js"/g)?.length, 1);
    assert.equal(html.match(/href="\/console\/console.css"/g)?.length, 1);
    assert.match(html, /id="cesiumContainer"/);
    assert.doesNotMatch(html, /http-equiv="refresh"|createTreeWalker|js\.puter\.com/);
  }
});

test('provider hosts, timestamps and coordinates are validated', () => {
  for (const bad of [{ url: 'javascript:alert(1)' }, { url: 'https://www.gdacs.org.bad.example/' },
    { lat: null }, { lon: 200 }, { at: iso(now + 5000) }]) {
    assert.equal(feed([{ ...row, ...bad }]).status, 'unavailable');
  }
  assert.equal(feed([null, row]).status, 'partial');
  assert.equal(feed([row], iso(now - 3 * HOUR)).status, 'stale');
  assert.equal(feed([row], iso(now + HOUR)).status, 'unavailable');
  assert.equal(feed([]).status, 'ok');
});

test('crosses the date line and filters text, distance, provider and time together', () => {
  const center = { lat: 0, lon: 179 };
  assert.ok(Math.abs(distanceKm(center, row) - 222.39) < .1);
  const f = feed([row, { ...row, id: 'x', lon: 30 }, { ...row, id: 'y', at: iso(now - 25 * HOUR) }]);
  const opts = { center, hours: 24, query: 'oraNge Fiji' };
  const result = selectRecords([f], opts, now);
  assert.equal(result.rows.length, 1);
  assert.equal(result.bins.at(-1), 1);
  assert.equal(selectRecords([f], { ...opts, provider: 'usgs' }, now).rows.length, 0);
  assert.equal(selectRecords([f], { ...opts, bin: 0 }, now).rows.length, 0);
});

test('timeline includes both endpoints once and export retains provenance', () => {
  const f = feed([row, { ...row, id: 'b', at: iso(now - 24 * HOUR) }, { ...row, id: 'c', at: iso(now) }]);
  const selected = selectRecords([f], { hours: 24 }, now);
  assert.equal(selected.bins[0], 1);
  assert.equal(selected.bins[11], 2);
  const json = toGeoJSON(selected.rows, [f]);
  assert.equal(json.features.length, 3);
  const first = json.features[0];
  assert.deepEqual(first.geometry.coordinates, [-179, 0]);
  assert.equal(first.properties.sourceURL, row.url);
  assert.equal(first.properties.timeBasis, 'Updated');
});

test('changes require a baseline and stale feeds cannot erase or advance it', () => {
  const first = compare([feed()], null);
  assert.equal(first.comparable, false);
  const changed = compare([feed([{ ...row, at: iso(now) }, { ...row, id: 'x' }])], first.next);
  assert.equal(changed.changes.get('gdacs/TC-123'), 'Updated');
  assert.equal(changed.changes.get('gdacs/x'), 'New');
  const failure = compare([source('gdacs')], first.next);
  assert.deepEqual(failure.next, first.next);
  assert.equal(failure.changes.size, 0);
});

test('reads the repository USGS snapshot without treating old data as current', () => {
  const data = JSON.parse(readFileSync('experimental-data/earthquakes.json', 'utf8'));
  const f = earthquakes(data, data.metadata.generated + 3 * HOUR);
  assert.equal(f.status, 'stale');
  assert.equal(f.items.length, data.features.length);
  assert.equal(earthquakes({}).status, 'unavailable');
});

function harness() {
  const layers = ['base'];
  const scene = { splitPosition: .2, globe: { show: true }, requestRender() {}, isDestroyed: () => false };
  const viewer = { scene, isDestroyed: () => false, imageryLayers: {
    addImageryProvider(provider) { const layer = { provider }; layers.push(layer); return layer; },
    remove(layer) { layers.splice(layers.indexOf(layer), 1); },
  } };
  const C = { SplitDirection: { LEFT: -1, RIGHT: 1 }, UrlTemplateImageryProvider: class {
    constructor(options) { this.options = options; this.errorEvent = { addEventListener: () => () => {} }; }
  } };
  return { viewer, C, layers, scene };
}

test('NASA comparison checks dates and restores the existing map and divider', () => {
  const { viewer, C, layers, scene } = harness();
  assert.throws(() => tileURL('2025-02-31'));
  assert.throws(() => tileURL('../2026'));
  const pair = mountPair(viewer, C, ['2024-01-01', '2024-01-08'], () => {});
  assert.deepEqual(layers.slice(1).map(l => l.splitDirection), [-1, 1]);
  assert.match(layers[2].provider.options.url, /2024-01-08\/GoogleMapsCompatible_Level9\/\{z\}\/\{y\}\/\{x\}.jpeg$/);
  pair.move(.73);
  assert.equal(scene.splitPosition, .73);
  pair.stop();
  pair.stop();
  assert.equal(scene.splitPosition, .2);
  assert.deepEqual(layers, ['base']);
});

test('second imagery layer failing rolls the first back', () => {
  const { viewer, C, layers, scene } = harness();
  assert.throws(() => mountPair(viewer, C, ['2024-02-01', 'bad'], () => {}));
  assert.deepEqual(layers, ['base']);
  assert.equal(scene.splitPosition, .2);
  scene.globe.show = false;
  assert.throws(() => mountPair(viewer, C, [], () => {}));
});

test('map handling tolerates an unloaded viewer and removes only owned points', () => {
  assert.equal(globe(() => null, () => null).center(), null);
  const { viewer, C, scene } = harness();
  const marks = new Set(['native']);
  scene.primitives = { add(x) { marks.add(x); return x; }, remove(x) { marks.delete(x); } };
  C.PointPrimitiveCollection = class { add(x) { this.point = x; } };
  C.Cartesian3 = { fromDegrees: (...args) => args };
  C.Color = { fromCssColorString: x => x };
  const g = globe(() => ({ viewer }), () => C);
  g.plot(feed().items);
  g.plot(feed().items);
  assert.equal(marks.size, 2);
  g.clear();
  assert.deepEqual([...marks], ['native']);
});
