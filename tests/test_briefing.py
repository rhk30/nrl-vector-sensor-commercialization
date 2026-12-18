from datetime import datetime, timedelta, timezone
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import Mock, patch
from scripts import refresh_briefing as b

NOW = datetime(2026, 8, 1, 12, tzinfo=timezone.utc)
POINT = {'type': 'Point', 'coordinates': [179.95, -18.1]}
DATE = '2026-07-31T09:12:00Z'


def nasa():
    return {'id': 'EONET_123', 'title': 'Sample storm', 'categories': [{'title': 'Severe Storms'}],
            'geometry': [{**POINT, 'date': DATE}, {**POINT, 'date': '2026-07-29T00:00:00Z'},
                         {**POINT, 'date': '2026-08-02T00:00:00Z'}]}


def alert():
    return {'properties': {'eventtype': 'TC', 'eventid': 123, 'alertlevel': 'Orange',
                           'name': 'Sample cyclone', 'datemodified': DATE[:-1]},
            'geometry': POINT}


def good(url):
    if url.startswith(b.GDACS):
        return {'features': [alert()]}
    if url.startswith(b.EONET):
        return {'events': [nasa()]}
    raise AssertionError('unexpected endpoint')


class BriefingTests(unittest.TestCase):
    def test_provider_links_and_time_basis(self):
        feeds = b.refresh({}, NOW, good)['sources']
        gdacs = feeds['gdacs']['items'][0]
        self.assertEqual(gdacs['url'], 'https://www.gdacs.org/resources.aspx?eventid=123&eventtype=TC')
        self.assertEqual((gdacs['level'], gdacs['at'], gdacs['basis']), ('orange', DATE, 'Updated'))
        event = feeds['eonet']['items'][0]
        self.assertEqual(event['url'], b.EONET + '/EONET_123')
        self.assertEqual((event['at'], event['basis']), (DATE, 'Last point'))

    def test_malformed_coordinates_and_ids(self):
        for coords in [[], [False, 0], [0, 91], [181, 0], [float('nan'), 2], [None, 1]]:
            with self.assertRaises(ValueError):
                b.point({'type': 'Point', 'coordinates': coords})
        items, skipped = b.normalize([{}, {**nasa(), 'id': '../a'}, nasa(), nasa()], b.eonet, NOW)
        self.assertEqual((len(items), skipped), (1, 2))

    def test_weekly_feed_fallback(self):
        rss = b"""<rss xmlns:geo="http://www.w3.org/2003/01/geo/wgs84_pos#"
                     xmlns:gdacs="http://www.gdacs.org"><channel>
          <item><title>Sample cyclone</title><pubDate>Fri, 31 Jul 2026 09:12:00 GMT</pubDate>
            <gdacs:eventid>123</gdacs:eventid><gdacs:eventtype>TC</gdacs:eventtype>
            <gdacs:alertlevel>Orange</gdacs:alertlevel>
            <geo:Point><geo:lat>-18.1</geo:lat><geo:long>179.95</geo:long></geo:Point>
          </item><item><title>Incomplete</title></item>
        </channel></rss>"""
        with patch.object(b, 'download', side_effect=[TimeoutError(), rss, b'{"events":[]}']) as get:
            data = b.refresh({}, NOW)['sources']['gdacs']
        self.assertEqual(get.call_args_list[1].args[0], b.WEEKLY)
        self.assertEqual((data['status'], data['skipped']), ('ok', 1))
        self.assertEqual(data['items'], [{**b.gdacs(alert(), NOW), 'basis': 'Published'}])
        for bad in (b'<rss/>', b'<!DOCTYPE rss><rss/>'):
            with self.assertRaises(ValueError):
                b.weekly_events(bad)

    def test_one_provider_down(self):
        previous = b.refresh({}, NOW, good)
        later = NOW + timedelta(hours=3)
        def partial(url):
            if url.startswith(b.GDACS):
                raise TimeoutError()
            return {'events': []}
        feeds = b.refresh(previous, later, partial)['sources']
        self.assertEqual(feeds['gdacs'], {**previous['sources']['gdacs'], 'status': 'stale'})
        self.assertEqual(feeds['eonet']['status'], 'ok')
        self.assertEqual(feeds['eonet']['items'], [])
        self.assertEqual(feeds['eonet']['fetchedAt'], b.iso(later))
        self.assertEqual(b.refresh({}, later, partial)['sources']['gdacs']['status'], 'unavailable')

    def test_schema_drift_cannot_wipe_good_records(self):
        old = b.refresh({}, NOW, good)
        for bad in [{}, {'features': [{}], 'events': [None]}, {'features': {}, 'events': 'error'}]:
            for name, value in b.refresh(old, NOW, lambda _: bad)['sources'].items():
                self.assertEqual(value['status'], 'stale')
                self.assertEqual(value['items'], old['sources'][name]['items'])

    def test_latest_duplicate_revision(self):
        newer = alert()
        newer['properties']['datemodified'] = b.iso(NOW)
        data, _ = b.normalize([newer, alert()], b.gdacs, NOW)
        self.assertEqual([row['at'] for row in data], [b.iso(NOW)])

    def test_schedule_and_atomic_snapshot(self):
        with TemporaryDirectory() as folder:
            path = Path(folder) / 'briefing.json'
            read = Mock(side_effect=good)
            b.update(path, NOW, read)
            b.update(path, NOW + timedelta(minutes=29), read)
            self.assertEqual(read.call_count, 2)
            b.update(path, NOW + timedelta(minutes=30), read)
            self.assertEqual(read.call_count, 4)
            self.assertEqual(json.loads(path.read_bytes())['schemaVersion'], 1)
            self.assertEqual(list(path.parent.iterdir()), [path])
