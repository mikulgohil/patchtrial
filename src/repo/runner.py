"""Trusted launcher. Runs only inside the OS sandbox, with isolated Python."""
import hashlib
import json
import os
import pathlib
import resource
import sys
import unittest

resource.setrlimit(resource.RLIMIT_CPU, (50, 55))
resource.setrlimit(resource.RLIMIT_FSIZE, (16 * 1024**2, 16 * 1024**2))
resource.setrlimit(resource.RLIMIT_CORE, (0, 0))

runner, packages = sys.argv[1:]
if packages:
    sys.path.append(packages)
# Local modules must take precedence even when pytest also imports the package.
root = pathlib.Path.cwd()
sys.path[:0] = [str(root), str(root / "src")]
if runner == "pytest":
    import pytest
ids, failed, skipped, errors = [], set(), set(), []


def run_unit():
    class Result(unittest.TextTestResult):
        def startTest(self, test):
            ids.append(test.id())
            super().startTest(test)

    start = next((p for p in ["tests", "test", "testing"] if os.path.isdir(p)), ".")
    suite = unittest.defaultTestLoader.discover(start)
    result = unittest.TextTestRunner(resultclass=Result, verbosity=1).run(suite)
    failed.update(case.id() for case, _ in result.failures)
    skipped.update(case.id() for case, _ in result.skipped + result.expectedFailures)
    for case, _ in result.errors:
        if isinstance(case, unittest.loader._FailedTest) or case.id() not in ids:
            errors.append(case.id())
        else:
            failed.add(case.id())
    errors.extend(case.id() for case in result.unexpectedSuccesses)
    return int(not result.wasSuccessful())


def run_pytest():
    class Report:
        def pytest_collection_finish(self, session):
            ids.extend(item.nodeid for item in session.items)

        def pytest_runtest_logreport(self, report):
            if report.skipped or hasattr(report, "wasxfail"):
                skipped.add(report.nodeid)
            if report.failed:
                if report.when == "call":
                    failed.add(report.nodeid)
                else:
                    errors.append(report.nodeid)

    args = ["-q", "--tb=short", "--color=no", "-p", "no:cacheprovider", "-o", "addopts="]
    return int(pytest.main(args, plugins=[Report()]))


code = run_pytest() if runner == "pytest" else run_unit()
if any((root / p / "test_patchtrial_extra.py").is_file() for p in ("", "test", "tests", "testing")):
    if not any("test_patchtrial_extra" in name and name not in skipped for name in ids):
        print("No tests were collected from the temporary regression test.", file=sys.stderr)
        errors.append("missing regression test")
identity = json.dumps([sorted(ids), sorted(skipped)])
print("\nPATCHTRIAL-RESULT " + json.dumps({
    "count": len(ids), "failed": len(failed), "skipped": len(skipped),
    "errors": len(errors), "identity": hashlib.sha256(identity.encode()).hexdigest(),
    "failures": sorted(failed)[:20]
}), flush=True)
sys.exit(code)
