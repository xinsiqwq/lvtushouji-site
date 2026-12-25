import { useEffect, useRef, useState } from 'react';
import { Bell, X } from 'lucide-react';
import type { NotificationDrawerProps, NotificationItem } from '../../../shared/v70-contracts';
import { useNativeDialogLightDismiss } from '../../components/use-dialog-a11y';
import { apiJson } from '../../lib/api';

const endpoint = '/api/social/notifications';
const targets = {
  selection_submitted: '/admin', journey_invite: '/atlas', friend_request: '/account',
  inbox_submission: '/admin', planet_note: '/universe', achievement: '/account',
  vault_upload: '/vault?tab=upload', vault_share_redeemed: '/vault?tab=upload',
};

async function targetFor(item: NotificationItem) {
  if (item.kind !== 'game_invite') return targets[item.kind] ?? '/account';
  const code = item.targetId;
  if (!/^[A-Z0-9]{6}$/.test(code)) throw new Error('房间码无效');
  const { valid, reason } = await apiJson<{ valid: boolean; reason: string }>(
    '/api/arena/rooms/' + code + '/invite-status', { cache: 'no-store' },
  );
  if (!valid) throw new Error('邀请已过期或房间已关闭');
  return '/arcade/arena?room=' + code + (reason === 'room_full_spectate_only' ? '&role=spec' : '');
}

export function NotificationDrawer({ open, ...props }: NotificationDrawerProps) {
  return open ? <Messages {...props} /> : null;
}

function Messages({ onClose, onUnreadCountChange, onNavigateTarget }: Omit<NotificationDrawerProps, 'open'>) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [items, setItems] = useState<NotificationItem[]>([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(true);
  const [revision, setRevision] = useState(0);
  const onCount = useRef(onUnreadCountChange);
  useEffect(() => { onCount.current = onUnreadCountChange; }, [onUnreadCountChange]);
  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);
  useNativeDialogLightDismiss(dialog, onClose);

  useEffect(() => {
    const controller = new AbortController();
    apiJson<{ items: NotificationItem[]; unreadCount: number }>(endpoint, {
      signal: controller.signal, cache: 'no-store',
    }).then((data) => {
      if (!Array.isArray(data.items)) throw new Error('暂时无法读取消息');
      if (controller.signal.aborted) return;
      setItems(data.items);
      onCount.current?.(data.unreadCount);
    }).catch((err) => { if (!controller.signal.aborted) setError(err.message); })
      .finally(() => { if (!controller.signal.aborted) setBusy(false); });
    return () => controller.abort();
  }, [revision]);

  async function change(path: string, json?: object, target?: NotificationItem) {
    setBusy(true);
    setError('');
    try {
      if (path) await apiJson(endpoint + path, { method: path.startsWith('?') ? 'DELETE' : 'POST', json });
      if (target && onNavigateTarget) {
        const href = await targetFor(target);
        if (dialog.current?.open) { onClose(); onNavigateTarget(href); }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : '操作失败');
    } finally {
      setRevision((value) => value + 1);
    }
  }

  return (
    <dialog
      data-testid="notification-drawer"
      aria-label="站内消息"
      ref={dialog}
      {...({ closedby: 'any' } as Record<string, string>)}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onClose={onClose}
      style={{
        paddingTop: 'calc(1.25rem + env(safe-area-inset-top, 0px))',
        paddingBottom: 'calc(1.25rem + env(safe-area-inset-bottom, 0px))',
        paddingRight: 'calc(1.25rem + env(safe-area-inset-right, 0px))',
      }}
      className="fixed inset-y-0 right-0 left-auto m-0 h-dvh max-h-dvh w-[min(100%,26rem)] max-w-full overflow-y-auto border-l border-hairline bg-page p-5 text-sm text-ink shadow-lg backdrop:bg-black/35"
    >
      <header className="mb-4 flex items-center justify-between">
        <h2 className="flex items-center gap-2 text-lg font-medium"><Bell size={18} />站内消息</h2>
        <button type="button" aria-label="关闭消息" className="rounded-full bg-surface p-2" onClick={onClose}><X size={18} /></button>
      </header>
      <fieldset disabled={busy} className="flex flex-wrap gap-4 text-xs text-accent-ink disabled:opacity-50">
        <button type="button" onClick={() => void change('')}>刷新</button>
        <button type="button" onClick={() => void change('/read-all')}>全部已读</button>
        <button type="button" onClick={() => void change('?scope=read')}>清除已读</button>
        <button type="button" onClick={() => { if (window.confirm('确认清空所有站内消息？')) void change('?scope=all'); }}>清空全部</button>
      </fieldset>
      <p role="status" className="mt-4 text-ink-muted">{error || (busy ? '正在同步…' : !items.length ? '暂无消息' : '')}</p>
      <ol className="divide-y divide-hairline">
        {items.map((item) => {
          const path = '/' + encodeURIComponent(item.id);
          return (
            <li key={item.id} className="space-y-2 py-4 break-words">
              <h3 className="font-medium">{!item.readAt && <span className="mr-2 text-xs text-accent-ink">未读</span>}{item.title}</h3>
              <p className="text-ink-muted">{item.body}</p>
              <time className="text-xs text-ink-muted" dateTime={item.createdAt}>{new Date(item.createdAt).toLocaleString()}</time>
              <fieldset disabled={busy} className="flex gap-4 pt-1 text-xs text-accent-ink">
                {onNavigateTarget && <button type="button" onClick={() => void change(item.readAt ? '' : path + '/read', undefined, item)}>查看</button>}
                {!item.readAt && <button type="button" onClick={() => void change(path + '/read')}>标为已读</button>}
                <button type="button" onClick={() => void change(path + '/mute', { muted: !item.muted })}>{item.muted ? '取消静音' : '静音'}</button>
              </fieldset>
            </li>
          );
        })}
      </ol>
    </dialog>
  );
}

export default NotificationDrawer;
