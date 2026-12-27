"""Build the tiny synthetic fixture, or reject missing/ignored JVM tests."""
from hashlib import sha256
from pathlib import Path
import sys
from xml.etree import ElementTree as ET
from zipfile import ZipFile, ZipInfo


def fixtures(path):
    cases = {
        "cases/A/雨后记录.tex": "% 本科观察笔记\r\n周二，八人沿着原来的路线绕行。\r\n周四，八人沿着原来的路线绕行。\r\n现场笔记留待核对。\r\n",
        "cases/B/雨后记录.tex": "一段手稿。\n两种标识的方向不同。\n只有四人停下来看箭头。\n两种标识的方向不同。",
        "cases/B/临时想法.txt": "\ufeff先记一个细节，雨停了。\n🌱e\u0301观察者没有看清路标。\n\n",
    }
    with ZipFile(path, "x") as out:
        hashes = []
        for name, text in cases.items():
            data = text.encode("utf-8")
            out.writestr(ZipInfo(name), data)
            hashes.append(f"{sha256(data).hexdigest()}  {name}\n")
        out.writestr(ZipInfo("SHA256SUMS"), "".join(hashes).encode("utf-8"))


def reports(path):
    package = "app.papersage.android."
    archive = package + "ArchiveTest.sharedInputsRemainIndependentAndEditAtTheSelectedOffset"
    writer = package + "WriterTest."
    required = {archive} | {writer + name for name in (
        "exactBytesAndSecondSelectionAfterUndo",
        "compositionIsOneEditAndNeverAReceiptedDraft",
        "sameTextFinishAndCancelComposition",
        "lateSaveAndReadFailurePreserveNewerTextAndIdentity",
        "changedVersionRequiresSeparateCopy",
        "boundaryUnknownLengthAndShortRead",
        "invalidPositionDoesNotMoveToAnIdenticalSentence",
        "neverReplaceInvalidBytesOrStripLineBreaks",
    )}
    seen = set()
    for report in sorted(path.glob("TEST-*.xml")):
        suite = ET.parse(report).getroot()
        tests = suite.findall("testcase")
        if (suite.tag != "testsuite" or int(suite.get("tests", "-1")) != len(tests)
                or any(int(suite.get(k, "0")) for k in ("failures", "errors", "skipped"))):
            raise SystemExit("Skipped tests, failures or incomplete report: " + report.name)
        for test in tests:
            key = test.attrib["classname"] + "." + test.attrib["name"]
            if key in seen or any(test.find(tag) is not None for tag in ("skipped", "failure", "error")):
                raise SystemExit("Skipped, failed or duplicated: " + key)
            seen.add(key)
    if required - seen:
        raise SystemExit("Missing required tests: " + ", ".join(sorted(required - seen)))
    print(f"JVM: {len(seen)} passed, no skips, archive included")


if __name__ == "__main__":
    if len(sys.argv) != 3 or sys.argv[1] not in ("fixtures", "reports"):
        raise SystemExit("usage: check_ci.py fixtures ZIP | reports DIRECTORY")
    {"fixtures": fixtures, "reports": reports}[sys.argv[1]](Path(sys.argv[2]))
