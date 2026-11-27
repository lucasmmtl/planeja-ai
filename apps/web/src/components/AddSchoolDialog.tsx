import { localSchoolResponseSchema, type LocalSchoolResponse } from '@planejai/shared';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { ApiError, apiFetch } from '../lib/api';
import { IconX } from './icons';
import { emptySchool, SchoolFields, schoolPayload, type SchoolFormValue } from './SchoolFields';

/** Cadastro de outra escola em que o professor leciona. */
export function AddSchoolDialog({ onClose, onCreated }: { onClose: () => void; onCreated: (result: LocalSchoolResponse) => void }) {
  const [school, setSchool] = useState<SchoolFormValue>(emptySchool);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const dialogRef = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (!dialog.open) dialog.showModal();
    // showModal() foca o primeiro elemento focável (o botão fechar); o professor começa pelo nome.
    dialog.querySelector<HTMLInputElement>('input')?.focus();
  }, []);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setSaving(true);
    setError(null);
    try {
      const result = await apiFetch('/local/schools', localSchoolResponseSchema, {
        method: 'POST',
        body: JSON.stringify(schoolPayload(school)),
      });
      onCreated(result);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Não foi possível salvar. Tente novamente.');
      setSaving(false);
    }
  };

  return (
    <dialog
      ref={dialogRef}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onClick={(e) => {
        if (e.target === dialogRef.current) onClose();
      }}
      className="m-auto w-[calc(100%-2rem)] max-w-md rounded-2xl border border-stone-200 bg-white p-0 text-stone-800 shadow-xl backdrop:bg-stone-900/30 dark:backdrop:bg-black/60"
      aria-labelledby="add-school-title"
    >
      <form onSubmit={submit} className="p-6">
        <div className="flex items-start justify-between gap-4">
          <div>
            <h2 id="add-school-title" className="text-lg font-semibold tracking-tight text-stone-900">
              Adicionar escola
            </h2>
            <p className="mt-1 text-sm text-stone-600">Outra escola em que você leciona. Depois, escolha-a no topo da tela.</p>
          </div>
          <button type="button" onClick={onClose} className="rounded-lg p-1.5 text-stone-500 hover:bg-stone-100" aria-label="Fechar">
            <IconX width={16} height={16} />
          </button>
        </div>

        <div className="mt-5 space-y-4">
          <SchoolFields value={school} onChange={setSchool} />
        </div>

        {error && <p className="mt-4 rounded-xl bg-rose-50 px-3 py-2 text-sm text-rose-700">{error}</p>}

        <div className="mt-6 flex justify-end gap-2">
          <button type="button" onClick={onClose} className="rounded-xl px-4 py-2 text-sm font-medium text-stone-700 hover:bg-stone-100">
            Cancelar
          </button>
          <button
            type="submit"
            disabled={saving}
            className="rounded-xl bg-stone-900 px-4 py-2 text-sm font-medium text-white transition hover:bg-stone-700 disabled:opacity-60"
          >
            {saving ? 'Salvando…' : 'Adicionar'}
          </button>
        </div>
      </form>
    </dialog>
  );
}
