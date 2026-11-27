import type { DemoDashboard } from './demo';

/**
 * Restringe o painel a uma escola (ou devolve tudo com `null`).
 * Usado pelo frontend (escola escolhida no topo) e pela API (assistente sem IA).
 */
export function filterBySchool(data: DemoDashboard, schoolId: string | null | undefined): DemoDashboard {
  if (!schoolId) return data;
  const classIds = new Set(data.classes.filter((c) => c.schoolId === schoolId).map((c) => c.id));
  const schoolName = data.schools.find((s) => s.id === schoolId)?.name;
  return {
    ...data,
    schools: data.schools.filter((s) => s.id === schoolId),
    classes: data.classes.filter((c) => c.schoolId === schoolId),
    students: data.students.filter((s) => s.schoolId === schoolId),
    todayLessons: data.todayLessons.filter((l) => classIds.has(l.classId)),
    assessments: data.assessments.filter((a) => classIds.has(a.classId)),
    events: data.events.filter((e) => e.schoolName === schoolName),
    attendanceTrend: data.attendanceTrend.filter((t) => t.schoolId === schoolId),
  };
}
