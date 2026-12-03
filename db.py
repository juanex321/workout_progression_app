"""Compatibility shim: the models and database config live in ``api/db.py``.

Root scripts, tests and Alembic import ``db`` by bare name, while the API runtime
puts ``api/`` first on ``sys.path`` so the same bare import resolves to
``api/db.py``. Earlier the repo kept two copies of the models, which drifted.
This shim loads ``api/db.py`` under the module name ``db`` so every import path
gets the exact same module object (one ``Base``, one engine, one set of models).
"""
import importlib.util
import sys
from pathlib import Path

_API_DB_PATH = Path(__file__).resolve().parent / "api" / "db.py"

_spec = importlib.util.spec_from_file_location(__name__, _API_DB_PATH)
_module = importlib.util.module_from_spec(_spec)
sys.modules[__name__] = _module
_spec.loader.exec_module(_module)
