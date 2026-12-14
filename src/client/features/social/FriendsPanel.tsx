import { useEffect, useState } from 'react';
import { UserPlus, UsersRound } from 'lucide-react';
import type { FriendRecord, FriendsPanelProps } from '../../../shared/v70-contracts';
import { apiJson } from '../../lib/api';

const endpoint = '/api/social/friends';
const actionClass = 'rounded-full border border-hairline bg-page px-3 py-1.5 text-xs hover:bg-surface-hover disabled:opacity-50';

export function FriendsPanel(props: FriendsPanelProps) {
  return <Relationships key={props.currentUserId} {...props} />;
}

function Relationships({ currentUserId, onNavigateProfile }: FriendsPanelProps) {
  const [username, setUsername] = useState('');
  const [friends, setFriends] = useState<FriendRecord[]>([]);
  const [revision, setRevision] = useState(0);
  const [pending, setPending] = useState(true);
  const [feedback, setFeedback] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    setPending(true);
    apiJson<{ friends: FriendRecord[] }>(endpoint, { cache: 'no-store', signal: controller.signal })
      .then(({ friends }) => {
        if (!Array.isArray(friends)) throw new Error('暂时无法读取好友');
        setFriends(friends);
      })
      .catch((err) => { if (!controller.signal.aborted) setFeedback(err.message); })
      .finally(() => { if (!controller.signal.aborted) setPending(false); });
    return () => controller.abort();
  }, [revision]);

  async function change(path: string, method: 'POST' | 'DELETE', json?: object) {
    setPending(true);
    setFeedback('');
    try {
      await apiJson(endpoint + path, { method, json });
      if (path === '/request') { setUsername(''); setFeedback('邀请已处理'); }
      setRevision((value) => value + 1);
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : '操作失败，请重试');
      setPending(false);
    }
  }

  return (
    <section data-testid="friends-panel" aria-busy={pending} className="space-y-4 rounded-2xl border border-hairline bg-surface p-5 text-sm text-ink">
      <h2 className="flex items-center gap-2 text-lg font-medium"><UsersRound size={18} />好友与邀请</h2>
      <p className="text-ink-muted">成为好友后，旅程和密匣内容仍需单独授权。</p>
      <form className="flex flex-wrap gap-2" onSubmit={(event) => {
        event.preventDefault();
        if (username.trim() && !pending) void change('/request', 'POST', { username: username.trim() });
      }}>
        <input aria-label="好友用户名" placeholder="输入用户名" required autoComplete="off" maxLength={64}
          className="min-w-0 flex-1 rounded-full border border-hairline bg-page px-4 py-2"
          value={username} onChange={(event) => setUsername(event.target.value)} />
        <button type="submit" className="pill-cta-primary" disabled={pending || !username.trim()}><UserPlus size={15} />邀请</button>
      </form>
      <div role="status" className="text-xs text-ink-muted">
        {feedback || (pending ? '正在同步…' : friends.length ? '' : '还没有好友或待处理的邀请。')}
        {!pending && <button type="button" className="ml-2 text-accent-ink" onClick={() => {
          setFeedback(''); setRevision((value) => value + 1);
        }}>刷新</button>}
      </div>
      <ul className="divide-y divide-hairline">
        {friends.filter((friend) => friend.peerUserId !== currentUserId).map((friend) => {
          const path = '/' + encodeURIComponent(friend.peerUserId);
          const incoming = friend.status === 'pending' && friend.direction === 'incoming';
          const blocked = friend.status === 'blocked';
          return (
            <li key={friend.peerUserId} className="flex flex-wrap items-center justify-between gap-3 py-3">
              <div className="min-w-0 break-all">
                {friend.status === 'accepted' && onNavigateProfile
                  ? <button type="button" className="text-accent-ink" onClick={() => onNavigateProfile(friend.username)}>{friend.displayName}</button>
                  : friend.displayName}
                <p className="mt-1 text-xs text-ink-muted">@{friend.username} · {blocked ? '已屏蔽'
                  : friend.status === 'accepted' ? '好友' : incoming ? '邀请你成为好友' : '等待回应'}</p>
              </div>
              <fieldset disabled={pending} className="flex flex-wrap gap-1.5">
                {incoming ? <>
                  <button type="button" className={actionClass} onClick={() => void change(path + '/respond', 'POST', { action: 'accept' })}>同意</button>
                  <button type="button" className={actionClass} onClick={() => void change(path + '/respond', 'POST', { action: 'decline' })}>拒绝</button>
                </> : !blocked && (
                  <button type="button" className={actionClass} onClick={() => {
                    if (window.confirm(`确认解除与 ${friend.displayName} 的联系？`)) void change(path, 'DELETE');
                  }}>{friend.status === 'accepted' ? '解除好友' : '取消邀请'}</button>
                )}
                {(!blocked || friend.blockedBySelf) && <button type="button" className={actionClass} onClick={() => {
                  if (blocked || window.confirm(`确认屏蔽 ${friend.displayName}？`)) void change(path + '/block', blocked ? 'DELETE' : 'POST');
                }}>{blocked ? '取消屏蔽' : '屏蔽'}</button>}
              </fieldset>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

export default FriendsPanel;
