import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { selectOcrRows } from './reparseScoreboards';

test('selectOcrRows finds the rows with the OCR marker and no others', () => {
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE match_scoreboards (id INTEGER PRIMARY KEY, file_path TEXT, file_mtime TEXT, status TEXT, page_type TEXT, raw_json TEXT)`);
  const ins = db.prepare(`INSERT INTO match_scoreboards (file_path, file_mtime, status, page_type, raw_json) VALUES (?, '2026-12-01T00:00:00.000Z', 'matched', 'summary', ?)`);
  ins.run('a.png', JSON.stringify({ is_scoreboard: true, page_type: 'summary', reader: 'ocr' }));
  ins.run('b.png', JSON.stringify({ is_scoreboard: true, page_type: 'summary' }));
  ins.run('c.png', null);
  ins.run('d.png', JSON.stringify({ is_scoreboard: true, page_type: 'personal', reader: 'ocr', rows: [] }));
  assert.deepEqual(selectOcrRows(db).map(r => r.file_path), ['a.png', 'd.png']);
});
