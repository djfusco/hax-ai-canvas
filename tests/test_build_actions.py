"""Build actions have one primary destination; secondary forms stay correctly scoped."""
from collections import Counter
from pathlib import Path
import sys
import unittest

from bs4 import BeautifulSoup
from flask import render_template

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT / "python"), str(ROOT / "python/app")]
import app as web


class BuildActionsTests(unittest.TestCase):
    def test_primary_action_and_secondary_controls_are_not_duplicated_or_misnested(self):
        with web.app.test_request_context("/mentor"):
            soup = BeautifulSoup(render_template("consultant.html"), "html.parser")
        counts = Counter(node["id"] for node in soup.select("[id]"))
        self.assertFalse({key: count for key, count in counts.items() if count != 1})
        primary = soup.select_one("#cc-build-open-hax")
        self.assertIsNotNone(primary.find_parent(id="cc-build-delivery"))
        self.assertIsNone(primary.find_parent("details"))
        self.assertTrue(primary.has_attr("disabled"))
        self.assertFalse(primary.has_attr("hidden"))
        for control in ("cc-build-preview", "cc-build-theme", "cc-build-zip",
                        "cc-build-imscc", "cc-build-docs", "cc-hax-lite", "cc-export-settings"):
            self.assertIsNotNone(soup.find(id=control).find_parent(id="cc-build-other-options"), control)
        self.assertFalse(soup.select_one("#cc-build-other-options").has_attr("open"))
        self.assertIsNotNone(soup.select_one("#cc-build-start").find_parent(id="cc-build-setup"))
        self.assertIsNotNone(soup.select_one("#cc-build-structure").find_parent(id="cc-build-setup"))
        self.assertIsNone(soup.select_one("#cc-build-pages").find_parent(id="cc-build-setup"))
        self.assertIsNotNone(soup.select_one("#cc-key-form").find_parent(id="cc-ai"))
        self.assertTrue(all(form.find_parent("form") is None for form in soup.find_all("form")))
