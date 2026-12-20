import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { chromium } from '@playwright/test';

// Run from the repo root with node tests/e2e/offline-ledger.mjs. No backend required.
const bundle = await build({
  stdin: {
    contents: `
      import { createRoot } from 'react-dom/client';
      import Ledger from './src/client/features/atlas/TripExpenseLedger';
      export * from './src/client/lib/offline-trip-queue';
      export * from './src/client/lib/offline-plans-db';
      export function mount() {
        createRoot(document.body).render(<Ledger journeyId="j" journeyTitle="Test" currentUserId="u" isAdmin={false}/>);
      }`,
    loader: 'tsx',
    resolveDir: process.cwd(),
  },
  bundle: true,
  globalName: 'ledger',
  jsx: 'automatic',
  write: false,
  plugins: [{
    name: 'mock-ledger',
    setup(builder) {
      builder.onResolve({ filter: /lib\/api$/ }, () => ({ path: 'api', namespace: 'mock' }));
      builder.onLoad({ filter: /.*/, namespace: 'mock' }, () => ({
        contents: 'export class ApiClientError extends Error{};export const apiJson=(url,opt)=>window.mock(opt)',
      }));
    },
  }],
});
const browser = await chromium.launch({ channel: process.env.CHROME_CHANNEL || 'chrome' });
try {
  const context = await browser.newContext();
  await context.route('**/*', (route) => route.fulfill({ contentType: 'text/html', body: '<body></body>' }));
  const a = await context.newPage();
  const b = await context.newPage();
  for (const page of [a, b]) {
    page.setDefaultTimeout(5000);
    await page.goto('http://localhost/');
    await page.addScriptTag({ content: bundle.outputFiles[0].text });
  }
  assert.equal(await a.evaluate(async () => {
    window.add = (id, journeyId = 'j') => ledger.enqueueOfflineEdit('u', {
      id, journeyId, entityId: 'e', entityKind: 'expense', baseVersion: 1, payload: { title: id },
    });
    await window.add('first');
    return ledger.saveOfflinePlanWithStatus('u', { id: 'p', optInOffline: true });
  }), 'stored');
  assert.equal(await b.evaluate(async () => {
    await ledger.removeOfflinePlan('u', 'p');
    return (await ledger.replayOfflineQueue('u', async () => Response.json({}))).applied;
  }), 1);
  assert.deepEqual(await a.evaluate(async () => [
    (await ledger.listOfflineEdits('u')).length, (await ledger.listOfflinePlans('u')).length,
  ]), [0, 0]);

  assert.deepEqual(await a.evaluate(async () => {
    await add('a');
    await add('b');
    await add('c', 'other');
    const scope = { journeyId: 'j', entityKind: 'expense' };
    const sent = [];
    const pass = (status, retryId) => ledger.replayOfflineQueue('u', async (_, init) => {
      const body = JSON.parse(init.body);
      sent.push([body.title, body.baseVersion]);
      return Response.json({ expense: { version: body.baseVersion + 1 } }, { status });
    }, { ...scope, retryId });
    const first = await pass(503);
    const second = await pass(404);
    await pass(200);
    await pass(200, 'a');
    await pass(200);
    return [first.deferred.length, second.failed.length, sent, (await ledger.listOfflineEdits('u')).map(e => e.id)];
  }), [2, 1, [['a', 1], ['a', 1], ['a', 1], ['b', 2]], ['c']]);

  assert.deepEqual(await b.evaluate(async () => {
    Object.defineProperty(window, 'indexedDB', { value: undefined });
    const plan = await ledger.saveOfflinePlanWithStatus('u', { id: 'p', optInOffline: true });
    const edit = await ledger.enqueueOfflineEdit('u', {
      journeyId: 'j', entityId: 'e', entityKind: 'expense', baseVersion: 1, payload: {},
    });
    return [plan, edit.memoryOnly];
  }), ['memory', true]);

  await a.evaluate(() => {
    window.version = 1;
    window.writes = [];
    window.mock = async opt => {
      if (opt.method) { writes.push(opt.json); return {}; }
      const c = { currency: 'CNY', sharedTotalCents: 1000, personalTotalCents: 0, transfers: [] };
      const d = { ...c, currency: 'USD', sharedTotalCents: 1200,
        transfers: [{ fromName: 'Alice', toName: 'Bob', amountCents: 600 }] };
      const expense = { id: 'a', title: 'A', createdBy: 'u', version, amountCents: version === 1 ? 1000 : 3000,
        currency: 'CNY', category: 'food', note: '', splitMode: 'custom', splits: { u: 1000 } };
      return { participants: [{ userId: 'u', displayName: 'Alice' }], expenses: [expense],
        summary: { ...c, byCurrency: { CNY: c, USD: d } } };
    };
    ledger.mount();
  });
  await a.getByText('$6.00', { exact: true }).waitFor();
  await a.getByText('$12.00', { exact: true }).waitFor();
  await a.getByLabel('编辑账单 A').click();
  await a.getByLabel('编辑消费标题').fill('draft');
  await a.evaluate(() => { window.version = 2; });
  await a.getByLabel('刷新账本').click();
  await a.getByText(/云端已更新/).waitFor();
  await a.getByLabel('编辑消费金额').fill('');
  await a.getByText('保存修改').click();
  await a.getByText('请填写有效的标题和金额。').waitFor();
  await a.getByLabel('编辑消费金额').fill('20');
  await a.getByLabel('Alice 分摊').fill('20');
  await a.getByText('保存修改').click();
  await a.getByLabel('编辑账单 A').waitFor();
  assert.deepEqual(await a.evaluate(() => window.writes), [
    { title: 'draft', amountCents: 2000, note: '', baseVersion: 1, splits: { u: 2000 } },
  ]);
  console.log('Offline storage, replay order, recovery, scope, currency, editing and splits passed.');
} finally {
  await browser.close();
}
