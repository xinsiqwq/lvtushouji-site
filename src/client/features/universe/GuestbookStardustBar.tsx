import { useState } from 'react';
import { Footprints, Send, Sparkles } from 'lucide-react';
import type { GuestbookStardustBarProps, PlanetGuestbookKind } from '../../../shared/v70-contracts';
import { apiJson } from '../../lib/api';

const labels = { note: '留言', stardust: '星尘', footprint: '足迹' };

export function GuestbookStardustBar(props: GuestbookStardustBarProps) {
  return <Guestbook key={props.planetUserId + props.viewerRole} {...props} />;
}

function Guestbook({ planetSlug, planetUserId, entries, viewerRole, canPost, onRefresh }: GuestbookStardustBarProps) {
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const owner = viewerRole === 'owner';
  const visible = entries.filter((e) => e.planetUserId === planetUserId && (e.status === 'visible' || (owner && e.status === 'hidden')));

  const submit = async (path: string, method: 'POST' | 'PATCH', json: object, success: string) => {
    if (busy) return;
    setBusy(true);
    setMessage('');
    setError('');
    try {
      await apiJson(path, { method, json });
      if ('kind' in json && json.kind === 'note') setDraft('');
      setMessage(success);
      onRefresh();
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : '操作失败，请稍后再试。');
    } finally {
      setBusy(false);
    }
  };
  const post = (kind: PlanetGuestbookKind) => {
    if (!canPost || (kind === 'note' && !draft.trim())) return;
    // Decorative positions on a virtual globe, never the visitor's location.
    const point = { planetLat: Math.random() * 110 - 55, planetLon: Math.random() * 360 - 180 };
    void submit('/api/universe/public/' + encodeURIComponent(planetSlug) + '/guestbook', 'POST',
      { kind, content: kind === 'note' ? draft.trim() : '', ...point }, '已留下' + labels[kind]);
  };
  const moderate = (id: string, status: 'hidden' | 'visible') => {
    void submit('/api/universe/me/guestbook/' + encodeURIComponent(id), 'PATCH', { status }, status === 'hidden' ? '已隐藏' : '已恢复');
  };

  return (
    <section aria-label="星球留言与足迹" data-testid="guestbook-stardust" className="rounded-2xl border border-hairline bg-surface p-5 text-sm text-ink">
      <h2 className="mb-4 text-base font-medium">星球留言与足迹 · {visible.length}</h2>
      {canPost ? (
        <form onSubmit={(event) => { event.preventDefault(); post('note'); }}>
          <textarea className="w-full resize-y rounded-xl border border-hairline bg-page px-3 py-2" rows={2} value={draft}
            onChange={(event) => setDraft(event.target.value)} disabled={busy} maxLength={300} aria-label="星球留言" placeholder="写下一段留言，最多 300 字" />
          <div className="mt-2 flex flex-wrap items-center gap-3">
            <button type="button" className="inline-flex items-center gap-1 py-2 text-accent-ink" onClick={() => post('stardust')} disabled={busy}><Sparkles size={15} /> 送星尘</button>
            <button type="button" className="inline-flex items-center gap-1 py-2 text-accent-ink" onClick={() => post('footprint')} disabled={busy}><Footprints size={15} /> 留足迹</button>
            <button type="submit" disabled={busy || !draft.trim()} className="pill-cta-primary ml-auto gap-2 px-4 py-2 disabled:opacity-50"><Send size={14} /> 发送留言</button>
          </div>
        </form>
      ) : <p className="text-ink-muted">当前仅可浏览留言。</p>}
      {message && <p role="status" className="mt-2 text-xs text-ink-muted">{message}</p>}
      {error && <p role="alert" className="mt-2 text-postmark">{error}</p>}
      <ul className="mt-3 max-h-96 list-none overflow-y-auto p-0">
        {visible.map((e) => (
          <li key={e.id} className="border-t border-hairline py-3">
            <div className="flex flex-wrap items-center gap-2">
              <strong className="font-medium break-all">{e.authorName}</strong>
              <span className="text-xs text-ink-muted">{labels[e.kind]} · {new Date(e.createdAt).toLocaleDateString('zh-CN')}{e.status === 'hidden' && ' · 已隐藏'}</span>
              {owner && (
                <div className="ml-auto flex gap-3 text-xs text-accent-ink">
                  <button type="button" disabled={busy} onClick={() => moderate(e.id, e.status === 'visible' ? 'hidden' : 'visible')}>
                    {e.status === 'visible' ? '隐藏' : '恢复'}
                  </button>
                  {e.authorUserId !== planetUserId && <button type="button" disabled={busy} onClick={() => {
                    if (window.confirm('确定屏蔽「' + e.authorName + '」？对方将无法访问你的星球。')) {
                      void submit('/api/social/friends/' + encodeURIComponent(e.authorUserId) + '/block', 'POST', {}, '已屏蔽该用户');
                    }
                  }}>屏蔽</button>}
                </div>
              )}
            </div>
            {e.content && <p className="mt-1 break-words whitespace-pre-wrap">{e.content}</p>}
          </li>
        ))}
      </ul>
    </section>
  );
}

export default GuestbookStardustBar;
