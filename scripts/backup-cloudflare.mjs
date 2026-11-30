#!/usr/bin/env node
/**
 * Cloudflare Free-Tier Safe Full Backup CLI (D1 + R2 + SHA-256 Manifest)
 *
 * Zero Worker subrequest limits, zero extra cloud cost: runs locally via `npx wrangler`.
 *
 * Usage:
 *   node scripts/backup-cloudflare.mjs [--config wrangler.jsonc] [--out backups/my-backup] [--remote|--local] [--skip-r2]
 */

import { spawnSync } from 'node:child_process';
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
  --concurrency <n> R2 并发下载数 (默认: 4, 范围 1..8)
  --help, -h        显示帮助信息
`);
}

function parseArgs(argv) {
  const opts = {
    config: 'wrangler.jsonc',
    out: '',
    remote: true,
    skipR2: false,
    concurrency: 4,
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
    else if (arg === '--concurrency' && argv[i + 1]) {
      opts.concurrency = Math.min(8, Math.max(1, Number(argv[++i]) || 4));
    }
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

function readWranglerConfig(configPath) {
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

function runWrangler(args, { capture = false } = {}) {
  const isWin = process.platform === 'win32';
  const cmd = isWin ? 'npx.cmd' : 'npx';
  const res = spawnSync(cmd, ['wrangler', ...args], {
    encoding: 'utf8',
    stdio: capture ? ['ignore', 'pipe', 'pipe'] : 'inherit',
    shell: isWin,
  });
  if (res.status !== 0) {
    const detail = capture ? (res.stderr || res.stdout || '').trim() : '';
    throw new Error(`wrangler ${args.slice(0, 3).join(' ')} 执行失败 (exit ${res.status})${detail ? `: ${detail}` : ''}`);
  }
  return res.stdout ?? '';
}

function isSafeR2Key(key) {
  return (
    typeof key === 'string' &&
    key.length > 0 &&
    /^[A-Za-z0-9_./-]+$/.test(key) &&
    !key.startsWith('/') &&
    !key.split('/').some((part) => !part || part === '.' || part === '..')
  );
}

function sha256File(filePath) {
  const hash = createHash('sha256');
  const buf = fs.readFileSync(filePath);
  hash.update(buf);
  return { sha256: hash.digest('hex'), size: buf.byteLength };
}

function queryD1Json(dbName, configPath, modeFlag, sql) {
  const raw = runWrangler(
    ['d1', 'execute', dbName, '--config', configPath, modeFlag, '--json', '--command', sql],
    { capture: true },
  );
  const start = raw.indexOf('[');
  const end = raw.lastIndexOf(']');
  if (start === -1 || end === -1) return [];
  const parsed = JSON.parse(raw.slice(start, end + 1));
  return parsed?.[0]?.results ?? [];
}

function collectR2Keys(dbName, configPath, modeFlag) {
  const keys = new Set();
  const addMediaRow = (row) => {
    for (const col of ['original', 'thumbnail', 'preview']) {
      if (isSafeR2Key(row?.[col])) keys.add(row[col]);
    }
  };
  const addVaultRow = (row) => {
    const fileId = row?.id;
    const chunkCount = Math.max(1, Number(row?.chunk_count ?? 1));
    if (chunkCount === 1) {
      if (isSafeR2Key(row?.r2_key)) keys.add(row.r2_key);
    } else if (typeof fileId === 'string' && /^[A-Za-z0-9_-]{1,100}$/.test(fileId)) {
      for (let i = 0; i < chunkCount; i += 1) {
        keys.add(`vault/${fileId}/part-${i}`);
      }
    }
  };

  try {
    for (const row of queryD1Json(dbName, configPath, modeFlag, 'SELECT original, thumbnail, preview FROM media')) {
      addMediaRow(row);
    }
  } catch {
    /* Table may not exist yet */
  }
  try {
    for (const row of queryD1Json(dbName, configPath, modeFlag, 'SELECT id, r2_key, chunk_count FROM vault_files')) {
      addVaultRow(row);
    }
  } catch {
    /* Table may not exist yet */
  }
  try {
    for (const row of queryD1Json(dbName, configPath, modeFlag, "SELECT kind, data FROM admin_trash WHERE kind IN ('media', 'vault_file')")) {
      try {
        const stored = JSON.parse(String(row.data));
        if (row.kind === 'media') addMediaRow(stored);
        if (row.kind === 'vault_file') addVaultRow(stored);
      } catch {
        /* Skip malformed trash entry */
      }
    }
  } catch {
    /* Table may not exist yet */
  }

  return [...keys].sort();
}

function main() {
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
  const keys = collectR2Keys(dbName, configPath, modeFlag);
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
    for (const key of keys) {
      const target = path.join(r2Dir, ...key.split('/'));
      fs.mkdirSync(path.dirname(target), { recursive: true });
      runWrangler(
        ['r2', 'object', 'get', `${bucketName}/${key}`, '--config', configPath, modeFlag, '--file', target],
        { capture: true },
      );
      const meta = sha256File(target);
      entries.push({
        path: `r2/${key}`,
        kind: 'r2-object',
        r2Key: key,
        size: meta.size,
        sha256: meta.sha256,
      });
      done += 1;
      if (done % 10 === 0 || done === keys.length) {
        console.log(`      进度: ${done}/${keys.length}`);
      }
    }
  } else if (opts.skipR2) {
    console.log('[3/3] 已跳过 R2 下载 (--skip-r2)，对象清单已写入 manifest.json。');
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

  console.log(`\n✅ 备份完成！校验清单已写入: ${manifestPath}`);
  console.log(`   文件条目: ${entries.length} (含 backup.sql 与 ${entries.length - 1} 个 R2 对象)`);
  console.log('\n⚠️ 重要提醒：以下 Worker Secrets 不会包含在备份包中，请务必在密码管理器独立保存：');
  console.log('   - SESSION_SECRET (丢失将导致管理密码哈希与密匣取件口令校验全部失效)');
  console.log('   - TIANDITU_KEY / CF_API_TOKEN / CF_TURN_API_TOKEN (如已配置)');
}

try {
  main();
} catch (err) {
  console.error(`\n❌ 备份失败: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
}
