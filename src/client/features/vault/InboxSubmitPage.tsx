import { useEffect, useRef, useState } from 'react';
import { Inbox, FileCheck2 } from 'lucide-react';
import type { InboxInviteRecord, InboxSubmitPageProps, InboxSubmissionRecord } from '../../../shared/v70-contracts';
import { apiJson } from '../../lib/api';

type Remaining = { remainingFiles: number; remainingBytes: number };
type Invite = Pick<InboxInviteRecord, 'title' | 'expiresAt'> & Remaining;

export function InboxSubmitPage({ token }: InboxSubmitPageProps) {
  return <SubmissionForm key={token} token={token} />;
}

function SubmissionForm({ token }: InboxSubmitPageProps) {
  const endpoint = '/api/inbox/public/' + encodeURIComponent(token);
  const [invite, setInvite] = useState<Invite>();
  const [error, setError] = useState('');
  const [files, setFiles] = useState<File[]>([]);
  const [submitted, setSubmitted] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const upload = useRef<AbortController | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    const controller = new AbortController();
    apiJson<{ invite: Invite }>(endpoint, { signal: controller.signal, cache: 'no-store' })
      .then(({ invite }) => {
        if (controller.signal.aborted || !mountedRef.current) return;
        if (!invite) throw new Error('邀请不存在或已过期');
        setInvite(invite);
      })
      .catch((err) => {
        if (!controller.signal.aborted && mountedRef.current) {
          setError(err instanceof Error ? err.message : '无法打开邀请');
        }
      });
    return () => {
      mountedRef.current = false;
      controller.abort();
      upload.current?.abort();
      upload.current = null;
    };
  }, [endpoint]);

  const total = files.reduce((sum, file) => sum + file.size, 0);
  const invalid = files.some((file) => !file.size || file.size > 16 * 1024 ** 2)
    ? '每个文件必须非空且不超过 16 MiB'
    : invite && (files.length > invite.remainingFiles || total > invite.remainingBytes)
      ? '超出收件箱剩余额度，请减少文件后重试' : '';
  async function submit(label: string) {
    if (!invite || !files.length || invalid || upload.current) return;
    setError('');
    setBusy(true);
    const controller = new AbortController();
    upload.current = controller;
    try {
      for (const file of files) {
        if (controller.signal.aborted || !mountedRef.current) return;
        const data = new FormData();
        data.set('file', file);
        data.set('submitterLabel', label);
        const { submission, remainingFiles, remainingBytes } = await apiJson<Remaining & { submission: InboxSubmissionRecord }>(
          endpoint + '/upload', { method: 'POST', body: data, signal: controller.signal },
        );
        if (controller.signal.aborted || !mountedRef.current) return;
        if (!submission?.id) throw new Error('未收到投稿回执，请联系收件人确认');
        setSubmitted((list) => [...list, file.name]);
        setInvite((prev) => (prev ? { ...prev, remainingFiles, remainingBytes } : prev));
        setFiles((list) => list.slice(1));
      }
    } catch (err) {
      if (controller.signal.aborted || !mountedRef.current) return;
      setError(err instanceof Error ? err.message : '提交失败');
    } finally {
      if (upload.current === controller) {
        upload.current = null;
      }
      if (mountedRef.current) {
        if (input.current) input.current.value = '';
        setBusy(false);
      }
    }
  }

  return (
    <main data-testid="inbox-submit" className="mx-auto max-w-2xl space-y-5 px-6 py-16 text-sm text-ink">
      <div className="flex items-center gap-2 text-accent-ink"><Inbox size={18} />单向收件箱</div>
      <h1 className="text-3xl font-medium">{invite?.title ?? (error ? '无法打开邀请' : '正在核对邀请…')}</h1>
      {invite && (
        <form className="space-y-5 rounded-3xl border border-hairline bg-surface p-6"
          onSubmit={(event) => {
            event.preventDefault();
            void submit(String(new FormData(event.currentTarget).get('label') ?? '').trim());
          }}>
          <p>可再提交 {invite.remainingFiles} 件 · {(invite.remainingBytes / 1048576).toFixed(2)} MiB</p>
          <p className="text-ink-muted">截止于 {new Date(invite.expiresAt).toLocaleString()}。收件人会收到文件原件及其元数据。你只能提交文件，无法浏览其他人的来件。</p>
          <label className="block">投稿署名（可选）
            <input name="label" maxLength={60} disabled={busy} className="mt-2 block w-full rounded-xl border border-hairline bg-page p-3" />
          </label>
          <label className="block">选择文件 · 单件上限 16 MiB
            <input type="file" multiple ref={input} disabled={busy || !invite.remainingFiles || !invite.remainingBytes}
              className="mt-2 block w-full file:mr-3 file:rounded-xl file:border file:border-hairline file:p-2"
              onChange={(e) => { setFiles(Array.from(e.target.files ?? [])); setError(''); }} />
          </label>
          {files.length > 0 && <ul className="space-y-1 break-all">
            {files.map((file, i) => <li key={i}>{file.name} · {Math.ceil(file.size / 1024)} KiB</li>)}
          </ul>}
          <button className="pill-cta-primary" disabled={busy || !!invalid || !files.length}>
            {busy ? `正在投稿 · 剩余 ${files.length} 件` : '确认提交原件'}
          </button>
        </form>
      )}
      {submitted.length > 0 && <div role="status" className="space-y-2 break-all">
        <p className="flex items-center gap-2"><FileCheck2 size={17} />已提交 {submitted.length} 件，等待收件人审核</p>
        <p className="text-ink-muted">{submitted.join('、')}</p>
      </div>}
      {(error || invalid) && <p role="alert">{error || invalid}</p>}
    </main>
  );
}

export default InboxSubmitPage;
