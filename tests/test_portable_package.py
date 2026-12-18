"""Portable export contracts at the actual ZIP/outline boundary."""
import copy
from datetime import datetime
import json
from pathlib import Path
import posixpath
import sys
import tempfile
import time
import unittest
from urllib.parse import urlsplit
import zipfile

from bs4 import BeautifulSoup

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT / "python"), str(ROOT / "tests")]
import course_site
import course_ubd
import hax_preview


def item(ident, title, html="<p>Read this.</p>", **kwargs):
    return dict(id=ident, title=title, html=html, type="pages", module=None, **kwargs)


UNDERSTANDING = "Students will understand that evidence can support more than one interpretation."


class PortablePackageTests(unittest.TestCase):
    def package(self, items, **kwargs):
        with tempfile.TemporaryDirectory() as temp:
            result = course_site.package("workspace-1", "A Course: Display title", items,
                                         Path(temp) / "Stable course folder!", **kwargs)
            with zipfile.ZipFile(result["path"]) as archive:
                self.assertEqual(len(archive.namelist()), len(set(archive.namelist())))
                entries = {name: archive.read(name) for name in archive.namelist()}
        return json.loads(entries["site.json"]), entries, result

    def test_explicit_attribution_and_safe_folder_name_not_display_title(self):
        settings = {"author": "Course author", "license": "CC-BY-4.0",
                    "source": "https://example.org/course", "rights_confirmed": True}
        before = int(time.time())
        outline, entries, _ = self.package([item("a", "First page")], export_settings=settings)
        self.assertEqual(outline["title"], "A Course: Display title")
        self.assertEqual(outline["metadata"]["site"]["name"], "stable-course-folder")
        self.assertEqual((outline["author"], outline["license"]), ("Course author", "CC-BY-4.0"))
        self.assertEqual(outline["metadata"]["source"], settings["source"])
        self.assertTrue(outline["metadata"]["rightsConfirmed"])
        attribution = json.loads(entries["files/attribution.json"])
        self.assertEqual({key: attribution[key] for key in settings}, settings)
        self.assertIn({"url": "files/attribution.json"}, outline["items"][0]["metadata"]["files"])
        page = entries[outline["items"][0]["location"]].decode()
        for value in ("Course author", "CC-BY-4.0", "https://example.org/course"):
            self.assertIn(value, page, "siteZip drops top-level attribution, so HTML must retain it too")
        self.assertIn("Course attribution", entries["preview/" + course_site.locations([item("a", "First page")])["a"]].decode())
        for metadata in [outline["metadata"]["site"], outline["items"][0]["metadata"]]:
            self.assertGreaterEqual(metadata["created"], before)
            self.assertGreaterEqual(metadata["updated"], before)
        default, _, _ = self.package([item("a", "First page")])
        self.assertEqual(default["license"], "", "never assign a Creative Commons license implicitly")
        self.assertEqual(default["author"], "", "never manufacture authorship")
        self.assertFalse(default["metadata"]["rightsConfirmed"])

    def test_importer_can_stage_every_used_image_and_no_private_unused_image(self):
        items = [item("a", "First", '<img src="$IMS-CC-FILEBASE$/images/cell.png" alt="Cell">'),
                 item("b", "Second"),
                 item("private", "Instructor notes", '<img src="$IMS-CC-FILEBASE$/key.png" alt="Secret">')]
        outline, entries, result = self.package(
            items, files=[("cell.png", "image/png", b"student-picture"),
                          ("key.png", "image/png", b"private-answer-key")],
            stored={"web_resources/images/cell.png": "cell.png", "web_resources/key.png": "key.png"})
        self.assertEqual(result["items"], 2)
        self.assertNotIn("files/key.png", entries)
        self.assertEqual(outline["items"][0]["metadata"]["files"], [{"url": "files/cell.png"}])
        self.assertEqual(outline["items"][1]["metadata"]["files"], [])
        # Actual src/lib/siteZip.js stages only this union, NOT every ZIP entry.
        staged = {f["url"]: entries[f["url"]] for page in outline["items"] for f in page["metadata"]["files"]}
        self.assertEqual(staged, {"files/cell.png": b"student-picture"})
        self.assertIn('src="files/cell.png"', entries[outline["items"][0]["location"]].decode())

    def test_offline_relative_images_navigation_and_public_labels(self):
        items = [item("a", "First", '<img src="$IMS-CC-FILEBASE$/image.png" alt="Cell">'
                      '<a href="$IMSCC_ITEM_REFERENCE$/b#section">Next</a>'),
                 item("b", "Second", '<p id="section">Second page</p>')]
        outline, entries, _ = self.package(
            items, files=[("image.png", "image/png", b"picture")],
            stored={"web_resources/image.png": "image.png"})
        names = set(entries)
        for name, data in entries.items():
            if not name.startswith("preview/") or not name.endswith(".html"):
                continue
            html = data.decode()
            self.assertNotIn("not published", html)
            self.assertNotIn("Private", html)
            self.assertNotIn("<script", html)
            soup = BeautifulSoup(html, "html.parser")
            for element in soup.find_all(["a", "img"]):
                address = element.get("src") if element.name == "img" else element.get("href")
                if not address or address.startswith("#") or urlsplit(address).scheme:
                    continue
                target = posixpath.normpath(posixpath.join(posixpath.dirname(name), urlsplit(address).path))
                self.assertIn(target, names, f"{name}: {address} must resolve inside ZIP")
        page = entries["preview/" + course_site.locations(items)["a"]].decode()
        self.assertIn('src="../../../files/image.png"', page)
        self.assertIn('href="../../pages/3e23e8160039/preview.html#section"', page)
        self.assertNotIn("Private HAX preview", entries["index.html"].decode())
        self.assertIn('href="preview/index.html"', entries["index.html"].decode())
        for node in outline["items"]:
            alias = BeautifulSoup(entries[node["slug"] + "/index.html"], "html.parser")
            self.assertIn("Read this course page", alias.get_text())
            target = posixpath.normpath(posixpath.join(node["slug"], alias.a["href"]))
            self.assertIn(target, names)
        private = course_site.render("Private", items, course_site.locations(items)["a"],
                                     {"web_resources/image.png": "image.png"})
        self.assertIn("Private student-view preview", private)
        self.assertIn('src="../../files/image.png"', private)
        self.assertIn("sandbox allow-scripts", hax_preview.policy("https://example.org"))
        self.assertNotIn("allow-same-origin", hax_preview.policy("https://example.org"))

    def test_missing_image_is_not_claimed_and_no_static_slug_collisions(self):
        items = [item("a", "Preview", '<img src="$IMS-CC-FILEBASE$/missing.png" alt="Missing">'),
                 item("b", "Files"), item("c", "Pages"), item("d", "X")]
        outline, entries, _ = self.package(items, stored={"web_resources/missing.png": "missing.png"})
        self.assertEqual(len({n["slug"] for n in outline["items"]}), 4)
        self.assertTrue(all(n["slug"] not in ("preview", "files", "pages", "x") for n in outline["items"]))
        self.assertEqual(outline["items"][0]["metadata"]["files"], [])
        self.assertIn("[Image not included: Missing]", entries[outline["items"][0]["location"]].decode())
        self.assertIn("offline reading view", entries["preview/index.html"].decode())

    def test_unsafe_or_duplicate_file_names_are_rejected(self):
        for images in [[("../secret.png", "image/png", b"x")],
                       [("cell.png", "image/png", b"x"), ("cell.png", "image/png", b"y")]]:
            with self.subTest(images=images), self.assertRaises(ValueError):
                self.package([item("a", "Page")], files=images)

    def test_export_settings_reject_wrong_field_types(self):
        for settings in [{"license": True}, {"author": {}}, {"source": []}, {"rights_confirmed": "yes"}]:
            with self.subTest(settings=settings), self.assertRaises(ValueError):
                self.package([item("a", "Page")], export_settings=settings)

    def test_preview_manifest_settings_and_stored_files_are_compatible(self):
        items = [item("a", "Page", '<img src="$IMS-CC-FILEBASE$/cell.png" alt="Cell">')]
        stored = {"web_resources/cell.png": "cell.png"}
        outline = hax_preview.site_json(
            "workspace-stable", "A Display Title", items, course_site.locations(items),
            export_settings={"author": "Author", "license": "", "source": "", "rights_confirmed": False},
            stored=stored)
        self.assertEqual(outline["metadata"]["site"]["name"], "workspace-stable")
        self.assertEqual(outline["items"][0]["metadata"]["files"], [{"url": "files/cell.png"}])
        self.assertEqual(outline["title"], "A Display Title")
        self.assertIn("Private HAX preview, not published", hax_preview.index_html("Title", "/signed-token/"))

    def test_attribution_html_escapes_fields_and_does_not_invent_lineage(self):
        settings = {"author": "<img src=x onerror=alert(1)>", "license": "",
                    "source": "https://example.org/?q=<script>alert(2)</script>", "rights_confirmed": False}
        outline, entries, _ = self.package([item("a", "Page")], export_settings=settings)
        page = BeautifulSoup(entries[outline["items"][0]["location"]], "html.parser")
        self.assertEqual(page.find_all("img"), [])
        self.assertEqual(page.find_all("script"), [])
        self.assertIn(settings["author"], page.get_text())
        self.assertFalse(any("lineage" in name for name in entries))


class PublicUbDTests(unittest.TestCase):
    package = PortablePackageTests.package

    def test_weekly_manifest_uses_upstream_field_names_and_real_slug(self):
        items = [item("module--week-1", "Week 1: Evidence", audience="student"),
                 dict(item("a", "Student work", audience="student"), module="Week 1: Evidence"),
                 item("instructor", "Instructor guide", "<p>SECRET-GUIDE</p>", audience="instructor")]
        design = {"big_ideas": ["Interpretation"], "understandings": [UNDERSTANDING, "invalid topic"],
                  "overarching_questions": ["When is evidence enough?"],
                  "topical_questions": ["PRIVATE-UNSCOPED-QUESTION"], "knowledge": ["PRIVATE-UNSCOPED-KNOWLEDGE"],
                  "misunderstandings": [{"misconception": "PRIVATE-MISCONCEPTION", "pre_assess": "PRIVATE-CATCH"}],
                  "evidence": [{"item_id": "a", "kind": "performance_task", "note": "SECRET-EVIDENCE-NOTE"}],
                  "consultation": "SECRET-CONSULTATION", "answer_key": "SECRET-ANSWER-KEY"}
        build = {"blueprint": {"summary": "SECRET-SUMMARY", "weeks": [
            {"number": 1, "objectives": ["Compare two interpretations."], "understandings": [UNDERSTANDING, "invented"],
             "instructor_focus": "SECRET-FOCUS", "items": ["a"]}]}}
        original = copy.deepcopy((design, build, items))
        outline, entries, result = self.package(items, design=design, build=build)
        self.assertEqual((design, build, items), original, "export does not mutate private workspace")
        self.assertEqual(result["ubd_drafts"], 1)
        path = f"files/ubd/{outline['items'][0]['slug']}.manifest.json"
        public = json.loads(entries[path])
        self.assertIn({"url": path}, outline["items"][0]["metadata"]["files"],
                      "UbD asset must survive the real importer's metadata.files staging")
        self.assertEqual(public["unitId"], outline["items"][0]["slug"])
        self.assertEqual(public["siteJsonPatch"]["node"], public["unitId"])
        self.assertEqual(public["siteJsonPatch"]["children"], [outline["items"][1]["slug"]])
        self.assertEqual(public["stage1"]["goals"], ["Compare two interpretations."])
        self.assertEqual(public["stage1"]["understandings"], [UNDERSTANDING])
        self.assertEqual(public["stage1"]["essentialQuestions"]["overarching"], ["When is evidence enough?"])
        self.assertEqual(public["stage1"]["essentialQuestions"]["topical"], [])
        self.assertEqual(public["stage1"]["misunderstandings"], [])
        self.assertEqual(public["stage2"]["performanceTasks"], [], "do not invent missing GRASPS")
        self.assertEqual(public["stage3"]["sequence"], [], "do not invent WHERETO alignment")
        self.assertNotIn("educationalAlignment", public["metadata"]["oerSchema"])
        for key in ("designStandardsPass", "validitySelfTestPass", "alignmentTriangulated"):
            self.assertIs(public["validation"][key], False)
        datetime.fromisoformat(public["validation"]["lastCheckedAt"])
        course_ubd.validate_manifest(public, outline)
        for text in ("SECRET", "PRIVATE", "invented", "invalid topic"):
            self.assertNotIn(text, entries[path].decode())
        self.assertNotIn(b"SECRET-GUIDE", b"".join(entries.values()))

    def test_unknown_units_and_absent_design_do_not_create_fake_units(self):
        outline, entries, result = self.package([item("a", "Page")], design=None)
        self.assertEqual(result["ubd_drafts"], 0)
        self.assertFalse(any(name.startswith("files/ubd/") for name in entries))
        outline, entries, result = self.package(
            [item("a", "Page")], design={"understandings": [UNDERSTANDING]},
            build={"blueprint": {"weeks": [{"number": 99, "objectives": [], "understandings": []}]}})
        self.assertEqual(result["ubd_drafts"], 0, "only actual exported units may have manifests")

    def test_manifest_validator_rejects_false_alignment_or_broken_join(self):
        outline, entries, _ = self.package([item("a", "Page")], design={"understandings": [UNDERSTANDING]})
        manifest = json.loads(next(body for path, body in entries.items() if path.endswith(".manifest.json")))
        for change in ("unit", "stem", "children", "alignment", "sequence"):
            broken = copy.deepcopy(manifest)
            if change == "unit":
                broken["unitId"] = "unknown"
            elif change == "stem":
                broken["stage1"]["understandings"] = ["Topic"]
            elif change == "children":
                broken["siteJsonPatch"]["children"] = ["not-a-page"]
            elif change == "alignment":
                broken["validation"]["alignmentTriangulated"] = True
            else:
                broken["stage3"]["sequence"] = [{"page": "missing.html", "evidenceRef": "not-real"}]
            with self.subTest(change=change), self.assertRaises(ValueError):
                course_ubd.validate_manifest(broken, outline)

    def test_unmapped_imported_units_do_not_claim_course_wide_goals(self):
        items = [item("module--original-1", "First imported module"),
                 item("module--original-2", "Second imported module")]
        design = {"big_ideas": ["Interpretation"], "understandings": [UNDERSTANDING],
                  "knowledge": ["Course-wide knowledge"], "skills": ["Course-wide skill"],
                  "topical_questions": ["Unmapped topical question?"]}
        outline, entries, result = self.package(
            items, design=design, model={"items": [], "modules": [], "outcomes": [{"title": "Course-wide goal"}]})
        self.assertEqual(result["ubd_drafts"], 2)
        for name, body in entries.items():
            if not name.endswith(".manifest.json"):
                continue
            manifest = json.loads(body)
            self.assertEqual(manifest["courseContext"]["programBigIdeas"], ["Interpretation"])
            for field in ("goals", "understandings", "bigIdeas", "knowledge", "skills"):
                self.assertEqual(manifest["stage1"][field], [], "course-wide data has no verified unit mapping")
            self.assertEqual(manifest["stage1"]["essentialQuestions"]["topical"], [])


if __name__ == "__main__":
    unittest.main()
