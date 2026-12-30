"""Optional live schema checks in PRs. Never write or publish snapshots."""
from datetime import datetime, timezone
import subprocess
import urllib.request

from scripts.refresh_briefing import refresh


def check():
    now = datetime.now(timezone.utc)
    snapshot = refresh({}, now)
    for key, feed in snapshot['sources'].items():
        count = len(feed['items'])
        if feed['status'] != 'ok':
            print(f'::warning::{key} unavailable or incompatible during the live check')
        else:
            print(f'{key}: {count} records, {feed["skipped"]} skipped, limited={feed["limited"]}')
    # Derive this from the shipped client so the probe also checks tile order.
    expression = """
      import { tileURL } from './console/imagery.js';
      console.log(tileURL('2024-06-08').replace('{z}', '2').replace('{y}', '1').replace('{x}', '0'));
    """
    url = subprocess.check_output(['node', '--input-type=module', '-e', expression], text=True).strip()
    if not url.startswith('https://gibs.earthdata.nasa.gov/wmts/'):
        raise ValueError('Unexpected imagery provider')
    request = urllib.request.Request(url, headers={'Origin': 'https://rhkearth.com'})
    try:
        with urllib.request.urlopen(request, timeout=12) as response:
            if response.read(3) != b'\xff\xd8\xff':
                raise ValueError('Unexpected image format')
            if response.headers.get('Access-Control-Allow-Origin') not in ('*', 'https://rhkearth.com'):
                raise ValueError('No browser cross-origin access')
        print('GIBS returned JPEG imagery with browser access enabled')
    except (OSError, ValueError) as error:
        print(f'::warning::GIBS imagery check failed ({type(error).__name__})')


if __name__ == '__main__':
    check()
