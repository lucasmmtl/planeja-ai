import {
  filterBySchool,
  demoChatRequestSchema,
  type DemoChatResponse,
  type DemoDashboard,
  type DemoOverview,
} from '@planejai/shared';
import { sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import type { DatabaseConnection } from '../../db/client';
import { answerDemoChat } from './demo-assistant';
import { loadDashboard } from './demo-dashboard';
import { queryRows } from '../../db/query';

interface Row extends Record<string, unknown> {
  class_id: string;
  class_name: string;
  school_name: string;
  student_id: string;
  full_name: string;
  absences: number;
}

/**
 * Painel e assistente sem IA. Sem autenticação: a API só escuta em 127.0.0.1,
 * então só o próprio computador acessa (instalação local, um professor).
 */
export async function demoRoutes(
  app: FastifyInstance,
  options: { database: DatabaseConnection },
): Promise<void> {
  const { db } = options.database;

  app.get('/demo/overview', async (): Promise<DemoOverview> => {
    const rows = await queryRows<Row>(db, sql`
      select c.id as class_id, c.name as class_name, s.name as school_name,
             st.id as student_id, st.full_name,
             (select count(*)::int from attendances a
               where a.student_id = st.id and a.status = 'absent') as absences
      from classes c
      join schools s on s.id = c.school_id
      join enrollments e on e.class_id = c.id and e.status = 'active'
      join students st on st.id = e.student_id and st.deleted_at is null
      where c.deleted_at is null
      order by s.name, c.name, st.full_name
    `);

    const classes = new Map<string, DemoOverview['classes'][number]>();
    for (const row of rows) {
      let entry = classes.get(row.class_id);
      if (!entry) {
        entry = { id: row.class_id, name: row.class_name, schoolName: row.school_name, students: [] };
        classes.set(row.class_id, entry);
      }
      entry.students.push({ id: row.student_id, fullName: row.full_name, absences: row.absences });
    }
    return { classes: [...classes.values()] };
  });

  app.get('/demo/dashboard', async (): Promise<DemoDashboard> => loadDashboard(db));

  // Assistente simulado (sem LLM): responde com base nos mesmos dados do painel.
  app.post('/demo/chat', async (request): Promise<DemoChatResponse> => {
    const body = demoChatRequestSchema.parse(request.body);
    const data = filterBySchool(await loadDashboard(db), body.schoolId);
    return answerDemoChat(body, data);
  });
}
