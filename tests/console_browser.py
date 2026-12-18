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
    page.set_default_timeout(15000)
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
            request.fulfill(path='experimental/logo.svg', content_type='image/svg+xml',
                            headers={'Access-Control-Allow-Origin': '*'})
        elif url.startswith(origin + '/'):
            request.continue_()
        else:
            request.abort()

    page.route('**/*', intercept)
    try:
        page.goto(origin + route, wait_until='domcontentloaded')
        page.wait_for_function('!!window.__godsEyeView?.viewer', timeout=45000)
        page.locator('#loading-screen').wait_for(state='hidden', timeout=45000)
        page.locator('#rhk-brief-button').wait_for()
        assert page.locator('#cesiumContainer canvas').count()
        assert page.locator('#rhk-actions button').count() == 6
        brand = page.locator('#title-bar').bounding_box()
        nav = page.locator('#top-center-actions').bounding_box()
        assert brand['x'] + brand['width'] <= nav['x'] and nav['x'] + nav['width'] <= width
        page.locator('#rhk-brief-button').click()
        page.locator('#brief-search').fill('sample cyclone')
        page.get_by_text('Sample cyclone', exact=True).wait_for()
        assert page.locator('#brief-list article').count() == 1
        assert page.locator('#rhk-briefing').evaluate('n => n.scrollWidth <= n.clientWidth + 1')
        page.locator('#brief-plot').click()
        assert page.locator('#brief-plot').get_attribute('aria-pressed') == 'true'
        with page.expect_download() as pending:
            page.locator('#brief-export').click()
        export = json.loads(pending.value.path().read_text())
        assert export['features'][0]['geometry']['coordinates'] == [179.8, -18.5]
        page.locator('#brief-list button').first.click()
        page.locator('#rhk-divider').wait_for()
        assert page.locator('#rhk-briefing').is_hidden()
        page.locator('#rhk-compare input[type=range]').press('ArrowRight')
        page.wait_for_function('Math.abs(window.__godsEyeView.viewer.scene.splitPosition - .51) < .001')
        page.keyboard.press('Escape')
        assert page.locator('#rhk-divider').is_hidden()
        if width < 960:
            page.locator('#rhk-menu-button').click()
        page.locator('#rhk-iran-toggle').click()
        page.locator('#rhk-iran-monitor').wait_for()
        page.locator('#rhk-brief-button').click()
        page.locator('#rhk-iran-monitor').wait_for(state='hidden')
        assert not errors, errors[:3]
        print('Passed', route, width)
    finally:
        page.close()


if __name__ == '__main__':
    with ThreadingHTTPServer(('127.0.0.1', 0), QuietHandler) as server, sync_playwright() as playwright:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        browser = playwright.chromium.launch(
            executable_path=shutil.which('google-chrome') or shutil.which('chromium'),
            args=['--enable-unsafe-swiftshader'])
        with contextlib.closing(browser):
            for width, route in [(1440, '/'), (390, '/experimental/')]:
                run(browser, 'http://127.0.0.1:' + str(server.server_port), width, route)
        server.shutdown()
