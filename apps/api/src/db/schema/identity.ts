import {
  INVITE_ROLES,
  MEMBERSHIP_ROLES,
  MEMBERSHIP_STATUSES,
  SCHOOL_NETWORKS,
} from '@planejai/shared';
import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  index,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uuid,
} from 'drizzle-orm/pg-core';
import { authUsers } from 'drizzle-orm/supabase';
import { id, normalizedFrom, oneOf, softDelete, timestamps, trigram } from './_helpers';

/**
 * Perfil do professor. O `id` é o mesmo de `auth.users` (Supabase Auth);
 * a linha é criada por trigger quando o usuário se cadastra.
 */
export const profiles = pgTable(
  'profiles',
  {
    id: uuid()
      .primaryKey()
      .references(() => authUsers.id, { onDelete: 'cascade' }),
    fullName: text().notNull(),
    email: text(),
    timezone: text().notNull().default('America/Sao_Paulo'),
    /** D2: lançamentos novos de falta/nota pedem confirmação (configurável). */
    confirmNewRecords: boolean().notNull().default(true),
    ...timestamps,
  },
  (t) => [check('profiles_full_name_not_blank', sql`length(trim(${t.fullName})) > 0`)],
);

/** Escola = tenant. Professores da mesma escola compartilham turmas e alunos. */
export const schools = pgTable(
  'schools',
  {
    id: id(),
    name: text().notNull(),
    normalizedName: text().notNull().generatedAlwaysAs(normalizedFrom('name')),
    city: text(),
    state: text(),
    network: text({ enum: SCHOOL_NETWORKS }),
    createdBy: uuid().references(() => profiles.id, { onDelete: 'set null' }),
    ...timestamps,
    ...softDelete,
  },
  (t) => [
    index('schools_normalized_name_trgm_idx').using('gin', trigram(t.normalizedName)),
    check('schools_name_not_blank', sql`length(trim(${t.name})) > 0`),
    check('schools_state_uf', sql`${t.state} is null or ${t.state} ~ '^[A-Z]{2}$'`),
    check('schools_network_check', oneOf(t.network, SCHOOL_NETWORKS)),
  ],
);

/** TeacherSchools: vínculo do professor com a escola e seu papel. */
export const schoolMemberships = pgTable(
  'school_memberships',
  {
    schoolId: uuid()
      .notNull()
      .references(() => schools.id, { onDelete: 'cascade' }),
    userId: uuid()
      .notNull()
      .references(() => profiles.id, { onDelete: 'cascade' }),
    role: text({ enum: MEMBERSHIP_ROLES }).notNull().default('teacher'),
    status: text({ enum: MEMBERSHIP_STATUSES }).notNull().default('active'),
    ...timestamps,
  },
  (t) => [
    primaryKey({ columns: [t.schoolId, t.userId] }),
    index('school_memberships_user_id_idx').on(t.userId),
    check('school_memberships_role_check', oneOf(t.role, MEMBERSHIP_ROLES)),
    check('school_memberships_status_check', oneOf(t.status, MEMBERSHIP_STATUSES)),
  ],
);

export const schoolInvites = pgTable(
  'school_invites',
  {
    id: id(),
    schoolId: uuid()
      .notNull()
      .references(() => schools.id, { onDelete: 'cascade' }),
    code: text().notNull().unique('school_invites_code_unique'),
    role: text({ enum: INVITE_ROLES }).notNull().default('teacher'),
    createdBy: uuid().references(() => profiles.id, { onDelete: 'set null' }),
    expiresAt: timestamp({ withTimezone: true }).notNull(),
    usedBy: uuid().references(() => profiles.id, { onDelete: 'set null' }),
    usedAt: timestamp({ withTimezone: true }),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('school_invites_school_id_idx').on(t.schoolId),
    check('school_invites_role_check', oneOf(t.role, INVITE_ROLES)),
    check('school_invites_code_length', sql`length(${t.code}) >= 8`),
  ],
);
