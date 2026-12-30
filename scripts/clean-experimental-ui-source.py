from pathlib import Path
import re

ROOT = Path.cwd()

# Remove pictographic emoji used as layer/control metadata. RHKEARTH injects
# restrained Material Symbols in its runtime shell, so keeping upstream emoji
# fallbacks only creates inconsistent duplicate styling in secondary surfaces.
emoji_re = re.compile(r"[\U0001F000-\U0001FAFF\u2600-\u27BF\uFE0F]")
icon_re = re.compile(r"(\bicon\s*:\s*)'([^'\n]*)'")

changed = 0
for path in (ROOT / 'src').rglob('*.js'):
    text = path.read_text(encoding='utf-8')

    def clean_icon(match):
        value = match.group(2)
        if not emoji_re.search(value):
            return match.group(0)
        return f"{match.group(1)}''"

    new = icon_re.sub(clean_icon, text)
    if new != text:
        path.write_text(new, encoding='utf-8')
        changed += 1

index = ROOT / 'index.html'
html = index.read_text(encoding='utf-8')

# Static shell text should not carry emoji either. This does not touch SVG or
# Material Symbol icon names.
html = emoji_re.sub('', html)

# Vite must not bundle or rewrite the independent Pages module. Install the
# actual loader in the finalizer after the upstream bundle has been generated.
marker = '<meta name="rhkearth-chrome-cleanup" content="console">'
if marker not in html:
    html = html.replace('</head>', marker + '\n</head>', 1)

index.write_text(html, encoding='utf-8')
print(f'RHKEARTH chrome cleanup applied; emoji metadata removed from {changed} source files')
