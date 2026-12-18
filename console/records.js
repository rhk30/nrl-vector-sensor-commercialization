// Pure transformations shared by the briefing UI, GeoJSON exporter and tests.
export const HOUR = 3_600_000;
export const providers = {
  gdacs: { name: 'GDACS', host: 'www.gdacs.org', color: '#f2bb73' },
  eonet: { name: 'NASA EONET', host: 'eonet.gsfc.nasa.gov', color: '#7bd8bf' },
  usgs: { name: 'USGS', host: 'earthquake.usgs.gov', color: '#9dbbf7' },
};

function usable(row, key) {
  if (!row || !Number.isFinite(row.lat) || Math.abs(row.lat) > 90 ||
      !Number.isFinite(row.lon) || Math.abs(row.lon) > 180 ||
      !['id', 'title', 'kind', 'basis', 'at', 'url'].every(field =>
        typeof row[field] === 'string' && row[field].trim()) ||
      !Number.isFinite(Date.parse(row.at))) return false;
  try {
    const url = new URL(row.url);
    return url.protocol === 'https:' && !url.username && !url.password &&
      !url.port && url.hostname === providers[key].host;
  } catch { return false; }
}

export function source(key, raw, now = Date.now()) {
  const fetched = Date.parse(raw?.fetchedAt);
  const missing = { key, status: 'unavailable', items: [], fetched: null };
  if (!Array.isArray(raw?.items) || !Number.isFinite(fetched) || fetched > now + 60000 ||
      !['ok', 'stale'].includes(raw.status)) return missing;
  const items = raw.items.filter(row => usable(row, key) && Date.parse(row.at) <= now)
    .map(row => ({ ...row, key, time: Date.parse(row.at), uid: key + '/' + row.id }));
  if (raw.items.length && !items.length) return missing;
  const skipped = (Number(raw.skipped) || 0) + raw.items.length - items.length;
  const stale = raw.status === 'stale' || now - fetched > 2 * HOUR;
  return { key, fetched, items, skipped, limited: !!raw.limited,
    status: stale ? 'stale' : skipped || raw.limited ? 'partial' : 'ok' };
}

export function earthquakes(data, now = Date.now()) {
  if (!Array.isArray(data?.features) || !Number.isFinite(data.metadata?.generated))
    return source('usgs');
  const items = data.features.map(feature => {
    const p = feature?.properties;
    const g = feature?.geometry;
    if (g?.type !== 'Point' || !Array.isArray(g.coordinates) || !Number.isFinite(p?.time)
        || !Number.isFinite(new Date(p.time).getTime())) return null;
    return { id: feature.id, kind: 'Earthquake', title: p.title, url: p.url, basis: 'Occurred',
      at: new Date(p.time).toISOString(), lon: g.coordinates[0], lat: g.coordinates[1] };
  });
  return source('usgs', { items, fetchedAt: new Date(data.metadata.generated).toJSON(), status: 'ok' }, now);
}

// Great-circle distance. Periodic longitude handles regions crossing the date line.
export function distanceKm(a, b) {
  const rad = Math.PI / 180;
  const h = Math.sin((b.lat - a.lat) * rad / 2) ** 2 +
    Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin((b.lon - a.lon) * rad / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(Math.min(1, h)));
}

// Associate the latest timestamp with each provider ID, never merge providers.
export function compare(feeds, previous) {
  const next = {};
  const changes = new Map();
  let comparable = false;
  for (const feed of feeds) {
    const prior = previous?.[feed.key];
    const known = prior && typeof prior === 'object' && !Array.isArray(prior);
    if (!feed.fetched || feed.status === 'stale') {
      if (known) next[feed.key] = prior;
      continue;
    }
    if (known) comparable = true;
    const seen = {};
    for (const row of feed.items) {
      seen[row.uid] = row.time;
      if (!known) continue;
      if (!Object.hasOwn(prior, row.uid)) changes.set(row.uid, 'New');
      else if (row.time > prior[row.uid]) changes.set(row.uid, 'Updated');
    }
    next[feed.key] = seen;
  }
  return { changes, next, comparable };
}

export function selectRecords(feeds, filters, now) {
  const { hours, query = '', provider = '', center, changes, bin = null } = filters;
  const start = now - hours * HOUR;
  const width = hours * HOUR / 12;
  const bins = Array(12).fill(0);
  const rows = [];
  const tokens = query.toLowerCase().trim().split(/\s+/);
  for (const feed of feeds) {
    if (provider && provider !== feed.key) continue;
    for (const row of feed.items) {
      if (row.time < start || row.time > now || (changes && !changes.has(row.uid))) continue;
      const label = [row.title, row.kind, row.id, row.level, providers[feed.key].name].join(' ').toLowerCase();
      if (!tokens.every(word => label.includes(word))) continue;
      const distance = center ? distanceKm(center, row) : null;
      if (distance !== null && distance > 1000) continue;
      const slot = Math.min(11, Math.floor((row.time - start) / width));
      bins[slot]++;
      if (bin === null || slot === bin) rows.push({ ...row, distance });
    }
  }
  rows.sort((a, b) => b.time - a.time || a.uid.localeCompare(b.uid));
  return { rows, bins, start, width };
}

export function toGeoJSON(rows, feeds) {
  const sources = new Map(feeds.map(f => [f.key, f]));
  return { type: 'FeatureCollection', features: rows.map(row => {
    const feed = sources.get(row.key);
    return { type: 'Feature', id: row.uid, geometry: { type: 'Point', coordinates: [row.lon, row.lat] },
      properties: { title: row.title, category: row.kind, time: row.at, timeBasis: row.basis,
        source: row.key === 'gdacs' ? 'Global Disaster Awareness and Coordination System, GDACS' : providers[row.key].name,
        sourceURL: row.url, sourceStatus: feed.status, fetchedAt: new Date(feed.fetched).toISOString(),
        ...(row.level ? { gdacsAlert: row.level } : {}) } };
  }) };
}
