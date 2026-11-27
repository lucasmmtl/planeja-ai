import { CLASS_SHIFTS, ENROLLMENT_STATUSES } from '@planejai/shared';
import { sql } from 'drizzle-orm';
import {
  check,
  date,
  index,
  integer,
  pgTable,
  smallint,
  text,
  time,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { id, normalizedFrom, oneOf, softDelete, timestamps, trigram } from './_helpers';
import { profiles, schools } from './identity';

export const subjects = pgTable(
  'subjects',
  {
    id: id(),
    schoolId: uuid()
      .notNull()
      .references(() => schools.id, { onDelete: 'cascade' }),
    name: text().notNull(),
    normalizedName: text().notNull().generatedAlwaysAs(normalizedFrom('name')),
    ...timestamps,
  },
  (t) => [
    unique('subjects_school_normalized_name_unique').on(t.schoolId, t.normalizedName),
    check('subjects_name_not_blank', sql`length(trim(${t.name})) > 0`),
  ],
);

export const classes = pgTable(
  'classes',
  {
    id: id(),
    schoolId: uuid()
      .notNull()
      .references(() => schools.id),
    /** Ex.: "7º A". */
    name: text().notNull(),
    normalizedName: text().notNull().generatedAlwaysAs(normalizedFrom('name')),
    schoolYear: integer().notNull(),
    gradeLevel: text(),
    shift: text({ enum: CLASS_SHIFTS }),
    ...timestamps,
    ...softDelete,
  },
  (t) => [
    // "7º A" e "7º a" no mesmo ano são a mesma turma.
    uniqueIndex('classes_school_year_name_unique')
      .on(t.schoolId, t.schoolYear, t.normalizedName)
      .where(sql`${t.deletedAt} is null`),
    check('classes_name_not_blank', sql`length(trim(${t.name})) > 0`),
    check('classes_shift_check', oneOf(t.shift, CLASS_SHIFTS)),
    check('classes_school_year_check', sql`${t.schoolYear} between 2000 and 2100`),
  ],
);

/**
 * Quem leciona qual disciplina em qual turma.
 * É o núcleo do controle de acesso: o professor só enxerga turmas,
 * alunos, aulas e notas alcançáveis por um teaching_assignment seu.
 */
export const teachingAssignments = pgTable(
  'teaching_assignments',
  {
    id: id(),
    classId: uuid()
      .notNull()
      .references(() => classes.id),
    subjectId: uuid()
      .notNull()
      .references(() => subjects.id),
    teacherId: uuid()
      .notNull()
      .references(() => profiles.id),
    ...timestamps,
  },
  (t) => [
    unique('teaching_assignments_unique').on(t.classId, t.subjectId, t.teacherId),
    index('teaching_assignments_teacher_id_idx').on(t.teacherId),
    index('teaching_assignments_subject_id_idx').on(t.subjectId),
  ],
);

/** Grade horária semanal. `weekday` segue ISO 8601: 1 = segunda … 7 = domingo. */
export const classScheduleSlots = pgTable(
  'class_schedule_slots',
  {
    id: id(),
    teachingAssignmentId: uuid()
      .notNull()
      .references(() => teachingAssignments.id, { onDelete: 'cascade' }),
    weekday: smallint().notNull(),
    startsAt: time().notNull(),
    endsAt: time().notNull(),
    validFrom: date()
      .notNull()
      .default(sql`current_date`),
    validTo: date(),
    ...timestamps,
  },
  (t) => [
    index('class_schedule_slots_assignment_weekday_idx').on(t.teachingAssignmentId, t.weekday),
    check('class_schedule_slots_weekday_check', sql`${t.weekday} between 1 and 7`),
    check('class_schedule_slots_time_check', sql`${t.startsAt} < ${t.endsAt}`),
    check(
      'class_schedule_slots_validity_check',
      sql`${t.validTo} is null or ${t.validTo} >= ${t.validFrom}`,
    ),
  ],
);

/**
 * Dados pessoais de menores (LGPD art. 14): coleta mínima.
 * Para a IA vão apenas id, nome e turma; nunca `birth_date`.
 */
export const students = pgTable(
  'students',
  {
    id: id(),
    schoolId: uuid()
      .notNull()
      .references(() => schools.id),
    fullName: text().notNull(),
    normalizedName: text().notNull().generatedAlwaysAs(normalizedFrom('full_name')),
    registrationCode: text(),
    birthDate: date(),
    ...timestamps,
    ...softDelete,
  },
  (t) => [
    uniqueIndex('students_school_registration_code_unique')
      .on(t.schoolId, t.registrationCode)
      .where(sql`${t.registrationCode} is not null and ${t.deletedAt} is null`),
    index('students_normalized_name_trgm_idx').using('gin', trigram(t.normalizedName)),
    index('students_school_id_idx').on(t.schoolId),
    check('students_full_name_not_blank', sql`length(trim(${t.fullName})) > 0`),
  ],
);

/** ClassStudents: histórico de matrículas (transferência, desistência, conclusão). */
export const enrollments = pgTable(
  'enrollments',
  {
    id: id(),
    classId: uuid()
      .notNull()
      .references(() => classes.id),
    studentId: uuid()
      .notNull()
      .references(() => students.id),
    status: text({ enum: ENROLLMENT_STATUSES }).notNull().default('active'),
    enrolledOn: date()
      .notNull()
      .default(sql`current_date`),
    leftOn: date(),
    ...timestamps,
  },
  (t) => [
    uniqueIndex('enrollments_active_unique')
      .on(t.classId, t.studentId)
      .where(sql`${t.status} = 'active'`),
    index('enrollments_student_id_idx').on(t.studentId),
    check('enrollments_status_check', oneOf(t.status, ENROLLMENT_STATUSES)),
    check('enrollments_left_on_check', sql`${t.leftOn} is null or ${t.leftOn} >= ${t.enrolledOn}`),
  ],
);
