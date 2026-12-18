import { useEffect, useRef, useState } from 'react';
import { ArrowDownToLine, ArrowUpFromLine, CheckCircle2, Radio } from 'lucide-react';
import type { P2PTransferPanelProps } from '../../../shared/v70-contracts';
import { transferOriginal, type TransferMeta, type TransferResult } from './p2p-webrtc';

function bytesLabel(size: number) {
  return size < 1024 ? `${size} B` : size < 1048576 ? `${(size / 1024).toFixed(1)} KiB` : `${(size / 1048576).toFixed(2)} MiB`;
}

export function P2PTransferPanel(props: P2PTransferPanelProps) {
  return <TransferSession key={props.currentUserId ?? 'guest'} {...props} />;
}

function TransferSession({ currentUserId, onSwitchToVault }: P2PTransferPanelProps) {
  const [send, setSend] = useState(Boolean(currentUserId));
  const [file, setFile] = useState<File>();
  const [code, setCode] = useState('');
  const [expires, setExpires] = useState('');
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const [progress, setProgress] = useState<[number, number]>();
  const [result, setResult] = useState<TransferResult>();
  const [incoming, setIncoming] = useState<{ meta: TransferMeta; decide: (accept: boolean) => void }>();
  const [url, setUrl] = useState('');
  const active = useRef<AbortController | null>(null);
  const mountedRef = useRef(true);
  const cleanupRef = useRef<(() => Promise<void>) | null>(null);
  const busy = Boolean(status);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      active.current?.abort();
      const fn = cleanupRef.current;
      cleanupRef.current = null;
      if (fn) void fn().catch(() => {});
    };
  }, []);
  useEffect(() => {
    if (!result?.received) {
      setUrl('');
      return;
    }
    const href = URL.createObjectURL(result.received);
    setUrl(href);
    cleanupRef.current = result.cleanup ?? null;
    return () => {
      URL.revokeObjectURL(href);
      if (result.cleanup && cleanupRef.current === result.cleanup) {
        cleanupRef.current = null;
        void result.cleanup().catch(() => {});
      }
    };
  }, [result]);

  function clear() {
    setProgress(undefined);
    setResult(undefined);
    setExpires('');
    setError('');
  }

  async function start() {
    if (active.current || (send && !file)) return;
    clear();
    const controller = new AbortController();
    active.current = controller;
    const signal = controller.signal;
    setStatus('准备直传');
    try {
      const done = await transferOriginal(send ? file! : code, {
        signal,
        onStatus: (text) => {
          if (!signal.aborted && mountedRef.current) setStatus(text);
        },
        onProgress: (sent, total) => {
          if (!signal.aborted && mountedRef.current) setProgress([sent, total]);
        },
        onRoom: (id, until) => {
          if (signal.aborted || !mountedRef.current) return;
          setCode(id);
          setExpires(new Date(until).toLocaleTimeString());
        },
        confirmReceive: (meta) =>
          new Promise<boolean>((resolve) => {
            if (!mountedRef.current || signal.aborted) {
              resolve(false);
              return;
            }
            setStatus('请核对来件');
            setIncoming({ meta, decide: resolve });
            signal.addEventListener('abort', () => resolve(false), { once: true });
          }),
      });
      if (!signal.aborted && mountedRef.current) {
        setResult(done);
      } else if (done.cleanup) {
        void done.cleanup().catch(() => {});
      }
    } catch (err) {
      if (mountedRef.current) {
        setError(signal.aborted ? '已取消直传' : err instanceof Error ? err.message : '连接失败');
      }
    } finally {
      controller.abort();
      if (active.current === controller) {
        active.current = null;
      }
      if (mountedRef.current) {
        setStatus('');
        setIncoming(undefined);
        setExpires('');
      }
    }
  }

  return (
    <section data-testid="p2p-transfer" className="space-y-4 rounded-2xl border border-hairline bg-surface p-5 text-sm text-ink">
      <h2 className="flex items-center gap-2 text-lg font-medium"><Radio size={19} />原件直传</h2>
      <p className="text-ink-muted">文件只在两台设备间传输。建立直连需使用 STUN，双方可能看到彼此的网络地址。请仅与可信的人分享口令，并保持页面打开。</p>
      <div className="flex gap-2">
        {[true, false].map((out) => (
          <button type="button" key={String(out)} className={send === out ? 'pill-cta-primary' : 'pill-cta-secondary'}
            disabled={busy} aria-pressed={send === out} onClick={() => {
              if (send !== out) { clear(); setSend(out); setCode(''); setFile(undefined); }
            }}>
            {out ? <ArrowUpFromLine size={15} /> : <ArrowDownToLine size={15} />}{out ? '发送' : '接收'}
          </button>
        ))}
      </div>
      {send ? currentUserId ? (
        <label className="block">选择原件
          <input type="file" className="mt-2 block w-full file:mr-3 file:rounded-xl file:border file:border-hairline file:p-2"
            disabled={busy} onChange={(e) => { clear(); setFile(e.target.files?.[0]); }} />
        </label>
      ) : <p>请先登录账号创建直传口令。</p> : (
        <label className="block">发送方的 8 位口令
          <input className="mt-2 block w-full rounded-xl border border-hairline bg-page p-3 font-mono tracking-widest"
            maxLength={8} value={code} autoComplete="off" autoCapitalize="characters" disabled={busy}
            onChange={(e) => { clear(); setCode(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '')); }} />
        </label>
      )}
      {expires && <div className="rounded-xl bg-page p-4">
        <strong className="break-all font-mono text-2xl tracking-widest">{code}</strong>
        <p className="mt-1 text-xs text-ink-muted">请对方在 {expires} 前加入。请勿使用同一个账号。</p>
      </div>}
      {incoming && <div className="space-y-2 rounded-xl bg-page p-4">
        <p className="break-all">{incoming.meta.name} · {bytesLabel(incoming.meta.size)}</p>
        <p className="text-xs text-ink-muted">校验原件会占用本机内存，请确认文件来源和大小。</p>
        {[true, false].map((ok) => <button key={String(ok)} type="button" className="pill-cta-secondary mr-2"
          onClick={() => { incoming.decide(ok); setIncoming(undefined); }}>{ok ? '确认接收' : '拒绝'}</button>)}
      </div>}
      {busy && progress && <>
        <progress aria-label="直传进度" value={progress[0]} max={progress[1] || 1} className="block w-full" />
        <span className="tabular-nums-mono text-xs">{bytesLabel(progress[0])} / {bytesLabel(progress[1])}</span>
      </>}
      <p role="status">{status || error}</p>
      {result && <div className="space-y-2">
        <p className="flex items-center gap-2"><CheckCircle2 size={16} />双方校验一致 · {bytesLabel(result.size)}</p>
        <p className="break-all font-mono text-xs text-ink-muted">SHA-256 · {result.sha256}</p>
        {url && <a className="pill-cta-primary break-all" href={url} download={result.name}>保存 {result.name}</a>}
      </div>}
      <div className="flex flex-wrap gap-2">
        {busy ? <button type="button" className="pill-cta-secondary" onClick={() => active.current?.abort()}>取消直传</button>
          : <button type="button" className="pill-cta-primary" disabled={send ? !file || !currentUserId : code.length !== 8}
              onClick={() => void start()}>{error ? '重试直传' : send ? '创建直传口令' : '加入直传'}</button>}
        {!busy && onSwitchToVault && <button type="button" className="pill-cta-secondary"
          onClick={() => { if (window.confirm('切换至密匣？文件需要另行选择并确认上传。')) onSwitchToVault(); }}>改走密匣</button>}
      </div>
      {error && <p className="text-ink-muted">文件未上传至云端。可重试直连，或手动使用密匣。</p>}
    </section>
  );
}

export default P2PTransferPanel;
