import { SCHOOL_NETWORKS, type SchoolNetwork } from '@planejai/shared';

export const NETWORK_LABELS: Record<SchoolNetwork, string> = {
  municipal: 'Municipal',
  estadual: 'Estadual',
  privada: 'Privada',
  federal: 'Federal',
};

export const inputClass =
  'w-full rounded-xl border border-stone-300 bg-white px-3 py-2 text-sm text-stone-900 outline-none transition placeholder:text-stone-400 focus:border-stone-500 focus:ring-2 focus:ring-stone-200';

export interface SchoolFormValue {
  schoolName: string;
  city: string;
  state: string;
  network: SchoolNetwork | '';
}

export const emptySchool: SchoolFormValue = { schoolName: '', city: '', state: '', network: '' };

/** Converte o formulário no corpo das rotas `/local/setup` e `/local/schools`. */
export function schoolPayload(value: SchoolFormValue) {
  return {
    schoolName: value.schoolName,
    city: value.city || null,
    state: value.state || null,
    network: value.network || null,
  };
}

/** Campos de uma escola: usados no primeiro acesso e em "Adicionar escola". */
export function SchoolFields({
  value,
  onChange,
  autoFocus = false,
}: {
  value: SchoolFormValue;
  onChange: (value: SchoolFormValue) => void;
  autoFocus?: boolean;
}) {
  const set = <K extends keyof SchoolFormValue>(key: K, v: SchoolFormValue[K]) => onChange({ ...value, [key]: v });

  return (
    <>
      <label className="block">
        <span className="mb-1 block text-sm font-medium text-stone-700">Escola</span>
        <input
          className={inputClass}
          value={value.schoolName}
          onChange={(e) => set('schoolName', e.target.value)}
          required
          minLength={2}
          maxLength={160}
          placeholder="Nome da escola"
          autoFocus={autoFocus}
        />
      </label>
      <div className="grid grid-cols-[1fr_5rem] gap-3">
        <label className="block">
          <span className="mb-1 block text-sm font-medium text-stone-700">
            Cidade <span className="font-normal text-stone-400">(opcional)</span>
          </span>
          <input className={inputClass} value={value.city} onChange={(e) => set('city', e.target.value)} maxLength={80} />
        </label>
        <label className="block">
          <span className="mb-1 block text-sm font-medium text-stone-700">UF</span>
          <input
            className={`${inputClass} uppercase`}
            value={value.state}
            onChange={(e) => set('state', e.target.value.toUpperCase())}
            maxLength={2}
            pattern="[A-Za-z]{2}"
            title="Sigla do estado (ex.: SP)"
          />
        </label>
      </div>
      <label className="block">
        <span className="mb-1 block text-sm font-medium text-stone-700">
          Rede <span className="font-normal text-stone-400">(opcional)</span>
        </span>
        <select className={inputClass} value={value.network} onChange={(e) => set('network', e.target.value as SchoolNetwork | '')}>
          <option value="">—</option>
          {SCHOOL_NETWORKS.map((n) => (
            <option key={n} value={n}>
              {NETWORK_LABELS[n]}
            </option>
          ))}
        </select>
      </label>
    </>
  );
}
