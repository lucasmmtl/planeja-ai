import type { AttendanceStatus, LessonStatus } from '@planejai/shared';
import { sql } from 'drizzle-orm';
import type { Database } from '../../db/client';
import { queryRows } from '../../db/query';
import type { Transaction } from '../../db/transaction';

/**
 * Aulas e chamada, usados por `/cadastrar-aula` e `/cadastrar-falta`.
 *
 * Regra da frequência: toda aula dada tem um registro por aluno ativo da turma
 * (presente, falta ou falta justificada). O painel calcula a frequência sobre
 * esses registros, por isso registrar uma aula já marca todos como presentes.
 */

type Executor = Database | Transaction;

export interface LessonRef {
  id: string;
  sequence: number;
  status: LessonStatus;
  topic: string | null;
}

/** Aulas (não canceladas) de uma turma/disciplina num dia, em ordem. */
export async function lessonsOn(db: Executor, assignmentId: string, date: string): Promise<LessonRef[]> {
  const rows = await queryRows<{ id: string; sequence: number; status: LessonStatus; topic: string | null }>(db, sql`
    select id, sequence::int as sequence, status, topic
      from public.lessons
     where teaching_assignment_id = ${assignmentId} and lesson_date = ${date}::date and status <> 'cancelled'
     order by sequence
  `);
  return rows;
}

/** Próximo número de aula no dia (aulas geminadas: 1ª, 2ª…), contando também as canceladas. */
export async function nextSequence(db: Executor, assignmentId: string, date: string): Promise<number> {
  const [row] = await queryRows<{ next: number }>(db, sql`
    select coalesce(max(sequence), 0)::int + 1 as next
      from public.lessons
     where teaching_assignment_id = ${assignmentId} and lesson_date = ${date}::date
  `);
  return row?.next ?? 1;
}

export interface RosterWithAttendance {
  id: string;
  fullName: string;
  registrationCode: string | null;
  /** Situação atual na aula (`null` = ainda sem registro). */
  status: AttendanceStatus | null;
}

/** Alunos ativos da turma, com a situação atual na aula (se já houver aula). */
export async function rosterForLesson(db: Executor, classId: string, lessonId: string | null): Promise<RosterWithAttendance[]> {
  const rows = await queryRows<{ id: string; full_name: string; registration_code: string | null; status: AttendanceStatus | null }>(db, sql`
    select s.id, s.full_name, s.registration_code, a.status
      from public.enrollments e
      join public.students s on s.id = e.student_id and s.deleted_at is null
      left join public.attendances a on a.lesson_id = ${lessonId}::uuid and a.student_id = s.id
     where e.class_id = ${classId} and e.status = 'active'
     order by s.full_name
  `);
  return rows.map((r) => ({ id: r.id, fullName: r.full_name, registrationCode: r.registration_code, status: r.status }));
}

/** Marca presença para os alunos ativos ainda sem registro na aula. Devolve quantos foram marcados. */
export async function markMissingAsPresent(tx: Transaction, lessonId: string, classId: string, actorId: string): Promise<number> {
  const rows = await queryRows<{ id: string }>(tx, sql`
    insert into public.attendances (lesson_id, student_id, status, recorded_by)
    select ${lessonId}::uuid, e.student_id, 'present', ${actorId}::uuid
      from public.enrollments e
      join public.students s on s.id = e.student_id and s.deleted_at is null
     where e.class_id = ${classId} and e.status = 'active'
    on conflict (lesson_id, student_id) do nothing
    returning id
  `);
  return rows.length;
}

export const ATTENDANCE_LABELS: Record<AttendanceStatus, string> = {
  present: 'Presente',
  absent: 'Falta',
  justified: 'Falta justificada',
};

export const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
export const ordinal = (n: number) => `${n}ª`;
