import { useEffect, useState } from 'react';
import { SlidersHorizontal, Trash2 } from 'lucide-react';
import { SANDSTORM_MAPS, SANDSTORM_ONLINE_MODES } from '../../../shared/sandstorm-catalog';
import type { ArenaRoomPresetConfig, ArenaRoomPresetRecord, FriendRoomPresetsPanelProps } from '../../../shared/v70-contracts';
import { apiJson } from '../../lib/api';
import { useAuth } from '../../lib/auth-context';

const endpoint = '/api/arena/presets';
const inputStyle = 'mt-1 block w-full min-w-0 rounded-lg border border-hairline bg-page px-2 py-2 text-sm text-ink';
const numericFields = [
  ['maxHumans', '人数上限', 2, 10], ['botCount', '电脑玩家', 0, 10],
  ['roundsToWin', '获胜回合', 1, 9], ['targetKills', '目标分数', 1, 50],
] as const;

export function FriendRoomPresetsPanel({ onLaunchRoom }: FriendRoomPresetsPanelProps) {
  const { user, openAuthDialog } = useAuth();
  const [presets, setPresets] = useState<ArenaRoomPresetRecord[]>([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [revision, setRevision] = useState(0);
  const [mode, setMode] = useState('parkour');
  const clientMode = SANDSTORM_ONLINE_MODES.find((entry) => entry.id === mode)?.clientMode ?? 'parkour';
  const maps = SANDSTORM_MAPS.filter((map) => map.modes.includes(clientMode));
  const userId = user?.id;

  useEffect(() => {
    setPresets([]);
    setError('');
    if (!userId) return;
    const controller = new AbortController();
    setBusy(true);
    apiJson<{ presets: ArenaRoomPresetRecord[] }>(endpoint, {
      signal: controller.signal, cache: 'no-store',
    }).then(({ presets }) => {
      if (!Array.isArray(presets)) throw new Error('房间预设暂不可用');
      if (!controller.signal.aborted) setPresets(presets);
    }).catch((err) => { if (!controller.signal.aborted) setError(err.message); })
      .finally(() => { if (!controller.signal.aborted) setBusy(false); });
    return () => controller.abort();
  }, [userId, revision]);

  async function save(form: HTMLFormElement) {
    const data = new FormData(form);
    const config: ArenaRoomPresetConfig = {
      mode, mapId: String(data.get('mapId')), maxHumans: Number(data.get('maxHumans')),
      botCount: Number(data.get('botCount')), botDifficulty: String(data.get('botDifficulty')),
      roundsToWin: Number(data.get('roundsToWin')), targetKills: Number(data.get('targetKills')),
      coopMode: mode === 'parkour' && data.has('coopMode'),
    };
    setBusy(true);
    setError('');
    try {
      const { preset } = await apiJson<{ preset: ArenaRoomPresetRecord }>(endpoint, {
        method: 'POST', json: { name: String(data.get('name')).trim(), config },
      });
      if (!preset?.id) throw new Error('无法保存预设');
      setPresets((items) => [preset, ...items]);
      form.reset();
      form.closest('details')?.removeAttribute('open');
    } catch (err) { setError(err instanceof Error ? err.message : '保存失败'); }
    finally { setBusy(false); }
  }

  async function remove(item: ArenaRoomPresetRecord) {
    if (!window.confirm(`删除预设「${item.name}」？`)) return;
    setBusy(true);
    setError('');
    try {
      await apiJson(endpoint + '/' + encodeURIComponent(item.id), { method: 'DELETE' });
      setPresets((items) => items.filter((row) => row.id !== item.id));
    } catch (err) { setError(err instanceof Error ? err.message : '删除失败'); }
    finally { setBusy(false); }
  }

  return (
    <section data-testid="friend-room-presets" className="min-w-0 space-y-3 rounded-2xl border border-hairline bg-surface p-5 text-sm text-ink">
      <h3 className="flex items-center gap-2 text-base font-medium"><SlidersHorizontal size={17} />好友房预设</h3>
      <p className="text-xs leading-relaxed text-ink-muted">自定义规则不计入排位或永久榜。开房后，在大厅邀请好友或分享六位房间码。</p>
      {!user ? <button type="button" className="pill-cta-secondary" onClick={() => openAuthDialog({ tab: 'login' })}>登录管理预设</button> : <>
        <details>
          <summary className="cursor-pointer text-accent-ink">新建规则预设</summary>
          <form onSubmit={(e) => { e.preventDefault(); void save(e.currentTarget); }}>
            <fieldset disabled={busy} className="mt-3 grid min-w-0 grid-cols-2 gap-3 text-xs text-ink-muted">
              <label className="col-span-2">预设名<input className={inputStyle} name="name" maxLength={40} required placeholder="例如，周末双人跑酷" /></label>
              <label>模式<select className={inputStyle} value={mode} onChange={(e) => setMode(e.target.value)}>
                {SANDSTORM_ONLINE_MODES.map((item) => <option key={item.id} value={item.id}>{item.shortName}</option>)}
              </select></label>
              <label>地图<select key={mode} className={inputStyle} name="mapId" required>
                {maps.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
              </select></label>
              {numericFields.map(([key, label, min, max]) => (
                <label key={key}>{label}<input className={inputStyle} type="number" min={min} max={max} required name={key}
                  defaultValue={{ maxHumans: 2, botCount: 0, roundsToWin: 5, targetKills: 25 }[key]} /></label>
              ))}
              <label>电脑难度<select className={inputStyle} name="botDifficulty" defaultValue="veteran">
                <option value="rookie">新手</option><option value="veteran">老练</option><option value="commander">专家</option>
              </select></label>
              {mode === 'parkour' && <label className="flex items-center gap-2"><input type="checkbox" name="coopMode" defaultChecked />协作检查点</label>}
              <button type="submit" className="pill-cta-primary col-span-2">保存预设</button>
            </fieldset>
          </form>
        </details>
        {error && <p role="alert">{error} <button type="button" className="text-accent-ink" onClick={() => setRevision((n) => n + 1)}>刷新</button></p>}
        {busy && <p role="status">正在同步…</p>}
        <ul className="divide-y divide-hairline">
          {presets.filter((preset) => preset.userId === userId).map((preset) => (
            <li key={preset.id} className="flex flex-wrap items-center gap-2 py-3">
              <div className="min-w-0 flex-1 break-all">
                <p className="font-medium">{preset.name}</p>
                <p className="text-xs text-ink-muted">
                  {SANDSTORM_MAPS.find((map) => map.id === preset.config.mapId)?.name} · {preset.config.maxHumans} 人
                  {preset.config.coopMode ? ' · 协作' : ''}
                </p>
              </div>
              <button disabled={busy} type="button" className="pill-cta-secondary" onClick={() => onLaunchRoom?.(preset)}>开好友房</button>
              <button disabled={busy} type="button" className="p-2" aria-label={`删除预设 ${preset.name}`} onClick={() => void remove(preset)}><Trash2 size={15} /></button>
            </li>
          ))}
        </ul>
      </>}
    </section>
  );
}

export default FriendRoomPresetsPanel;
