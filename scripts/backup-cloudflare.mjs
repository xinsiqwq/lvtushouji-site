#!/usr/bin/env node
/**
 * Cloudflare Free-Tier Safe Full Backup CLI (D1 + R2 + SHA-256 Manifest)
 *
 * Runs locally via the repository Wrangler CLI, outside Worker subrequest limits.
 *
 * Usage:
 *   node scripts/backup-cloudflare.mjs [--config wrangler.jsonc] [--out backups/my-backup] [--remote|--local] [--skip-r2]
 */

import { execFile, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

function printHelp() {
  console.log(`旅途手记 Cloudflare 全量备份工具 (D1 + R2 + SHA-256 校验清单)

用法:
  node scripts/backup-cloudflare.mjs [选项]

选项:
  --config <path>   指定 Wrangler 配置文件 (默认: wrangler.jsonc)
  --out <dir>       输出目录 (默认: backups/cf-backup-YYYYMMDD-HHMMSS)
  --remote          备份远端生产 D1 / R2 (默认)
  --local           备份本地 Wrangler 持久化 D1 / R2
  --skip-r2         仅导出 D1 SQL 与对象清单，不下载 R2 二进制文件
  --help, -h        显示帮助信息
`);
}

function parseArgs(argv) {
  const opts = {
    config: 'wrangler.jsonc',
    out: '',
    remote: true,
    skipR2: false,
    help: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') opts.help = true;
    else if (arg === '--remote') opts.remote = true;
    else if (arg === '--local') opts.remote = false;
    else if (arg === '--skip-r2') opts.skipR2 = true;
    else if (arg === '--config' && argv[i + 1]) opts.config = argv[++i];
    else if (arg === '--out' && argv[i + 1]) opts.out = argv[++i];
    else throw new Error('未知参数或缺少参数值: ' + arg);
  }
  return opts;
}

function stripJsoncComments(raw) {
  let out = '';
  let inString = false;
  let escaped = false;
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i];
    const next = raw[i + 1];
    if (inString) {
      out += ch;
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
      out += ch;
      continue;
    }
    if (ch === '/' && next === '/') {
      while (i < raw.length && raw[i] !== '\n') i += 1;
      out += '\n';
      continue;
    }
    if (ch === '/' && next === '*') {
      i += 2;
      while (i < raw.length && !(raw[i] === '*' && raw[i + 1] === '/')) i += 1;
      i += 1;
      continue;
    }
    out += ch;
  }
  return out.replace(/,\s*([}\]])/g, '$1');
}

export function readWranglerConfig(configPath) {
  const abs = path.resolve(configPath);
  if (!fs.existsSync(abs)) {
    throw new Error(`找不到 Wrangler 配置文件: ${abs}`);
  }
  const parsed = JSON.parse(stripJsoncComments(fs.readFileSync(abs, 'utf8')));
  const dbName = parsed?.d1_databases?.[0]?.database_name;
  const bucketName = parsed?.r2_buckets?.[0]?.bucket_name;
  if (!dbName || !bucketName) {
    throw new Error(`配置文件 ${configPath} 缺少 d1_databases[0].database_name 或 r2_buckets[0].bucket_name`);
  }
  return { abs, dbName, bucketName };
}

export function runWrangler(args, { capture = false } = {}, spawn = spawnSync) {
  const result = spawn(process.execPath, [path.resolve('node_modules/wrangler/bin/wrangler.js'), ...args], {
    encoding: 'utf8',
    stdio: capture ? ['ignore', 'pipe', 'pipe'] : 'inherit',
    shell: false,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    const detail = (result.stderr || result.stdout || '').trim();
    throw new Error('wrangler ' + args.slice(0, 3).join(' ') + ' 执行失败 (exit ' + result.status + ') ' + detail);
  }
  return result.stdout;
}

export function isSafeR2Key(key) {
  if (typeof key !== 'string' || key.length > 1024 || key.includes('..')) return false;
  // Older media records use <mediaId>/original.ext without the atlas/ prefix.
  if (!/^(?:(?:atlas|vault|users|inbox)\/[A-Za-z0-9_-]+\/[A-Za-z0-9._/-]+|[A-Za-z0-9_-]+\/(?:original|thumb(?:nail)?|preview)(?:-\d+)?\.[A-Za-z0-9]+)$/.test(key)) return false;
  return key.split('/').every((part) => part && !part.endsWith('.') &&
    !/^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(part));
}

export function sha256File(filePath) {
  const buf = fs.readFileSync(filePath);
  return { sha256: createHash('sha256').update(buf).digest('hex'), size: buf.byteLength };
}

// Wrangler emits SQL literals (including escaped quotes, newlines and semicolons).
// Only accept dump statements. Never pass a restored file to an unrestricted exec().
// SQLite stores trigger bodies with internal semicolons and strips IF NOT EXISTS.
// Accept only the exact project definitions, never arbitrary trigger bodies.
function publicationTriggers() {
  const migration = fs.readFileSync(new URL('../migrations/0020_v73_publication_media.sql', import.meta.url), 'utf8');
  return migration.split(/\r?\n/).filter(line => line.startsWith('CREATE TRIGGER '))
    .flatMap(line => [line, line.replace(' IF NOT EXISTS', '')]);
}

export function* snapshotStatements(sql) {
  if (sql.includes('\0')) throw new Error('SQL 快照包含 NUL');
  const tokens = /'(?:''|[^'])*'|"(?:""|[^"])*"|\x60[^\x60]*\x60|\[[^\]]*\]|--[^\n]*|\/\*[\s\S]*?\*\/|;/g;
  let start = 0;
  let triggers;
  for (const token of sql.matchAll(tokens)) {
    if (token[0] !== ';' || token.index < start) continue;
    const stmt = sql.slice(start, token.index + 1).trim();
    if (/^CREATE TRIGGER /i.test(stmt)) {
      triggers ??= publicationTriggers();
      const offset = token.index + 1 - stmt.length;
      const trigger = triggers.find(line => sql.startsWith(line, offset));
      if (!trigger) throw new Error('D1 快照含未知触发器');
      start = offset + trigger.length;
      yield trigger;
      continue;
    }
    start = token.index + 1;
    if (/^PRAGMA\s+(?:defer_)?foreign_keys\s*=\s*(?:TRUE|FALSE|ON|OFF|0|1);$/i.test(stmt)) continue;
    if (!/^(?:CREATE\s+(?:TABLE|(?:UNIQUE\s+)?INDEX)\s|INSERT\s+INTO\s|DELETE\s+FROM\s+sqlite_sequence;|ANALYZE\s+sqlite_schema;)/i.test(stmt)) {
      throw new Error('不支持的 D1 快照语句');
    }
    yield stmt;
  }
  if (sql.slice(start).trim()) throw new Error('SQL 快照末尾截断');
}

export async function snapshotKeys(sqlFile) {
  const [major, minor] = process.versions.node.split('.').map(Number);
  if (major < 22 || (major === 22 && minor < 5)) throw new Error('备份校验需要 Node.js 22.5+，推荐 22.13+');
  const { DatabaseSync } = await import('node:sqlite').catch(() => {
    throw new Error('当前 Node 未启用 node:sqlite，请升级至 22.13+ 或使用 --experimental-sqlite');
  });
  const db = new DatabaseSync(':memory:', { enableForeignKeyConstraints: false });
  try {
    for (const stmt of snapshotStatements(fs.readFileSync(sqlFile, 'utf8'))) {
      const prepared = db.prepare(stmt);
      if (prepared.sourceSQL !== stmt) throw new Error('SQL 快照语句边界异常');
      prepared.run();
    }
    return await collectR2Keys((sql) => db.prepare(sql).all());
  } finally {
    db.close();
  }
}

export async function collectR2Keys(query) {
  const tables = new Set((await query("SELECT name FROM sqlite_schema WHERE type='table'")).map((row) => row.name.toLowerCase()));
  if (!tables.size) throw new Error('SQL 快照缺失表结构');
  // Only a confirmed absent table may be skipped. Query and JSON errors propagate.
  const rows = (table, columns = '*') => tables.has(table) ? query('SELECT ' + columns + ' FROM ' + table) : [];
  const keys = new Set();
  const add = (key, prefix) => {
    if (!isSafeR2Key(key) || !key.startsWith(prefix)) throw new Error('快照引用了不安全的 R2 键: ' + key);
    keys.add(key);
  };
  const idOf = (id) => {
    if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,100}$/.test(id)) throw new Error('快照对象 ID 无效');
    return id;
  };
  // Legacy accepted submissions can retain the original inbox key. A rejected
  // submission has already been deleted, and a later media purge releases its key.
  const acceptedInbox = new Set();
  for (const row of await rows('inbox_submissions', 'invite_id, r2_key, state')) {
    if (row.state === 'rejected') continue;
    const prefix = 'inbox/' + idOf(row.invite_id) + '/';
    if (row.state === 'pending') add(row.r2_key, prefix);
    else if (row.state === 'accepted' && isSafeR2Key(row.r2_key) && row.r2_key.startsWith(prefix)) {
      acceptedInbox.add(row.r2_key);
    } else throw new Error('收件箱状态或 R2 路径无效');
  }
  const addMedia = (row) => {
    const id = idOf(row.id);
    for (const key of [row.original, row.thumbnail, row.preview]) {
      if (key?.startsWith('users/')) add(key, 'users/' + idOf(row.owner_id) + '/');
      else if (acceptedInbox.has(key)) add(key, 'inbox/');
      else add(key, key?.startsWith('atlas/') ? 'atlas/' + id + '/' : id + '/');
    }
  };
  const addPart = (id, index, total) => {
    if (!Number.isInteger(total) || total < 1 || total > 4096 ||
        !Number.isInteger(index) || index < 0 || index >= total) throw new Error('分片序号或总数无效');
    add('vault/' + idOf(id) + '/part-' + index, 'vault/');
  };
  const addVault = (row) => {
    const id = idOf(row.id);
    const count = row.chunk_count ?? 1;
    if (!Number.isInteger(count) || count < 1 || count > 4096) throw new Error('密匣分片数量无效');
    const prefix = 'vault/' + id + '/';
    if (count === 1) {
      add(row.r2_key, prefix);
      return;
    }
    if (row.r2_key !== prefix + 'part-0') throw new Error('密匣分片前缀与首片引用不一致');
    for (let i = 0; i < count; i++) addPart(id, i, count);
  };

  for (const row of await rows('media')) addMedia(row);
  for (const row of await rows('vault_files', 'id, r2_key, chunk_count')) addVault(row);
  for (const row of await rows('admin_trash', 'kind, data')) {
    if (row.kind === 'media') addMedia(JSON.parse(row.data));
    if (row.kind === 'vault_file') addVault(JSON.parse(row.data));
  }
  // A snapshot can land between the completion claim and the final vault_files insert.
  const isPending = (row) => row.state === 'uploading' || row.state === 'completing';
  const uploads = new Map();
  for (const row of await rows('vault_uploads')) {
    uploads.set(row.id, row);
    if (!isPending(row)) continue;
    const received = JSON.parse(row.received_chunks ?? '[]');
    if (!Array.isArray(received)) throw new Error('received_chunks 格式错误');
    for (const index of received) addPart(row.file_id, index, row.total_chunks);
  }
  for (const row of await rows('vault_upload_chunks')) {
    const upload = uploads.get(row.upload_id);
    if (upload && isPending(upload) && row.byte_size === 0) {
      throw new Error('快照包含尚未写完的密匣分片，请等待上传完成或取消后重新备份');
    }
    if (!upload) throw new Error('分片缺少对应的上传记录');
    if (isPending(upload)) addPart(upload.file_id, row.chunk_index, upload.total_chunks);
  }
  return [...keys].sort();
}


async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    printHelp();
    process.exit(0);
  }

  const { abs: configPath, dbName, bucketName } = readWranglerConfig(opts.config);
  const modeFlag = opts.remote ? '--remote' : '--local';
  const stamp = new Date().toISOString().replace(/[:T]/g, '-').slice(0, 19);
  const outDir = path.resolve(opts.out || path.join('backups', `cf-backup-${stamp}`));
  const r2Dir = path.join(outDir, 'r2');

  fs.mkdirSync(outDir, { recursive: true });
  if (fs.readdirSync(outDir).length) throw new Error('请使用空目录，避免混入旧的备份文件');
  if (!opts.skipR2) fs.mkdirSync(r2Dir, { recursive: true });

  console.log(`[backup] 配置: ${configPath}`);
  console.log(`[backup] 模式: ${opts.remote ? '远端生产 (remote)' : '本地开发 (local)'}`);
  console.log(`[backup] D1: ${dbName} | R2: ${bucketName}`);
  console.log(`[backup] 输出目录: ${outDir}\n`);

  // 1. Export D1 SQL
  const sqlFile = path.join(outDir, 'backup.sql');
  console.log('[1/3] 正在导出 D1 数据库 (backup.sql)...');
  runWrangler(['d1', 'export', dbName, '--config', configPath, modeFlag, '--output', sqlFile]);
  const sqlMeta = sha256File(sqlFile);

  // 2. Collect R2 object keys referenced in D1
  console.log('[2/3] 正在解析 R2 关联对象清单...');
  const keys = await snapshotKeys(sqlFile);
  if (process.platform === 'win32' && new Set(keys.map((key) => key.toLowerCase())).size !== keys.length) {
    throw new Error('R2 键在 Windows 上存在大小写冲突');
  }
  console.log(`      共发现 ${keys.length} 个关联 R2 对象。`);

  const entries = [
    {
      path: 'backup.sql',
      kind: 'd1-sql',
      size: sqlMeta.size,
      sha256: sqlMeta.sha256,
    },
  ];

  // 3. Download R2 objects
  if (!opts.skipR2 && keys.length > 0) {
    console.log(`[3/3] 正在逐一拉取 R2 对象到 ${r2Dir}...`);
    let done = 0;
    const queue = keys.values();
    let failure;
    async function download() {
      for (const key of queue) {
        if (failure) return;
        try {
          const target = path.join(r2Dir, ...key.split('/'));
          fs.mkdirSync(path.dirname(target), { recursive: true });
          await new Promise((resolve, reject) => {
            execFile(process.execPath, [
              path.resolve('node_modules/wrangler/bin/wrangler.js'), 'r2', 'object', 'get',
              `${bucketName}/${key}`, '--config', configPath, modeFlag, '--file', target,
            ], { windowsHide: true }, (err) => err ? reject(err) : resolve());
          });
          entries.push({ path: `r2/${key}`, kind: 'r2-object', r2Key: key, ...sha256File(target) });
          done += 1;
          if (done % 10 === 0 || done === keys.length) console.log(`      进度: ${done}/${keys.length}`);
        } catch (error) {
          failure = error;
        }
      }
    }
    // Bound remote concurrency; local Wrangler processes share a persisted store.
    await Promise.all(Array.from({ length: opts.remote ? 3 : 1 }, download));
    if (failure) throw failure;
    entries.sort((a, b) => a.path.localeCompare(b.path));
    // D1/R2 have no common snapshot. Reject inventory drift before publishing a manifest.
    const checkFile = path.join(outDir, 'inventory-check.sql');
    try {
      runWrangler(['d1', 'export', dbName, '--config', configPath, modeFlag, '--output', checkFile]);
      const after = await snapshotKeys(checkFile);
      if (after.length !== keys.length || after.some((key, index) => key !== keys[index])) {
        throw new Error('备份期间 R2 引用清单已变化，请暂停写入后重新备份');
      }
    } finally {
      if (fs.existsSync(checkFile)) fs.unlinkSync(checkFile);
    }
  } else if (opts.skipR2) {
    console.log('[3/3] 已跳过 R2 下载 (--skip-r2)，仅保存对象清单。');
  }

  const manifest = {
    version: 'cloudflare-cli-1',
    createdAt: new Date().toISOString(),
    mode: opts.remote ? 'remote' : 'local',
    databaseName: dbName,
    bucketName,
    skippedR2: opts.skipR2,
    r2Keys: keys,
    entries,
  };
  const manifestPath = path.join(outDir, 'manifest.json');
  fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');

  console.log(`\n✅ ${opts.skipR2 ? '纯 SQL 备份完成（不含 R2 文件）' : '全量备份完成'}！校验清单已写入: ${manifestPath}`);
  console.log(`   文件条目: ${entries.length} (含 backup.sql 与 ${entries.length - 1} 个 R2 对象)`);
  console.log('\n⚠️ 重要提醒：以下 Worker Secrets 不会包含在备份包中，请务必在密码管理器独立保存：');
  console.log('   - GDRIVE_SERVICE_ACCOUNT_JSON、GDRIVE_ROOT_FOLDER_ID、TURNSTILE_SECRET_KEY');
  console.log('   - SESSION_SECRET (丢失将导致管理密码哈希与密匣取件口令校验全部失效)');
  console.log('   - TIANDITU_KEY / CF_API_TOKEN / CF_TURN_API_TOKEN (如已配置)');
}

if (import.meta.main) main().catch((err) => {
  console.error(`\n❌ 备份失败: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
