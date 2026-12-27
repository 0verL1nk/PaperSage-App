"""Offline reference checks. No Kotlin, AAPT or Gradle execution."""
from pathlib import Path
from xml.etree import ElementTree as ET
import re

root = Path(__file__).resolve().parents[1]
main = root/'app/src/main'
android = '{http://schemas.android.com/apk/res/android}'
if not __debug__:
    raise RuntimeError("Run without -O")

xml = {p: ET.parse(p).getroot() for p in main.rglob('*.xml')}
manifest = xml[main/'AndroidManifest.xml']
assert not manifest.findall('uses-permission')
app = manifest.find('application')
assert app.get(android+'allowBackup') == 'false'
launcher = app.find('activity').get(android+'name').split('.')[-1]
kt = {p.stem: p.read_text() for p in (main/'java').rglob('*.kt')}
assert launcher in kt
assert all(k.startswith('package app.papersage.android\n') for k in kt.values())
production = '\n'.join(kt.values())
assert 'ACTION_OPEN_DOCUMENT' in production and 'FLAG_GRANT_READ_URI_PERMISSION' in production
for token in ('FLAG_GRANT_WRITE_URI_PERMISSION', 'takePersistableUriPermission', 'openOutputStream',
              'android.util.Log', 'java.net.', 'android.webkit', 'cases/'):
    assert token not in production, token
assert 'noBackupFilesDir' in production and 'FLAG_SECURE' in production

resources = set()
for p, tree in xml.items():
    if p.parent.name == 'values':
        resources.update((node.tag, node.get('name')) for node in tree)
    elif p.parent.name in ('layout', 'drawable'):
        resources.add((p.parent.name, p.stem))
    resources.update(('id', n) for n in re.findall(r'@\+id/(\w+)', p.read_text()))
refs = set(re.findall(r'\bR\.(\w+)\.(\w+)', production))
for p in xml:
    refs.update(re.findall(r'@(string|color|style|drawable|bool|layout|id)/([\w.]+)', p.read_text()))
assert not refs - resources, refs - resources
for layout, binding in [('activity_main','ui'), ('library_header','header'), ('recent_row','row')]:
    tree = xml[main/'res/layout'/(layout+'.xml')]
    ids = {e.get(android+'id', '').split('/')[-1] for e in tree.iter()}
    used = set(re.findall(r'\b'+binding+r'\.(\w+)', kt['MainActivity']))
    assert used <= ids | {'root'}, (layout, used-ids)
sql = {p.stem for p in (main/'assets/sql').glob('*.sql')}
assert sql == set(re.findall(r'sql\("(\w+)"\)', kt['Store']))
tests = {src: sum(p.read_text().count('@Test fun ') for p in (root/'app/src'/src).rglob('*.kt'))
         for src in ('test', 'androidTest')}
print(f"PASS XML={len(xml)} resource references={len(refs)} layouts=3 SQL assets={len(sql)} permissions=0")
print("Test methods found (not executed)", tests)
