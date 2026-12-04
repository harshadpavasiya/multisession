"""Render Chrome Web Store images from store/screens/*.html with headless Chrome.

Uses the real popup.html and options.html (with a fake chrome.* API from
store/screens/mock-chrome.js), so screenshots always match the current UI.

Output: store/images/  (24-bit PNG, no transparency, exact store sizes)
Usage:  python3 scripts/render_store_images.py [path-to-chrome]
"""
import os
import re
import shutil
import subprocess
import sys
import tempfile

from PIL import Image

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SCREENS = os.path.join(ROOT, 'store', 'screens')
OUT = os.path.join(ROOT, 'store', 'images')

IMAGES = [
    ('1-switch.html', 'screenshot-1-switch.png', 1280, 800),
    ('2-tabs.html', 'screenshot-2-separate-tabs.png', 1280, 800),
    ('3-menu.html', 'screenshot-3-right-click.png', 1280, 800),
    ('4-settings.html', 'screenshot-4-groups-backup.png', 1280, 800),
    ('promo-small.html', 'promo-small-440x280.png', 440, 280),
    ('promo-marquee.html', 'promo-marquee-1400x560.png', 1400, 560),
]


def find_chrome():
    if len(sys.argv) > 1:
        return sys.argv[1]
    for name in ('google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser', 'chrome'):
        path = shutil.which(name)
        if path:
            return path
    sys.exit('Chrome not found. Pass its path as the first argument.')


def make_mock_page(src_name, dst_name):
    """Copy an extension page, point its assets at the project root and load the fake chrome API first."""
    with open(os.path.join(ROOT, src_name), encoding='utf-8') as f:
        html = f.read()
    html = re.sub(r'(href|src)="(?!https?:|#)([^"]+)"', r'\1="../../\2"', html)
    html = html.replace('<script ', '<script src="mock-chrome.js"></script>\n  <script ', 1)
    with open(os.path.join(SCREENS, dst_name), 'w', encoding='utf-8') as f:
        f.write(html)


def render(chrome, page, out, w, h, profile):
    url = 'file://' + os.path.join(SCREENS, page)
    raw = out + '.raw.png'
    subprocess.run([
        chrome, '--headless=new', '--disable-gpu', '--hide-scrollbars', '--no-first-run',
        '--allow-file-access-from-files', f'--user-data-dir={profile}',
        f'--window-size={w},{h}', '--virtual-time-budget=4000', f'--screenshot={raw}', url
    ], check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=120)
    img = Image.open(raw).convert('RGB')
    if img.size != (w, h):
        img = img.crop((0, 0, w, h))
    img.save(out)
    os.remove(raw)


def main():
    chrome = find_chrome()
    os.makedirs(OUT, exist_ok=True)
    make_mock_page('popup.html', '_popup.html')
    make_mock_page('options.html', '_options.html')
    profile = tempfile.mkdtemp(prefix='ms-render-')
    try:
        for page, name, w, h in IMAGES:
            out = os.path.join(OUT, name)
            render(chrome, page, out, w, h, profile)
            print(f'{name}  {w}x{h}')
    finally:
        shutil.rmtree(profile, ignore_errors=True)


if __name__ == '__main__':
    main()
