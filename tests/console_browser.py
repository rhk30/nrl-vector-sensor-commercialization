"""Exercise both routes using the real static bundle and deterministic network fixtures."""
import contextlib
from datetime import datetime, timedelta, timezone
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
import shutil
import threading

from playwright.sync_api import sync_playwright


class QuietHandler(SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass


def run(browser, origin, width, route):
    page = browser.new_page(viewport={'width': width, 'height': 820}, has_touch=width < 600)
    errors = []
    page.on('pageerror', lambda error: errors.append(str(error)))
    page.set_default_timeout(30000)
    print('Starting', width, route, flush=True)
    # Keep the actual WebGL viewer, but do not parse worldwide camera catalogs
    # or draw thousands of moving assets in a software-rendered UI test.
    page.add_init_script('''localStorage.setItem("rhkearth:cctv-restored-default-on:v1", "1");''')
    # All external map, font and API calls are intentionally offline in CI.
    now = datetime.now(timezone.utc)
    data = {'schemaVersion': 1, 'sources': {'gdacs': {
        'status': 'ok', 'fetchedAt': now.isoformat(), 'items': [{
            'id': 'TC-1', 'kind': 'Cyclone', 'title': 'Sample cyclone',
            'basis': 'Updated', 'at': (now - timedelta(days=1)).isoformat(),
            'lat': -18.5, 'lon': 179.8, 'url': 'https://www.gdacs.org/resources.aspx?eventid=1&eventtype=TC'
        }]}}}

    def intercept(request):
        url = request.request.url
        if url.endswith('/weather/briefing.json'):
            request.fulfill(json=data)
        elif url.startswith('https://gibs.earthdata.nasa.gov/'):
            request.fulfill(path='experimental/cesium/Assets/Textures/NaturalEarthII/0/0/0.jpg',
                            content_type='image/jpeg',
                            headers={'Access-Control-Allow-Origin': '*'})
        elif any(name in url for name in ('worldwide-cameras', '/cctv.json', '/cctv-health.json')):
            request.fulfill(json={'sources': [], 'cameras': []})
        elif url.startswith(origin + '/'):
            request.continue_()
        else:
            request.abort()

    page.route('**/*', intercept)
    try:
        page.goto(origin + route, wait_until='domcontentloaded')
        page.wait_for_function('!!window.__godsEyeView?.viewer', timeout=45000)
        page.evaluate('''() => {
          const viewer = window.__godsEyeView.viewer;
          viewer.resolutionScale = 0.3;
          viewer.targetFrameRate = 10;
        }''')
        page.locator('#loading-screen').wait_for(state='hidden', timeout=45000)
        # Supply Cesium's bundled basemap while external tile servers are offline.
        page.evaluate('''() => {
          const viewer = window.__godsEyeView.viewer;
          const C = window.Cesium;
          viewer.imageryLayers.addImageryProvider(new C.UrlTemplateImageryProvider({
            url: '/experimental/cesium/Assets/Textures/NaturalEarthII/{z}/{x}/{reverseY}.jpg',
            maximumLevel: 2, tilingScheme: new C.GeographicTilingScheme()
          }), 0);
        }''')
        page.locator('#rhk-brief-button').wait_for()
        assert page.locator('#cesiumContainer canvas').count()
        assert page.locator('#rhk-actions button').count() == 6
        brand = page.locator('#title-bar').bounding_box()
        nav = page.locator('#top-center-actions').bounding_box()
        assert brand['x'] + brand['width'] <= nav['x'] and nav['x'] + nav['width'] <= width
        print('Viewer ready', width, flush=True)
        page.screenshot(path=f'console-preview/home-{width}.png')
        layers = page.locator('#rhk-phone-panels [aria-controls=data-panel]' if width < 860
                              else '#data-panel [data-collapse-target=data-panel]')
        layers.click()
        search = page.locator('#rhk-layer-filters input')
        search.fill('earthquakes')
        matches = page.locator('#data-toggles .data-toggle-row:visible')
        matches.first.wait_for()
        assert matches.count() == 1
        assert matches.first.get_attribute('data-layer-id') == 'earthquakes'
        page.screenshot(path=f'console-preview/layers-{width}.png')
        search.fill('')
        layers.click()
        search.wait_for(state='hidden')
        page.locator('#rhk-brief-button').click()
        page.locator('#brief-search').fill('sample cyclone')
        page.get_by_text('Sample cyclone', exact=True).wait_for()
        assert page.locator('#brief-list article').count() == 1
        assert page.locator('#rhk-briefing').evaluate('n => n.scrollWidth <= n.clientWidth + 1')
        page.screenshot(path=f'console-preview/briefing-{width}.png')
        page.locator('#brief-plot').click()
        assert page.locator('#brief-plot').get_attribute('aria-pressed') == 'true'
        if width < 900:
            assert page.locator('#rhk-briefing').bounding_box()['height'] < 120
            page.locator('#brief-list-toggle').click()
        with page.expect_download() as pending:
            page.locator('#brief-export').click()
        export = json.loads(pending.value.path().read_text())
        assert export['features'][0]['geometry']['coordinates'] == [179.8, -18.5]
        page.locator('#brief-list button').first.click()
        page.locator('#rhk-divider').wait_for()
        assert page.locator('#rhk-briefing').is_hidden()
        assert page.locator('#command-dock').is_hidden()
        assert page.locator('#rhk-phone-panels').is_hidden()
        page.screenshot(path=f'console-preview/compare-{width}.png')
        page.locator('#rhk-compare input[type=range]').press('ArrowRight')
        page.wait_for_function('Math.abs(window.__godsEyeView.viewer.scene.splitPosition - .51) < .001')
        handle = page.locator('#rhk-divider span').bounding_box()
        y = handle['y'] + handle['height'] / 2
        page.mouse.move(handle['x'] + handle['width'] / 2, y)
        page.mouse.down()
        page.mouse.move(width * .6, y, steps=3)
        page.mouse.up()
        page.wait_for_function('Math.abs(window.__godsEyeView.viewer.scene.splitPosition - .6) < .01')
        page.keyboard.press('Escape')
        assert page.locator('#rhk-divider').is_hidden()
        if width < 960:
            page.locator('#rhk-menu-button').click()
        page.locator('#rhk-iran-toggle').click()
        page.locator('#rhk-iran-monitor').wait_for()
        page.locator('#rhk-brief-button').click()
        page.locator('#rhk-iran-monitor').wait_for(state='hidden')
        assert not errors, errors[:3]
        print('Passed', route, width, flush=True)
    except Exception:
        print('Page errors', errors[:3], flush=True)
        page.screenshot(path=f'console-preview/failed-{width}.png', timeout=10000)
        raise
    finally:
        page.close()


if __name__ == '__main__':
    Path('console-preview').mkdir(exist_ok=True)
    with ThreadingHTTPServer(('127.0.0.1', 0), QuietHandler) as server, sync_playwright() as playwright:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        browser = playwright.chromium.launch(
            executable_path=shutil.which('google-chrome') or shutil.which('chromium'),
            args=['--enable-unsafe-swiftshader'])
        with contextlib.closing(browser):
            for width, route in [(1440, '/'), (390, '/experimental/')]:
                run(browser, 'http://127.0.0.1:' + str(server.server_port), width, route)
        server.shutdown()
