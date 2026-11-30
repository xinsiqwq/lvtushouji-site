#!/usr/bin/env node
/**
 * Cloudflare Free-Tier Safe Full Restore CLI (SHA-256 Verify + D1 + R2)
 *
 * Usage:
 *   node scripts/restore-cloudflare.mjs --from backups/cf-backup-xxx [--config wrangler.jsonc] [--local|--remote --confirm-remote] [--dry-run]
 */

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

function printHelp() {
  console.log(`旅途手记 Cloudflare 全量校验与恢复工具 (SHA-256 + D1 + R2)

用法:
  node scripts/restore-cloudflare.mjs --from <backup-dir> [选项]

选项:
  --from <dir>        备份目录路径 (必须包含 manifest.json)
  --config <path>     Wrangler 配置文件 (默认: wrangler.jsonc)
  --local             恢复到本地 Wrangler D1 / R2 (默认，安全)
  --remote            恢复到远端生产 D1 / R2 (需同时传入 --confirm-remote)
  --confirm-remote    二次确认允许写入远端生产环境
  --dry-run           仅执行全量 SHA-256 校验并输出恢复计划，不做任何写入
  --skip-d1           跳过 D1 SQL 导入
  --skip-r2           跳过 R2 对象上传
  --help, -h          显示帮助信息
`);
}

function parseArgs(argv) {
  const opts = {
    from: '',
    config: 'wrangler.jsonc',
    remote: false,
    confirmRemote: false,
    dryRun: false,
    skipD1: false,
    skipR2: false,
    help: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') opts.help = true;
    else if (arg === '--from' && argv[i + 1]) opts.from = argv[++i];
    else if (arg === '--config' && argv[i + 1]) opts.config = argv[++i];
    else if (arg === '--remote') opts.remote = true;
    else if (arg === '--local') opts.remote = false;
    else if (arg === '--confirm-remote') opts.confirmRemote = true;
    else if (arg === '--dry-run') opts.dryRun = true;
    else if (arg === '--skip-d1') opts.skipD1 = true;
    else if (arg === '--skip-r2') opts.skipR2 = true;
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
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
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

function sha256File(filePath) {
  const buf = fs.readFileSync(filePath);
  const sha256 = createHash('sha256').update(buf).digest('hex');
  return { sha256, size: buf.byteLength };
}

function verifyManifest(fromDir) {
  const manifestPath = path.join(fromDir, 'manifest.json');
  if (!fs.existsSync(manifestPath)) {
    throw new Error(`找不到清单文件: ${manifestPath}`);
  }
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  if (!Array.isArray(manifest.entries) || manifest.entries.length === 0) {
    throw new Error('manifest.json 中缺少有效的 entries 校验列表');
  }

  const resolvedFrom = path.resolve(fromDir);
  for (const entry of manifest.entries) {
    if (typeof entry.path !== 'string' || entry.path.includes('..')) {
      throw new Error(`检测到不安全的备份条目路径: ${String(entry.path)}`);
    }
    const absEntry = path.resolve(resolvedFrom, entry.path);
    if (!absEntry.startsWith(resolvedFrom + path.sep)) {
      throw new Error(`路径越界: ${entry.path}`);
    }
    if (!fs.existsSync(absEntry)) {
      throw new Error(`备份文件缺失: ${entry.path}`);
    }
    const actual = sha256File(absEntry);
    if (actual.size !== entry.size || actual.sha256 !== entry.sha256) {
      throw new Error(
        `SHA-256 校验失败: ${entry.path} (期望 ${entry.sha256}/${entry.size}B，实际 ${actual.sha256}/${actual.size}B)`,
      );
    }
  }
  return manifest;
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help || !opts.from) {
    printHelp();
    process.exit(opts.help ? 0 : 1);
  }

  if (opts.remote && !opts.confirmRemote && !opts.dryRun) {
    throw new Error('安全保护：写入远端生产环境必须同时传入 --remote 与 --confirm-remote，或先运行 --dry-run 预检。');
  }

  const fromDir = path.resolve(opts.from);
  const { abs: configPath, dbName, bucketName } = readWranglerConfig(opts.config);
  const modeFlag = opts.remote ? '--remote' : '--local';

  console.log(`[restore] 备份目录: ${fromDir}`);
  console.log(`[restore] 目标环境: ${opts.remote ? '远端生产 (remote)' : '本地开发 (local)'} | D1: ${dbName} | R2: ${bucketName}`);

  // 1. Verify all SHA-256 hashes before modifying anything
  console.log('\n[1/3] 正在逐项校验 manifest.json SHA-256 完整性...');
  const manifest = verifyManifest(fromDir);
  const sqlEntry = manifest.entries.find((e) => e.kind === 'd1-sql' || e.path === 'backup.sql');
  const r2Entries = manifest.entries.filter((e) => e.kind === 'r2-object' && e.r2Key);
  console.log(`      校验通过！共验证 ${manifest.entries.length} 项文件 (D1 SQL: ${sqlEntry ? '有' : '无'}, R2 对象: ${r2Entries.length} 个)。`);

  if (opts.dryRun) {
    console.log('\n[DRY RUN] 校验全部通过，未对 D1 或 R2 执行任何写入操作。');
    console.log(`  - 计划导入 D1: ${opts.skipD1 ? '跳过' : sqlEntry?.path ?? '无'}`);
    console.log(`  - 计划上传 R2: ${opts.skipR2 ? '跳过' : `${r2Entries.length} 个对象到 ${bucketName}`}`);
    process.exit(0);
  }

  // 2. Restore D1
  if (!opts.skipD1 && sqlEntry) {
    const sqlPath = path.resolve(fromDir, sqlEntry.path);
    console.log('\n[2/3] 正在导入 D1 数据库...');
    runWrangler(['d1', 'execute', dbName, '--config', configPath, modeFlag, '--file', sqlPath]);
  } else {
    console.log('\n[2/3] 已跳过 D1 数据库恢复。');
  }

  // 3. Restore R2 objects
  if (!opts.skipR2 && r2Entries.length > 0) {
    console.log(`\n[3/3] 正在上传 ${r2Entries.length} 个 R2 对象到 ${bucketName}...`);
    let done = 0;
    for (const entry of r2Entries) {
      const localFile = path.resolve(fromDir, entry.path);
      runWrangler(
        ['r2', 'object', 'put', `${bucketName}/${entry.r2Key}`, '--config', configPath, modeFlag, '--file', localFile],
        { capture: true },
      );
      done += 1;
      if (done % 10 === 0 || done === r2Entries.length) {
        console.log(`      进度: ${done}/${r2Entries.length}`);
      }
    }
  } else {
    console.log('\n[3/3] 已跳过 R2 对象恢复。');
  }

  console.log('\n✅ 恢复执行完成！恢复后请按以下清单逐项核验：');
  console.log('   1. 确认目标 Worker 已配置与备份时一致的 SESSION_SECRET (wrangler secret put SESSION_SECRET)');
  console.log('   2. 验证管理后台登录 (/admin) 与公开图库/旅图页面加载');
  console.log('   3. 运行 node scripts/verify-cloudflare.mjs <你的站点域名> 完成全路由与安全头回归验收');
}

try {
  main();
} catch (err) {
  console.error(`\n❌ 恢复失败: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
}
