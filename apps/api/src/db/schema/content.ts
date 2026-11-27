import { ACTIVITY_KINDS, LESSON_PLAN_TYPES, MATERIAL_STATUSES } from '@planejai/shared';
import { sql } from 'drizzle-orm';
import { check, date, index, integer, jsonb, pgTable, text, uuid } from 'drizzle-orm/pg-core';
import { id, oneOf, timestamps } from './_helpers';
import { classes, subjects } from './academic';
import { conversations } from './conversations';
import { profiles, schools } from './identity';

export const lessonPlans = pgTable(
  'lesson_plans',
  {
    id: id(),
    teacherId: uuid()
      .notNull()
      .references(() => profiles.id),
    schoolId: uuid()
      .notNull()
      .references(() => schools.id),
    classId: uuid().references(() => classes.id, { onDelete: 'set null' }),
    subjectId: uuid().references(() => subjects.id, { onDelete: 'set null' }),
    type: text({ enum: LESSON_PLAN_TYPES }).notNull(),
    title: text().notNull(),
    periodStart: date(),
    periodEnd: date(),
    /** Estrutura validada por Zod na geração (objetivos, etapas, recursos, avaliação). */
    content: jsonb().notNull(),
    bnccCodes: text()
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    status: text({ enum: MATERIAL_STATUSES }).notNull().default('draft'),
    version: integer().notNull().default(1),
    sourceConversationId: uuid().references(() => conversations.id, { onDelete: 'set null' }),
    ...timestamps,
  },
  (t) => [
    index('lesson_plans_teacher_created_idx').on(t.teacherId, t.createdAt),
    index('lesson_plans_class_id_idx').on(t.classId),
    check('lesson_plans_type_check', oneOf(t.type, LESSON_PLAN_TYPES)),
    check('lesson_plans_status_check', oneOf(t.status, MATERIAL_STATUSES)),
    check(
      'lesson_plans_period_check',
      sql`${t.periodStart} is null or ${t.periodEnd} is null or ${t.periodStart} <= ${t.periodEnd}`,
    ),
    check('lesson_plans_version_check', sql`${t.version} >= 1`),
  ],
);

export const activities = pgTable(
  'activities',
  {
    id: id(),
    teacherId: uuid()
      .notNull()
      .references(() => profiles.id),
    schoolId: uuid()
      .notNull()
      .references(() => schools.id),
    classId: uuid().references(() => classes.id, { onDelete: 'set null' }),
    subjectId: uuid().references(() => subjects.id, { onDelete: 'set null' }),
    kind: text({ enum: ACTIVITY_KINDS }).notNull(),
    title: text().notNull(),
    /** Questões (enunciado, tipo, alternativas, habilidades BNCC). */
    content: jsonb().notNull(),
    answerKey: jsonb(),
    status: text({ enum: MATERIAL_STATUSES }).notNull().default('draft'),
    lessonPlanId: uuid().references(() => lessonPlans.id, { onDelete: 'set null' }),
    version: integer().notNull().default(1),
    sourceConversationId: uuid().references(() => conversations.id, { onDelete: 'set null' }),
    ...timestamps,
  },
  (t) => [
    index('activities_teacher_created_idx').on(t.teacherId, t.createdAt),
    index('activities_class_id_idx').on(t.classId),
    check('activities_kind_check', oneOf(t.kind, ACTIVITY_KINDS)),
    check('activities_status_check', oneOf(t.status, MATERIAL_STATUSES)),
    check('activities_version_check', sql`${t.version} >= 1`),
  ],
);
