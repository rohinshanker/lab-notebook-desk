"""CLI contracts checked against invented Benchling-shaped records."""

import contextlib
import io
import json
import os
import time
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from catalog import Catalog, SearchText, search_terms
from desk import freshness, iso_time, main


class LookupTests(unittest.TestCase):
    def setUp(self):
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
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        (self.root / 'snapshots').mkdir()
        self.config = self.root / 'desk.json'
        self.settings = {'project': 'Example', 'project_id': 'lib_Example', 'snapshots': 'snapshots'}
        self.write_config()
        for key, title in [('prt_Alpha', 'Straße two Alpha'), ('etr_Beta', 'Beta Alpha two'),
                           ('seq_Gamma', 'Alpha two sequence')]:
            record = {'id': key, 'name': title, 'folder': {'api_identifier': 'lib_Example'},
                      'modified_at': '2026-01-02T03:04:05Z', 'editURL': '/example',
                      'steps': [{'level': 'HEADER', 'text': 'First preparation'},
                                {'text': 'rareword measure carefully'},
                                {'level': 'HEADER', 'text': 'Second preparation'}, {'text': 'rareword again'},
                                {'level': 'HEADER', 'text': 'Finish'}, {'text': 'stop'}],
                      'entryDays': [{'title': 'Day example', 'note': {'noteParts': [
                          {'type': 'text', 'text': 'rareword in a note'}]}}]}
            (self.root / 'snapshots' / (key + '.json')).write_text(json.dumps(record))

    def write_config(self):
        self.config.write_text(json.dumps(self.settings))

    def run_cli(self, *args):
        out, err = io.StringIO(), io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            code = main(['--config', str(self.config), '--port', '9876', *args])
        return code, out.getvalue(), err.getvalue()

    def test_find_any_order_id_and_folding(self):
        code, output, _ = self.run_cli('find', 'two STRASSE alpha')
        self.assertEqual(code, 0)
        self.assertEqual(output, 'Straße two Alpha\thttp://127.0.0.1:9876/#doc/prt_Alpha\n')
        self.assertEqual(self.run_cli('find', 'two', 'STRASSE', 'alpha')[1], output)
        self.assertEqual(self.run_cli('find', '--kind', 'protocol', 'alpha', 'two')[1], output)
        self.assertEqual(self.run_cli('find', 'PRT_ALPHA')[0], 0)
        self.assertEqual(self.run_cli('find', 'Ａｌｐｈａ two')[0], 0)
        self.assertEqual(self.run_cli('find', 'unknown')[0:2], (1, ''))
        self.assertEqual(json.loads(self.run_cli('find', 'unknown', '--json')[1]), [])

    def test_find_kinds_and_json(self):
        for kind, key in [('entry', 'etr_Beta'), ('protocol', 'prt_Alpha'), ('sequence', 'seq_Gamma')]:
            for query in [[], ['two Alpha']]:
                code, output, _ = self.run_cli('find', *query, '--kind', kind, '--json')
                self.assertEqual(code, 0)
                row, = json.loads(output)
                self.assertEqual(row, {'id': key, 'kind': kind, 'title': row['title'],
                                      'saved': '2026-01-02T03:04:05+00:00',
                                      'link': 'http://127.0.0.1:9876/#doc/' + key})
        self.assertEqual(self.run_cli('find', 'prt_Alpha', '--kind', 'entry')[0], 1)
        rows = json.loads(self.run_cli('find', 'alpha', '--json')[1])
        self.assertEqual([r['id'] for r in rows], ['seq_Gamma', 'etr_Beta', 'prt_Alpha'])

    def test_argument_errors(self):
        for args in [('find',), ('find', '   '), ('find', '--kind', 'bad'), ('search',),
                     ('search', 'x', '--limit', '0'), ('search', 'x', '--limit', '-1'),
                     ('search', 'x', '--limit', 'bad'), ('search', 'x', '--kind', 'bad'), ('read',)]:
            with self.subTest(args=args), self.assertRaises(SystemExit) as raised:
                self.run_cli(*args)
            self.assertEqual(raised.exception.code, 2)

    def test_read_sections_and_saved_time(self):
        code, out, err = self.run_cli('read', 'prt_Alpha')
        self.assertEqual((code, err), (0, ''))
        self.assertIn('https://benchling.com/example\nSaved in Benchling: 2026-01-02T03:04+00:00', out)
        self.assertNotIn('Checked against Benchling:', out)
        self.assertIn('stop', out)
        one = self.run_cli('read', 'prt_Alpha', '--section', 'ＦＩＲＳＴ')[1]
        self.assertIn('First preparation', one)
        self.assertNotIn('Second preparation', one)
        several = self.run_cli('read', 'prt_Alpha', '--section', 'PREPARATION')[1]
        self.assertIn('First preparation', several)
        self.assertIn('Second preparation', several)
        self.assertNotIn('stop', several)
        code, none, err = self.run_cli('read', 'prt_Alpha', '--section', 'absent')
        self.assertEqual(code, 1)
        self.assertEqual(err, "No section title contains 'absent'. Sections: First preparation; Second preparation; Finish\n")
        self.assertIn('Saved in Benchling:', none)
        self.assertNotIn('rareword', none)
        code, out, err = self.run_cli('read', 'prt_Unknown')
        self.assertEqual((code, out), (1, ''))
        self.assertIn('No active local copy', err)

    def test_search_lines_kind_limit_and_json(self):
        code, out, err = self.run_cli('search', 'rareword', 'carefully')
        self.assertEqual((code, err), (0, ''))
        self.assertIn('Straße two Alpha\thttp://127.0.0.1:9876/#doc/prt_Alpha', out)
        self.assertIn('First preparation: rareword measure carefully', out)
        for kind, expected in [('protocol', 'prt_Alpha'), ('entry', 'etr_Beta')]:
            code, out, _ = self.run_cli('search', 'rareword', '--kind', kind, '--json')
            row, = json.loads(out)
            self.assertEqual((code, row['id'], row['kind']), (0, expected, kind))
            self.assertEqual(row['saved'], '2026-01-02T03:04:05+00:00')
            self.assertTrue(row['lines'])
        code, out, _ = self.run_cli('search', 'rareword', '--kind', 'sequence', '--json')
        self.assertEqual((code, json.loads(out)), (1, []))
        rows = json.loads(self.run_cli('search', 'alpha', '--limit', '1', '--json')[1])
        self.assertEqual(len(rows), 1)
        self.assertEqual(rows[0]['lines'], [])
        rows = json.loads(self.run_cli('search', 'rareword', '--kind', 'protocol', '--json')[1])
        self.assertEqual(rows[0]['lines'], [
            {'section': 'First preparation', 'text': 'rareword measure carefully'},
            {'section': 'Second preparation', 'text': 'rareword again'}])

    def test_search_no_hits_and_refused(self):
        self.assertEqual(self.run_cli('search', 'missing')[0:2], (1, ''))
        for query in [' ', 'x' * 201, '1 2 3 4 5 6 7 8 9']:
            code, out, err = self.run_cli('search', query)
            self.assertEqual((code, out), (2, ''))
            self.assertIn('Search for', err)

    def test_kind_filter_before_hit_cap(self):
        catalog = Catalog(self.root / 'snapshots', 'lib_Example')
        for i in range(51):
            raw = {'id': f'etr_Cap{i}', 'name': f'Alpha {i}', 'folder': {'api_identifier': 'lib_Example'}}
            (self.root / 'snapshots' / (raw['id'] + '.json')).write_text(json.dumps(raw))
        result = catalog.search('alpha', kind='protocol', limit=100, details=True)
        self.assertEqual([h['id'] for h in result['hits']], ['prt_Alpha'])
        self.assertEqual(len(catalog.search('alpha', limit=100)['hits']), 54)

    def test_freshness_all_results_read_and_search(self):
        self.settings['refresh_status'] = 'status.json'
        self.write_config()
        for result in ['current', 'refreshed', 'login_expired', 'error']:
            status = {'schema': 1, 'result': result, 'current_as_of': '2026-01-03T01:00:00Z',
                      'checked_at': '2026-01-04T02:00:00+00:00'}
            (self.root / 'status.json').write_text(json.dumps(status))
            for args in [('read', 'prt_Alpha'), ('search', 'rareword')]:
                code, out, _ = self.run_cli(*args)
                self.assertEqual(code, 0)
                self.assertIn('Checked against Benchling: 2026-01-03T01:00+00:00', out)
                self.assertEqual('Last check failed' in out, result in ('error', 'login_expired'))
                if result in ('error', 'login_expired'):
                    self.assertIn(f'Last check failed ({result}) at 2026-01-04T02:00+00:00', out)
            code, out, err = self.run_cli('search', 'rareword', '--json')
            self.assertIsInstance(json.loads(out), list)
            self.assertIn('Checked against Benchling:', err)
        status['current_as_of'] = None
        (self.root / 'status.json').write_text(json.dumps(status))
        self.assertEqual(freshness(self.settings, self.config)[0], 'Checked against Benchling: never')

    def test_missing_malformed_and_unreadable_status(self):
        self.settings['refresh_status'] = 'status.json'
        self.write_config()
        self.assertEqual(freshness(self.settings, self.config), ['Checked against Benchling: never'])
        for value in ['{', '[]', '{}', '{"schema":1,"result":"bogus"}',
                      '{"schema":1,"result":"current","checked_at":"bad"}',
                      '{"schema":1,"result":"current","checked_at":"2026-01-01","current_as_of":"bad"}']:
            (self.root / 'status.json').write_text(value)
            lines = freshness(self.settings, self.config)
            self.assertEqual(lines, ['Checked against Benchling: never', 'Last check failed (error) at unknown'])
        with patch('pathlib.Path.read_text', side_effect=PermissionError):
            self.assertIn('Last check failed', freshness(self.settings, self.config)[1])
        self.settings['refresh_status'] = None
        self.assertIn('Last check failed', freshness(self.settings, self.config)[1])
        self.assertEqual(freshness({}, self.config), [])

    def test_time_normalization_and_help(self):
        self.assertEqual(iso_time('2026-01-01T01:02:03-05:00'), '2026-01-01T01:02:03-05:00')
        self.assertEqual(iso_time('2026-01-01T01:02:03'), '2026-01-01T01:02:03+00:00')
        for value in ['', None, 7, 'invalid']:
            self.assertEqual(iso_time(value), 'unknown')
        for command in ['find', 'read', 'search']:
            with contextlib.redirect_stdout(io.StringIO()) as out, self.assertRaises(SystemExit):
                main([command, '--help'])
            self.assertIn('ISO 8601', ' '.join(out.getvalue().split()))
            if command == 'find':
                self.assertNotIn('Checked against Benchling', out.getvalue())
                self.assertNotIn('comparison', out.getvalue())
            else:
                self.assertIn('comparison', out.getvalue())

    def test_matching_lines_shared_matcher_and_sections(self):
        catalog = Catalog(self.root / 'snapshots', 'lib_Example')
        result = catalog.search('preparation', details=True)
        self.assertEqual(result['hits'][0]['lines'], [
            {'section': 'First preparation', 'text': 'First preparation'},
            {'section': 'Second preparation', 'text': 'Second preparation'}])
        text = SearchText('Title', ['ß same same'], ['Section'])
        self.assertEqual(text.matching_lines(search_terms('ss same')[1]), [
            {'section': 'Section', 'text': 'ß same same'}])


    def test_search_truncation_notice_both_modes(self):
        for mode in [[], ['--json']]:
            code, out, err = self.run_cli('search', 'alpha', '--limit', '1', *mode)
            self.assertEqual(code, 0)
            self.assertEqual(err, 'Showing 1 of 3 records; raise --limit\n')
            if mode:
                self.assertEqual(len(json.loads(out)), 1)
        self.assertEqual(self.run_cli('search', 'alpha', '--limit', '3')[2], '')

    def test_search_line_cap_and_override(self):
        path = self.root / 'snapshots/prt_Alpha.json'
        raw = json.loads(path.read_text())
        raw['steps'] = [{'level': 'HEADER', 'text': 'Many\tlines\nsection'}] + [
            {'text': f'rareword {i}'} for i in range(14)]
        path.write_text(json.dumps(raw))
        for cap in [None, 2, 20]:
            args = [] if cap is None else ['--lines', str(cap)]
            count = min(cap or 10, 14)
            code, out, _ = self.run_cli('search', 'rareword', '--kind', 'protocol', *args, '--json')
            row, = json.loads(out)
            self.assertEqual((code, len(row['lines']), row['more_lines']), (0, count, 14-count))
            _, out, _ = self.run_cli('search', 'rareword', '--kind', 'protocol', *args)
            self.assertEqual(out.count('  Many lines section:'), count)
            if count < 14:
                self.assertIn(f'  ({14-count} more lines; read prt_Alpha)', out)
            else:
                self.assertNotIn('more lines; read', out)
        for value in ['0', '-1', 'bad']:
            with self.assertRaises(SystemExit) as raised:
                self.run_cli('search', 'rareword', '--lines', value)
            self.assertEqual(raised.exception.code, 2)

    def test_one_line_title_output(self):
        path = self.root / 'snapshots/prt_Alpha.json'
        raw = json.loads(path.read_text())
        raw['name'] = 'Split\ttitle\nsecond'
        path.write_text(json.dumps(raw))
        for command in ['find', 'search']:
            code, out, _ = self.run_cli(command, 'split')
            self.assertEqual(code, 0)
            self.assertEqual(out, 'Split title second\thttp://127.0.0.1:9876/#doc/prt_Alpha\n')

    def test_catalog_kind_names_and_invalid_kinds(self):
        catalog = Catalog(self.root / 'snapshots', 'lib_Example')
        for kind, key in [('protocol', 'prt_Alpha'), ('entry', 'etr_Beta'), ('sequence', 'seq_Gamma')]:
            self.assertEqual([h['id'] for h in catalog.search('alpha', kind=kind)['hits']], [key])
        for invalid in ['prt', 'Protocol', '', 'unknown', [], {}]:
            with self.assertRaises(ValueError):
                catalog.search('alpha', kind=invalid)

    def test_local_times_and_json_stored_offsets(self):
        self.settings['refresh_status'] = 'status.json'
        self.write_config()
        (self.root / 'status.json').write_text(json.dumps({
            'schema': 1, 'result': 'error', 'current_as_of': '2026-07-02T03:04:05+02:00',
            'checked_at': '2026-01-02T03:04:05+02:00'}))
        path = self.root / 'snapshots/prt_Alpha.json'
        raw = json.loads(path.read_text())
        raw['modified_at'] = '2026-01-02T03:04:05.123456+02:00'
        path.write_text(json.dumps(raw))
        os.environ['TZ'] = 'America/New_York'
        time.tzset()
        _, out, _ = self.run_cli('read', 'prt_Alpha')
        self.assertIn('Saved in Benchling: 2026-01-01T20:04-05:00', out)
        self.assertIn('Checked against Benchling: 2026-07-01T21:04-04:00', out)
        self.assertIn('Last check failed (error) at 2026-01-01T20:04-05:00', out)
        _, out, _ = self.run_cli('search', 'alpha')
        self.assertIn('Checked against Benchling: 2026-07-01T21:04-04:00', out)
        for command in ['find', 'search']:
            _, out, err = self.run_cli(command, 'alpha', '--kind', 'protocol', '--json')
            self.assertEqual(json.loads(out)[0]['saved'], '2026-01-02T03:04:05+02:00')
            if command == 'search':
                self.assertIn('Checked against Benchling: 2026-07-02T03:04:05+02:00', err)
        self.assertEqual(iso_time(None, local=True), 'unknown')
        self.assertEqual(iso_time('0001-01-01T00:00:00+00:00', local=True), 'unknown')


    def test_freshness_scope_note(self):
        self.settings['refresh_status'] = 'status.json'
        self.write_config()
        status = {'schema': 1, 'result': 'current', 'current_as_of': '2026-01-03T01:00:00Z',
                  'checked_at': '2026-01-03T01:00:00Z'}
        for note in [None, '', 7, [], {}, 'existing records only; new records are not checked',
                     'one\rtwo\nthree\tfour', 'x' * 150]:
            status['scope_note'] = note
            (self.root / 'status.json').write_text(json.dumps(status))
            expected = 'Checked against Benchling: 2026-01-03T01:00:00+00:00'
            if isinstance(note, str) and note:
                expected += ' (' + note.replace('\r', ' ').replace('\n', ' ').replace('\t', ' ')[:120] + ')'
            self.assertEqual(freshness(self.settings, self.config), [expected])
        del status['scope_note']
        (self.root / 'status.json').write_text(json.dumps(status))
        self.assertEqual(freshness(self.settings, self.config), [expected.split(' (')[0]])
        status['scope_note'] = 'existing records only'
        (self.root / 'status.json').write_text(json.dumps(status))
        for args in [('read', 'prt_Alpha'), ('search', 'rareword')]:
            self.assertIn(' (existing records only)', self.run_cli(*args)[1])
        self.assertIn(' (existing records only)', self.run_cli('search', 'rareword', '--json')[2])

    def test_default_search_json_contract(self):
        catalog = Catalog(self.root / 'snapshots', 'lib_Example')
        expected = {'query': 'alpha', 'hits': [
            {'id': key, 'title': title, 'kind': kind, 'titleMatch': True, 'matches': 1, 'snippets': []}
            for key, title, kind in [('seq_Gamma', 'Alpha two sequence', 'Sequence'),
                                     ('etr_Beta', 'Beta Alpha two', 'Note'),
                                     ('prt_Alpha', 'Straße two Alpha', 'Protocol')]],
                    'total': 3, 'truncated': False}
        self.assertEqual(json.dumps(catalog.search('alpha')).encode(), json.dumps(expected).encode())


if __name__ == '__main__':
    unittest.main()
