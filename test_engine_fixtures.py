"""The TypeScript engine's parity fixtures must match the current Python engine."""
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT / "scripts"))
sys.path.insert(0, str(ROOT))

import generate_engine_fixtures as fixtures  # noqa: E402


class EngineFixtureTests(unittest.TestCase):
    def test_fixture_file_is_current(self):
        current = fixtures.FIXTURE_PATH.read_text(encoding="utf-8")
        self.assertEqual(
            current,
            fixtures.render(fixtures.build_fixtures()),
            "Engine fixtures are stale: run python scripts/generate_engine_fixtures.py",
        )


if __name__ == "__main__":
    unittest.main()
