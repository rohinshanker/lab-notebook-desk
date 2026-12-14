"""Mirror contracts, using invented local records only."""

import contextlib
import io
import json
import os
from pathlib import Path
import stat
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

from catalog import Catalog
from desk import main
from mirror import MARKER, MARKER_TEXT, build_mirror
from workspace import create_workspace


class MirrorTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.base = Path(temp.name).resolve()
        self.snapshots = self.base / 'snapshots'
        self.snapshots.mkdir()
        self.output = self.base / 'output'
        self.config = self.base / 'desk.json'
        self.config.write_text(json.dumps({'project_id': 'lib_example', 'snapshots': 'snapshots',
                                           'mirror': 'output'}))
        self.raw = {'id': 'prt_example', 'name': 'A [title]|*\nnext', 'modified_at': '2026-01-02T03:04:05Z',
                    'folder': {'name': 'Folder|one', 'parent': {'api_identifier': 'lib_example'}},
                    'editURL': '/example', 'steps': [{'level': 'HEADER', 'text': 'Section [one]|\nnext'},
                                                   {'text': 'exact | **text**\nsecond line'}]}
        self.save(self.raw)
        self.catalog = Catalog(self.snapshots, 'lib_example', recheck_seconds=0)

    def save(self, raw):
        (self.snapshots / (raw['id'] + '.json')).write_text(json.dumps(raw))

    def build(self):
        return build_mirror(self.catalog, self.output, 8123)

    def cli(self, *args):
        out, err = io.StringIO(), io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            result = main(['--config', str(self.config), '--port', '8123', 'mirror', *args])
        return result, out.getvalue(), err.getvalue()

    def test_build_unchanged_and_changed(self):
        self.assertEqual(self.build()['written'], 4)
        before = {p: (p.read_bytes(), p.stat().st_mtime_ns, p.stat().st_ino)
                  for p in self.output.rglob('*') if p.is_file()}
        self.assertEqual(self.build()['written'], 0)
        self.assertEqual(before, {p: (p.read_bytes(), p.stat().st_mtime_ns, p.stat().st_ino) for p in before})
        document = self.catalog.document(self.raw['id'])
        text = (self.output / 'records/prt_example.md').read_text()
        self.assertIn('exact | **text**\nsecond line\n', text)
        self.assertIn('Saved in Benchling: 2026', text)
        self.assertIn('http://127.0.0.1:8123/#doc/prt_example', text)
        self.assertIn('https://benchling.com/example', text)
        self.assertIn('## Section [one]| next', text)
        rows = json.loads((self.output / 'index.json').read_text())
        self.assertEqual(rows[0]['title'], self.raw['name'])
        self.assertEqual(rows[0]['sections'], [s['title'] for s in document['sections']])
        self.assertEqual(rows[0]['folder'], 'Folder|one')
        self.assertEqual(rows[0]['saved'], '2026-01-02T03:04:05+00:00')
        self.assertIn(r'A [title]\|* next', (self.output / 'INDEX.md').read_text())
        self.raw['steps'].append({'text': 'New text'})
        self.save(self.raw)
        self.assertEqual(self.build()['written'], 1)
        self.raw['name'] = 'Changed'
        self.save(self.raw)
        self.assertEqual(self.build()['written'], 3)

    def test_inactive_empty_and_sorting(self):
        self.save(dict(self.raw, id='etr_empty', name='Z empty', entryDays=[]))
        self.save(dict(self.raw, id='prt_other', name='b Other', steps=[]))
        self.assertEqual(self.build()['records'], 3)
        rows = json.loads((self.output / 'index.json').read_text())
        self.assertEqual([row['id'] for row in rows], ['etr_empty', 'prt_example', 'prt_other'])
        self.assertNotIn('## ', (self.output / 'records/etr_empty.md').read_text())
        self.raw['archiveRecord'] = {'reason': 'example'}
        self.save(self.raw)
        self.assertEqual(self.build()['removed'], 1)
        self.assertFalse((self.output / 'records/prt_example.md').exists())
        for path in self.snapshots.iterdir():
            path.unlink()
        self.assertEqual(self.build()['records'], 0)
        self.assertEqual(json.loads((self.output / 'index.json').read_text()), [])

    def test_permissions_and_nested_creation(self):
        self.output = self.base / 'nested' / 'output'
        self.build()
        for path in (self.output.parent, self.output, *self.output.rglob('*')):
            self.assertEqual(stat.S_IMODE(path.stat().st_mode), 0o700 if path.is_dir() else 0o600)
        (self.output / 'index.json').chmod(0o644)
        self.output.chmod(0o755)
        self.assertEqual(self.build()['written'], 0)
        self.assertEqual(stat.S_IMODE((self.output / 'index.json').stat().st_mode), 0o600)
        self.assertEqual(stat.S_IMODE(self.output.stat().st_mode), 0o700)

    def test_refused_root_and_marker(self):
        self.output.mkdir()
        (self.output / 'precious').write_text('Keep')
        with self.assertRaisesRegex(ValueError, 'nonempty'):
            self.build()
        self.assertEqual((self.output / 'precious').read_text(), 'Keep')
        (self.output / MARKER).write_text('Wrong marker')
        with self.assertRaises(ValueError):
            self.build()
        (self.output / MARKER).unlink()
        (self.output / 'precious').unlink()
        self.assertEqual(self.build()['records'], 1)

    def test_file_root_and_links(self):
        self.output.write_text('Keep')
        with self.assertRaisesRegex(ValueError, 'directory'):
            self.build()
        self.output.unlink()
        self.output.symlink_to(self.snapshots, target_is_directory=True)
        with self.assertRaisesRegex(ValueError, 'symlinks'):
            self.build()
        self.output.unlink()
        self.build()
        outside = self.base / 'outside'
        outside.write_text('Keep')
        for name in ('INDEX.md', 'index.json', MARKER, 'records/prt_example.md'):
            path = self.output / name
            original = path.read_bytes()
            path.unlink()
            path.symlink_to(outside)
            with self.assertRaises(ValueError):
                self.build()
            self.assertEqual(outside.read_text(), 'Keep')
            path.unlink()
            path.write_bytes(original)
        path = self.output / 'INDEX.md'
        path.unlink()
        os.link(outside, path)
        with self.assertRaises(ValueError):
            self.build()
        self.assertEqual(outside.read_text(), 'Keep')

    def test_records_directory_refused(self):
        for link in (False, True):
            with self.subTest(link=link):
                self.output.mkdir(exist_ok=True)
                (self.output / MARKER).write_bytes(MARKER_TEXT)
                records = self.output / 'records'
                if link:
                    records.symlink_to(self.snapshots, target_is_directory=True)
                else:
                    records.write_text('Keep')
                with self.assertRaisesRegex(ValueError, 'records'):
                    self.build()
                records.unlink()

    def test_invalid_id(self):
        class InvalidCatalog:
            def index(self):
                return [{'id': '../escape', 'title': 'Example', 'kind': 'Note'}]
        with self.assertRaisesRegex(ValueError, 'ID'):
            build_mirror(InvalidCatalog(), self.output, 8123)
        self.assertFalse((self.base / 'escape.md').exists())

    def test_replace_failure_cleans_partial_files(self):
        self.build()
        path = self.output / 'records/prt_example.md'
        original = path.read_bytes()
        self.raw['steps'].append({'text': 'Changed'})
        self.save(self.raw)
        with patch('mirror.os.replace', side_effect=OSError('invented failure')):
            with self.assertRaises(OSError):
                self.build()
        self.assertEqual(path.read_bytes(), original)
        self.assertEqual(list(self.output.rglob('.mirror-*')), [])
        self.assertEqual(self.build()['written'], 1)

    def test_stream_write_failure_cleans_temporary(self):
        import mirror
        real = mirror.tempfile.NamedTemporaryFile
        def failing(**kwargs):
            stream = real(**kwargs)
            stream.write = lambda _: (_ for _ in ()).throw(OSError('write failed'))
            return stream
        with patch('mirror.tempfile.NamedTemporaryFile', side_effect=failing):
            with self.assertRaises(OSError):
                self.build()
        self.assertEqual(list(self.output.rglob('.mirror-*')), [])
        self.assertFalse((self.output / MARKER).exists())
        self.assertEqual(self.build()['records'], 1)

    def test_cli_config_override_and_errors(self):
        code, out, err = self.cli()
        self.assertEqual((code, err), (0, ''))
        self.assertIn('1 records, 4 written, 0 removed, root ', out)
        self.assertNotIn(self.raw['name'], out)
        self.assertIn('0 written', self.cli()[1])
        other = self.base / 'other'
        self.assertEqual(self.cli('--out', str(other))[0], 0)
        self.config.write_text(json.dumps({'project_id': 'lib_example', 'snapshots': 'snapshots'}))
        code, out, err = self.cli()
        self.assertEqual((code, out), (2, ''))
        self.assertIn('set --out or the mirror config key', err)
        self.assertEqual(self.cli('--out', str(other))[0], 0)
        code, out, err = self.cli('--out', str(self.snapshots))
        self.assertEqual((code, out), (2, ''))
        self.assertIn('Mirror refused', err)

    def test_special_metadata_and_unmanaged_record_file(self):
        self.raw['name'] = '<one> & `two`\r\nthree'
        self.save(self.raw)
        self.build()
        index = (self.output / 'INDEX.md').read_text()
        self.assertIn('<one> & `two` three', index)
        extra = self.output / 'records' / 'unmanaged.md'
        extra.write_text('Keep')
        self.assertEqual(self.build()['removed'], 0)
        self.assertEqual(extra.read_text(), 'Keep')
        self.config.write_text(json.dumps({'project_id': 'lib_example', 'snapshots': 'snapshots',
                                           'mirror': None}))
        self.assertEqual(self.cli()[0], 2)

    def test_failure_after_marker_can_retry(self):
        import mirror
        replace = mirror.os.replace
        count = 0
        def fail_second(source, target):
            nonlocal count
            count += 1
            if count == 2:
                raise OSError('second replacement failed')
            replace(source, target)
        with patch('mirror.os.replace', side_effect=fail_second):
            with self.assertRaises(OSError):
                self.build()
        self.assertEqual((self.output / MARKER).read_bytes(), MARKER_TEXT)
        self.assertEqual(list(self.output.rglob('.mirror-*')), [])
        self.assertEqual(self.build()['written'], 3)

    def test_init_copies_module_and_sets_default(self):
        source = Path(__file__).resolve().parent
        if source.name == 'tests':
            source = source.parent
        destination = self.base / 'workspace'
        create_workspace(source, destination, 'Invented notebook')
        config = json.loads((destination / 'desk.json').read_text())
        self.assertEqual(config['mirror'], 'benchling-text')
        self.assertTrue((destination / 'mirror.py').is_file())
        result = subprocess.run([sys.executable, '-B', 'desk.py', 'mirror'], cwd=destination,
                                capture_output=True, text=True)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn('0 records', result.stdout)


    def test_plain_metadata_and_normalized_kinds_times(self):
        self.raw.update(name='XY-12 media prep (v2.0)', modified_at='2026-01-02T03:04:05.123456+02:00')
        self.raw['steps'][0]['text'] = 'Materials (1 L)\rnotes'
        self.raw['folder']['name'] = 'Folder-with (parentheses)'
        self.save(self.raw)
        self.build()
        for file in ['INDEX.md', 'records/prt_example.md']:
            text = (self.output / file).read_text()
            for term in ['XY-12 media prep (v2.0)', 'Materials (1 L)',
                         '2026-01-02T03:04:05+02:00', 'Folder-with (parentheses)', 'Materials (1 L) notes']:
                self.assertIn(term, text)
        rows = json.loads((self.output / 'index.json').read_text())
        self.assertEqual(rows[0]['saved'], '2026-01-02T03:04:05+02:00')
        self.assertEqual(rows[0]['kind'], 'protocol')
        self.assertIn('Kind: protocol', (self.output / 'records/prt_example.md').read_text())
        for key in ['etr_empty', 'seq_empty']:
            self.save(dict(self.raw, id=key, modified_at=None, steps=[], entryDays=[]))
        self.build()
        rows = json.loads((self.output / 'index.json').read_text())
        for row in rows:
            if row['id'] != 'prt_example':
                self.assertEqual(row['kind'], {'etr_empty': 'entry', 'seq_empty': 'sequence'}[row['id']])
                self.assertEqual(row['saved'], 'unknown')
                self.assertIn('Saved in Benchling: unknown', (self.output / row['file']).read_text())

    def test_interrupted_temporary_sweep_after_marker_check(self):
        self.output.mkdir()
        temporary = self.output / '.mirror-orphan'
        temporary.write_text('Invented stale copy')
        with self.assertRaisesRegex(ValueError, 'nonempty'):
            self.build()
        self.assertTrue(temporary.exists())
        (self.output / MARKER).write_bytes(MARKER_TEXT)
        records = self.output / 'records'
        records.mkdir()
        other = records / '.mirror-orphan'
        other.write_text('Invented stale copy')
        self.assertEqual(self.build()['removed'], 2)
        self.assertFalse(temporary.exists())
        self.assertFalse(other.exists())
        self.assertEqual(self.build()['written'], 0)

    def test_symlinked_ancestor_error_names_component(self):
        linked = self.base / 'linked'
        linked.symlink_to(self.snapshots, target_is_directory=True)
        with self.assertRaisesRegex(ValueError, str(linked)):
            build_mirror(self.catalog, linked / 'child', 8123)

    def test_cli_build_errors_are_not_config_errors(self):
        for error in [OSError('invented write failure'), KeyError('internal_field')]:
            with patch('desk.build_mirror', side_effect=error):
                code, out, err = self.cli()
            self.assertEqual((code, out), (2, ''))
            self.assertIn(str(error), err)
            self.assertNotIn('set --out', err)

    def test_mirror_bytes_do_not_depend_on_local_zone(self):
        import time
        previous = os.environ.get('TZ')
        def restore_zone():
            if previous is None:
                os.environ.pop('TZ', None)
            else:
                os.environ['TZ'] = previous
            time.tzset()
        self.addCleanup(restore_zone)
        os.environ['TZ'] = 'UTC'
        time.tzset()
        self.build()
        before = {p: p.read_bytes() for p in self.output.rglob('*') if p.is_file()}
        os.environ['TZ'] = 'America/New_York'
        time.tzset()
        self.assertEqual(self.build()['written'], 0)
        self.assertEqual(before, {p: p.read_bytes() for p in before})


if __name__ == '__main__':
    unittest.main()
