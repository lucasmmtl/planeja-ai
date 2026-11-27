import type { DemoDashboard } from '@planejai/shared';
import { useMemo, useState } from 'react';
import { studentFlags, type Student } from '../../lib/dashboard';
import { formatGrade, formatPct, initials } from '../../lib/format';
import { IconSearch, IconSparkles } from '../icons';
import { FlagBadge, type AskFn } from './widgets';

type SortKey = 'fullName' | 'className' | 'absences' | 'attendancePct' | 'average';

const COLUMNS: { key: SortKey; label: string; numeric?: boolean }[] = [
  { key: 'fullName', label: 'Aluno' },
  { key: 'className', label: 'Turma' },
  { key: 'absences', label: 'Faltas', numeric: true },
  { key: 'attendancePct', label: 'Frequência', numeric: true },
  { key: 'average', label: 'Média', numeric: true },
];

const normalize = (t: string) => t.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');

export function StudentsTable({ data, onAsk }: { data: DemoDashboard; onAsk: AskFn }) {
  const [query, setQuery] = useState('');
  const [classId, setClassId] = useState<string>('all');
  const [onlyFlagged, setOnlyFlagged] = useState(false);
  const [sort, setSort] = useState<{ key: SortKey; dir: 1 | -1 }>({ key: 'fullName', dir: 1 });

  const rows = useMemo(() => {
    const q = normalize(query.trim());
    return data.students
      .map((s) => ({ student: s, flags: studentFlags(data, s) }))
      .filter(({ student, flags }) => {
        if (classId !== 'all' && student.classId !== classId) return false;
        if (onlyFlagged && flags.length === 0) return false;
        if (!q) return true;
        return normalize(student.fullName).includes(q) || normalize(student.registrationCode ?? '').includes(q);
      })
      .sort((a, b) => {
        const va = a.student[sort.key];
        const vb = b.student[sort.key];
        if (va === vb) return a.student.fullName.localeCompare(b.student.fullName);
        if (va === null) return 1;
        if (vb === null) return -1;
        return (typeof va === 'number' && typeof vb === 'number' ? va - vb : String(va).localeCompare(String(vb))) * sort.dir;
      });
  }, [data, query, classId, onlyFlagged, sort]);

  const toggleSort = (key: SortKey) =>
    setSort((prev) => (prev.key === key ? { key, dir: prev.dir === 1 ? -1 : 1 } : { key, dir: key === 'fullName' || key === 'className' ? 1 : -1 }));

  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <label className="relative min-w-48 flex-1">
          <span className="sr-only">Buscar aluno</span>
          <IconSearch width={16} height={16} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-stone-400" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Buscar por nome ou matrícula"
            className="w-full rounded-xl border border-stone-200 bg-white py-2 pl-9 pr-3 text-sm outline-none transition placeholder:text-stone-400 focus:border-indigo-300 focus:ring-4 focus:ring-indigo-100"
          />
        </label>
        <select
          value={classId}
          onChange={(e) => setClassId(e.target.value)}
          className="rounded-xl border border-stone-200 bg-white px-3 py-2 text-sm outline-none focus:border-indigo-300 focus:ring-4 focus:ring-indigo-100"
          aria-label="Filtrar por turma"
        >
          <option value="all">Todas as turmas</option>
          {data.classes.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name} · {c.schoolName}
            </option>
          ))}
        </select>
        <label className="inline-flex cursor-pointer select-none items-center gap-2 rounded-xl border border-stone-200 bg-white px-3 py-2 text-sm text-stone-700">
          <input type="checkbox" checked={onlyFlagged} onChange={(e) => setOnlyFlagged(e.target.checked)} className="accent-indigo-600" />
          Só quem precisa de atenção
        </label>
      </div>

      <div className="overflow-x-auto rounded-xl border border-stone-200">
        <table className="w-full min-w-[720px] text-sm">
          <thead className="bg-stone-50 text-left text-xs uppercase tracking-wide text-stone-500">
            <tr>
              {COLUMNS.map((col) => (
                <th key={col.key} className={`px-3 py-2.5 font-medium ${col.numeric ? 'text-right' : ''}`} aria-sort={sort.key === col.key ? (sort.dir === 1 ? 'ascending' : 'descending') : 'none'}>
                  <button type="button" onClick={() => toggleSort(col.key)} className="inline-flex items-center gap-1 uppercase hover:text-stone-800">
                    {col.label}
                    <span className="text-[10px]">{sort.key === col.key ? (sort.dir === 1 ? '▲' : '▼') : ''}</span>
                  </button>
                </th>
              ))}
              <th className="px-3 py-2.5 font-medium">Situação</th>
              <th className="px-3 py-2.5" />
            </tr>
          </thead>
          <tbody className="divide-y divide-stone-100">
            {rows.length === 0 && (
              <tr>
                <td colSpan={7} className="px-3 py-8 text-center text-stone-500">
                  Nenhum aluno encontrado com esses filtros.
                </td>
              </tr>
            )}
            {rows.map(({ student, flags }) => (
              <Row key={`${student.classId}-${student.id}`} student={student} flags={flags} onAsk={onAsk} />
            ))}
          </tbody>
        </table>
      </div>
      <p className="mt-2 text-xs text-stone-500">
        {rows.length} de {data.students.length} alunos · média parcial ponderada pelas notas já lançadas
      </p>
    </div>
  );
}

function Row({ student, flags, onAsk }: { student: Student; flags: ReturnType<typeof studentFlags>; onAsk: AskFn }) {
  return (
    <tr className="group hover:bg-stone-50/70">
      <td className="px-3 py-2.5">
        <div className="flex items-center gap-2.5">
          <span className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-indigo-50 text-xs font-semibold text-indigo-700">{initials(student.fullName)}</span>
          <div className="min-w-0">
            <div className="truncate font-medium text-stone-900">{student.fullName}</div>
            <div className="text-xs text-stone-500">{student.registrationCode ?? 'sem matrícula'}</div>
          </div>
        </div>
      </td>
      <td className="px-3 py-2.5 text-stone-700">
        {student.className}
        <div className="text-xs text-stone-500">{student.schoolName}</div>
      </td>
      <td className="px-3 py-2.5 text-right tabular-nums">{student.absences}</td>
      <td className="px-3 py-2.5 text-right tabular-nums">{formatPct(student.attendancePct)}</td>
      <td className="px-3 py-2.5 text-right font-medium tabular-nums">{formatGrade(student.average)}</td>
      <td className="px-3 py-2.5">
        <div className="flex flex-wrap gap-1">
          {flags.length === 0 ? <span className="text-xs text-emerald-700">Em dia</span> : flags.map((f) => <FlagBadge key={f.kind} flag={f} />)}
        </div>
      </td>
      <td className="px-3 py-2.5 text-right">
        <button
          type="button"
          onClick={() => onAsk(`Como está ${student.fullName}?`)}
          className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-medium text-indigo-600 opacity-70 transition hover:bg-indigo-50 group-hover:opacity-100"
          aria-label={`Perguntar à IA sobre ${student.fullName}`}
        >
          <IconSparkles width={14} height={14} /> Analisar
        </button>
      </td>
    </tr>
  );
}
