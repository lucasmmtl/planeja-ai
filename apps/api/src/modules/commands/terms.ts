import { sql } from 'drizzle-orm';
import type { Database } from '../../db/client';
import { queryRows } from '../../db/query';
import type { Transaction } from '../../db/transaction';

/**
 * Bimestres do ano letivo de cada escola (`academic_terms`). Toda avaliação
 * pertence a um bimestre, deduzido pela data.
 *
 * Instalação nova não tem bimestres cadastrados: na primeira avaliação do ano,
 * a escola recebe os 4 bimestres padrão abaixo, cobrindo o ano todo (sem
 * buracos nas férias, para a data sempre cair em algum). Escolas com calendário
 * próprio podem ter os períodos ajustados depois, direto no banco.
 */
export const DEFAULT_TERMS = [
  { ordinal: 1, name: '1º bimestre', start: '01-01', end: '04-30' },
  { ordinal: 2, name: '2º bimestre', start: '05-01', end: '07-31' },
  { ordinal: 3, name: '3º bimestre', start: '08-01', end: '09-30' },
  { ordinal: 4, name: '4º bimestre', start: '10-01', end: '12-31' },
] as const;

type Executor = Database | Transaction;

export interface TermRef {
  /** `null` = bimestre padrão que ainda será criado ao gravar. */
  id: string | null;
  ordinal: number;
  name: string;
  startsOn: string;
  endsOn: string;
}

/** Bimestres da escola no ano; se não houver nenhum, os padrão (ainda não gravados). */
export async function schoolTerms(db: Executor, schoolId: string, schoolYear: number): Promise<{ terms: TermRef[]; defaults: boolean }> {
  const rows = await queryRows<{ id: string; ordinal: number; name: string; starts_on: string; ends_on: string }>(db, sql`
    select id, ordinal::int as ordinal, name, starts_on::text, ends_on::text
      from public.academic_terms
     where school_id = ${schoolId} and school_year = ${schoolYear}
     order by ordinal
  `);
  if (rows.length) {
    return {
      terms: rows.map((r) => ({ id: r.id, ordinal: r.ordinal, name: r.name, startsOn: r.starts_on, endsOn: r.ends_on })),
      defaults: false,
    };
  }
  return {
    terms: DEFAULT_TERMS.map((t) => ({
      id: null,
      ordinal: t.ordinal,
      name: t.name,
      startsOn: `${schoolYear}-${t.start}`,
      endsOn: `${schoolYear}-${t.end}`,
    })),
    defaults: true,
  };
}

/** Grava os bimestres padrão da escola no ano (se ainda não houver nenhum) e devolve o id do pedido. */
export async function ensureTerm(tx: Transaction, schoolId: string, schoolYear: number, ordinal: number): Promise<string> {
  const existing = await schoolTerms(tx, schoolId, schoolYear);
  if (existing.defaults) {
    for (const t of existing.terms) {
      await tx.execute(sql`
        insert into public.academic_terms (school_id, school_year, name, ordinal, starts_on, ends_on)
        values (${schoolId}, ${schoolYear}, ${t.name}, ${t.ordinal}, ${t.startsOn}::date, ${t.endsOn}::date)
        on conflict (school_id, school_year, ordinal) do nothing
      `);
    }
  }
  const [row] = await queryRows<{ id: string }>(tx, sql`
    select id from public.academic_terms
     where school_id = ${schoolId} and school_year = ${schoolYear} and ordinal = ${ordinal}
  `);
  if (!row) throw new Error(`Bimestre ${ordinal} não encontrado.`);
  return row.id;
}
