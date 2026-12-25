#!/usr/bin/env node
/**
 * One-Click Google Drive OAuth2 & Cloudflare Worker Secrets Setup Wizard.
 *
 * Zero external dependencies — runs on Node.js 18+ across Windows / macOS / Linux.
 *
 * Usage:
 *   node scripts/setup-gdrive-secrets.mjs [options]
 *
 * Options:
 *   --json <path>            Path to Google Cloud downloaded client_secret_*.json
 *   --client-id <id>         Explicit OAuth 2.0 Client ID
 *   --client-secret <secret> Explicit OAuth 2.0 Client Secret
 *   --folder <url-or-id>     Target Google Drive upload folder URL or ID
 *   --write-mode <mode>      auto | oauth2 | service_account (default: oauth2)
 *   --dev-vars [path]        Update local .dev.vars file (preserving existing keys)
 *   --prod                   Push secrets to Cloudflare via `wrangler secret bulk`
 *   --config <path>          Wrangler config file (default: wrangler.production.jsonc if present, else wrangler.jsonc)
 *   --port <number>          Local loopback callback port (default: 0 = ephemeral)
 *   --no-browser             Print OAuth URL without trying to auto-open browser
 *   --dry-run                Validate inputs and preview actions without writing files or pushing secrets
 *   -h, --help               Show this help message
 */

import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import process from 'node:process';
import readline from 'node:readline/promises';
import { fileURLToPath } from 'node:url';

const GOOGLE_AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const DRIVE_FILES_API = 'https://www.googleapis.com/drive/v3/files';
const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive';
const GDRIVE_FOLDER_MIME = 'application/vnd.google-apps.folder';
const GDRIVE_ID_RE = /^[A-Za-z0-9_-]{8,128}$/;
const VALID_WRITE_MODES = new Set(['auto', 'oauth2', 'service_account']);

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(SCRIPT_DIR, '..');

export function maskSecret(val) {
  const trimmed = String(val ?? '').trim();
  if (!trimmed) return '';
  if (trimmed.length >= 12) {
    return `${trimmed.slice(0, 4)}***${trimmed.slice(-4)}`;
  }
  if (trimmed.length >= 4) {
    return `***${trimmed.slice(-2)}`;
  }
  return '***';
}

export function extractFolderId(raw) {
  const trimmed = String(raw ?? '').trim();
  if (!trimmed) return '';
  const foldersMatch = trimmed.match(/\/folders\/([A-Za-z0-9_-]{8,128})/);
  if (foldersMatch?.[1]) return foldersMatch[1];
  const openIdMatch = trimmed.match(/[?&]id=([A-Za-z0-9_-]{8,128})/);
  if (openIdMatch?.[1]) return openIdMatch[1];
  return trimmed;
}

export function parseGoogleOAuthJson(rawText) {
  const text = String(rawText ?? '').trim();
  if (!text) {
    throw new Error('OAuth 客户端凭据 JSON 内容为空。');
  }
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error('JSON 解析失败，请确认提供的是完整的 Google Cloud client_secret_*.json 文件。');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('JSON 顶层结构必须为对象。');
  }
  if (
    parsed.type === 'service_account' ||
    (typeof parsed.private_key === 'string' &&
      typeof parsed.client_email === 'string' &&
      !parsed.installed &&
      !parsed.web &&
      !parsed.client_secret)
  ) {
    throw new Error(
      '检测到这是 Google 服务账号（Service Account）密钥 JSON，而不是 OAuth 2.0 客户端凭据 JSON。个人谷歌云盘写入需要创建「桌面应用 / Web 应用」类型的 OAuth 2.0 客户端 ID。',
    );
  }

  const section =
    parsed.installed && typeof parsed.installed === 'object'
      ? parsed.installed
      : parsed.web && typeof parsed.web === 'object'
        ? parsed.web
        : parsed;

  const clientId = String(section.client_id ?? section.clientId ?? '').trim();
  const clientSecret = String(section.client_secret ?? section.clientSecret ?? '').trim();
  if (!clientId || !clientSecret) {
    throw new Error('JSON 中缺少 client_id 或 client_secret 字段。');
  }

  const rawUris = Array.isArray(section.redirect_uris)
    ? section.redirect_uris
    : Array.isArray(section.redirectUris)
      ? section.redirectUris
      : [];
  const redirectUris = rawUris
    .filter((u) => typeof u === 'string' && u.trim())
    .map((u) => u.trim());

  const clientKind = parsed.installed ? 'installed' : parsed.web ? 'web' : 'flat';
  return { clientId, clientSecret, redirectUris, clientKind };
}

export function parseCliArgs(argv) {
  const opts = {
    jsonPath: '',
    clientId: '',
    clientSecret: '',
    folder: '',
    writeMode: 'oauth2',
    devVars: false,
    devVarsPath: path.join(PROJECT_ROOT, '.dev.vars'),
    prod: false,
    configPath: '',
    port: 0,
    noBrowser: false,
    dryRun: false,
    help: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help') {
      opts.help = true;
    } else if (arg === '--json' && argv[i + 1]) {
      opts.jsonPath = argv[++i];
    } else if (arg.startsWith('--json=')) {
      opts.jsonPath = arg.slice('--json='.length);
    } else if (arg === '--client-id' && argv[i + 1]) {
      opts.clientId = argv[++i];
    } else if (arg.startsWith('--client-id=')) {
      opts.clientId = arg.slice('--client-id='.length);
    } else if (arg === '--client-secret' && argv[i + 1]) {
      opts.clientSecret = argv[++i];
    } else if (arg.startsWith('--client-secret=')) {
      opts.clientSecret = arg.slice('--client-secret='.length);
    } else if (arg === '--folder' && argv[i + 1]) {
      opts.folder = argv[++i];
    } else if (arg.startsWith('--folder=')) {
      opts.folder = arg.slice('--folder='.length);
    } else if (arg === '--write-mode' && argv[i + 1]) {
      opts.writeMode = argv[++i];
    } else if (arg.startsWith('--write-mode=')) {
      opts.writeMode = arg.slice('--write-mode='.length);
    } else if (arg === '--dev-vars') {
      opts.devVars = true;
      const next = argv[i + 1];
      if (next && !next.startsWith('-')) {
        opts.devVarsPath = path.resolve(next);
        i += 1;
      }
    } else if (arg.startsWith('--dev-vars=')) {
      opts.devVars = true;
      const customPath = arg.slice('--dev-vars='.length).trim();
      if (customPath) {
        opts.devVarsPath = path.resolve(customPath);
      }
    } else if (arg === '--prod') {
      opts.prod = true;
    } else if (arg === '--config' && argv[i + 1]) {
      opts.configPath = argv[++i];
    } else if (arg.startsWith('--config=')) {
      opts.configPath = arg.slice('--config='.length);
    } else if (arg === '--port' && argv[i + 1]) {
      opts.port = Number(argv[++i]);
    } else if (arg.startsWith('--port=')) {
      opts.port = Number(arg.slice('--port='.length));
    } else if (arg === '--no-browser') {
      opts.noBrowser = true;
    } else if (arg === '--dry-run') {
      opts.dryRun = true;
    } else {
      throw new Error(`未知参数：${arg}（使用 --help 查看全部选项）`);
    }
  }

  if (!VALID_WRITE_MODES.has(opts.writeMode)) {
    throw new Error(`无效的 --write-mode 值：${opts.writeMode}（仅支持 auto / oauth2 / service_account）`);
  }
  if (!Number.isInteger(opts.port) || opts.port < 0 || opts.port > 65535) {
    throw new Error(`无效的 --port 端口号：${opts.port}`);
  }
  return opts;
}

function stripOuterQuotes(value) {
  const trimmed = String(value ?? '').trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

function formatDotEnvValue(raw) {
  const str = String(raw ?? '').replace(/\r?\n/g, '');
  if (/[\s#"'`]/.test(str)) {
    return JSON.stringify(str);
  }
  return str;
}

/**
 * Updates/inserts keys into an existing .dev.vars file while preserving
 * every unrelated key, comment, blank line, and original line ending style.
 */
export function mergeDevVarsContent(existingContent, updates) {
  const eol = existingContent.includes('\r\n') ? '\r\n' : '\n';
  const entries = Object.entries(updates).filter(([, value]) => String(value ?? '').trim() !== '');
  if (entries.length === 0) return existingContent;

  const updateMap = new Map(entries.map(([k, v]) => [k, formatDotEnvValue(v)]));
  const replacedKeys = new Set();

  const lines = existingContent ? existingContent.split(/\r?\n/) : [];
  if (lines.length > 0 && lines[lines.length - 1] === '') {
    lines.pop();
  }

  const nextLines = lines.map((line) => {
    const match = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=/.exec(line);
    if (!match) return line;
    const key = match[1];
    if (!updateMap.has(key)) return line;
    replacedKeys.add(key);
    return `${key}=${updateMap.get(key)}`;
  });

  const missingEntries = entries.filter(([key]) => !replacedKeys.has(key));
  if (missingEntries.length > 0) {
    if (nextLines.length > 0 && nextLines[nextLines.length - 1] !== '') {
      nextLines.push('');
    }
    const hasHeader = nextLines.some((l) => l.includes('Google Drive Vault OAuth2'));
    if (!hasHeader) {
      nextLines.push('# Google Drive Vault OAuth2 (configured by scripts/setup-gdrive-secrets.mjs)');
    }
    for (const [key, val] of missingEntries) {
      nextLines.push(`${key}=${formatDotEnvValue(val)}`);
    }
  }

  return `${nextLines.join(eol)}${eol}`;
}

function resolveDefaultWranglerConfig(explicitConfig) {
  if (explicitConfig) {
    return path.resolve(explicitConfig);
  }
  const prodConfig = path.join(PROJECT_ROOT, 'wrangler.production.jsonc');
  if (fs.existsSync(prodConfig)) {
    return prodConfig;
  }
  return path.join(PROJECT_ROOT, 'wrangler.jsonc');
}

function openBrowserUrl(url) {
  try {
    let child;
    if (process.platform === 'win32') {
      // rundll32 passes URL directly without cmd.exe shell parsing of '&'
      child = spawn('rundll32.exe', ['url.dll,FileProtocolHandler', url], {
        stdio: 'ignore',
        detached: true,
        windowsHide: true,
      });
    } else if (process.platform === 'darwin') {
      child = spawn('open', [url], { stdio: 'ignore', detached: true });
    } else {
      child = spawn('xdg-open', [url], { stdio: 'ignore', detached: true });
    }
    child.on('error', () => {});
    child.unref();
    return true;
  } catch {
    return false;
  }
}

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function renderCallbackPage(ok, title, detail) {
  const accent = ok ? '#059669' : '#dc2626';
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>${escapeHtml(title)}</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; background: #0f172a; color: #e2e8f0; display: flex; align-items: center; justify-content: center; min-height: 100vh; margin: 0; }
    .card { max-width: 480px; background: #1e293b; border: 1px solid #334155; border-radius: 16px; padding: 28px; box-shadow: 0 20px 50px rgba(0,0,0,0.45); }
    h1 { margin: 0 0 12px; font-size: 20px; color: ${accent}; }
    p { margin: 0; line-height: 1.6; color: #cbd5e1; font-size: 14px; }
  </style>
</head>
<body>
  <div class="card">
    <h1>${escapeHtml(title)}</h1>
    <p>${escapeHtml(detail)}</p>
  </div>
</body>
</html>`;
}

async function startLoopbackCallbackServer(preferredPort, expectedState) {
  let resolveCode;
  let rejectCode;
  const codePromise = new Promise((resolve, reject) => {
    resolveCode = resolve;
    rejectCode = reject;
  });

  let settled = false;
  const server = http.createServer((req, res) => {
    const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
    if (reqUrl.pathname !== '/callback') {
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
      res.end('Not Found');
      return;
    }

    const err = reqUrl.searchParams.get('error');
    const state = reqUrl.searchParams.get('state');
    const code = reqUrl.searchParams.get('code');

    if (err) {
      res.writeHead(400, { 'content-type': 'text/html; charset=utf-8' });
      res.end(
        renderCallbackPage(
          false,
          'Google 授权未完成',
          `Google 返回错误：${err}。请关闭此页面并返回终端重试。`,
        ),
      );
      if (!settled) {
        settled = true;
        rejectCode(new Error(`Google 授权被拒绝或取消（error=${err}）`));
      }
      return;
    }

    if (!state || state !== expectedState) {
      res.writeHead(400, { 'content-type': 'text/html; charset=utf-8' });
      res.end(
        renderCallbackPage(
          false,
          '授权状态校验失败',
          '回调 state 参数与本次会话不匹配，为保证安全已拒绝本次回调。',
        ),
      );
      return;
    }

    if (!code) {
      res.writeHead(400, { 'content-type': 'text/html; charset=utf-8' });
      res.end(renderCallbackPage(false, '缺少授权码', '回调 URL 中未包含 code 参数。'));
      return;
    }

    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(
      renderCallbackPage(
        true,
        'Google Drive 授权成功',
        '授权码已安全回传至本地 CLI 向导，您现在可以关闭此标签页并返回终端继续。',
      ),
    );
    if (!settled) {
      settled = true;
      resolveCode(code.trim());
    }
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(preferredPort, '127.0.0.1', () => {
      server.off('error', reject);
      resolve();
    });
  });

  const address = server.address();
  const actualPort = typeof address === 'object' && address ? address.port : preferredPort;
  const redirectUri = `http://127.0.0.1:${actualPort}/callback`;

  return {
    redirectUri,
    port: actualPort,
    waitForCode(timeoutMs = 5 * 60_000) {
      let timer;
      const timeoutPromise = new Promise((_, reject) => {
        timer = setTimeout(() => {
          reject(new Error('等待浏览器 Google OAuth 回调超时（5 分钟），请重新运行向导。'));
        }, timeoutMs);
      });
      return Promise.race([codePromise, timeoutPromise]).finally(() => {
        clearTimeout(timer);
      });
    },
    close() {
      return new Promise((resolve) => server.close(() => resolve()));
    },
  };
}

async function exchangeCodeForTokens({ clientId, clientSecret, code, redirectUri }) {
  const form = new URLSearchParams({
    grant_type: 'authorization_code',
    client_id: clientId,
    client_secret: clientSecret,
    code,
    redirect_uri: redirectUri,
  });

  const res = await fetch(GOOGLE_TOKEN_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: form.toString(),
  });
  const json = await res.json().catch(() => null);
  if (!res.ok) {
    const codeName = json?.error || `HTTP_${res.status}`;
    const desc = json?.error_description ? ` (${json.error_description})` : '';
    throw new Error(`向 Google 兑换 Refresh Token 失败：${codeName}${desc}`);
  }
  const refreshToken = typeof json?.refresh_token === 'string' ? json.refresh_token.trim() : '';
  const accessToken = typeof json?.access_token === 'string' ? json.access_token.trim() : '';
  if (!refreshToken) {
    throw new Error(
      'Google 未返回 refresh_token。请确保在 Google 账号第三方权限页撤销该应用旧授权后重试（向导已携带 prompt=consent&access_type=offline）。',
    );
  }
  return { refreshToken, accessToken, scope: String(json?.scope ?? '') };
}

async function verifyDriveFolderMetadata(accessToken, folderId) {
  const url = `${DRIVE_FILES_API}/${encodeURIComponent(folderId)}?fields=id,name,mimeType,trashed,driveId,capabilities(canAddChildren)&supportsAllDrives=true`;
  const res = await fetch(url, {
    method: 'GET',
    headers: { authorization: `Bearer ${accessToken}` },
  });
  if (!res.ok) {
    return {
      ok: false,
      error: `查询目标文件夹元数据失败（HTTP ${res.status}），请确认该 Google 账号有权访问此目录。`,
    };
  }
  const meta = await res.json().catch(() => null);
  if (!meta || typeof meta.id !== 'string') {
    return { ok: false, error: 'Google Drive 返回的文件夹元数据格式异常。' };
  }
  if (meta.trashed === true) {
    return { ok: false, error: `目录「${meta.name || folderId}」位于回收站中，请恢复或更换目录。` };
  }
  if (meta.mimeType !== GDRIVE_FOLDER_MIME) {
    return { ok: false, error: `目标 ID (${folderId}) 指向的是文件而非文件夹。` };
  }
  const canAddChildren = meta.capabilities?.canAddChildren === true;
  return {
    ok: canAddChildren,
    folderId: meta.id,
    folderName: meta.name || folderId,
    driveKind: meta.driveId ? 'shared_drive' : 'my_drive',
    canAddChildren,
    error: canAddChildren ? null : '当前 Google 账号对该目录缺少写入权限（canAddChildren=false）。',
  };
}

async function pushSecretsViaWrangler(configPath, secretsPayload) {
  const localWranglerJs = path.join(PROJECT_ROOT, 'node_modules', 'wrangler', 'bin', 'wrangler.js');
  const hasLocalWrangler = fs.existsSync(localWranglerJs);

  const cmd = hasLocalWrangler
    ? process.execPath
    : process.platform === 'win32'
      ? 'npx.cmd'
      : 'npx';
  const args = hasLocalWrangler
    ? [localWranglerJs, 'secret', 'bulk', '-c', configPath]
    : ['wrangler', 'secret', 'bulk', '-c', configPath];

  const payloadJson = JSON.stringify(secretsPayload);

  await new Promise((resolve, reject) => {
    const child = spawn(cmd, args, {
      cwd: PROJECT_ROOT,
      stdio: ['pipe', 'inherit', 'inherit'],
    });
    child.on('error', reject);
    child.on('close', (exitCode) => {
      if (exitCode === 0) {
        resolve();
      } else {
        reject(new Error(`wrangler secret bulk 执行失败（退出码 ${exitCode}）`));
      }
    });
    child.stdin.write(payloadJson, 'utf8');
    child.stdin.end();
  });
}

function printHelp() {
  console.log(`
Google Drive 文件密匣一键 OAuth2 & Secrets 配置向导
==================================================

用法：
  node scripts/setup-gdrive-secrets.mjs [选项]

常用选项：
  --json <path>            指定 Google Cloud 下载的 client_secret_*.json 路径
  --client-id <id>         直接传入 OAuth Client ID
  --client-secret <secret> 直接传入 OAuth Client Secret
  --folder <url-or-id>     目标谷歌云盘上传目录链接或文件夹 ID
  --write-mode <mode>      写入模式：auto | oauth2 | service_account（默认 oauth2）
  --dev-vars [path]        安全更新本地 .dev.vars（默认保留所有已有键与注释）
  --prod                   通过 wrangler secret bulk 推送至 Cloudflare 生产 Worker
  --config <path>          指定 Wrangler 配置文件（默认优先 wrangler.production.jsonc）
  --port <number>          固定本机回环回调端口（默认 0 自动分配空闲端口）
  --no-browser             仅打印授权链接，不尝试自动拉起浏览器
  --dry-run                演练模式：校验配置并预览写入/推送计划，不做任何修改
  -h, --help               显示本帮助信息

示例：
  node scripts/setup-gdrive-secrets.mjs --json ./client_secret.json --folder https://drive.google.com/drive/folders/1Abc... --dev-vars
  node scripts/setup-gdrive-secrets.mjs --json ./client_secret.json --prod --config wrangler.production.jsonc
`);
}

async function promptLine(rl, question, defaultValue = '') {
  const suffix = defaultValue ? ` [默认: ${defaultValue}]` : '';
  const answer = await rl.question(`${question}${suffix}: `);
  return answer.trim() || defaultValue;
}

async function promptYesNo(rl, question, defaultYes = true) {
  const hint = defaultYes ? 'Y/n' : 'y/N';
  const answer = (await rl.question(`${question} (${hint}): `)).trim().toLowerCase();
  if (!answer) return defaultYes;
  return answer === 'y' || answer === 'yes';
}

async function main() {
  const opts = parseCliArgs(process.argv.slice(2));
  if (opts.help) {
    printHelp();
    return;
  }

  const interactive = Boolean(process.stdin.isTTY && !opts.dryRun);
  const rl = interactive ? readline.createInterface({ input: process.stdin, output: process.stdout }) : null;

  try {
    console.log('\n=== 文件密匣 Google Drive OAuth2 一键凭据配置向导 ===\n');

    let clientId = opts.clientId.trim();
    let clientSecret = opts.clientSecret.trim();
    let clientKind = 'flat';

    if (!clientId || !clientSecret) {
      let jsonPath = stripOuterQuotes(opts.jsonPath);
      if (!jsonPath && rl) {
        const input = await promptLine(
          rl,
          '请输入 Google Cloud client_secret_*.json 文件路径（可直接拖入文件，或留空手动输入 Client ID/Secret）',
        );
        jsonPath = stripOuterQuotes(input);
      }

      if (jsonPath) {
        let rawJson = '';
        if (jsonPath.startsWith('{')) {
          rawJson = jsonPath;
        } else {
          const resolvedJsonPath = path.resolve(jsonPath);
          if (!fs.existsSync(resolvedJsonPath)) {
            throw new Error(`未找到 OAuth 凭据文件：${resolvedJsonPath}`);
          }
          rawJson = fs.readFileSync(resolvedJsonPath, 'utf8');
        }
        const parsed = parseGoogleOAuthJson(rawJson);
        clientId = clientId || parsed.clientId;
        clientSecret = clientSecret || parsed.clientSecret;
        clientKind = parsed.clientKind;
        console.log(
          `[OK] 已解析 Google OAuth 客户端凭据（类型：${clientKind}，Client ID：${maskSecret(clientId)}）`,
        );
      } else if (rl) {
        clientId = clientId || (await promptLine(rl, '请输入 OAuth 2.0 Client ID'));
        clientSecret = clientSecret || (await promptLine(rl, '请输入 OAuth 2.0 Client Secret'));
      }
    }

    if (!clientId || !clientSecret) {
      throw new Error('缺少 OAuth Client ID 或 Client Secret（可通过 --json 或 --client-id/--client-secret 提供）。');
    }

    let rawFolder = opts.folder.trim();
    if (!rawFolder && rl) {
      rawFolder = await promptLine(
        rl,
        '请输入目标谷歌云盘上传目录链接或文件夹 ID（可留空稍后在后台整理台配置）',
      );
    }
    const folderId = extractFolderId(rawFolder);
    if (folderId && !GDRIVE_ID_RE.test(folderId)) {
      throw new Error(`目标文件夹 ID 格式无效：${folderId}`);
    }
    if (folderId) {
      console.log(`[OK] 目标上传目录 ID：${folderId}`);
    }

    const configPath = resolveDefaultWranglerConfig(opts.configPath);
    const shouldPushProd = opts.prod || Boolean(opts.configPath);

    if (opts.dryRun) {
      const previewPort = opts.port || 43123;
      const previewRedirect = `http://127.0.0.1:${previewPort}/callback`;
      const previewUrl = new URL(GOOGLE_AUTH_URL);
      previewUrl.searchParams.set('client_id', clientId);
      previewUrl.searchParams.set('redirect_uri', previewRedirect);
      previewUrl.searchParams.set('response_type', 'code');
      previewUrl.searchParams.set('scope', DRIVE_SCOPE);
      previewUrl.searchParams.set('access_type', 'offline');
      previewUrl.searchParams.set('prompt', 'consent');

      console.log('\n[DRY-RUN] 演练模式：不启动浏览器授权、不修改文件、不推送远端 Secret。');
      console.log(`  - Client ID       : ${maskSecret(clientId)}`);
      console.log(`  - Client Secret   : ${maskSecret(clientSecret)}`);
      console.log(`  - Write Mode      : ${opts.writeMode}`);
      console.log(`  - Upload Folder   : ${folderId || '(未指定)'}`);
      console.log(`  - OAuth Redirect  : ${previewRedirect}`);
      console.log(`  - OAuth Auth URL  : ${previewUrl.toString()}`);
      console.log(
        `  - 更新 .dev.vars  : ${opts.devVars ? `是 -> ${opts.devVarsPath}` : '否（加 --dev-vars 开启）'}`,
      );
      console.log(
        `  - 推送 Wrangler   : ${shouldPushProd ? `是 -> ${configPath}` : '否（加 --prod 开启）'}`,
      );
      return;
    }

    const state = crypto.randomBytes(16).toString('hex');
    const callbackServer = await startLoopbackCallbackServer(opts.port, state);

    let authCode = '';
    try {
      const authUrl = new URL(GOOGLE_AUTH_URL);
      authUrl.searchParams.set('client_id', clientId);
      authUrl.searchParams.set('redirect_uri', callbackServer.redirectUri);
      authUrl.searchParams.set('response_type', 'code');
      authUrl.searchParams.set('scope', DRIVE_SCOPE);
      authUrl.searchParams.set('access_type', 'offline');
      authUrl.searchParams.set('prompt', 'consent');
      authUrl.searchParams.set('include_granted_scopes', 'true');
      authUrl.searchParams.set('state', state);

      console.log(`\n[步骤 1/3] 已启动本地回环回调服务：${callbackServer.redirectUri}`);
      if (clientKind === 'web') {
        console.log(
          `[提示] 当前 JSON 属于 Web 应用客户端，请确保在 Google Cloud Console 已将 ${callbackServer.redirectUri} 加入「已获授权的重定向 URI」（推荐使用「桌面应用」类型以支持任意 127.0.0.1 端口）。`,
        );
      }
      console.log('\n请在浏览器中完成 Google 账号授权：\n');
      console.log(`  ${authUrl.toString()}\n`);

      if (!opts.noBrowser) {
        const opened = openBrowserUrl(authUrl.toString());
        if (opened) {
          console.log('[信息] 已尝试自动打开系统默认浏览器，正在等待授权回调...');
        } else {
          console.log('[信息] 未能自动拉起浏览器，请手动复制上方链接到浏览器打开。');
        }
      } else {
        console.log('[信息] 已指定 --no-browser，请手动复制上方链接到浏览器打开。');
      }

      authCode = await callbackServer.waitForCode();
    } finally {
      await callbackServer.close();
    }

    console.log('\n[步骤 2/3] 已收到授权码，正在向 Google 兑换 Refresh Token...');
    const tokens = await exchangeCodeForTokens({
      clientId,
      clientSecret,
      code: authCode,
      redirectUri: callbackServer.redirectUri,
    });
    console.log(`[OK] Refresh Token 获取成功（脱敏预览：${maskSecret(tokens.refreshToken)}）`);

    if (folderId && tokens.accessToken) {
      console.log('\n[校验] 正在检测目标谷歌云盘上传目录权限...');
      const check = await verifyDriveFolderMetadata(tokens.accessToken, folderId);
      if (check.ok) {
        const kindLabel = check.driveKind === 'shared_drive' ? '共享云端硬盘' : '个人我的云端硬盘';
        console.log(
          `[OK] 目录校验通过：「${check.folderName}」（${kindLabel}，可写入子文件）`,
        );
      } else {
        console.warn(`[警告] ${check.error}`);
      }
    }

    const secretBundle = {
      GDRIVE_OAUTH_CLIENT_ID: clientId,
      GDRIVE_OAUTH_CLIENT_SECRET: clientSecret,
      GDRIVE_OAUTH_REFRESH_TOKEN: tokens.refreshToken,
      GDRIVE_WRITE_MODE: opts.writeMode,
      ...(folderId ? { GDRIVE_UPLOAD_FOLDER_ID: folderId } : {}),
    };

    console.log('\n[步骤 3/3] 写入本地与远端配置');

    let writeDevVars = opts.devVars;
    if (!writeDevVars && rl) {
      writeDevVars = await promptYesNo(
        rl,
        `是否将配置安全写入本地 ${path.relative(PROJECT_ROOT, opts.devVarsPath) || '.dev.vars'}（自动保留已有其他变量）？`,
        true,
      );
    }

    if (writeDevVars) {
      const existing = fs.existsSync(opts.devVarsPath)
        ? fs.readFileSync(opts.devVarsPath, 'utf8')
        : '';
      const updated = mergeDevVarsContent(existing, secretBundle);
      fs.writeFileSync(opts.devVarsPath, updated, { encoding: 'utf8', mode: 0o600 });
      console.log(`[OK] 已更新 ${opts.devVarsPath}（共写入 ${Object.keys(secretBundle).length} 个变量，其余变量原样保留）`);
    }

    let pushProd = shouldPushProd;
    if (!pushProd && rl) {
      pushProd = await promptYesNo(
        rl,
        `是否立即通过 wrangler secret bulk 推送至 Cloudflare Worker（配置：${path.basename(configPath)}）？`,
        false,
      );
    }

    if (pushProd) {
      if (!fs.existsSync(configPath)) {
        throw new Error(`未找到 Wrangler 配置文件：${configPath}`);
      }
      console.log(`[信息] 正在通过 stdin 向 wrangler secret bulk (-c ${path.basename(configPath)}) 推送凭据...`);
      await pushSecretsViaWrangler(configPath, secretBundle);
      console.log('[OK] Cloudflare Worker Secrets 推送完成！');
    }

    console.log('\n=== 配置完成 ===');
    console.log('您现在可以在「后台管理 → 文件密匣 → 存储与凭据」点击「自检连接」验证写入探针。');
  } finally {
    rl?.close();
  }
}

const isDirectExecution =
  Boolean(process.argv[1]) &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isDirectExecution) {
  main().catch((err) => {
    console.error(`\n[错误] ${err instanceof Error ? err.message : String(err)}`);
    process.exitCode = 1;
  });
}
