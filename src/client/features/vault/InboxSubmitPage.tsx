// Track B (Codex) owns this file — replace stub with full one-way Inbox submission page.
import type { InboxSubmitPageProps } from '../../../shared/v70-contracts';

export function InboxSubmitPage({ token }: InboxSubmitPageProps) {
  return (
    <main className="mx-auto max-w-2xl px-6 py-12">
      <h1 className="text-2xl font-medium text-ink">单向收件箱</h1>
      <p className="mt-2 text-sm text-ink-muted">邀请令牌：{token.slice(0, 8)}…</p>
    </main>
  );
}

export default InboxSubmitPage;
