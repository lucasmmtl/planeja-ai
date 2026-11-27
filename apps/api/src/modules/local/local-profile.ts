import { randomUUID } from 'node:crypto';
import type { LocalProfile, LocalSchoolResponse } from '@planejai/shared';
import { localSchoolRequestSchema, localSetupRequestSchema } from '@planejai/shared';
import { and, asc, eq, isNull, sql } from 'drizzle-orm';
import type { Database } from '../../db/client';
import { profiles, schoolMemberships, schools } from '../../db/schema';
import { withTx } from '../../db/transaction';
import { ConflictError } from '../../shared/errors';

/**
 * Instalação local: um professor por computador, sem login. O professor é o
 * primeiro (e único) perfil cadastrado, criado no primeiro acesso.
 */
export interface LocalProfileService {
  /** Id do professor, ou `null` se o cadastro inicial ainda não foi feito. */
  teacherId(): Promise<string | null>;
  profile(): Promise<LocalProfile>;
  setup(input: unknown): Promise<LocalProfile>;
  /** Cadastra outra escola em que o professor leciona (ele vira o responsável). */
  addSchool(input: unknown): Promise<LocalSchoolResponse>;
}

export function createLocalProfileService(db: Database, fixedTeacherId?: string): LocalProfileService {
  let cached: string | null = fixedTeacherId ?? null;

  async function teacherId(): Promise<string | null> {
    if (cached) return cached;
    const [row] = await db.select({ id: profiles.id }).from(profiles).orderBy(asc(profiles.createdAt), asc(profiles.id)).limit(1);
    cached = row?.id ?? null;
    return cached;
  }

  async function profile(): Promise<LocalProfile> {
    const id = await teacherId();
    if (!id) return { configured: false, teacher: null, schools: [] };

    const [teacher] = await db
      .select({ id: profiles.id, fullName: profiles.fullName })
      .from(profiles)
      .where(eq(profiles.id, id))
      .limit(1);
    const list = await db
      .select({ id: schools.id, name: schools.name })
      .from(schoolMemberships)
      .innerJoin(schools, eq(schools.id, schoolMemberships.schoolId))
      .where(and(eq(schoolMemberships.userId, id), eq(schoolMemberships.status, 'active'), isNull(schools.deletedAt)))
      .orderBy(asc(schools.name));

    return { configured: Boolean(teacher), teacher: teacher ?? null, schools: list };
  }

  async function setup(input: unknown): Promise<LocalProfile> {
    const data = localSetupRequestSchema.parse(input);
    if (await teacherId()) throw new ConflictError('O cadastro inicial já foi feito neste computador.');

    const id = randomUUID();
    await withTx(db, { actorId: id, source: 'ui' }, async (tx) => {
      // O trigger `on_auth_user_created` cria o perfil a partir de auth.users.
      await tx.execute(sql`
        insert into auth.users (id, raw_user_meta_data)
        values (${id}, jsonb_build_object('full_name', ${data.fullName}::text))
      `);
      const [school] = await tx
        .insert(schools)
        .values({ name: data.schoolName, city: data.city, state: data.state, network: data.network, createdBy: id })
        .returning({ id: schools.id });
      await tx.insert(schoolMemberships).values({ schoolId: school!.id, userId: id, role: 'owner' });
    });

    cached = id;
    return profile();
  }

  async function addSchool(input: unknown): Promise<LocalSchoolResponse> {
    const data = localSchoolRequestSchema.parse(input);
    const id = await teacherId();
    if (!id) throw new ConflictError('Faça o cadastro inicial antes de adicionar escolas.');

    const schoolId = await withTx(db, { actorId: id, source: 'ui' }, async (tx) => {
      // Mesma escola (sem acento/caixa) já vinculada ao professor: não duplica.
      const [existing] = await tx
        .select({ id: schools.id })
        .from(schoolMemberships)
        .innerJoin(schools, eq(schools.id, schoolMemberships.schoolId))
        .where(
          and(
            eq(schoolMemberships.userId, id),
            isNull(schools.deletedAt),
            sql`${schools.normalizedName} = public.normalize_text(${data.schoolName})`,
          ),
        )
        .limit(1);
      if (existing) throw new ConflictError(`Você já tem a escola "${data.schoolName}" cadastrada.`);

      const [school] = await tx
        .insert(schools)
        .values({ name: data.schoolName, city: data.city, state: data.state, network: data.network, createdBy: id })
        .returning({ id: schools.id });
      await tx.insert(schoolMemberships).values({ schoolId: school!.id, userId: id, role: 'owner' });
      return school!.id;
    });

    return { profile: await profile(), schoolId };
  }

  return { teacherId, profile, setup, addSchool };
}
