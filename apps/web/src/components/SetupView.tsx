import type { LocalSetupRequest } from '@planejai/shared';
import { useState, type FormEvent } from 'react';
import { ApiError } from '../lib/api';
import { Logo } from './icons';
import { emptySchool, inputClass, SchoolFields, schoolPayload, type SchoolFormValue } from './SchoolFields';

/**
 * Primeiro acesso neste computador: o professor informa o nome e a escola.
 * Depois disso o sistema abre direto no chat; outras escolas são adicionadas pelo seletor no topo.
 */
export function SetupView({ onSubmit }: { onSubmit: (input: LocalSetupRequest) => Promise<void> }) {
  const [fullName, setFullName] = useState('');
  const [school, setSchool] = useState<SchoolFormValue>(emptySchool);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setSaving(true);
    setError(null);
    try {
      await onSubmit({ fullName, ...schoolPayload(school) });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Não foi possível salvar. Tente novamente.');
      setSaving(false);
    }
  };

  return (
    <div className="grid h-full place-items-center overflow-y-auto bg-page px-4 py-10 text-stone-800">
      <form onSubmit={submit} className="w-full max-w-md rounded-2xl border border-stone-200 bg-white p-6 shadow-sm sm:p-8">
        <Logo className="h-8" />
        <h1 className="mt-5 text-xl font-semibold tracking-tight text-stone-900">Bem-vindo(a) ao PlanejAI</h1>
        <p className="mt-1 text-sm text-stone-600">
          Antes de começar, informe seu nome e a escola em que você leciona. Tudo fica salvo apenas neste computador.
          Se você dá aula em mais de uma escola, poderá adicionar as outras depois.
        </p>

        <div className="mt-6 space-y-4">
          <label className="block">
            <span className="mb-1 block text-sm font-medium text-stone-700">Seu nome</span>
            <input className={inputClass} value={fullName} onChange={(e) => setFullName(e.target.value)} required minLength={2} maxLength={120} autoFocus autoComplete="name" />
          </label>
          <SchoolFields value={school} onChange={setSchool} />
        </div>

        {error && <p className="mt-4 rounded-xl bg-rose-50 px-3 py-2 text-sm text-rose-700">{error}</p>}

        <button
          type="submit"
          disabled={saving}
          className="mt-6 w-full rounded-xl bg-stone-900 px-4 py-2.5 text-sm font-medium text-white transition hover:bg-stone-700 disabled:opacity-60"
        >
          {saving ? 'Salvando…' : 'Começar'}
        </button>
      </form>
    </div>
  );
}
