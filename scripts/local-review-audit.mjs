#!/usr/bin/env node
/**
 * 旅途手记 · 本地上线前审核快速巡检脚本
 *
 * 针对本地运行的预览 / 开发服务器（默认 http://127.0.0.1:4173）执行非破坏性健康检查：
 * - 所有核心 SPA 页面与静态重资产（字体、Stellarium WASM、行星纹理、沙暴行动打包产物）
 * - 核心公开 API（/api/library + ETag 304、/api/security/auth、/api/atlas/config、/api/projects）
 * - 鉴权边界 fail-closed 验证（未登录管理接口 401、无效初始化口令 403、缺失文件 404）
 * - 安全响应头检查（CSP、X-Content-Type-Options、X-Frame-Options）
 */

import assert from 'node:assert/strict';

function parseArgs(argv) {
  let origin = 'http://127.0.0.1:4173';
  let json = false;
  let mode = 'preview';
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--json') {
      json = true;
    } else if (arg === '--origin' && argv[i + 1]) {
      origin = argv[++i];
    } else if (arg.startsWith('--origin=')) {
      origin = arg.slice('--origin='.length);
    } else if (arg === '--mode' && argv[i + 1]) {
      mode = argv[++i];
    } else if (arg.startsWith('--mode=')) {
      mode = arg.slice('--mode='.length);
    }
  }
  return {
    origin: origin.replace(/\/+$/, ''),
    json,
    mode: mode === 'dev' ? 'dev' : 'preview',
  };
}

async function fetchChecked(url, init = {}, attempts = 3) {
  let lastError;
  for (let i = 0; i < attempts; i += 1) {
    try {
      return await fetch(url, { signal: AbortSignal.timeout(15_000), ...init });
    } catch (err) {
      lastError = err;
      if (i + 1 < attempts) {
        await new Promise((resolve) => setTimeout(resolve, 400));
      }
    }
  }
  throw lastError;
}

const PAGE_ROUTES = [
  '/',
  '/atlas',
  '/gallery',
  '/observatory',
  '/projects',
  '/toolkit',
  '/arcade',
  '/arcade/arena',
  '/vault',
  '/explore/uranus',
  '/account',
  '/admin',
];

const ASSET_ROUTES = [
  '/sandstorm/',
  '/fonts/fonts.css',
  '/stellarium/vendor/stellarium-web-engine.wasm',
  '/cosmos/planets/earth-day.webp',
];

async function runAudit(origin, mode) {
  const checks = [];
  const summary = {
    origin,
    mode,
    journeys: 0,
    media: 0,
    projects: 0,
    adminConfigured: false,
    tiandituConfigured: false,
    sandstormBundled: false,
  };

  for (const route of PAGE_ROUTES) {
    const res = await fetchChecked(`${origin}${route}`);
    assert.equal(res.status, 200, `页面 ${route} 返回状态 ${res.status}，期望 200`);
    const body = await res.text();
    assert.match(body, /<div\s+id=["']root["']\s*>/i, `页面 ${route} 缺少前端挂载节点 #root`);

    if (route === '/' && mode === 'preview') {
      assert.equal(res.headers.get('x-content-type-options'), 'nosniff', '/ 缺少 nosniff 头');
      assert.equal(res.headers.get('x-frame-options'), 'SAMEORIGIN', '/ 缺少 X-Frame-Options: SAMEORIGIN');
      assert.ok(res.headers.get('content-security-policy'), '/ 缺少 Content-Security-Policy 头');
    }
    checks.push({ group: 'page', path: route, status: res.status });
  }

  const assets = [...ASSET_ROUTES];
  for (const route of assets) {
    const res = await fetchChecked(`${origin}${route}`);
    assert.equal(res.status, 200, `静态资产 ${route} 返回状态 ${res.status}，期望 200`);
    if (route === '/sandstorm/') {
      const html = await res.text();
      const bundles = [...html.matchAll(/<script\b[^>]*\bsrc=["']((?:\.\/|\/sandstorm\/)?bundle-(lib|app)\.[a-f0-9]+\.js)["']/gi)];
      if (mode === 'preview' || bundles.length) {
        for (const kind of ['lib', 'app']) {
          const src = bundles.find((match) => match[2] === kind)?.[1];
          assert.ok(src, '缺少 bundle-' + kind + ' 脚本');
          const url = new URL(src, res.url);
          const script = await fetchChecked(url, { redirect: 'manual' });
          assert.equal(script.status, 200, url.pathname + ' 加载失败');
          assert.match(script.headers.get('content-type') ?? '', /javascript/i, url.pathname + ' 非 JavaScript');
          assert.ok((await script.arrayBuffer()).byteLength, url.pathname + ' 为空');
          checks.push({ group: 'asset', path: url.pathname, status: script.status });
        }
        summary.sandstormBundled = true;
      }
    } else if (route === '/fonts/fonts.css') {
      const css = await res.text();
      for (const stem of ['inter-400', 'noto-sans-sc-400-core']) {
        const href = css.match(new RegExp('/fonts/' + stem + '\\.[a-f0-9]{8}\\.woff2'))?.[0];
        assert.ok(href, '未找到哈希字体 ' + stem);
        assets.push(href);
      }
    } else {
      const buf = await res.arrayBuffer();
      assert.ok(buf.byteLength > 0, '静态资产为空 ' + route);
      if (route.endsWith('.woff2')) assert.equal(Buffer.from(buf, 0, 4).toString(), 'wOF2', route);
    }
    checks.push({ group: 'asset', path: route, status: res.status });
  }

  // /api/library + ETag 304
  const libraryRes = await fetchChecked(`${origin}/api/library`);
  assert.equal(libraryRes.status, 200, `/api/library 返回状态 ${libraryRes.status}`);
  assert.equal(libraryRes.headers.get('x-content-type-options'), 'nosniff', '/api/library 缺少 nosniff');
  assert.ok(libraryRes.headers.get('content-security-policy'), '/api/library 缺少 CSP');
  const etag = libraryRes.headers.get('etag');
  assert.ok(etag, '/api/library 缺少 ETag');
  const libraryBody = await libraryRes.json();
  assert.equal(libraryBody.access?.role, 'visitor', '/api/library 匿名角色应为 visitor');
  assert.equal(libraryBody.access?.protected, true, '/api/library access.protected 应为 true');
  assert.ok(Array.isArray(libraryBody.journeys), '/api/library journeys 应为数组');
  assert.ok(Array.isArray(libraryBody.media), '/api/library media 应为数组');
  assert.ok(
    libraryBody.journeys.every((j) => j.visibility === 'public'),
    '/api/library 不得向匿名访客泄漏私密旅图',
  );
  summary.journeys = libraryBody.journeys.length;
  summary.media = libraryBody.media.length;
  checks.push({ group: 'api', path: '/api/library', status: libraryRes.status });

  const etagRes = await fetchChecked(`${origin}/api/library`, {
    headers: { 'If-None-Match': etag },
  });
  assert.equal(etagRes.status, 304, `/api/library If-None-Match 期望 304，实际 ${etagRes.status}`);
  await etagRes.arrayBuffer();
  checks.push({ group: 'api', path: '/api/library (304)', status: etagRes.status });

  // /api/security/auth
  const authRes = await fetchChecked(`${origin}/api/security/auth`);
  assert.equal(authRes.status, 200, `/api/security/auth 返回状态 ${authRes.status}`);
  const authBody = await authRes.json();
  assert.equal(authBody.authenticated, false, '匿名巡检应为未登录状态');
  summary.adminConfigured = Boolean(authBody.configured);
  checks.push({ group: 'api', path: '/api/security/auth', status: authRes.status });

  // /api/atlas/config
  const atlasRes = await fetchChecked(`${origin}/api/atlas/config`);
  assert.equal(atlasRes.status, 200, `/api/atlas/config 返回状态 ${atlasRes.status}`);
  const atlasBody = await atlasRes.json();
  assert.equal(typeof atlasBody.tiandituConfigured, 'boolean', 'tiandituConfigured 应为布尔值');
  summary.tiandituConfigured = atlasBody.tiandituConfigured;
  checks.push({ group: 'api', path: '/api/atlas/config', status: atlasRes.status });

  // /api/projects
  const projectsRes = await fetchChecked(`${origin}/api/projects`);
  assert.equal(projectsRes.status, 200, `/api/projects 返回状态 ${projectsRes.status}`);
  const projectsBody = await projectsRes.json();
  assert.ok(Array.isArray(projectsBody.projects), '/api/projects projects 应为数组');
  summary.projects = projectsBody.projects.length;
  checks.push({ group: 'api', path: '/api/projects', status: projectsRes.status });

  // Auth-protected & fail-closed guards
  const guardedCases = [
    ['/api/admin/usage', 401],
    ['/api/admin/backup', 401],
    ['/api/files/nonexistent-check', 404],
    ['/__setup?token=invalid', 403],
  ];
  for (const [route, expectedStatus] of guardedCases) {
    const res = await fetchChecked(`${origin}${route}`);
    assert.equal(res.status, expectedStatus, `安全路由 ${route} 期望 ${expectedStatus}，实际 ${res.status}`);
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff', `${route} 缺少 nosniff`);
    await res.arrayBuffer();
    checks.push({ group: 'guard', path: route, status: res.status });
  }

  return { ok: true, origin, passed: checks.length, summary, checks };
}

const { origin, json, mode } = parseArgs(process.argv.slice(2));

try {
  const report = await runAudit(origin, mode);
  if (json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(`[巡检通过] 共 ${report.passed} 项本地路由、API 与安全头检查全部通过 (${report.origin})`);
    console.log(
      `  • 本地数据: 公开旅图 ${report.summary.journeys} 条 · 影像 ${report.summary.media} 项 · 作品 ${report.summary.projects} 项`,
    );
    console.log(
      `  • 环境状态: 管理员口令=${report.summary.adminConfigured ? '已设置' : '未初始化'} · 天地图=${report.summary.tiandituConfigured ? '已配置' : '本地离线底图'} · 沙暴打包=${report.summary.sandstormBundled ? '生产合并包' : '源码模式'}`,
    );
  }
} catch (error) {
  const message = error instanceof Error ? error.message : String(error);
  if (json) {
    console.log(JSON.stringify({ ok: false, origin, error: message }, null, 2));
  } else {
    console.error(`[巡检失败] ${message}`);
  }
  process.exit(1);
}
