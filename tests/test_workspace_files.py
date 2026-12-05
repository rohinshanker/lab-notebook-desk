"""Workspace files listing counts."""

import tempfile
import unittest
from pathlib import Path

from workspace import SHELF, WorkspaceFiles


class WorkspaceFilesListing(unittest.TestCase):
    def test_counts_folders_and_files_without_a_record_total(self):
        with tempfile.TemporaryDirectory() as scratch:
            files = Path(scratch)
            (files / "Reads").mkdir()
            (files / "Reads" / "A1.fastq.gz").write_bytes(b"abc")
            (files / "Map.gb").write_bytes(b"map")
            tree = WorkspaceFiles(files, "Lab space")
            top = tree.listing(SHELF)
            self.assertEqual((top["folders"], top["documents"]), (1, 1))
            self.assertNotIn("total", top)
            reads = tree.listing(SHELF + "/Reads")
            self.assertEqual((reads["folders"], reads["documents"]), (0, 1))
            self.assertNotIn("total", reads)


if __name__ == "__main__":
    unittest.main()
