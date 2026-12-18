import { useEffect, useId, useRef, useState } from 'react';
import { LockKeyhole, MailOpen, X } from 'lucide-react';
import type { CapsuleSatelliteModalProps, TimeCapsuleRecord } from '../../../shared/v70-contracts';
import { useNativeDialogLightDismiss } from '../../components/use-dialog-a11y';

export function CapsuleSatelliteModal(props: CapsuleSatelliteModalProps) {
  if (!props.open || !props.capsule) return null;
  return <CapsuleDialog key={props.capsule.id} {...props} capsule={props.capsule} />;
}

function CapsuleDialog({ capsule, onClose, onOpenCapsule, onNavigateRef }: CapsuleSatelliteModalProps & { capsule: TimeCapsuleRecord }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const [result, setResult] = useState<TimeCapsuleRecord>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  // Only an explicit server response can open a capsule. A refreshed revocation always wins.
  const current = capsule.status === 'sealed' && result ? result : capsule;
  const opened = current.status === 'opened';
  const open = async () => {
    if (busy || !current.canOpenNow || current.status !== 'sealed') return;
    setBusy(true);
    setError('');
    try {
      const record = await onOpenCapsule(current.id);
      if (record.id !== current.id || record.status !== 'opened') throw new Error('未收到胶囊开启确认，请刷新后重试。');
      setResult(record);
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : '暂时无法开启，请稍后再试。');
    } finally {
      setBusy(false);
    }
  };
  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);
  useNativeDialogLightDismiss(dialog, onClose);
  return (
    <dialog
      ref={dialog}
      data-testid="capsule-modal"
      aria-labelledby={titleId}
      {...({ closedby: 'any' } as Record<string, string>)}
      onCancel={(e) => { e.preventDefault(); onClose(); }}
      onClose={onClose}
      className="m-auto max-h-[85dvh] w-[min(92vw,30rem)] overflow-y-auto rounded-3xl border border-hairline bg-surface p-6 text-ink shadow-xl backdrop:bg-black/60"
    >
      <header className="flex items-center justify-between text-xs text-ink-muted">
        <span className="flex items-center gap-2">{opened ? <MailOpen size={18} /> : <LockKeyhole size={18} />} 时光胶囊</span>
        <button type="button" aria-label="关闭" className="rounded-full p-2 hover:bg-surface-hover" onClick={onClose}><X size={18} /></button>
      </header>
      <h2 id={titleId} className="mt-3 text-xl font-medium break-words">{current.title}</h2>
      <p className="mt-2 text-sm text-ink-muted">{current.senderName} → {current.recipientName}</p>
      {current.status === 'revoked' ? <p className="mt-4">寄件人已撤回这枚胶囊。</p> : (
        <p className="mt-2 text-xs text-ink-muted">约定开启时间 · {new Date(current.unlockAt).toLocaleString('zh-CN')}</p>
      )}
      {current.status === 'sealed' && (
        <div className="mt-5">
          {current.canOpenNow
            ? <button type="button" className="pill-cta-primary px-5 py-3 text-sm" disabled={busy} onClick={open}>{busy ? '正在开启…' : '开启时光胶囊'}</button>
            : <p className="text-sm">仍在封存中。约定时间到达后，请收件人刷新星球再开启。</p>}
        </div>
      )}
      {error && <p role="alert" className="mt-3 text-sm text-postmark">{error}</p>}
      {opened && (
        <div className="mt-6">
          <p className="rounded-2xl bg-paper p-4 text-sm leading-7 break-words whitespace-pre-wrap">{current.bodyText ?? '正文仅对收寄双方可见。'}</p>
          <ul className="mt-4 list-none space-y-2 p-0 text-sm">
            {current.linkedRefs.map((ref, i) => {
              const href = ref.href;
              if (!ref.available || !href || !href.startsWith('/') || href.startsWith('//') || /[\\\t\r\n]/.test(href)) {
                return <li key={i} className="text-ink-muted">关联内容已失效或不可见</li>;
              }
              return <li key={i}><a className="text-accent-ink underline" href={href} onClick={(e) => {
                if (!onNavigateRef || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
                e.preventDefault();
                onClose();
                onNavigateRef(href);
              }}>{ref.label}</a></li>;
            })}
          </ul>
        </div>
      )}
    </dialog>
  );
}

export default CapsuleSatelliteModal;
