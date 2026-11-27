import { z } from 'zod';
import {
  ASSESSMENT_TYPES,
  CALENDAR_EVENT_TYPES,
  CLASS_SHIFTS,
  GRADING_METHODS,
  LESSON_STATUSES,
  SCHOOL_NETWORKS,
} from './domain';

/** Visão de exemplo (somente desenvolvimento): turmas, alunos e faltas do seed. */
export const demoOverviewSchema = z.object({
  classes: z.array(
    z.object({
      id: z.uuid(),
      name: z.string(),
      schoolName: z.string(),
      students: z.array(
        z.object({
          id: z.uuid(),
          fullName: z.string(),
          absences: z.number().int().nonnegative(),
        }),
      ),
    }),
  ),
});
export type DemoOverview = z.infer<typeof demoOverviewSchema>;

/** Datas sempre como `AAAA-MM-DD` (sem fuso), formatadas para DD/MM/AAAA no frontend. */
const isoDate = z.iso.date();
const percent = z.number().min(0).max(100);

/**
 * Painel de controle (somente desenvolvimento, sem autenticação).
 * Todos os números são calculados no backend: o frontend e a IA só exibem.
 */
export const demoDashboardSchema = z.object({
  today: isoDate,
  schools: z.array(
    z.object({
      id: z.uuid(),
      name: z.string(),
      city: z.string().nullable(),
      state: z.string().nullable(),
      network: z.enum(SCHOOL_NETWORKS).nullable(),
      gradingMethod: z.enum(GRADING_METHODS).nullable(),
      passingGrade: z.number().nullable(),
      minAttendancePct: z.number().nullable(),
    }),
  ),
  classes: z.array(
    z.object({
      id: z.uuid(),
      name: z.string(),
      schoolId: z.uuid(),
      schoolName: z.string(),
      gradeLevel: z.string().nullable(),
      shift: z.enum(CLASS_SHIFTS).nullable(),
      subjects: z.array(z.string()),
      studentCount: z.number().int().nonnegative(),
      lessonsTaught: z.number().int().nonnegative(),
      attendancePct: percent.nullable(),
    }),
  ),
  students: z.array(
    z.object({
      id: z.uuid(),
      fullName: z.string(),
      registrationCode: z.string().nullable(),
      classId: z.uuid(),
      className: z.string(),
      schoolId: z.uuid(),
      schoolName: z.string(),
      attendanceRecords: z.number().int().nonnegative(),
      absences: z.number().int().nonnegative(),
      attendancePct: percent.nullable(),
      /** Média parcial ponderada (0–10) das notas lançadas; `null` sem notas. */
      average: z.number().nullable(),
      gradedCount: z.number().int().nonnegative(),
      pendingGrades: z.number().int().nonnegative(),
    }),
  ),
  todayLessons: z.array(
    z.object({
      id: z.uuid(),
      classId: z.uuid(),
      className: z.string(),
      schoolName: z.string(),
      subject: z.string(),
      teacher: z.string(),
      startsAt: z.string().nullable(),
      endsAt: z.string().nullable(),
      status: z.enum(LESSON_STATUSES),
    }),
  ),
  assessments: z.array(
    z.object({
      id: z.uuid(),
      title: z.string(),
      type: z.enum(ASSESSMENT_TYPES),
      classId: z.uuid(),
      className: z.string(),
      subject: z.string(),
      termName: z.string(),
      date: isoDate.nullable(),
      /** Horário `HH:MM`, quando informado. */
      time: z.string().nullish(),
      weight: z.number(),
      maxScore: z.number(),
      studentCount: z.number().int().nonnegative(),
      gradedCount: z.number().int().nonnegative(),
      average: z.number().nullable(),
      scores: z.array(z.object({ studentId: z.uuid(), score: z.number() })),
    }),
  ),
  events: z.array(
    z.object({
      id: z.uuid(),
      date: isoDate,
      type: z.enum(CALENDAR_EVENT_TYPES),
      description: z.string(),
      schoolName: z.string(),
    }),
  ),
  /** Frequência diária por escola das aulas já dadas (últimos 30 dias). */
  attendanceTrend: z.array(
    z.object({
      date: isoDate,
      schoolId: z.uuid(),
      records: z.number().int().nonnegative(),
      absences: z.number().int().nonnegative(),
      pct: percent,
    }),
  ),
});
export type DemoDashboard = z.infer<typeof demoDashboardSchema>;

export const CHAT_ROLES = ['user', 'assistant'] as const;

export const demoChatRequestSchema = z.object({
  messages: z
    .array(
      z.object({
        role: z.enum(CHAT_ROLES),
        content: z.string().trim().min(1).max(4000),
      }),
    )
    .min(1)
    .max(40),
  /** Escola escolhida no topo da tela; ausente/nula = todas as escolas. */
  schoolId: z.uuid().nullish(),
});
export type DemoChatRequest = z.infer<typeof demoChatRequestSchema>;

/** Ferramenta que a IA "chamou" para responder (vira um card na conversa). */
export const chatToolCallSchema = z.object({
  name: z.string(),
  label: z.string(),
  summary: z.string(),
});
export type ChatToolCall = z.infer<typeof chatToolCallSchema>;

export const demoChatResponseSchema = z.object({
  /** Resposta em Markdown (parágrafos, listas, tabelas, negrito). */
  reply: z.string(),
  tools: z.array(chatToolCallSchema),
  /** Ação sensível que exige confirmação do professor antes de gravar. */
  pendingAction: z
    .object({
      toolName: z.string(),
      summary: z.string(),
    })
    .nullable(),
  suggestions: z.array(z.string()).max(4),
  mode: z.literal('demo'),
});
export type DemoChatResponse = z.infer<typeof demoChatResponseSchema>;
