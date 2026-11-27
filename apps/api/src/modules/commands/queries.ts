import { and, asc, desc, eq, isNull } from 'drizzle-orm';
import { classes, schoolMemberships, schools, subjects, teachingAssignments } from '../../db/schema';
import type { CommandContext } from './engine';

/** Consultas compartilhadas pelos comandos. Sempre restritas ao professor do contexto. */

export interface ClassRef {
  id: string;
  name: string;
  schoolYear: number;
  schoolId: string;
  schoolName: string;
  label: string;
}

/** Turmas em que o professor leciona, em escolas onde tem vínculo ativo. */
export async function teacherClasses(ctx: CommandContext): Promise<ClassRef[]> {
  const rows = await ctx.db
    .selectDistinct({
      id: classes.id,
      name: classes.name,
      schoolYear: classes.schoolYear,
      schoolId: schools.id,
      schoolName: schools.name,
    })
    .from(teachingAssignments)
    .innerJoin(classes, eq(classes.id, teachingAssignments.classId))
    .innerJoin(schools, eq(schools.id, classes.schoolId))
    .innerJoin(
      schoolMemberships,
      and(
        eq(schoolMemberships.schoolId, schools.id),
        eq(schoolMemberships.userId, ctx.actorId),
        eq(schoolMemberships.status, 'active'),
      ),
    )
    .where(
      and(
        eq(teachingAssignments.teacherId, ctx.actorId),
        isNull(classes.deletedAt),
        isNull(schools.deletedAt),
        ctx.schoolId ? eq(schools.id, ctx.schoolId) : undefined,
      ),
    )
    .orderBy(desc(classes.schoolYear), asc(schools.name), asc(classes.name));

  const manySchools = new Set(rows.map((r) => r.schoolId)).size > 1;
  return rows.map((r) => ({
    ...r,
    label: `${r.name} · ${r.schoolYear}${manySchools ? ` · ${r.schoolName}` : ''}`,
  }));
}

/** Turma + disciplina que o professor leciona (teaching_assignment): uma aula pertence a uma delas. */
export interface AssignmentRef {
  id: string;
  classId: string;
  className: string;
  schoolYear: number;
  schoolId: string;
  schoolName: string;
  subjectName: string;
  label: string;
}

export async function teacherAssignments(ctx: CommandContext): Promise<AssignmentRef[]> {
  const rows = await ctx.db
    .select({
      id: teachingAssignments.id,
      classId: classes.id,
      className: classes.name,
      schoolYear: classes.schoolYear,
      schoolId: schools.id,
      schoolName: schools.name,
      subjectName: subjects.name,
    })
    .from(teachingAssignments)
    .innerJoin(classes, eq(classes.id, teachingAssignments.classId))
    .innerJoin(subjects, eq(subjects.id, teachingAssignments.subjectId))
    .innerJoin(schools, eq(schools.id, classes.schoolId))
    .innerJoin(
      schoolMemberships,
      and(
        eq(schoolMemberships.schoolId, schools.id),
        eq(schoolMemberships.userId, ctx.actorId),
        eq(schoolMemberships.status, 'active'),
      ),
    )
    .where(
      and(
        eq(teachingAssignments.teacherId, ctx.actorId),
        isNull(classes.deletedAt),
        isNull(schools.deletedAt),
        ctx.schoolId ? eq(schools.id, ctx.schoolId) : undefined,
      ),
    )
    .orderBy(desc(classes.schoolYear), asc(schools.name), asc(classes.name), asc(subjects.name));

  const manySchools = new Set(rows.map((r) => r.schoolId)).size > 1;
  const manyYears = new Set(rows.map((r) => r.schoolYear)).size > 1;
  return rows.map((r) => ({
    ...r,
    label: `${r.className} · ${r.subjectName}${manyYears ? ` · ${r.schoolYear}` : ''}${manySchools ? ` · ${r.schoolName}` : ''}`,
  }));
}

/** Mensagem quando o professor não tem turma (na escola em foco, se houver). */
export function noClassesMessage(ctx: CommandContext): string {
  return ctx.schoolId
    ? 'Você ainda não leciona em nenhuma turma nesta escola. Use `/cadastrar-turma` primeiro ou escolha outra escola no topo da tela.'
    : 'Você ainda não leciona em nenhuma turma. Use `/cadastrar-turma` primeiro.';
}
