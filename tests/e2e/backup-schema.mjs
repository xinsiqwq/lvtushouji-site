import { DatabaseSync } from 'node:sqlite';
import { readFileSync, readdirSync } from 'node:fs';
import assert from 'node:assert/strict';
import { snapshotStatements } from '../../scripts/backup-cloudflare.mjs';

const source = new DatabaseSync(':memory:');
const restored = new DatabaseSync(':memory:');
for (const name of readdirSync('migrations').filter(name => name.endsWith('.sql')).sort()) {
  source.exec(readFileSync('migrations/' + name, 'utf8'));
}
const schema = source.prepare("SELECT sql FROM sqlite_schema WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%' ORDER BY rowid").all();
const sql = schema.map(row => row.sql + ';').join('\n');
for (const statement of snapshotStatements(sql)) restored.prepare(statement).run();
const triggers = db => db.prepare("SELECT name, sql FROM sqlite_schema WHERE type='trigger' ORDER BY name").all();
assert.equal(triggers(source).length, 6);
assert.deepEqual(triggers(restored), triggers(source));
assert.throws(() => [...snapshotStatements(sql.replace('exhibitions_media_insert', 'unknown_insert'))], /未知触发器/);
console.log('Migration schema round-trip passed, including all six publication triggers.');
