"""Append ?v=<content hash> to the HARMONY pages' JS/CSS references (and to the shared rules.js import),
so a browser holding an old cached copy still fetches the new file after a deploy."""
import hashlib, pathlib, re, sys
root = pathlib.Path(sys.argv[1])
def ver(p: pathlib.Path) -> str: return hashlib.sha256(p.read_bytes()).hexdigest()[:10]
def bust(text: str, base: pathlib.Path) -> str:
    def rep(m):
        ref = m.group(2)
        target = root / ref.lstrip('/') if ref.startswith('/') else base / ref
        return f'{m.group(1)}{ref}?v={ver(target)}{m.group(3)}' if target.is_file() else m.group(0)
    return re.sub(r'''((?:src|href|from)\s*=?\s*["'])([^"'?#:]+\.(?:js|css))(["'])''', rep, text)
# 1) the shared module first (app.js imports it), then module scripts, then the HTML pages
for js in (root / 'harmony-application').glob('*.js'):
    js.write_text(bust(js.read_text('utf8'), js.parent), 'utf8')
for d in ('harmony-application', 'harmony-admin'):
    for html in (root / d).glob('*.html'):
        html.write_text(bust(html.read_text('utf8'), html.parent), 'utf8')
print('assets versioned')
