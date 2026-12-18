"""A Workbench can discover the Kit without signing in or receiving an owner cookie."""

import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT / "python"), str(ROOT / "python/app")]
import app as web


class KitDiscoveryTests(unittest.TestCase):
    def test_public_json_and_cors_without_workspace_state(self):
        with tempfile.TemporaryDirectory() as temp, patch.dict(os.environ, {}, clear=True):
            old = web.app.config.get("MENTOR_DATA_ROOT")
            root = Path(temp) / "not-created"
            web.app.config.update(TESTING=True, MENTOR_DATA_ROOT=root)
            try:
                client = web.app.test_client()
                for method in ("GET", "HEAD", "OPTIONS"):
                    response = client.open("/.well-known/kit-supplier.json", method=method,
                                           headers={"Origin": "https://browser.hax.cloud"})
                    self.assertEqual(response.status_code, 200)
                    self.assertEqual(response.headers["Access-Control-Allow-Origin"], "*")
                    self.assertNotIn("Set-Cookie", response.headers)
                    self.assertEqual(response.mimetype, "application/json")
                self.assertFalse(root.exists(), "discovery must not mint an identity or open a workspace database")
                definition = client.get("/.well-known/kit-supplier.json").json
                self.assertEqual(definition["kitSupplier"], 1)
                self.assertFalse(definition["capabilities"]["buildsInBrowser"]["available"])
                self.assertEqual(len(definition["kits"]), 3)
                self.assertEqual(definition["identity"]["icon"], "http://localhost/static/course-kit.svg")
                icon = client.get("/static/course-kit.svg")
                self.assertEqual(icon.status_code, 200)
                self.assertIn("<svg", icon.data.decode())
                self.assertNotIn("Set-Cookie", icon.headers)
                self.assertEqual(client.post("/.well-known/kit-supplier.json", json={}).status_code, 405)
            finally:
                if old is None:
                    web.app.config.pop("MENTOR_DATA_ROOT", None)
                else:
                    web.app.config["MENTOR_DATA_ROOT"] = old
