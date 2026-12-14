import { useEffect, useMemo, useState } from 'react';
import { ArrowDown, ArrowUp, Check, Plus, Trash2 } from 'lucide-react';
import type { Library } from '../../../shared/types';
import type { YearbookConfig, YearbookEditorPageProps, YearbookRecord } from '../../../shared/v70-contracts';
import { apiJson, AUTH_CHANGE_EVENT } from '../../lib/api';
import { sharedYearbookConfig, TRANSPORT, YearbookPlaybackStage, type YearbookStory } from './YearbookPlaybackStage';

type Draft = Pick<YearbookRecord, 'title' | 'yearStart' | 'yearEnd' | 'config' | 'soundtrackPreset' | 'visibility'>;
type Segment = YearbookConfig['transportSegments'][number];
const endpoint = '/api/yearbooks';
const input = 'mt-1 block w-full min-w-0 rounded-xl border border-hairline-strong bg-page px-3 py-2 text-sm text-ink';
const action = 'inline-flex min-h-10 items-center justify-center gap-1 px-2 text-sm text-accent-ink disabled:opacity-40';
const shell = 'mx-auto max-w-[1280px] px-4 pb-20 pt-24 text-ink sm:px-8';

function newDraft(): Draft {
  const year = String(new Date().getFullYear());
  return {
    title: year + ' 年的山海', yearStart: year, yearEnd: year, visibility: 'private', soundtrackPreset: 'silent',
    config: { journeyIds: [], mediaIds: [], captions: {}, transportSegments: [], themeTone: 'ink-paper' },
  };
}

function SharedYearbook({ token }: { token: string }) {
  const [story, setStory] = useState<YearbookStory | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    let reading = false;
    async function refresh() {
      if (reading || document.hidden) return;
      reading = true;
      try {
        const data = await apiJson<YearbookStory>(endpoint + '/public/' + encodeURIComponent(token), {
          signal: controller.signal, cache: 'no-store',
        });
        if (!controller.signal.aborted) {
          setStory((old) => JSON.stringify(old) === JSON.stringify(data) ? old : data);
          setError('');
        }
      } catch (err) {
        if (!controller.signal.aborted) {
          setStory(null);
          setError(err instanceof Error ? err.message : '当前链接不可用');
        }
      } finally { reading = false; }
    }
    void refresh();
    const timer = window.setInterval(refresh, 30_000);
    document.addEventListener('visibilitychange', refresh);
    window.addEventListener(AUTH_CHANGE_EVENT, refresh);
    return () => {
      controller.abort();
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', refresh);
      window.removeEventListener(AUTH_CHANGE_EVENT, refresh);
    };
  }, [token]);
  return <article className={shell + ' max-w-5xl'}>
    {story ? <>
      <p className="text-sm text-ink-muted">{story.yearbook.yearStart} — {story.yearbook.yearEnd}</p>
      <h1 className="mb-7 break-words font-editorial-serif text-3xl">{story.yearbook.title}</h1>
      <YearbookPlaybackStage story={story} />
    </> : <p role="status">{error || '正在载入年度回忆…'}</p>}
  </article>;
}

function Editor() {
  const [books, setBooks] = useState<YearbookRecord[]>([]);
  const [library, setLibrary] = useState<Library>({ journeys: [], media: [] });
  const [id, setId] = useState('');
  const [draft, setDraft] = useState<Draft>(newDraft);
  const [busy, setBusy] = useState(true);
  const [dirty, setDirty] = useState(false);
  const [notice, setNotice] = useState('');
  const [token, setToken] = useState('');
  const [tab, setTab] = useState<'journeyIds' | 'mediaIds' | 'transportSegments'>('journeyIds');
  const [leg, setLeg] = useState<Segment>({ fromStop: '', toStop: '', mode: 'train' });
  const selected = books.find((b) => b.id === id);
  const config = draft.config;

  useEffect(() => {
    const controller = new AbortController();
    const options = { signal: controller.signal, cache: 'no-store' } as const;
    void Promise.all([
      apiJson<{ yearbooks: YearbookRecord[] }>(endpoint, options),
      apiJson<Library>('/api/library', options),
    ]).then(([data, photos]) => {
      if (controller.signal.aborted) return;
      setLibrary(photos);
      setBooks(data.yearbooks);
      if (data.yearbooks.length) {
        setId(data.yearbooks[0].id);
        setDraft(data.yearbooks[0]);
      }
    }).catch((e) => {
      if (!controller.signal.aborted) setNotice(e.message || '无法读取回忆，请登录后重试。');
    }).finally(() => { if (!controller.signal.aborted) setBusy(false); });
    return () => controller.abort();
  }, []);

  const story = useMemo<YearbookStory>(() => {
    const journeys = new Map(library.journeys.map((j) => [j.id, j]));
    const media = new Map(library.media.map((item) => [item.id, item]));
    return {
      yearbook: draft,
      journeys: config.journeyIds.flatMap((key) => journeys.get(key) ?? []),
      media: config.mediaIds.flatMap((key) => {
        const item = media.get(key);
        return item?.kind === 'image' ? [{ ...item, previewUrl: item.preview || item.thumbnail }] : [];
      }),
    };
  }, [draft, library, config]);
  const stops = [...new Set(story.journeys.flatMap((j) => j.stops?.map((s) => s.name) ?? []))];
  const labels = new Map([...library.journeys.map((j) => [j.id, j.title] as const),
    ...library.media.map((m) => [m.id, m.name] as const)]);
  const selectedKeys = tab === 'transportSegments' ? [] : config[tab];
  const options = tab === 'journeyIds' ? library.journeys : library.media.filter((m) => m.kind === 'image');

  function change(patch: Partial<Draft>) {
    setDraft((prev) => ({ ...prev, ...patch }));
    setDirty(true);
    setNotice('');
  }
  function edit(patch: Partial<YearbookConfig>) {
    change({ config: { ...config, ...patch } });
  }
  function choose(next: string) {
    if (dirty && !window.confirm('切换后将丢弃未保存的修改，继续吗？')) return;
    const book = books.find((b) => b.id === next);
    setId(next);
    setDraft(book ?? newDraft());
    setLeg({ fromStop: '', toStop: '', mode: 'train' });
    setDirty(false);
    setToken('');
    setNotice('');
  }
  function remove(key: string) {
    const captions = { ...config.captions };
    delete captions[key];
    const nextStops = new Set(story.journeys.filter((j) => j.id !== key)
      .flatMap((j) => j.stops?.flatMap((s) => [s.name, s.region?.trim()]) ?? []));
    edit({ [tab]: selectedKeys.filter((k) => k !== key), captions,
      transportSegments: config.transportSegments.filter((s) => nextStops.has(s.fromStop) && nextStops.has(s.toStop)) });
  }
  function move(index: number, delta: number) {
    const reordered = selectedKeys.slice();
    const other = index + delta;
    [reordered[index], reordered[other]] = [reordered[other], reordered[index]];
    edit({ [tab]: reordered });
  }

  async function save(regenerateToken = false) {
    if (!draft.title.trim() || !/^\d{4}(-\d\d-\d\d)?$/.test(draft.yearStart) ||
        !/^\d{4}(-\d\d-\d\d)?$/.test(draft.yearEnd) || draft.yearEnd < draft.yearStart) {
      setNotice('请填写标题和有效的起止年份。');
      return;
    }
    if (regenerateToken && !window.confirm('生成新链接后，旧链接将失效。继续吗？')) return;
    setBusy(true);
    try {
      const { title, yearStart, yearEnd, visibility, soundtrackPreset } = draft;
      const data = await apiJson<{ yearbook: YearbookRecord; shareToken?: string }>(
        id ? endpoint + '/' + encodeURIComponent(id) : endpoint, {
          method: id ? 'PATCH' : 'POST',
          json: { title, yearStart, yearEnd, visibility, soundtrackPreset,
            config: visibility === 'private' ? config : sharedYearbookConfig(config, story.journeys),
            regenerateToken: regenerateToken || (!!selected?.revokedAt && visibility !== 'private') },
        });
      const book = data.yearbook;
      setId(book.id);
      setDraft(book);
      setBooks([book, ...books.filter((b) => b.id !== book.id)]);
      setToken(visibility === 'private' ? '' : (data.shareToken ?? book.shareToken ?? token));
      setDirty(false);
      setNotice(visibility === 'private' ? '私人草稿已保存。' : '已保存，访问范围已更新。');
    } catch (err) {
      setNotice(err instanceof Error ? err.message : '保存失败，请重试。');
    } finally { setBusy(false); }
  }

  async function revoke() {
    if (!selected || !window.confirm('撤回网页后，旧链接将失效。已下载的副本无法远程撤回。')) return;
    setBusy(true);
    try {
      const { revokedAt } = await apiJson<{ revokedAt: string }>(
        endpoint + '/' + encodeURIComponent(id) + '/revoke', { method: 'POST' });
      setBooks(books.map((b) => b.id === id ? { ...b, revokedAt, visibility: 'private', shareToken: null } : b));
      setDraft((prev) => ({ ...prev, visibility: 'private' }));
      setToken('');
      setNotice('分享已撤回，草稿仍可编辑。');
    } catch (err) { setNotice(err instanceof Error ? err.message : '撤回失败'); }
    finally { setBusy(false); }
  }

  return <section data-testid="yearbook-editor" className={shell}>
    <header className="mb-6 flex flex-wrap items-center justify-between gap-3">
      <h1 className="font-editorial-serif text-3xl font-medium">年度回忆</h1>
      <div className="flex min-w-0 items-center gap-3">
        <select className={input + ' max-w-56'} aria-label="已有回忆" value={id} disabled={busy}
          onChange={(event) => choose(event.target.value)}>
          <option value="">新草稿</option>
          {books.map((b) => <option key={b.id} value={b.id}>{b.title}</option>)}
        </select>
        <button type="button" className={action + ' shrink-0'} disabled={busy} onClick={() => choose('')}><Plus size={16} />新建</button>
      </div>
    </header>
    <div className="grid items-start gap-8 lg:grid-cols-[minmax(0,1fr)_380px]">
      <div className="min-w-0 lg:sticky lg:top-24">
        <YearbookPlaybackStage story={story} />
        <div className="mt-5 flex flex-wrap items-center gap-2 border-t border-hairline pt-4">
          <select disabled={busy} aria-label="访问范围" className="rounded-xl bg-surface p-3 text-sm" value={draft.visibility}
            onChange={(e) => change({ visibility: e.target.value as Draft['visibility'] })}>
            <option value="private">仅自己</option><option value="friends">好友可见</option><option value="public">公开链接</option>
          </select>
          <button type="button" className="pill-cta-primary" disabled={busy} onClick={() => save()}>
            {draft.visibility === 'private' ? '保存草稿' : '保存并分享'}
          </button>
          {selected && !selected.revokedAt && selected.visibility !== 'private' && <>
            {!token && <button type="button" disabled={busy || dirty} className={action} onClick={() => save(true)}>重新生成链接</button>}
            <button type="button" disabled={busy} className={action} onClick={revoke}>撤回网页</button>
          </>}
        </div>
        {token && <label className="text-sm">分享链接<input readOnly className={input} onFocus={(e) => e.target.select()}
          value={location.origin + '/yearbook/' + encodeURIComponent(token)} /></label>}
        {draft.visibility !== 'private' && <p className="text-sm text-ink-muted">分享时路段将按区域名保存，没有区域的站点会使用站名。请核对路线和字幕。</p>}
        <p role="status" className="break-words text-sm text-ink-muted">{notice || (busy ? '正在同步…' : dirty ? '有修改尚未保存' : '')}</p>
      </div>
      <fieldset disabled={busy} className="m-0 min-w-0 space-y-4 border-0 p-0 text-sm">
        <label className="block">回忆标题<input className={input} maxLength={100} value={draft.title} onChange={(e) => change({ title: e.target.value })} /></label>
        <div className="grid grid-cols-2 gap-3">
          <label>开始年份<input className={input} value={draft.yearStart} inputMode="numeric" onChange={(e) => change({ yearStart: e.target.value })} /></label>
          <label>结束年份<input className={input} value={draft.yearEnd} inputMode="numeric" onChange={(e) => change({ yearEnd: e.target.value })} /></label>
        </div>
        <label className="block">画面风格<select className={input} value={config.themeTone}
          onChange={(e) => edit({ themeTone: e.target.value as YearbookConfig['themeTone'] })}>
          <option value="ink-paper">墨与纸</option><option value="deep-cosmos">深空蓝</option><option value="warm-ochre">暖赭石</option>
        </select></label>
        <div className="flex gap-2 border-b border-hairline">
          {([['journeyIds', '旅程'], ['mediaIds', '照片'], ['transportSegments', '交通']] as const).map(([key, name]) =>
            <button key={key} type="button" aria-pressed={tab === key} className={action + ' aria-pressed:border-b-2'} onClick={() => setTab(key)}>
              {name} {config[key].length}
            </button>)}
        </div>
        {tab === 'transportSegments' ? <>
          <p className="text-ink-muted">从已选旅程中选择起终点。公开版优先使用区域名展示路线。</p>
          {(['fromStop', 'toStop'] as const).map((field) => <label className="block" key={field}>{field === 'fromStop' ? '起点' : '终点'}
            <select className={input} value={leg[field]} onChange={(e) => setLeg({ ...leg, [field]: e.target.value })}>
              <option value="">选择站点</option>{stops.map((s) => <option key={s}>{s}</option>)}
            </select>
          </label>)}
          <select aria-label="交通方式" value={leg.mode} className={input} onChange={(e) => setLeg({ ...leg, mode: e.target.value as Segment['mode'] })}>
            {Object.entries(TRANSPORT).map(([key, name]) => <option key={key} value={key}>{name}</option>)}
          </select>
          <button type="button" disabled={!stops.includes(leg.fromStop) || !stops.includes(leg.toStop) || leg.fromStop === leg.toStop || config.transportSegments.length >= 100}
            className="pill-cta-secondary disabled:opacity-40" onClick={() => edit({ transportSegments: [...config.transportSegments, leg] })}>添加路段</button>
          {config.transportSegments.map((s, i) => <div key={i} className="flex items-center justify-between gap-2">
            {s.fromStop} → {s.toStop} · {TRANSPORT[s.mode]}
            <button type="button" className={action} aria-label="移除路段" onClick={() => edit({ transportSegments: config.transportSegments.filter((_, j) => j !== i) })}><Trash2 size={16} /></button>
          </div>)}
        </> : <>
          {selectedKeys.map((key, i) => <div key={key} className="border-b border-hairline pb-4">
            <div className="flex items-center gap-1">
              <span className="min-w-0 flex-1 truncate">{labels.get(key) ?? '已失效的内容'}</span>
              <button type="button" aria-label="上移" disabled={!i} className={action} onClick={() => move(i, -1)}><ArrowUp size={16} /></button>
              <button type="button" aria-label="下移" disabled={i === selectedKeys.length - 1} className={action} onClick={() => move(i, 1)}><ArrowDown size={16} /></button>
              <button type="button" aria-label="移除" className={action} onClick={() => remove(key)}><Trash2 size={16} /></button>
            </div>
            <input className={input} aria-label="字幕" maxLength={240} placeholder="自定义字幕" value={config.captions[key] ?? ''}
              onChange={(e) => edit({ captions: { ...config.captions, [key]: e.target.value } })} />
          </div>)}
          {options.length === 0 && <p className="text-ink-muted">请先在旅图中添加旅程和照片。</p>}
          <div className="grid max-h-96 gap-2 overflow-y-auto">
            {options.map((item) => {
              const included = selectedKeys.includes(item.id);
              return <button type="button" key={item.id} aria-pressed={included}
                disabled={!included && selectedKeys.length >= (tab === 'journeyIds' ? 50 : 200)}
                className="flex min-h-12 w-full items-center gap-3 rounded-xl bg-surface p-2 text-left hover:bg-surface-hover"
                onClick={() => included ? remove(item.id) : edit({ [tab]: [...selectedKeys, item.id] })}>
                {'thumbnail' in item && <img className="h-12 w-12 rounded-lg object-cover" loading="lazy" src={item.thumbnail} alt="" />}
                <span className="min-w-0 flex-1 truncate">{'name' in item ? item.name : item.title}</span>
                {included ? <Check size={16} /> : <Plus size={16} />}
              </button>;
            })}
          </div>
        </>}
      </fieldset>
    </div>
  </section>;
}

export function YearbookEditorPage({ shareToken }: YearbookEditorPageProps) {
  const [session, setSession] = useState(0);
  useEffect(() => {
    const reset = () => setSession((value) => value + 1);
    window.addEventListener(AUTH_CHANGE_EVENT, reset);
    return () => window.removeEventListener(AUTH_CHANGE_EVENT, reset);
  }, []);
  return shareToken ? <SharedYearbook key={shareToken + session} token={shareToken} /> : <Editor key={session} />;
}

export default YearbookEditorPage;
