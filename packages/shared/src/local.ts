import { z } from 'zod';
import { SCHOOL_NETWORKS } from './domain';

/**
 * Instalação local (executável): um professor por computador, sem login.
 * Na primeira vez que o sistema abre, o professor informa o nome e a escola;
 * depois pode cadastrar outras escolas em que leciona.
 */

export const localProfileSchema = z.object({
  configured: z.boolean(),
  teacher: z.object({ id: z.uuid(), fullName: z.string() }).nullable(),
  schools: z.array(z.object({ id: z.uuid(), name: z.string() })),
});
export type LocalProfile = z.infer<typeof localProfileSchema>;

const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullish()
    .transform((value) => (value ? value : null));

/** Dados de uma escola (cadastro inicial e "Adicionar escola"). */
export const localSchoolRequestSchema = z.object({
  schoolName: z.string().trim().min(2, 'Informe o nome da escola.').max(160),
  city: optionalText(80),
  state: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z]{2}$/, 'Use a sigla do estado com 2 letras (ex.: SP).')
    .nullish()
    .or(z.literal('').transform(() => null))
    .transform((value) => value ?? null),
  network: z.enum(SCHOOL_NETWORKS).nullish().transform((value) => value ?? null),
});
export type LocalSchoolRequest = z.input<typeof localSchoolRequestSchema>;

export const localSetupRequestSchema = localSchoolRequestSchema.extend({
  fullName: z.string().trim().min(2, 'Informe seu nome.').max(120),
});
export type LocalSetupRequest = z.input<typeof localSetupRequestSchema>;

/** Resposta de "Adicionar escola": o perfil atualizado e o id da escola criada. */
export const localSchoolResponseSchema = z.object({
  profile: localProfileSchema,
  schoolId: z.uuid(),
});
export type LocalSchoolResponse = z.infer<typeof localSchoolResponseSchema>;
