"""Check the distributed theme with only the Python standard library."""

import hashlib
import json
from pathlib import Path
import struct
import unittest

ROOT = Path(__file__).resolve().parents[1]


class PublicArtwork(unittest.TestCase):
    def test_every_bundled_icon_has_provenance_and_both_frame_sizes(self):
        directory = ROOT / "public/assets/icons"
        manifest = json.loads((ROOT / "tools/icon-sources.json").read_text())
        types = manifest["icons"]
        controls = manifest["appIcons"]
        self.assertTrue(types.keys().isdisjoint(controls.keys()))
        entries = {**types, **controls}
        self.assertEqual({file.name for file in directory.glob("*.ico")}, set(entries))
        for name, entry in entries.items():
            with self.subTest(name=name):
                data = (directory / name).read_bytes()
                self.assertIn(entry["collection"], manifest["collections"])
                self.assertEqual(hashlib.sha256(data).hexdigest(), entry["sha256"])
                if entry["collection"] == "project-generated":
                    reserved, kind, count = struct.unpack_from("<HHH", data)
                    self.assertEqual((reserved, kind, count), (0, 1, 2))
                    self.assertEqual({tuple(data[6+i*16:8+i*16]) for i in range(count)},
                                     {(16, 16), (32, 32)})

    def test_starter_art_credit_and_generator_ship_together(self):
        assets = ROOT / "public/assets"
        credits = (assets / "ATTRIBUTION.md").read_text()
        for relative in ("icons/close.svg", "fonts/ms-sans-serif-license.txt", "98css-LICENSE.txt"):
            self.assertTrue((assets / relative).is_file())
            self.assertIn(relative, credits)
        self.assertTrue((ROOT / "tools/generate_theme.py").is_file())
        self.assertTrue((assets / "wallpaper/background-2200.jpg").read_bytes().startswith(b"\xff\xd8"))
