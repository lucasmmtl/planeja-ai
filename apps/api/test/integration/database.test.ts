import { readdirSync } from 'node:fs';
import { readinessResponseSchema } from '@planejai/shared';
import { and, eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../../src/app';
import { loadEnv } from '../../src/config/env';
import type { DatabaseConnection } from '../../src/db/client';
import { getPgError, PG_ERROR } from '../../src/db/pg-errors';
import {
  attendances,
  auditLogs,
  enrollments,
  grades,
  lessons,
  students,
} from '../../src/db/schema';
import { queryRows } from '../../src/db/query';
import { withTx } from '../../src/db/transaction';
import { connectTestDatabase, inRollback, SEED } from './helpers';

const asAna = { actorId: SEED.teacherAna, source: 'ui' } as const;

/** Executa e devolve o erro do Postgres (ou falha o teste se não houver erro). */
async function expectPgError(promise: Promise<unknown>) {
  try {
    await promise;
  } catch (error) {
    const pg = getPgError(error);
    if (!pg) throw error;
    return pg;
  }
  throw new Error('Era esperado um erro do banco.');
}

describe('banco de dados (PGlite em memória)', () => {
  let connection: DatabaseConnection;

  beforeAll(async () => {
    connection = await connectTestDatabase();
  });

  afterAll(async () => {
    await connection?.close();
  });

  describe('migrations', () => {
    it('aplica todas as migrations do repositório, em ordem', async () => {
      const files = readdirSync(new URL('../../migrations/', import.meta.url))
        .filter((name) => name.endsWith('.sql'))
        .sort();
      const applied = await queryRows<{ name: string }>(
        connection.db,
        sql`select name from planejai_meta.migrations order by name`,
      );
      expect(files.length).toBeGreaterThan(0);
      expect(applied.map((r) => r.name)).toEqual(files);
    });

    it('usa o mesmo search_path que a API usava no Supabase', async () => {
      const [row] = await queryRows<{ search_path: string }>(
        connection.db,
        sql`select current_setting('search_path') as search_path`,
      );
      expect(row?.search_path).toBe('public, extensions');
    });
  });

  describe('isolamento e permissões', () => {
    it('todas as tabelas públicas têm RLS habilitado e alguma policy', async () => {
      const rows = await queryRows<{
        tablename: string;
        rls: boolean;
        policies: number;
      }>(connection.db, sql`
        select t.tablename, t.rowsecurity as rls,
               (select count(*)::int from pg_policies p
                 where p.schemaname = 'public' and p.tablename = t.tablename) as policies
        from pg_tables t
        where t.schemaname = 'public'
      `);
      expect(rows.length).toBeGreaterThanOrEqual(26);
      expect(rows.filter((r) => !r.rls || r.policies === 0)).toEqual([]);
    });

    it('anon e authenticated (PostgREST) não têm privilégio em nenhuma tabela', async () => {
      const rows = await queryRows<{ tablename: string }>(connection.db, sql`
        select c.relname as tablename
        from pg_class c
        join pg_namespace n on n.oid = c.relnamespace
        where n.nspname = 'public' and c.relkind = 'r'
          and (has_table_privilege('anon', c.oid, 'select,insert,update,delete')
            or has_table_privilege('authenticated', c.oid, 'select,insert,update,delete'))
      `);
      expect(rows).toEqual([]);
    });

    it('a trilha de auditoria não pode ser alterada nem apagada (nem pelo dono da tabela)', async () => {
      expect(await connection.db.$count(auditLogs)).toBeGreaterThan(0);

      const update = await expectPgError(
        connection.db.execute(sql`update audit_logs set source = 'ui'`),
      );
      expect(update.code).toBe('42501'); // insufficient_privilege

      const remove = await expectPgError(connection.db.execute(sql`delete from audit_logs`));
      expect(remove.code).toBe('42501');

      const truncate = await expectPgError(connection.db.execute(sql`truncate audit_logs`));
      expect(truncate.code).toBe('42501');
    });
  });

  describe('auditoria por trigger', () => {
    it('registra ator, origem, escola e valores antigo/novo ao alterar nota', async () => {
      const conversationId = '5c0e0000-0000-4000-8000-000000000001';

      const log = await inRollback(
        connection,
        { actorId: SEED.teacherAna, source: 'chat', conversationId },
        async (tx) => {
          const [grade] = await tx
            .update(grades)
            .set({ score: '8.50' })
            .where(
              and(
                eq(grades.assessmentId, SEED.assessmentProva1),
                eq(grades.studentId, SEED.studentPedroHenrique),
              ),
            )
            .returning({ id: grades.id });

          const [entry] = await tx
            .select()
            .from(auditLogs)
            .where(and(eq(auditLogs.entity, 'grades'), eq(auditLogs.entityId, grade!.id)))
            .orderBy(sql`${auditLogs.id} desc`)
            .limit(1);
          return entry;
        },
      );

      expect(log).toMatchObject({
        actorId: SEED.teacherAna,
        schoolId: SEED.schoolJardim,
        action: 'update',
        source: 'chat',
        conversationId,
      });
      expect(log?.oldData).toMatchObject({ score: 4.5 });
      expect(log?.newData).toMatchObject({ score: 8.5 });
    });

    it('upsert sem mudança real não gera entrada de auditoria', async () => {
      const added = await inRollback(connection, asAna, async (tx) => {
        const [existing] = await tx.select().from(attendances).limit(1);
        const before = await tx.$count(auditLogs);
        await tx
          .insert(attendances)
          .values({
            lessonId: existing!.lessonId,
            studentId: existing!.studentId,
            status: existing!.status,
          })
          .onConflictDoUpdate({
            target: [attendances.lessonId, attendances.studentId],
            set: { status: existing!.status },
          });
        return (await tx.$count(auditLogs)) - before;
      });
      expect(added).toBe(0);
    });
  });

  describe('integridade', () => {
    it('rejeita nota acima da nota máxima da avaliação', async () => {
      const error = await expectPgError(
        inRollback(connection, asAna, (tx) =>
          tx
            .update(grades)
            .set({ score: '10.50' })
            .where(eq(grades.assessmentId, SEED.assessmentProva1)),
        ),
      );
      expect(error).toMatchObject({
        code: PG_ERROR.CHECK_VIOLATION,
        constraint: 'grades_score_max_check',
      });
    });

    it('impede falta duplicada para o mesmo aluno na mesma aula', async () => {
      const error = await expectPgError(
        inRollback(connection, asAna, async (tx) => {
          const [existing] = await tx.select().from(attendances).limit(1);
          await tx
            .insert(attendances)
            .values({
              lessonId: existing!.lessonId,
              studentId: existing!.studentId,
              status: 'absent',
            });
        }),
      );
      expect(error).toMatchObject({
        code: PG_ERROR.UNIQUE_VIOLATION,
        constraint: 'attendances_lesson_student_unique',
      });
    });

    it('impede matricular aluno em turma de outra escola', async () => {
      const error = await expectPgError(
        inRollback(connection, asAna, (tx) =>
          tx.insert(enrollments).values({ classId: SEED.class7A, studentId: SEED.studentJoaquim }),
        ),
      );
      expect(error).toMatchObject({
        code: PG_ERROR.CHECK_VIOLATION,
        constraint: 'enrollments_same_school_check',
      });
    });

    it('impede aula duplicada no mesmo dia e sequência', async () => {
      const error = await expectPgError(
        inRollback(connection, asAna, async (tx) => {
          const [lesson] = await tx.select().from(lessons).limit(1);
          await tx.insert(lessons).values({
            teachingAssignmentId: lesson!.teachingAssignmentId,
            lessonDate: lesson!.lessonDate,
            sequence: lesson!.sequence,
          });
        }),
      );
      expect(error.code).toBe(PG_ERROR.UNIQUE_VIOLATION);
    });
  });

  describe('busca de nomes', () => {
    it('normaliza nomes (acentos, caixa e espaços) em coluna gerada', async () => {
      const normalized = await inRollback(connection, asAna, async (tx) => {
        const [row] = await tx
          .insert(students)
          .values({ schoolId: SEED.schoolJardim, fullName: '  JOSÉ   da  Conceição ' })
          .returning({ normalizedName: students.normalizedName });
        return row?.normalizedName;
      });
      expect(normalized).toBe('jose da conceicao');
    });

    it('encontra todos os candidatos para um primeiro nome sem acento', async () => {
      const rows = await queryRows<{ full_name: string }>(connection.db, sql`
        select full_name from students
        where school_id = ${SEED.schoolJardim}
          and normalize_text(${'joao'}) <% normalized_name
        order by full_name
      `);
      expect(rows.map((r) => r.full_name)).toEqual(['João Pedro Alves', 'João Vitor Martins']);
    });
  });

  describe('withTx', () => {
    it('rejeita actorId que não é UUID antes de abrir a transação', async () => {
      await expect(
        withTx(connection.db, { actorId: 'não-é-uuid', source: 'ui' }, async () => undefined),
      ).rejects.toThrow();
    });
  });

  describe('GET /health/ready', () => {
    it('responde 200 com o banco disponível', async () => {
      const app = await buildApp(loadEnv({ NODE_ENV: 'test', LOG_LEVEL: 'silent' }), { database: connection });
      try {
        const response = await app.inject({ method: 'GET', url: '/health/ready' });
        expect(response.statusCode).toBe(200);
        expect(readinessResponseSchema.parse(response.json()).checks.database).toBe('up');
      } finally {
        await app.close();
      }
    });
  });
});
