"""Check the distributed theme with only the Python standard library."""

import hashlib
import json
from pathlib import Path
import struct
import unittest

ROOT = Path(__file__).resolve().parents[1]
ASSETS = ROOT / "public/assets"
EXPECTED_SHA256 = {
    "fonts/ms_sans_serif.woff2": "11b5a68acb6b967d1faa5a3f58432028e9c9cada37c8778d9dcc7415dca73a32",
    "fonts/ms_sans_serif_bold.woff2": "5f3fbc5790b315fc158b749078e7fd1d74e1f9b463f6b7266c1908cb82a450ae",
    "wallpaper/background-2200.jpg": "386fb65002a865023f0464f8c65c1a2c47da82c1889a80fbecfbfb479fda549c",
}


def frame_directory_problems(data):
    """Return problems with an ICO's frame directory; an empty list means valid."""
    if len(data) < 6 or struct.unpack_from("<HH", data) != (0, 1):
        return ["not an ICO header"]
    count = struct.unpack_from("<H", data, 4)[0]
    if count < 1 or 6 + count * 16 > len(data):
        return ["frame directory out of bounds"]
    problems = []
    for i in range(count):
        size, offset = struct.unpack_from("<II", data, 6 + i * 16 + 8)
        if size == 0 or offset < 6 + count * 16 or offset + size > len(data):
            problems.append(f"frame {i} outside file")
    return problems


class PublicArtwork(unittest.TestCase):
    def test_every_bundled_icon_has_provenance(self):
        manifest = json.loads((ROOT / "tools/icon-sources.json").read_text())
        types = manifest["icons"]
        controls = manifest["appIcons"]
        self.assertTrue(types.keys().isdisjoint(controls.keys()))
        entries = {**types, **controls}
        self.assertEqual({file.name for file in (ASSETS / "icons").glob("*.ico")}, set(entries))
        for name, entry in entries.items():
            with self.subTest(name=name):
                data = (ASSETS / "icons" / name).read_bytes()
                self.assertIn(entry["collection"], manifest["collections"])
                self.assertEqual(hashlib.sha256(data).hexdigest(), entry["sha256"])
                self.assertEqual(frame_directory_problems(data), [])
                # Only the unmodified Windows 98 collection must match its source;
                # member-authored PNG/ICO imports record their own conversion.
                if entry["collection"] == "win98-icons":
                    self.assertEqual(entry["conversion"], "none")
                    self.assertEqual(entry["sourceSha256"], entry["sha256"])

    def test_manifest_is_portable_and_credits_the_collection(self):
        text = (ROOT / "tools/icon-sources.json").read_text()
        for private in ("/Users/", "~/", "personal-website", "win98-site-kit"):
            self.assertNotIn(private, text)
        manifest = json.loads(text)
        collection = manifest["collections"]["win98-icons"]
        self.assertIn("Alex Meub", collection["credit"])
        self.assertIn("Microsoft", collection["terms"])
        self.assertNotIn("project-generated", text)

    def test_starter_art_is_credited_and_unmodified_originals_ship(self):
        credits = (ASSETS / "ATTRIBUTION.md").read_text()
        for relative in ("icons/close.svg", "fonts/ms-sans-serif-license.txt", "98css-LICENSE.txt"):
            self.assertTrue((ASSETS / relative).is_file())
            self.assertIn(relative, credits)
        for credit in ("Alex Meub", "Asdal Stock Photos", "lou", "Jordan Scales"):
            self.assertIn(credit, credits)
        wallpaper = (ASSETS / "wallpaper/background-2200.jpg").read_bytes()
        self.assertTrue(wallpaper.startswith(b"\xff\xd8"))
        for relative, digest in EXPECTED_SHA256.items():
            with self.subTest(relative=relative):
                self.assertEqual(hashlib.sha256((ASSETS / relative).read_bytes()).hexdigest(), digest)
        self.assertIn("third-party", (ROOT / "LICENSE").read_text())

    def test_original_art_has_no_generator(self):
        self.assertFalse((ROOT / "tools/generate_theme.py").exists())
        for path in ("workspace.py", "docs/file-icons.md", "public/assets/ATTRIBUTION.md"):
            self.assertNotIn("generate_theme", (ROOT / path).read_text())

    def test_frame_directory_check_rejects_bad_icons(self):
        good = struct.pack("<HHH", 0, 1, 1) + struct.pack("<BBBBHHII", 16, 16, 0, 0, 1, 32, 4, 22) + b"data"
        self.assertEqual(frame_directory_problems(good), [])
        self.assertTrue(frame_directory_problems(b"PNG"))
        self.assertTrue(frame_directory_problems(struct.pack("<HHH", 0, 1, 0)))
        self.assertTrue(frame_directory_problems(good[:-1]))
        self.assertTrue(frame_directory_problems(struct.pack("<HHH", 0, 1, 9) + b"x" * 20))
        self.assertTrue(frame_directory_problems(good.replace(struct.pack("<I", 22), struct.pack("<I", 2))))
