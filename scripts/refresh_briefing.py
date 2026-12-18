"""Build bounded, independently recoverable public hazard records for the globe."""
import json
import math
import re
import urllib.request
from email.utils import parsedate_to_datetime
from xml.etree import ElementTree as ET
from datetime import datetime, timedelta, timezone
from pathlib import Path

OUT = Path(__file__).resolve().parents[1] / 'experimental-data' / 'weather' / 'briefing.json'
GDACS = 'https://www.gdacs.org/gdacsapi/api/events/geteventlist/SEARCH'
WEEKLY = 'https://www.gdacs.org/xml/rss_7d.xml'
EONET = 'https://eonet.gsfc.nasa.gov/api/v3/events'
TYPES = {'EQ': 'Earthquake', 'TC': 'Cyclone', 'FL': 'Flood', 'DR': 'Drought',
         'VO': 'Volcano', 'WF': 'Wildfire', 'TS': 'Tsunami'}
LIMIT = 8 * 1024 * 1024


def download(url, accept):
    req = urllib.request.Request(url, headers={
        'User-Agent': 'RHKEARTH/1.0 (+https://rhkearth.com/)', 'Accept': accept})
    with urllib.request.urlopen(req, timeout=12) as response:
        raw = response.read(LIMIT + 1)
        if len(raw) > LIMIT or response.status != 200:
            raise ValueError('Unexpected response')
        return raw


def weekly_events(raw):
    """Convert the official weekly GeoRSS to the same input as GDACS Search."""
    if b'<!DOCTYPE' in raw.upper():
        raise ValueError('Unexpected XML document type')
    root = ET.fromstring(raw)
    rows = []
    for item in root.findall('./channel/item'):
        try:
            def field(key):
                return (item.findtext('.//{*}' + key) or '').strip()
            published = parsedate_to_datetime(field('pubDate'))
            if published.tzinfo is None:
                published = published.replace(tzinfo=timezone.utc)
            props = {name: field(name) for name in ('eventtype', 'eventid', 'alertlevel')}
            props.update(name=field('title'), published=iso(published.astimezone(timezone.utc)))
            coords = [float(field('long')), float(field('lat'))]
            rows.append({'properties': props, 'geometry': {'type': 'Point', 'coordinates': coords}})
        except (ValueError, TypeError, OverflowError):
            rows.append({})  # Count malformed entries alongside other rejected records.
    if not rows:
        raise ValueError('Missing weekly events')
    return {'features': rows}


def fetch(url):
    try:
        return json.loads(download(url, 'application/json'))
    except (OSError, ValueError) as error:
        if not url.startswith(GDACS + '?'):
            raise
        print(f'GDACS search unavailable ({type(error).__name__}), trying the weekly feed')
        return weekly_events(download(WEEKLY, 'application/rss+xml, application/xml, text/xml'))


def instant(value):
    # GDACS also supplies UTC times without an explicit zone.
    if not isinstance(value, str) or len(value) < 10:
        raise ValueError('Invalid timestamp')
    dt = datetime.fromisoformat(value.replace('Z', '+00:00'))
    return dt.astimezone(timezone.utc) if dt.tzinfo else dt.replace(tzinfo=timezone.utc)


def iso(dt):
    return dt.isoformat(timespec='seconds').replace('+00:00', 'Z')


def label(value):
    return ' '.join(value.split())[:180] if isinstance(value, str) else ''


def point(geometry):
    # No fabricated centroids for polygons or forecasts for tracks.
    if geometry.get('type') != 'Point':
        raise ValueError('No point')
    lon, lat = geometry['coordinates'][:2]
    if not all(type(x) in (int, float) and math.isfinite(x) for x in (lon, lat)):
        raise ValueError('Invalid coordinate')
    if abs(lon) > 180 or abs(lat) > 90:
        raise ValueError('Out of bounds')
    return round(lon, 5), round(lat, 5)


def gdacs(item, now):
    props = item['properties']
    code, ident = props['eventtype'], str(props['eventid'])
    if code not in TYPES or not re.fullmatch('[0-9]{1,16}', ident):
        raise ValueError('Unknown event')
    lon, lat = point(item['geometry'])
    level = label(props.get('alertlevel')).lower()
    if level not in ('green', 'orange', 'red'):
        raise ValueError('Unknown alert level')
    modified = props.get('datemodified')
    published = props.get('published')
    stamp = instant(modified or published or props['fromdate'])
    name = label(props.get('name')) or label(props.get('description'))
    return {'id': code + '-' + ident, 'kind': TYPES[code], 'title': name,
            'lon': lon, 'lat': lat, 'at': iso(stamp), 'level': level,
            'basis': 'Updated' if modified else 'Published' if published else 'Started',
            'url': f'https://www.gdacs.org/resources.aspx?eventid={ident}&eventtype={code}'}


def eonet(item, now):
    ident = item['id']
    if not re.fullmatch(r'EONET_[0-9]+', ident):
        raise ValueError('Invalid event ID')
    samples = []
    for geometry in item['geometry']:
        try:
            stamp = instant(geometry['date'])
            if stamp <= now:
                samples.append((stamp, point(geometry)))
        except (TypeError, KeyError, ValueError, AttributeError, OverflowError):
            continue
    stamp, (lon, lat) = max(samples, key=lambda sample: sample[0])
    return {'id': ident, 'title': label(item['title']),
            'kind': label(item['categories'][0]['title']), 'at': iso(stamp),
            'basis': 'Last point', 'lon': lon, 'lat': lat,
            'url': f'{EONET}/{ident}'}


def normalize(rows, parse, now):
    if not isinstance(rows, list):
        raise ValueError('Missing records')
    unique = {}
    rejected = 0
    for row in rows:
        try:
            event = parse(row, now)
            if not event['title'] or not event['kind'] or instant(event['at']) > now:
                raise ValueError('Invalid record')
            old = unique.get(event['id'])
            if not old or old['at'] < event['at']:
                unique[event['id']] = event
        except (KeyError, IndexError, ValueError, TypeError, AttributeError, OverflowError):
            rejected += 1
    if rows and not unique:
        raise ValueError('No usable points')
    return sorted(unique.values(), key=lambda x: x['at'], reverse=True), rejected


def refresh(previous, now, read=fetch):
    start = (now - timedelta(days=7)).date()
    feeds = {
        'gdacs': (f'{GDACS}?eventlist=EQ;TC;FL;DR;VO;WF&fromdate={start}'
                  f'&todate={now.date()}&alertlevel=red;orange;green', 'features', gdacs, 100),
        'eonet': (f'{EONET}?status=open&days=7&limit=300', 'events', eonet, 300),
    }
    sources = {}
    for key, (url, field, parser, limit) in feeds.items():
        old = previous.get('sources', {}).get(key, {})
        try:
            rows = read(url)[field]
            items, skipped = normalize(rows, parser, now)
            sources[key] = {'status': 'ok', 'fetchedAt': iso(now), 'items': items[:limit],
                            'limited': len(rows) >= limit, 'skipped': skipped}
        except Exception as error:
            # Avoid shipping response content, error details or a fictitious new success time.
            print(f'Warning: {key} refresh failed ({type(error).__name__})')
            sources[key] = {**old, 'status': 'stale'} if old.get('fetchedAt') else {
                'status': 'unavailable', 'items': [], 'fetchedAt': None}
    return {'schemaVersion': 1, 'checkedAt': iso(now), 'sources': sources}


def update(path=OUT, now=None, read=fetch):
    now = now or datetime.now(timezone.utc)
    previous = {}
    if path.exists():
        try:
            data = json.loads(path.read_text(encoding='utf-8'))
            if data.get('schemaVersion') == 1 and isinstance(data.get('sources'), dict):
                previous = data
                age = now - instant(data.get('checkedAt'))
                if timedelta(0) <= age < timedelta(minutes=30):
                    return
        except (ValueError, AttributeError, OverflowError):
            pass
    result = refresh(previous, now, read)
    path.parent.mkdir(parents=True, exist_ok=True)
    temp = path.with_suffix('.tmp')
    temp.write_text(json.dumps(result, separators=(',', ':'), ensure_ascii=False) + '\n', encoding='utf-8')
    temp.replace(path)
    for key, source in result['sources'].items():
        print(key, source['status'], len(source['items']))


if __name__ == '__main__':
    update()
