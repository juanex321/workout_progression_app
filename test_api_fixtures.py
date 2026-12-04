"""The Next.js API's parity fixtures must match what the FastAPI app returns today.

Needs TEST_DATABASE_URL (a throwaway Postgres database whose name contains
"test"); CI provides one. Runs the recorder in a subprocess so it gets its own
database binding.
"""
import os
import subprocess
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent


@unittest.skipUnless(os.environ.get("TEST_DATABASE_URL"), "TEST_DATABASE_URL not set")
class ApiFixtureTests(unittest.TestCase):
    def test_api_fixtures_are_current(self):
        result = subprocess.run(
            [sys.executable, str(ROOT / "scripts" / "generate_api_fixtures.py"), "--check"],
            capture_output=True,
            text=True,
            timeout=600,
        )
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)


if __name__ == "__main__":
    unittest.main()
