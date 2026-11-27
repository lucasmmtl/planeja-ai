import { demoDashboardSchema, type DemoDashboard } from '@planejai/shared';
import { useCallback, useEffect, useState } from 'react';
import { ApiError, apiFetch } from '../lib/api';

export type DashboardState =
  | { state: 'loading' }
  | { state: 'ready'; data: DemoDashboard; refreshing: boolean }
  | { state: 'error'; message: string };

export function useDashboard() {
  const [status, setStatus] = useState<DashboardState>({ state: 'loading' });
  const [version, setVersion] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    setStatus((prev) => (prev.state === 'ready' ? { ...prev, refreshing: true } : { state: 'loading' }));

    apiFetch('/demo/dashboard', demoDashboardSchema, { signal: controller.signal })
      .then((data) => setStatus({ state: 'ready', data, refreshing: false }))
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        setStatus({
          state: 'error',
          message: error instanceof ApiError ? error.message : 'Erro desconhecido.',
        });
      });

    return () => controller.abort();
  }, [version]);

  const reload = useCallback(() => setVersion((v) => v + 1), []);
  return { status, reload };
}
