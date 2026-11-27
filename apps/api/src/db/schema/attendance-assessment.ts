import { ASSESSMENT_TYPES, ATTENDANCE_STATUSES, LESSON_STATUSES } from '@planejai/shared';
import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  date,
  index,
  numeric,
  pgTable,
  smallint,
  text,
  time,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';
import { id, oneOf, timestamps } from './_helpers';
import { classScheduleSlots, students, teachingAssignments } from './academic';
import { activities } from './content';
import { profiles } from './identity';
import { academicTerms } from './school-config';

/** Cada aula efetivamente dada (ou prevista). A frequência é registrada por aula (D3). */
export const lessons = pgTable(
  'lessons',
  {
    id: id(),
    teachingAssignmentId: uuid()
      .notNull()
      .references(() => teachingAssignments.id),
    lessonDate: date().notNull(),
    /** Aulas geminadas no mesmo dia: 1, 2, … */
    sequence: smallint().notNull().default(1),
    slotId: uuid().references(() => classScheduleSlots.id, { onDelete: 'set null' }),
    topic: text(),
    status: text({ enum: LESSON_STATUSES }).notNull().default('scheduled'),
    ...timestamps,
  },
  (t) => [
    unique('lessons_assignment_date_sequence_unique').on(
      t.teachingAssignmentId,
      t.lessonDate,
      t.sequence,
    ),
    index('lessons_date_idx').on(t.lessonDate),
    check('lessons_status_check', oneOf(t.status, LESSON_STATUSES)),
    check('lessons_sequence_check', sql`${t.sequence} between 1 and 20`),
  ],
);

export const attendances = pgTable(
  'attendances',
  {
    id: id(),
    lessonId: uuid()
      .notNull()
      .references(() => lessons.id, { onDelete: 'cascade' }),
    studentId: uuid()
      .notNull()
      .references(() => students.id),
    status: text({ enum: ATTENDANCE_STATUSES }).notNull(),
    note: text(),
    recordedBy: uuid().references(() => profiles.id, { onDelete: 'set null' }),
    ...timestamps,
  },
  (t) => [
    // Evita falta duplicada: a gravação é sempre upsert.
    unique('attendances_lesson_student_unique').on(t.lessonId, t.studentId),
    index('attendances_student_id_idx').on(t.studentId),
    check('attendances_status_check', oneOf(t.status, ATTENDANCE_STATUSES)),
  ],
);

export const assessments = pgTable(
  'assessments',
  {
    id: id(),
    teachingAssignmentId: uuid()
      .notNull()
      .references(() => teachingAssignments.id),
    termId: uuid()
      .notNull()
      .references(() => academicTerms.id),
    title: text().notNull(),
    type: text({ enum: ASSESSMENT_TYPES }).notNull().default('exam'),
    weight: numeric({ precision: 6, scale: 2 }).notNull().default('1'),
    maxScore: numeric({ precision: 6, scale: 2 }).notNull().default('10'),
    assessmentDate: date(),
    /** Horário da avaliação (opcional). */
    assessmentTime: time(),
    isRecovery: boolean().notNull().default(false),
    activityId: uuid().references(() => activities.id, { onDelete: 'set null' }),
    ...timestamps,
  },
  (t) => [
    index('assessments_assignment_term_idx').on(t.teachingAssignmentId, t.termId),
    check('assessments_type_check', oneOf(t.type, ASSESSMENT_TYPES)),
    check('assessments_weight_check', sql`${t.weight} > 0`),
    check('assessments_max_score_check', sql`${t.maxScore} > 0`),
    check('assessments_title_not_blank', sql`length(trim(${t.title})) > 0`),
  ],
);

/** `score <= assessments.max_score` é garantido por trigger (depende de outra tabela). */
export const grades = pgTable(
  'grades',
  {
    id: id(),
    assessmentId: uuid()
      .notNull()
      .references(() => assessments.id, { onDelete: 'cascade' }),
    studentId: uuid()
      .notNull()
      .references(() => students.id),
    score: numeric({ precision: 6, scale: 2 }).notNull(),
    comment: text(),
    recordedBy: uuid().references(() => profiles.id, { onDelete: 'set null' }),
    ...timestamps,
  },
  (t) => [
    unique('grades_assessment_student_unique').on(t.assessmentId, t.studentId),
    index('grades_student_id_idx').on(t.studentId),
    check('grades_score_non_negative', sql`${t.score} >= 0`),
  ],
);
