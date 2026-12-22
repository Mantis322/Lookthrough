import { useCallback, useEffect, useState } from "react";

export interface Async<T> {
  data?: T;
  error?: unknown;
  loading: boolean;
  reload(): void;
}

/** Runs `load` when `key` changes. The previous value stays visible while reloading the same key. */
export function useAsync<T>(load: () => Promise<T>, key: string): Async<T> {
  const [version, setVersion] = useState(0);
  const [state, setState] = useState<{ key: string; data?: T; error?: unknown; loading: boolean }>({ key, loading: true });

  useEffect(() => {
    let stale = false;
    setState((s) => ({ key, data: s.key === key ? s.data : undefined, loading: true }));
    load().then(
      (data) => !stale && setState({ key, data, loading: false }),
      (error: unknown) => !stale && setState((s) => ({ key, data: s.data, error, loading: false })),
    );
    return () => {
      stale = true;
    };
    // `key` stands for everything `load` reads
  }, [key, version]);

  const reload = useCallback(() => setVersion((v) => v + 1), []);
  const current = state.key === key;
  return { data: current ? state.data : undefined, error: current ? state.error : undefined, loading: !current || state.loading, reload };
}
