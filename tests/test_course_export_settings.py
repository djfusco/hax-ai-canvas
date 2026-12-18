"""Attribution is explicit, authenticated, isolated and reset when course content is replaced."""

import io
import json
import os
from pathlib import Path
import sys
import tempfile
import unittest
import zipfile
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT / "python"), str(ROOT / "python/app"), str(ROOT / "tests")]
import app as web
import course_export_settings as export
from test_slim_intake import slim_package


class ExportSettingsTests(unittest.TestCase):
    def test_no_inferred_license_or_author(self):
        self.assertEqual(export.view({}), export.defaults())
        self.assertEqual(export.validate({"author": "An instructor"})["license"], "")

    def test_license_requires_explicit_author_and_permission(self):
        for data in ({"license": "CC-BY-4.0"}, {"license": "CC-BY-4.0", "author": "Author"},
                     {"license": "CC-BY-4.0", "rights_confirmed": True}):
            with self.assertRaises(ValueError):
                export.validate(data)
        for license in export.LICENSES:
            self.assertEqual(export.validate({"license": license, "author": "Author",
                                             "rights_confirmed": True})["license"], license)

    def test_invalid_inputs_cannot_change_other_fields_or_carry_active_urls(self):
        for data in ([], None, {"author": {}}, {"license": "invented"},
                     {"rights_confirmed": "true"}, {"owner": "someone"},
                     {"source": "javascript:alert(1)"}, {"source": "https://user:secret@example.org/"},
                     {"source": "https://example.org:bad/"}, {"source": "https://example.org\\@evil/"},
                     {"source": "https://example.org/a\nb"}, {"author": "x" * 201}):
            with self.subTest(data=data), self.assertRaises(ValueError):
                export.validate(data)
        self.assertEqual(export.validate({"source": "http://example.org/course"})["source"],
                         "http://example.org/course")

    def test_settings_routes_owner_csrf_and_replacement(self):
        with tempfile.TemporaryDirectory() as temp, patch.dict(os.environ, {}, clear=True):
            old = web.app.config.get("MENTOR_DATA_ROOT")
            web.app.config.update(TESTING=True, MENTOR_DATA_ROOT=Path(temp))
            try:
                client = web.app.test_client()
                csrf = client.get("/mentor/api/session").json["csrf"]
                headers = {"X-Mentor-CSRF": csrf}
                workspace = client.post("/mentor/api/workspaces", json={"title": "Biology"}, headers=headers).json
                base = "/mentor/api/workspaces/" + workspace["id"]
                self.assertEqual(client.get(base + "/site-export-settings").json, export.defaults())

                def upload():
                    revision = client.get(base).json["revision"]
                    response = client.post(base + "/intake/export", data={
                        "package": (io.BytesIO(slim_package()), "course.zip"), "revision": str(revision)},
                        headers=headers, content_type="multipart/form-data")
                    self.assertEqual(response.status_code, 200)
                upload()
                values = {"author": "Course author", "license": "CC-BY-4.0",
                          "source": "https://example.org/original", "rights_confirmed": True}
                self.assertEqual(client.put(base + "/site-export-settings", json=values).status_code, 403)
                self.assertEqual(client.put(base + "/site-export-settings", json=values, headers={
                    **headers, "Origin": "https://evil.example"}).status_code, 403)
                response = client.put(base + "/site-export-settings", json=values, headers=headers)
                self.assertEqual(response.status_code, 200, response.get_data(as_text=True))
                self.assertEqual(response.json, values)
                self.assertEqual(client.get(base + "/site-export-settings").json, values)
                packed = client.get(base + "/documents/export?format=hax")
                self.assertEqual(packed.status_code, 200)
                with zipfile.ZipFile(io.BytesIO(packed.data)) as archive:
                    manifest = json.loads(archive.read("site.json"))
                    self.assertEqual(manifest["author"], values["author"])
                    self.assertEqual(manifest["license"], values["license"])
                    self.assertEqual(manifest["metadata"]["site"]["name"], "course-" + workspace["id"])
                    self.assertEqual(json.loads(archive.read("files/attribution.json"))["source"], values["source"])
                    self.assertIn({"url": "files/attribution.json"}, manifest["items"][0]["metadata"]["files"])
                    self.assertIn("Course attribution", archive.read(manifest["items"][0]["location"]).decode())
                other = web.app.test_client()
                other_csrf = other.get("/mentor/api/session").json["csrf"]
                self.assertEqual(other.get(base + "/site-export-settings").status_code, 404)
                self.assertEqual(other.put(base + "/site-export-settings", json=values,
                                           headers={"X-Mentor-CSRF": other_csrf}).status_code, 404)
                upload()
                self.assertEqual(client.get(base + "/site-export-settings").json, export.defaults())
            finally:
                if old is None:
                    web.app.config.pop("MENTOR_DATA_ROOT", None)
                else:
                    web.app.config["MENTOR_DATA_ROOT"] = old
