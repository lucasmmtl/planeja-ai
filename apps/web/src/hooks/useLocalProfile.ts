import { localProfileSchema, type LocalProfile, type LocalSetupRequest } from '@planejai/shared';
import { useCallback, useEffect, useState } from 'react';
import { ApiError, apiFetch } from '../lib/api';

export type ProfileState =
  | { state: 'loading' }
  | { state: 'ready'; profile: LocalProfile }
  | { state: 'error'; message: string };

/** Professor cadastrado neste computador (instalação local, sem login). */
export function useLocalProfile() {
  const [status, setStatus] = useState<ProfileState>({ state: 'loading' });
  const [version, setVersion] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    setStatus({ state: 'loading' });
    apiFetch('/local/profile', localProfileSchema, { signal: controller.signal })
      .then((profile) => setStatus({ state: 'ready', profile }))
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        setStatus({ state: 'error', message: error instanceof ApiError ? error.message : 'Erro desconhecido.' });
      });
    return () => controller.abort();
  }, [version]);

  const reload = useCallback(() => setVersion((v) => v + 1), []);

  const setup = useCallback(async (input: LocalSetupRequest) => {
    const profile = await apiFetch('/local/setup', localProfileSchema, {
      method: 'POST',
      body: JSON.stringify(input),
    });
    setStatus({ state: 'ready', profile });
  }, []);

  /** Relê o perfil sem a tela de carregamento (ex.: escola editada ou excluída pelo chat). */
  const refresh = useCallback(() => {
    apiFetch('/local/profile', localProfileSchema)
      .then((profile) => setStatus({ state: 'ready', profile }))
      .catch(() => {
        // Falha momentânea: mantém o perfil atual; a próxima atualização tenta de novo.
      });
  }, []);

  /** Troca o perfil pelo devolvido pela API (ex.: depois de adicionar uma escola). */
  const update = useCallback((profile: LocalProfile) => setStatus({ state: 'ready', profile }), []);

  return { status, reload, refresh, setup, update };
}
