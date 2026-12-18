import { Component, type ErrorInfo, type ReactNode } from 'react';
import {
  isChunkLoadError,
  isChunkReloadInFlight,
  tryRecoverChunkLoadError,
} from '../lib/chunk-recovery';
import { logClientEvent } from '../lib/logger';

type ErrorBoundaryProps = {
  children: ReactNode;
  resetKey?: string;
};

type ErrorBoundaryState = {
  hasError: boolean;
  isChunkError: boolean;
  reloading: boolean;
  errorMessage: string;
};

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = {
    hasError: false,
    isChunkError: false,
    reloading: false,
    errorMessage: '',
  };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    const reloading = isChunkReloadInFlight();
    const chunkErr = reloading || isChunkLoadError(error);
    const rawMsg = error instanceof Error ? error.message : String(error ?? '');
    return {
      hasError: true,
      isChunkError: chunkErr,
      reloading,
      errorMessage: rawMsg.replace(/\s+/g, ' ').trim().slice(0, 180),
    };
  }

  componentDidUpdate(prevProps: ErrorBoundaryProps): void {
    if (this.state.hasError && prevProps.resetKey !== this.props.resetKey) {
      this.setState({ hasError: false, isChunkError: false, reloading: false, errorMessage: '' });
    }
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('页面渲染异常:', error, info.componentStack);
    const isChunk = isChunkLoadError(error) || isChunkReloadInFlight();
    logClientEvent(
      isChunk ? 'warn' : 'error',
      'client-error',
      `React 渲染异常：${error?.message || String(error)}`,
      {
        meta: {
          isChunkError: isChunk,
          componentStack: (info.componentStack || '').slice(0, 500),
          stack: error?.stack ? error.stack.slice(0, 500) : '',
        },
        immediate: true,
      },
    );
    if (isChunk) {
      // Automatically reload once when a new deployment replaced old hashed JS chunks
      // or a transient network drop poisoned a lazy-loaded route module.
      if (tryRecoverChunkLoadError()) {
        this.setState({ reloading: true, isChunkError: true });
      }
    }
  }

  private handleRetry = (): void => {
    if (this.state.isChunkError && typeof window !== 'undefined') {
      window.location.reload();
      return;
    }
    this.setState({ hasError: false, isChunkError: false, reloading: false, errorMessage: '' });
  };

  render() {
    if (!this.state.hasError) {
      return this.props.children;
    }

    if (this.state.reloading) {
      return (
        <div
          aria-busy="true"
          className="mx-auto flex min-h-[60vh] max-w-[1280px] items-center justify-center px-6 py-16 text-[14px] text-ink-muted"
        >
          站点刚发布了新版本，正在为您自动刷新页面…
        </div>
      );
    }

    return (
      <div className="mx-auto flex min-h-[60vh] max-w-[1280px] items-center justify-center px-6 py-16">
        <section
          role="alert"
          className="w-full max-w-[480px] rounded-[20px] bg-surface p-8 text-left"
        >
          <h1 tabIndex={-1} className="text-[22px] font-medium tracking-[-0.02em] text-ink">
            {this.state.isChunkError ? '页面版本已更新，需要刷新一下' : '这一页暂时没能顺利打开'}
          </h1>
          <p className="mt-3 text-[15px] text-ink-muted">
            {this.state.isChunkError
              ? '站点刚刚发布了新版本，或当前网络波动导致子模块加载中断，刷新即可加载最新页面。'
              : '可以刷新重试，或先回到首页看看别的记录。'}
          </p>
          {this.state.errorMessage && (
            <p className="mt-3 break-all rounded-[10px] bg-paper px-3 py-2 font-mono text-[11.5px] text-ink-muted">
              {this.state.errorMessage}
            </p>
          )}
          <div className="mt-6 flex flex-wrap gap-3">
            <button type="button" className="pill-cta-primary" onClick={this.handleRetry}>
              {this.state.isChunkError ? '立即刷新' : '重试'}
            </button>
            {!this.state.isChunkError && (
              <button
                type="button"
                className="pill-cta-secondary"
                onClick={() => window.location.reload()}
              >
                刷新整页
              </button>
            )}
            <a href="/" className="pill-cta-secondary">
              返回首页
            </a>
          </div>
        </section>
      </div>
    );
  }
}
