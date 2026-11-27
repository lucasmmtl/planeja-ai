import { commandRequestSchema, type CommandResponse } from '@planejai/shared';
import type { FastifyInstance } from 'fastify';
import type { DatabaseConnection } from '../../db/client';
import { ConflictError } from '../../shared/errors';
import type { AiService } from '../ai/ai-service';
import type { LocalProfileService } from '../local/local-profile';
import { configureAiCommand, removeAiKeyCommand, searchCommand } from './ai.commands';
import { createAssessmentCommand } from './create-assessment.command';
import { createClassCommand } from './create-class.command';
import { createLessonCommand } from './create-lesson.command';
import { createStudentsCommand } from './create-students.command';
import { deleteCommand } from './delete.command';
import { editCommand } from './edit.command';
import { recordAbsencesCommand } from './record-absences.command';
import { recordGradesCommand } from './record-grades.command';
import { CommandEngine, type CommandDefinition } from './engine';
import { createCommandSessionStore } from './store';

/** Comandos de ação implementados. Os demais do registro (`COMMANDS`) respondem "ainda não disponível". */
export const COMMAND_DEFINITIONS: ReadonlyMap<string, CommandDefinition> = new Map(
  [createClassCommand, createStudentsCommand, createLessonCommand, recordAbsencesCommand, createAssessmentCommand, recordGradesCommand, editCommand, deleteCommand, searchCommand, configureAiCommand, removeAiKeyCommand].map((d) => [d.name, d]),
);

/**
 * Comandos `/` do chat (sem IA).
 *
 * Instalação local, sem login: os comandos gravam em nome do professor
 * cadastrado neste computador (ver `LocalProfileService`).
 */
export async function commandRoutes(
  app: FastifyInstance,
  options: { database: DatabaseConnection; profiles: LocalProfileService; ai: AiService | null; debug: boolean },
): Promise<void> {
  const { db } = options.database;

  app.post('/demo/commands', async (request): Promise<CommandResponse> => {
    const body = commandRequestSchema.parse(request.body);
    const actorId = await options.profiles.teacherId();
    if (!actorId) throw new ConflictError('Faça o cadastro inicial (seu nome e escola) antes de usar os comandos.');
    const ctx = { db, actorId, schoolId: body.schoolId ?? null, now: new Date(), ai: options.ai, log: request.log, debug: options.debug };
    const engine = new CommandEngine(COMMAND_DEFINITIONS, createCommandSessionStore(db, ctx.actorId), ctx);
    return engine.handle(body);
  });
}
