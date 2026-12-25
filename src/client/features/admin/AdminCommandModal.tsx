import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { Cloud, CornerDownLeft, FileText, HardDrive, Search, ShieldAlert, X } from 'lucide-react';
import type { VaultFileRecord } from '../../../shared/types';
import type { VaultUploadRequestRecord } from '../../../shared/vault-upload-types';
import type { AdminOverviewTabId } from './AdminOverviewPanel';

export type AdminCommandModuleItem = {
  id: AdminOverviewTabId;
  label: string;
  domainLabel: string;
  description: string;
  keywords: string[];
  badge?: number;
};

type AdminCommandModalProps = {
  open: boolean;
  onClose: () => void;
  modules: readonly AdminCommandModuleItem[];
  vaultFiles: VaultFileRecord[];
  pendingRequests: VaultUploadRequestRecord[];
  onSelectModule: (tab: AdminOverviewTabId) => void;
  onSelectVaultFile: (file: VaultFileRecord) => void;
  onSelectPendingRequest: (req: VaultUploadRequestRecord) => void;
};

type CommandEntry =
  | { kind: 'request'; id: string; request: VaultUploadRequestRecord }
  | { kind: 'module'; id: string; module: AdminCommandModuleItem }
  | { kind: 'file'; id: string; file: VaultFileRecord };

function formatBytesShort(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GiB`;
}

export function AdminCommandModal({
  open,
  onClose,
  modules,
  vaultFiles,
  pendingRequests,
  onSelectModule,
  onSelectVaultFile,
  onSelectPendingRequest,
}: AdminCommandModalProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const pointerDownOutsideRef = useRef(false);

  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open) {
      setQuery('');
      setActiveIndex(0);
      if (!dialog.open) {
        dialog.showModal();
      }
      requestAnimationFrame(() => {
        inputRef.current?.focus();
      });
    } else if (dialog.open) {
      dialog.close();
    }
  }, [open]);

  const { matchedRequests, matchedModules, matchedFiles, flatEntries } = useMemo(() => {
    const q = query.trim().toLowerCase();

    const reqs = pendingRequests
      .filter((req) => {
        if (!q) return true;
        const hay = [
          req.displayName ?? '',
          req.username ?? '',
          req.userId,
          req.reason,
          '待审',
          '申请',
          '放行',
          'vault',
        ]
          .join(' ')
          .toLowerCase();
        return hay.includes(q);
      })
      .slice(0, q ? 8 : 5);

    const mods = modules.filter((mod) => {
      if (!q) return true;
      const hay = [
        mod.id,
        mod.label,
        mod.domainLabel,
        mod.description,
        ...mod.keywords,
      ]
        .join(' ')
        .toLowerCase();
      return hay.includes(q);
    });

    const files = vaultFiles
      .filter((file) => {
        if (!q) return true;
        const hay = [
          file.name,
          file.sha256,
          file.ownerUsername ?? '',
          file.ownerDisplayName ?? '',
          file.ownerUserId ? '' : '站主',
          file.storageBackend === 'gdrive' ? 'gdrive 谷歌云盘 drive' : 'r2 密匣',
        ]
          .join(' ')
          .toLowerCase();
        return hay.includes(q);
      })
      .slice(0, q ? 14 : 6);

    const flat: CommandEntry[] = [
      ...reqs.map((request) => ({
        kind: 'request' as const,
        id: `req:${request.id}`,
        request,
      })),
      ...mods.map((module) => ({
        kind: 'module' as const,
        id: `mod:${module.id}`,
        module,
      })),
      ...files.map((file) => ({
        kind: 'file' as const,
        id: `file:${file.id}`,
        file,
      })),
    ];

    return {
      matchedRequests: reqs,
      matchedModules: mods,
      matchedFiles: files,
      flatEntries: flat,
    };
  }, [modules, pendingRequests, query, vaultFiles]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query]);

  useEffect(() => {
    if (activeIndex >= flatEntries.length && flatEntries.length > 0) {
      setActiveIndex(flatEntries.length - 1);
    }
  }, [activeIndex, flatEntries.length]);

  useEffect(() => {
    const container = listRef.current;
    if (!container) return;
    const activeEl = container.querySelector<HTMLElement>('[data-command-active="true"]');
    activeEl?.scrollIntoView({ block: 'nearest' });
  }, [activeIndex]);

  const executeEntry = (entry: CommandEntry | undefined) => {
    if (!entry) return;
    onClose();
    if (entry.kind === 'module') {
      onSelectModule(entry.module.id);
    } else if (entry.kind === 'file') {
      onSelectVaultFile(entry.file);
    } else {
      onSelectPendingRequest(entry.request);
    }
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      if (flatEntries.length === 0) return;
      setActiveIndex((prev) => (prev + 1) % flatEntries.length);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      if (flatEntries.length === 0) return;
      setActiveIndex((prev) => (prev - 1 + flatEntries.length) % flatEntries.length);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      executeEntry(flatEntries[activeIndex]);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      onClose();
    }
  };

  const indexOffsetRequests = 0;
  const indexOffsetModules = matchedRequests.length;
  const indexOffsetFiles = matchedRequests.length + matchedModules.length;

  return (
    <dialog
      ref={dialogRef}
      aria-label="整理台快捷跳转命令面板"
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onPointerDown={(event) => {
        pointerDownOutsideRef.current = event.target === dialogRef.current;
      }}
      onClick={(event) => {
        if (pointerDownOutsideRef.current && event.target === dialogRef.current) {
          onClose();
        }
        pointerDownOutsideRef.current = false;
      }}
      className="m-auto mt-[8vh] w-[min(640px,calc(100vw-24px))] overflow-hidden rounded-[22px] border border-hairline-strong bg-surface p-0 text-ink shadow-2xl"
    >
      <div onKeyDown={handleKeyDown} className="flex max-h-[76dvh] flex-col">
        {/* Search Input Header */}
        <div className="flex items-center gap-3 border-b border-hairline bg-paper/90 px-4 py-3.5">
          <Search className="h-4.5 w-4.5 shrink-0 text-ink-muted" aria-hidden="true" />
          <input
            ref={inputRef}
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索管理模块、密匣文件名、上传者或待审用户……"
            aria-label="搜索管理模块、密匣文件或待审申请"
            className="min-w-0 flex-1 bg-transparent text-[14.5px] text-ink placeholder:text-ink-muted focus:outline-none"
          />
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭命令面板"
            className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-hairline bg-surface text-ink-muted hover:text-ink"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        {/* Results List */}
        <div
          ref={listRef}
          role="listbox"
          aria-label="搜索结果"
          className="flex-1 space-y-4 overflow-y-auto px-3 py-3"
        >
          {flatEntries.length === 0 ? (
            <div className="px-4 py-10 text-center text-[13.5px] text-ink-muted">
              没有找到与「{query}」匹配的模块、密匣文件或待审申请。
            </div>
          ) : (
            <>
              {/* Group 1: Pending Upload Requests */}
              {matchedRequests.length > 0 && (
                <div>
                  <div className="mb-1.5 flex items-center justify-between px-2 text-[11px] font-medium tracking-wide text-postmark">
                    <span>待审密匣上传申请</span>
                    <span className="tabular-nums-mono">{matchedRequests.length}</span>
                  </div>
                  <div className="space-y-1">
                    {matchedRequests.map((req, idx) => {
                      const entryIdx = indexOffsetRequests + idx;
                      const active = activeIndex === entryIdx;
                      return (
                        <button
                          key={req.id}
                          type="button"
                          role="option"
                          aria-selected={active}
                          data-command-active={active ? 'true' : 'false'}
                          onMouseEnter={() => setActiveIndex(entryIdx)}
                          onClick={() => executeEntry(flatEntries[entryIdx])}
                          className={[
                            'flex w-full items-center justify-between gap-3 rounded-[13px] border px-3 py-2.5 text-left transition-colors',
                            active
                              ? 'border-accent/50 bg-paper text-ink'
                              : 'border-transparent bg-transparent text-ink hover:bg-surface-hover',
                          ].join(' ')}
                        >
                          <div className="flex min-w-0 flex-1 items-center gap-2.5">
                            <ShieldAlert className="h-4 w-4 shrink-0 text-postmark" aria-hidden="true" />
                            <div className="min-w-0 flex-1">
                              <div className="flex flex-wrap items-center gap-1.5 text-[13.5px] font-medium">
                                <span className="truncate">
                                  {req.displayName || req.username || req.userId}
                                </span>
                                {req.username && (
                                  <span className="tabular-nums-mono text-[11.5px] font-normal text-ink-muted">
                                    @{req.username}
                                  </span>
                                )}
                              </div>
                              <div className="truncate text-[12px] text-ink-muted">
                                {req.reason || '申请密匣上传权限'}
                              </div>
                            </div>
                          </div>
                          <span className="shrink-0 rounded-full bg-postmark/15 px-2 py-0.5 text-[11px] font-medium text-postmark">
                            去审批
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Group 2: Admin Modules */}
              {matchedModules.length > 0 && (
                <div>
                  <div className="mb-1.5 flex items-center justify-between px-2 text-[11px] font-medium tracking-wide text-ink-muted">
                    <span>整理台模块</span>
                    <span className="tabular-nums-mono">{matchedModules.length}</span>
                  </div>
                  <div className="space-y-1">
                    {matchedModules.map((mod, idx) => {
                      const entryIdx = indexOffsetModules + idx;
                      const active = activeIndex === entryIdx;
                      return (
                        <button
                          key={mod.id}
                          type="button"
                          role="option"
                          aria-selected={active}
                          data-command-active={active ? 'true' : 'false'}
                          onMouseEnter={() => setActiveIndex(entryIdx)}
                          onClick={() => executeEntry(flatEntries[entryIdx])}
                          className={[
                            'flex w-full items-center justify-between gap-3 rounded-[13px] border px-3 py-2.5 text-left transition-colors',
                            active
                              ? 'border-accent/50 bg-paper text-ink'
                              : 'border-transparent bg-transparent text-ink hover:bg-surface-hover',
                          ].join(' ')}
                        >
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="text-[13.5px] font-medium text-ink">{mod.label}</span>
                              <span className="rounded-full border border-hairline bg-surface px-2 py-0.5 text-[10.5px] text-ink-muted">
                                {mod.domainLabel}
                              </span>
                              {typeof mod.badge === 'number' && mod.badge > 0 && (
                                <span className="tabular-nums-mono rounded-full bg-postmark px-2 py-0.5 text-[10.5px] font-medium text-cta-text">
                                  {mod.badge}
                                </span>
                              )}
                            </div>
                            <div className="mt-0.5 truncate text-[12px] text-ink-muted">
                              {mod.description}
                            </div>
                          </div>
                          <span className="tabular-nums-mono shrink-0 text-[11px] text-ink-muted">
                            ?tab={mod.id}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Group 3: Vault Files */}
              {matchedFiles.length > 0 && (
                <div>
                  <div className="mb-1.5 flex items-center justify-between px-2 text-[11px] font-medium tracking-wide text-ink-muted">
                    <span>密匣文件（点击定位并筛选）</span>
                    <span className="tabular-nums-mono">{matchedFiles.length}</span>
                  </div>
                  <div className="space-y-1">
                    {matchedFiles.map((file, idx) => {
                      const entryIdx = indexOffsetFiles + idx;
                      const active = activeIndex === entryIdx;
                      const isGdrive = file.storageBackend === 'gdrive';
                      return (
                        <button
                          key={file.id}
                          type="button"
                          role="option"
                          aria-selected={active}
                          data-command-active={active ? 'true' : 'false'}
                          onMouseEnter={() => setActiveIndex(entryIdx)}
                          onClick={() => executeEntry(flatEntries[entryIdx])}
                          className={[
                            'flex w-full items-center justify-between gap-3 rounded-[13px] border px-3 py-2.5 text-left transition-colors',
                            active
                              ? 'border-accent/50 bg-paper text-ink'
                              : 'border-transparent bg-transparent text-ink hover:bg-surface-hover',
                          ].join(' ')}
                        >
                          <div className="flex min-w-0 flex-1 items-center gap-2.5">
                            <FileText className="h-4 w-4 shrink-0 text-accent" aria-hidden="true" />
                            <div className="min-w-0 flex-1">
                              <div className="truncate text-[13.5px] font-medium text-ink">
                                {file.name}
                              </div>
                              <div className="tabular-nums-mono mt-0.5 flex flex-wrap items-center gap-2 text-[11.5px] text-ink-muted">
                                <span>
                                  {file.ownerUserId
                                    ? `@${file.ownerUsername || file.ownerUserId}`
                                    : '站主'}
                                </span>
                                <span>·</span>
                                <span>{formatBytesShort(file.size)}</span>
                              </div>
                            </div>
                          </div>
                          <span
                            className={[
                              'inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[11px]',
                              isGdrive
                                ? 'bg-accent/12 text-accent'
                                : 'border border-hairline bg-surface text-ink-muted',
                            ].join(' ')}
                          >
                            {isGdrive ? (
                              <Cloud className="h-3 w-3" aria-hidden="true" />
                            ) : (
                              <HardDrive className="h-3 w-3" aria-hidden="true" />
                            )}
                            <span>{isGdrive ? '云盘' : 'R2'}</span>
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </>
          )}
        </div>

        {/* Keyboard Hints Footer */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-hairline bg-paper/80 px-4 py-2.5 text-[11.5px] text-ink-muted">
          <div className="flex items-center gap-3">
            <span className="inline-flex items-center gap-1">
              <kbd className="rounded border border-hairline bg-surface px-1.5 py-0.5 text-[10.5px] text-ink">
                ↑↓
              </kbd>
              切换
            </span>
            <span className="inline-flex items-center gap-1">
              <kbd className="inline-flex items-center rounded border border-hairline bg-surface px-1.5 py-0.5 text-[10.5px] text-ink">
                <CornerDownLeft className="h-3 w-3" aria-hidden="true" />
              </kbd>
              跳转
            </span>
            <span className="inline-flex items-center gap-1">
              <kbd className="rounded border border-hairline bg-surface px-1.5 py-0.5 text-[10.5px] text-ink">
                Esc
              </kbd>
              关闭
            </span>
          </div>
          <span className="tabular-nums-mono">共 {flatEntries.length} 项结果</span>
        </div>
      </div>
    </dialog>
  );
}
