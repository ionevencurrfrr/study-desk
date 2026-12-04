"""Package actual captured UI screens into a read-only, phone-friendly gallery."""
import argparse
from collections import Counter
import html
import json
from pathlib import Path
import shutil
import zipfile

parser = argparse.ArgumentParser()
parser.add_argument('--source', default='.cache/community-gallery')
parser.add_argument('--dest', default='.cache/gallery-site')
args = parser.parse_args()
source, dest = Path(args.source).resolve(), Path(args.dest).resolve()
assert source != dest and not source.is_relative_to(dest), 'Keep source captures separate.'
manifest = json.loads((source / 'manifest.json').read_text())
screens = manifest['screenshots']
assert len(screens) == manifest['screenshotCount']
assert len({s['id'] for s in screens}) == len(screens)
roles = {'student': 'Students', 'teacher': 'Teachers', 'parent': 'Parents', 'admin': 'Principal / school staff', 'signed-out': 'Sign-in & accounts', 'local': 'Private study tools'}
assert set(s['role'] for s in screens) <= roles.keys()
counts = Counter(s['role'] for s in screens)
dest.mkdir(parents=True, exist_ok=True)
for screen in screens:
    file = (source / screen['file']).resolve()
    assert file.is_relative_to(source) and file.is_file() and file.suffix == '.png'
    target = dest / screen['file']
    target.parent.mkdir(parents=True, exist_ok=True)
    shutil.copy2(file, target)
coverage = json.loads((source / 'coverage.json').read_text())
(dest / 'manifest.json').write_text(json.dumps(manifest, indent=2))
(dest / 'coverage.json').write_text(json.dumps(coverage, indent=2))
brief = Path('.cache/StuddyBuddy-Principal-Brief.pdf')
assert brief.is_file()
shutil.copy2(brief, dest / 'principal-brief.pdf')
with zipfile.ZipFile(dest / 'studdybuddy-screenshots.zip', 'w', zipfile.ZIP_DEFLATED) as archive:
    for screen in screens:
        archive.write(dest / screen['file'], screen['file'])
    for name in ['manifest.json', 'coverage.json', 'principal-brief.pdf']:
        archive.write(dest / name, name)
e = html.escape
buttons = ''.join(f'<button type="button" data-role="{role}" aria-pressed="false">{e(label)} <span>{counts[role]}</span></button>' for role, label in roles.items())
sections = []
for role, label in roles.items():
    cards = []
    for s in screens:
        if s['role'] != role:
            continue
        aliases = ' head-to-head head vs head quiz battle' if 'challenge' in s['feature'] else ''
        words = e((s['label'] + ' ' + s['feature'] + aliases).lower(), quote=True)
        cards.append(f'<article data-search="{words}"><a href="{e(s["file"])}" target="_blank" rel="noopener"><img src="{e(s["file"])}" alt="{e(s["label"])}" loading="lazy" decoding="async"><div class="card-text"><h3>{e(s["label"])}</h3><p>Open full-size screenshot ↗</p></div></a></article>')
    sections.append(f'<section data-section="{role}" id="{role}"><h2>{e(label)}</h2><div class="grid">{"".join(cards)}</div></section>')
uncaptured = [f for f in coverage['features'] if f['status'] != 'captured']
limitations = '<p>All features in the gallery capture inventory have a screen. A screenshot is not a full functionality or security audit.</p>' if not uncaptured else '<p>Still outside this capture pass:</p><ul>' + ''.join('<li>' + e(f['label'] + ': ' + f.get('notes', f['status'])) + '</li>' for f in uncaptured) + '</ul>'
page = '''<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="referrer" content="no-referrer"><meta name="theme-color" content="#17150d"><title>StuddyBuddy · River Dell School District · screen gallery</title><style>
*{box-sizing:border-box}body{margin:0;background:#faf8ed;color:#19170f;font:16px/1.5 system-ui,-apple-system,sans-serif}header{background:#17150d;color:#fff9df;border-bottom:8px solid #ffda3d}header .inner{max-width:1180px;margin:auto;padding:32px 24px}.brand{font-weight:800;font-size:19px}.district{color:#ffda3d;font-size:12px;letter-spacing:.08em;text-transform:uppercase}h1{font-size:clamp(30px,5vw,52px);letter-spacing:-.05em;line-height:1.08;margin:23px 0 15px}header p{max-width:74ch}header .notice{font-size:14px;color:#e9e0bf}.downloads{display:flex;flex-wrap:wrap;gap:10px;margin-top:22px}.downloads a{color:#17150d;background:#ffda3d;border-radius:8px;padding:11px 16px;font-weight:700;text-decoration:none}.downloads a:last-child{background:#fff9df}.toolbar{position:sticky;top:0;z-index:2;background:#faf8edf5;border-bottom:1px solid #ccc4a3;padding:13px 24px}.toolbar-inner{max-width:1132px;margin:auto}nav{display:flex;overflow-x:auto;gap:8px;padding:2px 2px 10px}nav button{flex:none;min-height:44px;border:1px solid #b6ab7e;border-radius:8px;padding:10px 13px;background:#fff;color:#17150d;font:inherit;font-size:14px;cursor:pointer}nav button[aria-pressed=true]{background:#17150d;color:#ffda3d;border-color:#17150d}nav span{font-weight:750;margin-left:5px}input{width:100%;max-width:530px;padding:10px 13px;background:white;border:1px solid #a99c69;border-radius:8px;font:inherit}main,footer{max-width:1180px;margin:auto;padding:20px 24px}h2{font-size:24px;letter-spacing:-.03em}h3{font-size:16px;margin:0}.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(280px,1fr));gap:18px}article{background:white;border:1px solid #d5cba5;border-radius:12px;overflow:hidden}article a{display:block;text-decoration:none;color:inherit}article img{display:block;width:100%;height:220px;object-fit:cover;object-position:top;background:#f7f3e5;border-bottom:1px solid #ded6bc}.card-text{padding:15px}.card-text p{margin:8px 0 0;font-size:13px;color:#675d3e}#shown{font-size:14px;color:#62583c}footer{font-size:13px;border-top:1px solid #d5cba5;margin-top:25px;padding-bottom:40px}details{margin:16px 0}a:focus-visible,button:focus-visible,input:focus-visible,summary:focus-visible{outline:3px solid #665000;outline-offset:3px}[hidden]{display:none!important}#empty{padding:25px;border:1px dashed #b6ab7e}@media(max-width:600px){header .inner{padding:25px 16px}.toolbar{padding:10px 14px}main,footer{padding:18px 16px}.grid{grid-template-columns:1fr}article img{height:240px}}
</style></head><body><header><div class="inner"><div class="brand">StuddyBuddy</div><div class="district">River Dell School District community proposal</div><h1>Every portal, in pictures.</h1><p>__COUNT__ screenshots from the actual development app. Choose a portal, then tap a screenshot to open the full image. Use the search to find chat, head-to-head practice, study guides or another feature.</p><p class="notice"><strong>Read-only screenshot gallery.</strong> The people and classwork are fictional demonstration data. This is not the live login site. Independent student project, not run or endorsed by River Dell School District.</p><div class="downloads"><a href="studdybuddy-screenshots.zip">Download all screenshots</a><a href="principal-brief.pdf">One-page principal notes</a></div></div></header><div class="toolbar"><div class="toolbar-inner"><nav aria-label="Choose a portal">__BUTTONS__<button type="button" data-role="all" aria-pressed="false">All screens <span>__COUNT__</span></button></nav><label for="search" hidden>Find a feature</label><input id="search" type="search" placeholder="Find chat, head-to-head, class progress…" aria-label="Find a feature"></div></div><main><p id="shown" role="status">__COUNT__ screenshots</p>__SECTIONS__<p id="empty" hidden>No screenshots match. Try another portal or clear the search.</p></main><footer><p><strong>What you are seeing:</strong> the yellow-and-black community portals plus the older, separately styled private study desk. Head-to-head practice is asynchronous. Notification settings are shown with delivery disabled; no real phone alert is demonstrated.</p><details><summary>Capture coverage and limitations</summary>__LIMITATIONS__<p>Import and account forms show the interface; they do not by themselves verify OCR or encrypted storage. <a href="coverage.json">Detailed capture inventory</a></p></details><p>The full shared app still needs backend hosting and production review. The screenshots do not collect student records.</p></footer><script>
const buttons=[...document.querySelectorAll('[data-role]')],sections=[...document.querySelectorAll('[data-section]')],search=document.querySelector('#search');const roles=buttons.map(b=>b.dataset.role);let role=roles.includes(location.hash.slice(1))?location.hash.slice(1):'student';
function apply(){const q=search.value.trim().toLowerCase();let count=0;buttons.forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.role===role)));sections.forEach(s=>{let shown=0;s.querySelectorAll('article').forEach(a=>{const match=(role==='all'||role===s.dataset.section)&&(!q||a.dataset.search.includes(q));a.hidden=!match;if(match)shown++;});s.hidden=shown===0;count+=shown;});document.querySelector('#shown').textContent=count+' of __COUNT__ screenshots';document.querySelector('#empty').hidden=count!==0;}
buttons.forEach(b=>b.addEventListener('click',()=>{role=b.dataset.role;history.replaceState(null,'','#'+role);apply();}));search.addEventListener('input',apply);window.addEventListener('hashchange',()=>{if(roles.includes(location.hash.slice(1))){role=location.hash.slice(1);apply();}});apply();
</script></body></html>'''
page = page.replace('__COUNT__', str(len(screens))).replace('__BUTTONS__', buttons).replace('__SECTIONS__', ''.join(sections)).replace('__LIMITATIONS__', limitations)
(dest / 'index.html').write_text(page)
print(json.dumps({'destination': str(dest), 'screenshots': len(screens), 'roles': dict(counts), 'zipBytes': (dest / 'studdybuddy-screenshots.zip').stat().st_size, 'uncaptured': len(uncaptured)}))
