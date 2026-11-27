import {
  CALENDAR_EVENT_TYPES,
  GRADING_METHODS,
  RECOVERY_RULES,
  ROUNDING_RULES,
} from '@planejai/shared';
import { sql } from 'drizzle-orm';
import {
  check,
  date,
  index,
  integer,
  numeric,
  pgTable,
  smallint,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';
import { id, oneOf, timestamps } from './_helpers';
import { schools } from './identity';

/** Bimestres/trimestres do ano letivo de cada escola. */
export const academicTerms = pgTable(
  'academic_terms',
  {
    id: id(),
    schoolId: uuid()
      .notNull()
      .references(() => schools.id, { onDelete: 'cascade' }),
    schoolYear: integer().notNull(),
    name: text().notNull(),
    ordinal: smallint().notNull(),
    startsOn: date().notNull(),
    endsOn: date().notNull(),
    ...timestamps,
  },
  (t) => [
    unique('academic_terms_school_year_ordinal_unique').on(t.schoolId, t.schoolYear, t.ordinal),
    check('academic_terms_dates_check', sql`${t.startsOn} < ${t.endsOn}`),
    check('academic_terms_ordinal_check', sql`${t.ordinal} between 1 and 12`),
    check('academic_terms_school_year_check', sql`${t.schoolYear} between 2000 and 2100`),
  ],
);

/**
 * Regras de cálculo de média e aprovação por escola/ano.
 * O cálculo é sempre determinístico no backend: o LLM nunca faz conta.
 */
export const gradingPolicies = pgTable(
  'grading_policies',
  {
    id: id(),
    schoolId: uuid()
      .notNull()
      .references(() => schools.id, { onDelete: 'cascade' }),
    schoolYear: integer().notNull(),
    method: text({ enum: GRADING_METHODS }).notNull().default('arithmetic'),
    passingGrade: numeric({ precision: 6, scale: 2 }).notNull().default('6'),
    maxScore: numeric({ precision: 6, scale: 2 }).notNull().default('10'),
    recoveryRule: text({ enum: RECOVERY_RULES }).notNull().default('replace_if_higher'),
    minAttendancePct: numeric({ precision: 5, scale: 2 }).notNull().default('75'),
    rounding: text({ enum: ROUNDING_RULES }).notNull().default('one_decimal'),
    ...timestamps,
  },
  (t) => [
    unique('grading_policies_school_year_unique').on(t.schoolId, t.schoolYear),
    check('grading_policies_method_check', oneOf(t.method, GRADING_METHODS)),
    check('grading_policies_recovery_rule_check', oneOf(t.recoveryRule, RECOVERY_RULES)),
    check('grading_policies_rounding_check', oneOf(t.rounding, ROUNDING_RULES)),
    check(
      'grading_policies_scores_check',
      sql`${t.maxScore} > 0 and ${t.passingGrade} >= 0 and ${t.passingGrade} <= ${t.maxScore}`,
    ),
    check('grading_policies_attendance_check', sql`${t.minAttendancePct} between 0 and 100`),
  ],
);

/** Feriados e dias sem aula: afetam agenda, frequência e planejamento. */
export const schoolCalendarEvents = pgTable(
  'school_calendar_events',
  {
    id: id(),
    schoolId: uuid()
      .notNull()
      .references(() => schools.id, { onDelete: 'cascade' }),
    eventDate: date().notNull(),
    type: text({ enum: CALENDAR_EVENT_TYPES }).notNull(),
    description: text().notNull(),
    ...timestamps,
  },
  (t) => [
    index('school_calendar_events_school_date_idx').on(t.schoolId, t.eventDate),
    check('school_calendar_events_type_check', oneOf(t.type, CALENDAR_EVENT_TYPES)),
  ],
);

/**
 * Habilidades da BNCC importadas dos dados abertos do MEC (Etapa 5).
 * Códigos gerados pela IA que não estiverem aqui são marcados como "não verificados".
 */
export const bnccSkills = pgTable('bncc_skills', {
  code: text().primaryKey(),
  stage: text().notNull(),
  grade: text(),
  component: text().notNull(),
  description: text().notNull(),
  createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
});
