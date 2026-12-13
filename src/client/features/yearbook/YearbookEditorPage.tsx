// Track B (Codex) owns this file — replace stub with interactive Yearbook web editor & progressive video exporter.
import type { YearbookEditorPageProps } from '../../../shared/v70-contracts';

export function YearbookEditorPage({ shareToken }: YearbookEditorPageProps) {
  return (
    <main className="mx-auto max-w-4xl px-6 py-12">
      <h1 className="text-2xl font-medium text-ink">年度回忆</h1>
      <p className="mt-2 text-sm text-ink-muted">
        {shareToken ? `正在载入年度回忆分享（${shareToken.slice(0, 8)}…）` : '可编辑、可撤回的年度回忆网页就绪。'}
      </p>
    </main>
  );
}

export default YearbookEditorPage;
