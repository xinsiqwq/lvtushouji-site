#!/usr/bin/env node
/**
 * Cloudflare Free-Tier Safe Full Restore CLI (SHA-256 Verify + D1 + R2)
 *
 * Usage:
 *   node scripts/restore-cloudflare.mjs --from backups/cf-backup-xxx [--config wrangler.jsonc] [--local|--remote --confirm-remote] [--dry-run]
 */

import { isSafeR2Key, readWranglerConfig, runWrangler, sha256File, snapshotKeys } from './backup-cloudflare.mjs';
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
    else throw new Error('未知参数或缺少参数值: ' + arg);
  }
  return opts;
}

export function verifyInventory(manifest, sqlKeys, files, skipR2) {
  if (manifest.skippedR2 === true && !skipR2) throw new Error('纯 SQL 备份不能全量恢复，请显式指定 --skip-r2');
  if (typeof manifest.skippedR2 !== 'boolean' || !Array.isArray(manifest.r2Keys)) {
    throw new Error('缺少 R2 清单或模式标识');
  }
  // SQL is authoritative for users/<owner>/ and inbox/<invite>/ as well as legacy keys.
  // Validate before clearing the expected file set for an explicit SQL-only restore.
  const expected = new Set(sqlKeys);
  if (sqlKeys.some((key) => !isSafeR2Key(key))) throw new Error('SQL 中存在不安全的 R2 路径');
  if (process.platform === 'win32' && new Set(sqlKeys.map((key) => key.toLowerCase())).size !== expected.size) {
    throw new Error('R2 对象在 Windows 上存在路径冲突');
  }
  function compare(keys, label) {
    if (keys.length !== expected.size || new Set(keys).size !== expected.size ||
        keys.some((key) => !isSafeR2Key(key) || !expected.has(key))) {
      throw new Error(label + ' 与 SQL 引用不一致，可能缺片、重复或包含额外对象');
    }
  }
  compare(manifest.r2Keys, 'manifest.r2Keys');
  if (manifest.skippedR2) expected.clear();
  const entries = [];
  let sqlCount = 0;
  for (const entry of manifest.entries) {
    if (entry.kind === 'd1-sql' && entry.path === 'backup.sql' && entry.r2Key === undefined) {
      sqlCount++;
    } else if (entry.kind === 'r2-object' && isSafeR2Key(entry.r2Key) && entry.path === 'r2/' + entry.r2Key) {
      entries.push(entry.r2Key);
    } else {
      throw new Error('不安全或不匹配的 r2Key / 条目路径: ' + entry.path);
    }
  }
  if (sqlCount !== 1) throw new Error('必须且只能包含一份 backup.sql');
  compare(entries, 'manifest.entries');
  compare(files, '本地 R2 文件');
}

function localKeys(dir, prefix = '') {
  if (!fs.lstatSync(dir).isDirectory()) throw new Error('无效的 R2 目录: ' + dir);
  const files = [];
  for (const item of fs.readdirSync(dir, { withFileTypes: true })) {
    const key = prefix + item.name;
    if (item.isDirectory()) files.push(...localKeys(path.join(dir, item.name), key + '/'));
    else if (item.isFile()) files.push(key);
    else throw new Error('备份目录含链接或特殊文件: ' + key);
  }
  return files;
}

export async function verifyManifest(fromDir, skipR2 = false) {
  const manifest = JSON.parse(fs.readFileSync(path.join(fromDir, 'manifest.json'), 'utf8'));
  if (!Array.isArray(manifest.entries)) throw new Error('缺少 entries 校验列表');
  const sqlFile = path.join(fromDir, 'backup.sql');
  if (!fs.lstatSync(sqlFile).isFile()) throw new Error('backup.sql 必须为普通文件');
  const dir = path.join(fromDir, 'r2');
  const files = fs.existsSync(dir) ? localKeys(dir) : [];
  verifyInventory(manifest, await snapshotKeys(sqlFile), files, skipR2);
  for (const entry of manifest.entries) {
    const actual = sha256File(path.join(fromDir, entry.path));
    if (actual.size !== entry.size || actual.sha256 !== entry.sha256) {
      throw new Error('SHA-256 校验失败: ' + entry.path);
    }
  }
  return manifest;
}


async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help || !opts.from) {
    printHelp();
    process.exit(opts.help ? 0 : 1);
  }

  if (opts.skipR2 && opts.skipD1) throw new Error('不能同时跳过 D1 和 R2');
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
  const manifest = await verifyManifest(fromDir, opts.skipR2);
  if (manifest.skippedR2) console.log('      纯 SQL 备份，仅验证 D1 与引用清单，不含 R2 文件。');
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
    const query = "SELECT name FROM sqlite_schema WHERE type='table' AND name NOT GLOB 'sqlite_*' AND name NOT GLOB '_cf_*' LIMIT 1";
    const result = JSON.parse(runWrangler(
      ['d1', 'execute', dbName, '--config', configPath, modeFlag, '--json', '--command', query],
      { capture: true },
    ));
    if (result.length !== 1 || !result[0]?.success || !Array.isArray(result[0].results)) {
      throw new Error('无法确认目标 D1 是否为空，已停止恢复');
    }
    if (result[0].results.length) throw new Error('目标 D1 非空，请先创建空数据库再恢复');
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

  console.log(`\n✅ ${opts.skipR2 ? '仅 D1 恢复完成' : opts.skipD1 ? '仅 R2 恢复完成' : '恢复执行完成'}！恢复后请按以下清单逐项核验：`);
  console.log('   1. 确认目标 Worker 已配置与备份时一致的 SESSION_SECRET (wrangler secret put SESSION_SECRET)');
  console.log('   2. 验证管理后台登录 (/admin) 与公开图库/旅图页面加载');
  console.log('   3. 核验字体、沙暴脚本的响应类型和站点安全头');
}

if (import.meta.main) main().catch((err) => {
  console.error(`\n❌ 恢复失败: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
