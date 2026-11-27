import type { DemoDashboard } from '@planejai/shared';

export type Student = DemoDashboard['students'][number];

export { filterBySchool } from '@planejai/shared';

/** Frequência diária somando as escolas do recorte. */
export function dailyAttendance(data: DemoDashboard) {
  const byDate = new Map<string, { records: number; absences: number }>();
  for (const t of data.attendanceTrend) {
    const entry = byDate.get(t.date) ?? { records: 0, absences: 0 };
    entry.records += t.records;
    entry.absences += t.absences;
    byDate.set(t.date, entry);
  }
  return [...byDate.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, v]) => ({
      date,
      ...v,
      pct: v.records > 0 ? Math.round(((v.records - v.absences) / v.records) * 1000) / 10 : 0,
    }));
}

export function policyFor(data: DemoDashboard, schoolId: string) {
  const school = data.schools.find((s) => s.id === schoolId);
  return { passing: school?.passingGrade ?? 6, minAttendance: school?.minAttendancePct ?? 75 };
}

export type Flag = { kind: 'attendance' | 'grade' | 'pending'; label: string };

export function studentFlags(data: DemoDashboard, s: Student): Flag[] {
  const { passing, minAttendance } = policyFor(data, s.schoolId);
  const flags: Flag[] = [];
  if (s.attendancePct !== null && s.attendancePct < minAttendance) flags.push({ kind: 'attendance', label: 'Frequência baixa' });
  if (s.average !== null && s.average < passing) flags.push({ kind: 'grade', label: 'Média abaixo' });
  if (s.pendingGrades > 0) flags.push({ kind: 'pending', label: s.pendingGrades === 1 ? '1 nota pendente' : `${s.pendingGrades} notas pendentes` });
  return flags;
}

export function kpis(data: DemoDashboard) {
  const records = data.attendanceTrend.reduce((a, t) => a + t.records, 0);
  const absences = data.attendanceTrend.reduce((a, t) => a + t.absences, 0);
  const withAverage = data.students.filter((s) => s.average !== null);
  const pending = data.students.reduce((a, s) => a + s.pendingGrades, 0);
  const flagged = data.students.filter((s) => studentFlags(data, s).some((f) => f.kind !== 'pending')).length;
  const minAttendance = Math.max(...data.schools.map((s) => s.minAttendancePct ?? 75), 0) || 75;
  return {
    schools: data.schools.length,
    classes: data.classes.length,
    students: data.students.length,
    lessonsToday: data.todayLessons.length,
    attendancePct: records > 0 ? Math.round(((records - absences) / records) * 1000) / 10 : null,
    absences,
    minAttendance,
    average: withAverage.length > 0 ? Math.round((withAverage.reduce((a, s) => a + (s.average ?? 0), 0) / withAverage.length) * 10) / 10 : null,
    studentsWithGrades: withAverage.length,
    pending,
    flagged,
  };
}
