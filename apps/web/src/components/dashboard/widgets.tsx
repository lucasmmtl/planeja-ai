import type { DemoDashboard } from '@planejai/shared';
import { useState, type ReactNode } from 'react';
import { dailyAttendance, policyFor, studentFlags, type Flag } from '../../lib/dashboard';
import { formatDate, formatDayMonth, formatGrade, formatPct, formatWeekday, plural } from '../../lib/format';
import { IconAlert, IconCheck, IconSparkles } from '../icons';

export type AskFn = (prompt: string) => void;

/** Cor da série única (validada no skill de dataviz) e do limite mínimo. */
const SERIES = 'var(--color-series)';

export function Card({
  title,
  subtitle,
  icon,
  onAsk,
  askPrompt,
  children,
  className = '',
}: {
  title: string;
  subtitle?: string;
  icon?: ReactNode;
  onAsk?: AskFn;
  askPrompt?: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section className={`flex min-w-0 flex-col rounded-2xl border border-stone-200/80 bg-white p-5 shadow-[0_1px_2px_rgba(0,0,0,0.04)] ${className}`}>
      <header className="mb-4 flex items-start justify-between gap-3">
        <div className="flex min-w-0 items-start gap-2.5">
          {icon && <span className="mt-0.5 text-stone-400">{icon}</span>}
          <div className="min-w-0">
            <h2 className="text-[15px] font-semibold text-stone-900">{title}</h2>
            {subtitle && <p className="mt-0.5 text-xs text-stone-500">{subtitle}</p>}
          </div>
        </div>
        {onAsk && askPrompt && (
          <button
            type="button"
            onClick={() => onAsk(askPrompt)}
            className="inline-flex shrink-0 items-center gap-1.5 rounded-lg px-2 py-1 text-xs font-medium text-indigo-600 transition hover:bg-indigo-50"
            title={`Perguntar: ${askPrompt}`}
          >
            <IconSparkles width={14} height={14} />
            Perguntar à IA
          </button>
        )}
      </header>
      <div className="min-w-0 flex-1">{children}</div>
    </section>
  );
}

export function KpiTile({
  label,
  value,
  hint,
  tone = 'neutral',
  icon,
}: {
  label: string;
  value: string;
  hint?: string;
  tone?: 'neutral' | 'warning' | 'good';
  icon: ReactNode;
}) {
  const toneClass =
    tone === 'warning' ? 'bg-amber-50 text-amber-700' : tone === 'good' ? 'bg-emerald-50 text-emerald-700' : 'bg-stone-100 text-stone-600';
  return (
    <div className="rounded-2xl border border-stone-200/80 bg-white p-4 shadow-[0_1px_2px_rgba(0,0,0,0.04)]">
      <div className="flex items-center justify-between">
        <span className="text-xs font-medium text-stone-500">{label}</span>
        <span className={`grid h-7 w-7 place-items-center rounded-lg ${toneClass}`}>{icon}</span>
      </div>
      <div className="mt-2 text-2xl font-semibold tracking-tight text-stone-900 tabular-nums">{value}</div>
      {hint && <div className="mt-0.5 text-xs text-stone-500">{hint}</div>}
    </div>
  );
}

export function AttendanceTrendChart({ data, minAttendance }: { data: DemoDashboard; minAttendance: number }) {
  const days = dailyAttendance(data);
  const [hover, setHover] = useState<number | null>(null);

  if (days.length === 0) return <Empty text="Nenhuma frequência registrada no período." />;

  const floor = 50; // eixo começa em 50% para dar leitura às variações (rótulo explícito no eixo)
  const toPct = (v: number) => Math.max(0, ((v - floor) / (100 - floor)) * 100);
  const hovered = hover !== null ? days[hover] : undefined;

  return (
    <div>
      <div className="relative ml-9 h-48">
        {[50, 75, 100].map((tick) => (
          <div key={tick} className="absolute inset-x-0 border-t border-dashed border-stone-200" style={{ bottom: `${toPct(tick)}%` }}>
            <span className="absolute -left-9 -translate-y-1/2 text-[11px] tabular-nums text-stone-400">{tick}%</span>
          </div>
        ))}
        <div className="absolute inset-x-0 z-[1] border-t-2 border-amber-500/80" style={{ bottom: `${toPct(minAttendance)}%` }} />

        <div className="absolute inset-0 flex items-end gap-1.5">
          {days.map((d, i) => (
            <button
              type="button"
              key={d.date}
              className="group relative flex h-full flex-1 items-end justify-center focus:outline-none"
              onMouseEnter={() => setHover(i)}
              onMouseLeave={() => setHover(null)}
              onFocus={() => setHover(i)}
              onBlur={() => setHover(null)}
              aria-label={`${formatDate(d.date)}: ${formatPct(d.pct)} de presença`}
            >
              <span
                className="w-full max-w-9 rounded-t-[4px] transition-opacity"
                style={{ height: `${Math.max(toPct(d.pct), 1.5)}%`, background: SERIES, opacity: hover === null || hover === i ? 1 : 0.45 }}
              />
            </button>
          ))}
        </div>

        {hovered && hover !== null && (
          <div
            className="pointer-events-none absolute top-1 z-10 whitespace-nowrap rounded-lg border border-stone-200 bg-white px-3 py-2 text-xs shadow-lg"
            // Ao lado da barra (nunca por cima): à direita na metade esquerda do gráfico e vice-versa.
            style={
              hover < days.length / 2
                ? { left: `calc(${((hover + 1) / days.length) * 100}% + 4px)` }
                : { right: `calc(${((days.length - hover) / days.length) * 100}% + 4px)` }
            }
          >
            <div className="font-medium text-stone-900">
              {formatWeekday(hovered.date)}, {formatDate(hovered.date)}
            </div>
            <div className="mt-0.5 tabular-nums text-stone-600">
              Presença <strong className="text-stone-900">{formatPct(hovered.pct)}</strong> · {plural(hovered.absences, 'falta', 'faltas')} em {hovered.records}
            </div>
          </div>
        )}
      </div>
      <div className="ml-9 mt-2 flex gap-1.5">
        {days.map((d) => (
          <span key={d.date} className="flex-1 text-center text-[11px] tabular-nums text-stone-400">
            {formatDayMonth(d.date)}
          </span>
        ))}
      </div>
      <div className="ml-9 mt-3 flex flex-wrap items-center gap-4 text-xs text-stone-500">
        <span className="inline-flex items-center gap-1.5">
          <span className="h-2.5 w-2.5 rounded-sm" style={{ background: SERIES }} /> Presença no dia
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="h-0.5 w-4 rounded bg-amber-500" /> Mínimo exigido ({minAttendance}%)
        </span>
      </div>
    </div>
  );
}

export function ClassAttendanceBars({ data, onAsk }: { data: DemoDashboard; onAsk?: AskFn }) {
  if (data.classes.length === 0) return <Empty text="Nenhuma turma no recorte." />;
  return (
    <ul className="space-y-4">
      {data.classes.map((c) => {
        const { minAttendance } = policyFor(data, c.schoolId);
        const below = c.attendancePct !== null && c.attendancePct < minAttendance;
        return (
          <li key={c.id}>
            <button type="button" onClick={() => onAsk?.(`Faltas do ${c.name}`)} className="group block w-full text-left">
              <div className="mb-1.5 flex items-baseline justify-between gap-2 text-sm">
                <span className="truncate">
                  <span className="font-medium text-stone-900 group-hover:text-indigo-600">{c.name}</span>
                  <span className="ml-2 text-xs text-stone-500">{c.schoolName}</span>
                </span>
                <span className="flex shrink-0 items-center gap-1 font-medium tabular-nums text-stone-900">
                  {below && <IconAlert width={14} height={14} className="text-amber-600" aria-label="Abaixo do mínimo" />}
                  {formatPct(c.attendancePct)}
                </span>
              </div>
              <div className="relative h-2.5 rounded-full bg-stone-100">
                <div className="h-full rounded-full" style={{ width: `${c.attendancePct ?? 0}%`, background: SERIES }} />
                <div className="absolute -top-1 h-[18px] w-0.5 rounded bg-amber-500/80" style={{ left: `${minAttendance}%` }} title={`Mínimo ${minAttendance}%`} />
              </div>
              <div className="mt-1 text-[11px] text-stone-500">
                {plural(c.studentCount, 'aluno', 'alunos')} · {plural(c.lessonsTaught, 'aula dada', 'aulas dadas')}
              </div>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

const STATUS_LABEL = { scheduled: 'Prevista', taught: 'Dada', cancelled: 'Cancelada' } as const;

export function TodaySchedule({ data, onAsk, compact = false }: { data: DemoDashboard; onAsk?: AskFn; compact?: boolean }) {
  if (data.todayLessons.length === 0) return <Empty text="Nenhuma aula prevista para hoje." />;
  return (
    <ol className="relative space-y-3">
      {data.todayLessons.map((l) => (
        <li key={l.id} className="flex gap-3">
          <div className="w-12 shrink-0 pt-0.5 text-right text-xs font-medium tabular-nums text-stone-500">{l.startsAt ?? '—'}</div>
          <div className="relative min-w-0 flex-1 rounded-xl border border-stone-200 bg-stone-50/60 py-2 pl-3.5 pr-3">
            <span className="absolute inset-y-2 left-0 w-1 rounded-r bg-indigo-500" />
            <div className="flex items-center justify-between gap-2">
              <span className="truncate text-sm font-medium text-stone-900">
                {l.className} · {l.subject}
              </span>
              <span className="shrink-0 rounded-full bg-white px-2 py-0.5 text-[11px] text-stone-600 ring-1 ring-stone-200">{STATUS_LABEL[l.status]}</span>
            </div>
            <div className="mt-0.5 flex items-center justify-between gap-2 text-xs text-stone-500">
              <span className="truncate">
                {l.teacher}
                {!compact && ` · ${l.schoolName}`}
              </span>
              {onAsk && l.status === 'scheduled' && (
                <button type="button" onClick={() => onAsk(`Faltas do ${l.className}`)} className="shrink-0 font-medium text-indigo-600 hover:underline">
                  Chamada
                </button>
              )}
            </div>
          </div>
        </li>
      ))}
    </ol>
  );
}

const FLAG_STYLE: Record<Flag['kind'], string> = {
  attendance: 'bg-amber-50 text-amber-800 ring-amber-200',
  grade: 'bg-rose-50 text-rose-700 ring-rose-200',
  pending: 'bg-stone-100 text-stone-600 ring-stone-200',
};

export function FlagBadge({ flag }: { flag: Flag }) {
  return (
    <span className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium ring-1 ${FLAG_STYLE[flag.kind]}`}>
      {flag.kind !== 'pending' && <IconAlert width={11} height={11} />}
      {flag.label}
    </span>
  );
}

export function AttentionList({
  data,
  onAsk,
  limit,
  compact = false,
}: {
  data: DemoDashboard;
  onAsk?: AskFn;
  limit?: number;
  compact?: boolean;
}) {
  const flagged = data.students
    .map((s) => ({ student: s, flags: studentFlags(data, s) }))
    .filter((x) => x.flags.length > 0)
    .sort((a, b) => b.flags.length - a.flags.length || (a.student.attendancePct ?? 100) - (b.student.attendancePct ?? 100));

  if (flagged.length === 0)
    return (
      <div className="flex items-center gap-2 rounded-xl bg-emerald-50 px-3 py-3 text-sm text-emerald-800">
        <IconCheck width={16} height={16} /> Nenhum aluno abaixo dos critérios.
      </div>
    );

  const shown = limit ? flagged.slice(0, limit) : flagged;
  return (
    <ul className="divide-y divide-stone-100">
      {shown.map(({ student, flags }) => (
        <li key={`${student.classId}-${student.id}`}>
          <button
            type="button"
            onClick={() => onAsk?.(`Como está ${student.fullName}?`)}
            className={`group flex w-full gap-3 py-2.5 text-left ${compact ? 'flex-col gap-1.5' : 'items-center justify-between'}`}
          >
            <div className="min-w-0">
              <div className="truncate text-sm font-medium text-stone-900 group-hover:text-indigo-600">{student.fullName}</div>
              <div className="text-xs text-stone-500">
                {student.className} · freq. {formatPct(student.attendancePct)} · média {formatGrade(student.average)}
              </div>
            </div>
            <div className={`flex flex-wrap gap-1 ${compact ? '' : 'shrink-0 justify-end'}`}>
              {flags.map((f) => (
                <FlagBadge key={f.kind} flag={f} />
              ))}
            </div>
          </button>
        </li>
      ))}
      {limit && flagged.length > limit && (
        <li className="pt-2 text-xs text-stone-500">+ {flagged.length - limit} no painel</li>
      )}
    </ul>
  );
}

const TYPE_LABEL: Record<DemoDashboard['assessments'][number]['type'], string> = {
  exam: 'Prova',
  quiz: 'Teste',
  assignment: 'Trabalho',
  project: 'Projeto',
  participation: 'Participação',
  other: 'Outro',
};

export function AssessmentsList({ data, onAsk }: { data: DemoDashboard; onAsk?: AskFn }) {
  if (data.assessments.length === 0) return <Empty text="Nenhuma avaliação cadastrada no recorte." />;
  return (
    <ul className="space-y-3">
      {data.assessments.map((a) => {
        const done = a.studentCount > 0 ? (a.gradedCount / a.studentCount) * 100 : 0;
        const complete = a.gradedCount >= a.studentCount;
        return (
          <li key={a.id} className="rounded-xl border border-stone-200 p-3">
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <div className="truncate text-sm font-medium text-stone-900">{a.title}</div>
                <div className="text-xs text-stone-500">
                  {TYPE_LABEL[a.type]} · {a.className} · {a.subject} · peso {formatGrade(a.weight)}
                  {a.date && ` · ${formatDate(a.date)}${a.time ? ` às ${a.time}` : ''}`}
                </div>
              </div>
              <div className="shrink-0 text-right">
                <div className="text-lg font-semibold leading-none tabular-nums text-stone-900">{formatGrade(a.average)}</div>
                <div className="mt-0.5 text-[11px] text-stone-500">média</div>
              </div>
            </div>
            <div className="mt-3 flex items-center gap-3">
              <div className="h-1.5 flex-1 rounded-full bg-stone-100">
                <div className="h-full rounded-full" style={{ width: `${done}%`, background: SERIES }} />
              </div>
              <span className="text-xs tabular-nums text-stone-600">
                {a.gradedCount}/{a.studentCount} lançadas
              </span>
              {!complete && onAsk && (
                <button type="button" onClick={() => onAsk('Quais notas estão pendentes?')} className="text-xs font-medium text-indigo-600 hover:underline">
                  Ver pendentes
                </button>
              )}
            </div>
          </li>
        );
      })}
    </ul>
  );
}

const EVENT_STYLE = {
  holiday: { label: 'Feriado', cls: 'bg-rose-50 text-rose-700' },
  no_class: { label: 'Sem aula', cls: 'bg-amber-50 text-amber-800' },
  event: { label: 'Evento', cls: 'bg-indigo-50 text-indigo-700' },
} as const;

export function EventsList({ data }: { data: DemoDashboard }) {
  if (data.events.length === 0) return <Empty text="Nenhum evento futuro no calendário." />;
  return (
    <ul className="space-y-2.5">
      {data.events.map((e) => {
        const [, m, d] = e.date.split('-');
        const style = EVENT_STYLE[e.type];
        return (
          <li key={e.id} className="flex items-center gap-3">
            <div className="grid h-11 w-11 shrink-0 place-items-center rounded-xl bg-stone-100 text-center leading-none">
              <span className="text-base font-semibold text-stone-900">{d}</span>
              <span className="text-[10px] uppercase text-stone-500">{MONTHS[Number(m) - 1]}</span>
            </div>
            <div className="min-w-0 flex-1">
              <div className="truncate text-sm font-medium text-stone-900">{e.description}</div>
              <div className="truncate text-xs text-stone-500">
                {formatWeekday(e.date)} · {e.schoolName}
              </div>
            </div>
            <span className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] font-medium ${style.cls}`}>{style.label}</span>
          </li>
        );
      })}
    </ul>
  );
}

const MONTHS = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez'];

export function Empty({ text }: { text: string }) {
  return <p className="rounded-xl bg-stone-50 px-3 py-6 text-center text-sm text-stone-500">{text}</p>;
}
