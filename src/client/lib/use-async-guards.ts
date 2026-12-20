import { useCallback, useEffect, useRef } from 'react';

// Each independent result list owns one generation. Changing account or
// unmounting also invalidates requests which cannot be cancelled.
export function useLatestRequest(scope?: string) {
  const generation = useRef(0);
  useEffect(() => () => { generation.current += 1; }, [scope]);
  return useCallback(() => {
    const id = ++generation.current;
    return () => generation.current === id;
  }, []);
}

export function useCopyTimer() {
  const timer = useRef<number | undefined>(undefined);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      window.clearTimeout(timer.current);
    };
  }, []);
  return useCallback((reset: () => void, delay: number) => {
    if (!mounted.current) return;
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(reset, delay);
  }, []);
}
