"""Offline cross-check of this project's OpenStep objects and shared scheme."""
import json
from pathlib import Path
import re
from xml.etree import ElementTree

ROOT = Path(__file__).resolve().parents[1]
project = ROOT / 'PaperSage.xcodeproj'
raw = (project / 'project.pbxproj').read_text()
pattern = re.compile(r'//[^\n]*|\s+|"(?:[^"\\]|\\.)*"|[a-zA-Z0-9_]+|[{}()=;,]')
tokens = pattern.findall(raw)
assert ''.join(tokens) == raw
tokens = [t for t in tokens if not t.startswith('//') and not t.isspace()][::-1]


def read():
    token = tokens.pop()
    if token == '{':
        mapping = {}
        while tokens[-1] != '}':
            name = read()
            assert name not in mapping and tokens.pop() == '='
            mapping[name] = read()
            assert tokens.pop() == ';'
        tokens.pop()
        return mapping
    if token == '(':
        array = []
        while tokens[-1] != ')':
            array.append(read())
            assert tokens.pop() == ','
        tokens.pop()
        return array
    return json.loads(token) if token.startswith('"') else token


doc = read()
assert not tokens
objects = doc['objects']
refs = set(re.findall(r'\b[A-F0-9]{24}\b', raw))
assert refs == set(objects)
root = objects[doc['rootObject']]
assert root['isa'] == 'PBXProject'
paths = {}


def walk(ref, directory):
    obj = objects[ref]
    if obj.get('sourceTree') != '<group>':
        return
    local = directory / obj.get('path', '')
    if obj['isa'] == 'PBXGroup':
        for child in obj['children']:
            walk(child, local)
    else:
        assert obj['isa'] == 'PBXFileReference' and local.is_file()
        paths[ref] = local


walk(root['mainGroup'], ROOT)
targets = {objects[ref]['name']: objects[ref] for ref in root['targets']}
assert set(targets) == {'PaperSage', 'PaperSageTests'}
assert set(paths.values()) == set((ROOT / 'PaperSage').rglob('*.*')) | set((ROOT / 'PaperSageTests').glob('*.swift'))
for name, obj in targets.items():
    phases = {objects[p]['isa']: objects[p]['files'] for p in obj['buildPhases']}
    source = [paths[objects[x]['fileRef']] for x in phases['PBXSourcesBuildPhase']]
    expected = {f for f in (ROOT / name).rglob('*') if f.suffix in {'.swift', '.c'}}
    assert len(source) == len(expected) and set(source) == expected
    assert not phases['PBXResourcesBuildPhase']
    libs = [objects[objects[x]['fileRef']]['path'] for x in phases['PBXFrameworksBuildPhase']]
    configs = objects[obj['buildConfigurationList']]['buildConfigurations']
    assert {objects[c]['name'] for c in configs} == {'Release', 'Debug'}
    for config in configs:
        settings = objects[config]['buildSettings']
        if name == 'PaperSage':
            assert libs == ['usr/lib/libsqlite3.tbd']
            assert settings['SWIFT_OBJC_BRIDGING_HEADER'] == 'PaperSage/Storage/Notebook.h'
        else:
            assert settings['TEST_HOST'].endswith('/PaperSage.app/PaperSage')
            assert objects[objects[obj['dependencies'][0]]['target']] == targets['PaperSage']
    print(f'{name}: {len(source)} sources, 2 configurations, {len(libs)} explicit libraries')

scheme = ElementTree.parse(project / 'xcshareddata/xcschemes/PaperSage.xcscheme')
for ref in scheme.iter('BuildableReference'):
    target = objects[ref.get('BlueprintIdentifier')]
    assert ref.get('ReferencedContainer') == 'container:PaperSage.xcodeproj'
    assert target == targets[ref.get('BlueprintName')]
    assert objects[target['productReference']]['path'] == ref.get('BuildableName')
assert scheme.find('.//TestableReference/BuildableReference').get('BlueprintName') == 'PaperSageTests'
assert scheme.find('.//LaunchAction//BuildableReference').get('BlueprintName') == 'PaperSage'
assert sum(f.read_text().count('@main') for f in (ROOT / 'PaperSage').glob('*.swift')) == 1
tests = sum(len(re.findall(r'\bfunc test\w+\(', f.read_text())) for f in (ROOT / 'PaperSageTests').glob('*.swift'))
print(f'PASS {len(objects)} objects, {len(paths)} source/header references, shared scheme, {tests} test declarations')
print('Static structure only. Swift type checking, SDK linking and XCTest require Xcode.')
