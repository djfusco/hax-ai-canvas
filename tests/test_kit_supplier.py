import sys
from pathlib import Path
import unittest
from urllib.parse import urlsplit

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "python"))
import kit_supplier


class SupplierTests(unittest.TestCase):
    def test_honest_hosted_capabilities_and_variants(self):
        data = kit_supplier.definition("https://courses.example.edu")
        self.assertEqual(data["cost"], "free")
        self.assertIn("paid model usage", data["identity"]["description"])
        self.assertEqual(data["identity"]["machineName"], "courses.example.edu")
        self.assertEqual(data["capabilities"], {
            "buildsInBrowser": {"available": False},
            "customCode": {"available": False},
            "plugins": {"available": False},
            "choices": {"available": True},
        })
        self.assertEqual(len(data["kits"]), 3)
        self.assertNotIn("course-clean-two", [kit["id"] for kit in data["kits"]])
        for kit, (theme, _) in zip(data["kits"], kit_supplier.THEMES):
            self.assertEqual(kit["id"], "course-" + theme)
            self.assertEqual(kit["kind"], "hosted")
            self.assertEqual(kit["includes"]["theme"], theme)
            self.assertEqual(urlsplit(kit["icon"]).netloc, "courses.example.edu")
        self.assertNotIn("certified", str(data).lower())

    def test_no_shared_mutable_state(self):
        first = kit_supplier.definition("http://localhost:8000/")
        first["kits"].clear()
        self.assertEqual(len(kit_supplier.definition("http://localhost:8000")["kits"]), 3)

    def test_rejects_urls_that_are_not_origins(self):
        for origin in ["https://user:password@example.edu", "https://example.edu/mentor",
                       "https://example.edu/?secret=1", "javascript:alert(1)", "file:///tmp",
                       "https://example.edu/#hash", "https://example.edu:99999", "not a URL"]:
            with self.subTest(origin=origin), self.assertRaises(ValueError):
                kit_supplier.definition(origin)


if __name__ == "__main__":
    unittest.main()
