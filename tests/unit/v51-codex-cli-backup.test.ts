import { env } from 'cloudflare:test';
import { describe, expect, it, vi } from 'vitest';
// @ts-expect-error Standalone Node CLI modules have no declaration files.
import { collectR2Keys, isSafeR2Key, runWrangler, snapshotStatements } from '../../scripts/backup-cloudflare.mjs';
// @ts-expect-error Standalone Node CLI modules have no declaration files.
import { verifyInventory } from '../../scripts/restore-cloudflare.mjs';

describe('Cloudflare snapshot CLI', () => {
  it('passes spaces and SQL as literal argv and propagates transient Wrangler failures', () => {
    const spawn = vi.fn().mockReturnValue({ status: 1, stderr: 'temporary failure' });
    const args = ['d1', 'execute', 'local', '--config', 'C:/folder name/test.jsonc', '--command', "SELECT 'a & b';"];
    expect(() => runWrangler(args, { capture: true }, spawn)).toThrow('temporary failure');
    expect(spawn).toHaveBeenCalledWith(process.execPath, [
      expect.stringMatching(/wrangler[\\/]bin[\\/]wrangler\.js$/), ...args,
    ], expect.objectContaining({ shell: false }));
  });

  it('derives media, trash, completed and in-flight fragments only from the SQL snapshot', async () => {
    const db = (env as unknown as { DB: D1Database }).DB;
    const sql = `PRAGMA defer_foreign_keys=TRUE;
      CREATE TABLE media(id,original,thumbnail,preview);
      INSERT INTO "media" VALUES('m','atlas/m/o.jpg','atlas/m/t.jpg','atlas/m/t.jpg');
      CREATE TABLE vault_files(id,r2_key,chunk_count);
      INSERT INTO vault_files VALUES('f','vault/f/part-0',2);
      CREATE TABLE admin_trash(kind,data);
      INSERT INTO admin_trash VALUES('vault_file','{"id":"old","name":"a''b; c","r2_key":"vault/old/data"}');
      CREATE TABLE vault_uploads(id,file_id,total_chunks,state,received_chunks);
      INSERT INTO vault_uploads VALUES('u','new',3,'uploading','[0]');
      INSERT INTO vault_uploads VALUES('c','pending',1,'completing','[]');
      CREATE TABLE vault_upload_chunks(upload_id,chunk_index);
      INSERT INTO vault_upload_chunks VALUES('u',2),('c',0);`;
    for (const stmt of snapshotStatements(sql)) await db.prepare(stmt).run();
    const query = async (stmt: string) => (await db.prepare(stmt).all()).results;
    expect(await collectR2Keys(query)).toEqual([
      'atlas/m/o.jpg', 'atlas/m/t.jpg', 'vault/f/part-0', 'vault/f/part-1',
      'vault/new/part-0', 'vault/new/part-2', 'vault/old/data', 'vault/pending/part-0',
    ]);
    await db.prepare('ALTER TABLE vault_upload_chunks ADD COLUMN byte_size INTEGER DEFAULT 1').run();
    await db.prepare("UPDATE vault_upload_chunks SET byte_size=0 WHERE upload_id='u'").run();
    await expect(collectR2Keys(query)).rejects.toThrow(/尚未写完/);
    expect(() => [...snapshotStatements(sql + "ATTACH DATABASE 'external' AS x;")]).toThrow();
    expect(() => [...snapshotStatements(sql.slice(0, -1))]).toThrow();
  });

  it('distinguishes absent or empty tables from query and trash JSON failures', async () => {
    const query = vi.fn().mockResolvedValueOnce([{ name: 'media' }]).mockResolvedValueOnce([]);
    expect(await collectR2Keys(query)).toEqual([]);
    expect(query).toHaveBeenCalledTimes(2);
    query.mockResolvedValueOnce([{ name: 'media' }]).mockRejectedValueOnce(new Error('temporary failure'));
    await expect(collectR2Keys(query)).rejects.toThrow('temporary failure');
    query.mockResolvedValueOnce([{ name: 'admin_trash' }]).mockResolvedValueOnce([{ kind: 'media', data: '{' }]);
    await expect(collectR2Keys(query)).rejects.toThrow();
  });

  const keys = ['vault/f/part-0', 'vault/f/part-1'];
  const sql = { kind: 'd1-sql', path: 'backup.sql' };
  const objects = keys.map((r2Key) => ({ kind: 'r2-object', path: 'r2/' + r2Key, r2Key }));
  const full = { skippedR2: false, entries: [sql, ...objects], r2Keys: keys };

  it('requires exactly the SQL, manifest, entries and disk sets before restoring', () => {
    expect(() => verifyInventory(full, keys, keys)).not.toThrow();
    expect(() => verifyInventory(full, keys, keys.slice(1))).toThrow();
    expect(() => verifyInventory(full, keys, [...keys, 'vault/f/part-2'])).toThrow();
    expect(() => verifyInventory({ ...full, entries: [sql, objects[0]] }, keys, keys)).toThrow();
    expect(() => verifyInventory({ ...full, r2Keys: keys.slice(1) }, keys, keys)).toThrow();
    const partial = { ...full, skippedR2: true, entries: [sql] };
    expect(() => verifyInventory(partial, keys, [])).toThrow(/纯 SQL/);
    expect(() => verifyInventory(partial, keys, [], true)).not.toThrow();
  });

  it('binds each hash-checked file path to its actual safe key', () => {
    for (const key of ['a & calc.exe', 'vault/f/a & calc.exe', 'vault/f/a..b', 'vault/f//x', 'unknown/f/x', 'vault/f/CON']) {
      expect(isSafeR2Key(key)).toBe(false);
    }
    for (const r2Key of ['a & calc.exe', keys[1]]) {
      const entries = [sql, { ...objects[0], r2Key }, objects[1]];
      expect(() => verifyInventory({ ...full, entries }, keys, keys)).toThrow(/r2Key/);
    }
  });
});
