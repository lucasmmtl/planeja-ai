import type { DemoDashboard } from '@planejai/shared';
import { kpis } from '../../lib/dashboard';
import { formatDate, formatGrade, formatPct, formatWeekday, plural } from '../../lib/format';
import {
  IconAlert,
  IconBook,
  IconCalendar,
  IconChart,
  IconClipboard,
  IconClock,
  IconRefresh,
  IconSchool,
  IconUsers,
} from '../icons';
import { StudentsTable } from './StudentsTable';
import {
  AssessmentsList,
  AttendanceTrendChart,
  AttentionList,
  Card,
  ClassAttendanceBars,
  EventsList,
  KpiTile,
  TodaySchedule,
  type AskFn,
} from './widgets';

export function DashboardView({
  data,
  refreshing,
  onReload,
  onAsk,
}: {
  data: DemoDashboard;
  refreshing: boolean;
  onReload: () => void;
  onAsk: AskFn;
}) {
  // `data` já chega filtrado pela escola escolhida no topo da tela.
  const view = data;
  const k = kpis(view);
  const schoolLabel = data.schools.length === 1 ? data.schools[0]!.name : 'Todas as escolas';

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto max-w-7xl px-4 py-6 sm:px-6 lg:px-8">
        <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
          <div>
            <p className="text-sm text-stone-500 first-letter:uppercase">
              {formatWeekday(data.today)}, {formatDate(data.today)}
            </p>
            <h1 className="mt-0.5 text-2xl font-semibold tracking-tight text-stone-900">Painel de controle</h1>
            <p className="mt-0.5 text-sm text-stone-500">{schoolLabel}</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={onReload}
              className="inline-flex items-center gap-1.5 rounded-xl border border-stone-200 bg-white px-3 py-2 text-sm text-stone-700 transition hover:bg-stone-50"
            >
              <IconRefresh width={15} height={15} className={refreshing ? 'animate-spin' : ''} />
              Atualizar
            </button>
          </div>
        </div>

        <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
          <KpiTile label="Escolas" value={String(k.schools)} hint={plural(k.classes, 'turma', 'turmas')} icon={<IconSchool width={15} height={15} />} />
          <KpiTile label="Alunos ativos" value={String(k.students)} hint="matrículas ativas" icon={<IconUsers width={15} height={15} />} />
          <KpiTile label="Aulas hoje" value={String(k.lessonsToday)} hint="conforme a grade" icon={<IconClock width={15} height={15} />} />
          <KpiTile
            label="Frequência"
            value={formatPct(k.attendancePct)}
            hint={`${plural(k.absences, 'falta', 'faltas')} no período`}
            tone={k.attendancePct !== null && k.attendancePct < k.minAttendance ? 'warning' : 'good'}
            icon={<IconChart width={15} height={15} />}
          />
          <KpiTile label="Média geral" value={formatGrade(k.average)} hint={`${plural(k.studentsWithGrades, 'aluno avaliado', 'alunos avaliados')}`} icon={<IconBook width={15} height={15} />} />
          <KpiTile
            label="Atenção"
            value={String(k.flagged)}
            hint={`${plural(k.pending, 'nota pendente', 'notas pendentes')}`}
            tone={k.flagged > 0 ? 'warning' : 'good'}
            icon={<IconAlert width={15} height={15} />}
          />
        </div>

        <div className="mt-4 grid gap-4 lg:grid-cols-3">
          <Card
            className="lg:col-span-2"
            title="Frequência diária"
            subtitle="Presença nas aulas já dadas · últimos 30 dias"
            icon={<IconChart width={16} height={16} />}
            onAsk={onAsk}
            askPrompt="Como está a frequência por turma?"
          >
            <AttendanceTrendChart data={view} minAttendance={k.minAttendance} />
          </Card>
          <Card title="Aulas de hoje" subtitle={plural(view.todayLessons.length, 'aula prevista', 'aulas previstas')} icon={<IconClock width={16} height={16} />} onAsk={onAsk} askPrompt="Quais aulas tenho hoje?">
            <TodaySchedule data={view} onAsk={onAsk} />
          </Card>
        </div>

        <div className="mt-4 grid gap-4 lg:grid-cols-2">
          <Card title="Frequência por turma" subtitle="Clique numa turma para ver as faltas no chat" icon={<IconUsers width={16} height={16} />} onAsk={onAsk} askPrompt="Como está a frequência por turma?">
            <ClassAttendanceBars data={view} onAsk={onAsk} />
          </Card>
          <Card title="Alunos que precisam de atenção" subtitle="Abaixo da frequência mínima, da média ou com nota pendente" icon={<IconAlert width={16} height={16} />} onAsk={onAsk} askPrompt="Quais alunos precisam de atenção?">
            <AttentionList data={view} onAsk={onAsk} />
          </Card>
        </div>

        <div className="mt-4 grid gap-4 lg:grid-cols-2">
          <Card title="Avaliações" subtitle="Lançamento de notas e média por avaliação" icon={<IconClipboard width={16} height={16} />} onAsk={onAsk} askPrompt="Como estão as notas do 7º A?">
            <AssessmentsList data={view} onAsk={onAsk} />
          </Card>
          <Card title="Calendário" subtitle="Próximos feriados e eventos" icon={<IconCalendar width={16} height={16} />} onAsk={onAsk} askPrompt="Quais os próximos feriados?">
            <EventsList data={view} />
          </Card>
        </div>

        <Card className="mt-4" title="Alunos" subtitle="Frequência, média parcial e pendências" icon={<IconUsers width={16} height={16} />}>
          <StudentsTable data={view} onAsk={onAsk} />
        </Card>

        <p className="mt-6 text-center text-xs text-stone-400">Dados salvos neste computador (pasta C:\PlanejAI)</p>
      </div>
    </div>
  );
}
