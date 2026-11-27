import type { DemoDashboard } from '@planejai/shared';
import { describe, expect, it } from 'vitest';
import { answerDemoChat, normalize } from '../src/modules/demo/demo-assistant';

const SCHOOL = '00000000-0000-4000-8000-000000000001';
const C7A = '00000000-0000-4000-8000-0000000000a1';
const C7B = '00000000-0000-4000-8000-0000000000b1';
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

function student(n: number, fullName: string, classId: string, extra: Partial<DemoDashboard['students'][number]> = {}) {
  return {
    id: id(n),
    fullName,
    registrationCode: `JF-${n}`,
    classId,
    className: classId === C7A ? '7º A' : '7º B',
    schoolId: SCHOOL,
    schoolName: 'Escola Fictícia',
    attendanceRecords: 10,
    absences: 1,
    attendancePct: 90,
    average: 8,
    gradedCount: 1,
    pendingGrades: 0,
    ...extra,
  };
}

const data: DemoDashboard = {
  today: '2026-11-06',
  schools: [{ id: SCHOOL, name: 'Escola Fictícia', city: null, state: null, network: 'municipal', gradingMethod: 'weighted', passingGrade: 6, minAttendancePct: 75 }],
  classes: [
    { id: C7A, name: '7º A', schoolId: SCHOOL, schoolName: 'Escola Fictícia', gradeLevel: '7º ano', shift: 'morning', subjects: ['Matemática'], studentCount: 2, lessonsTaught: 10, attendancePct: 80 },
    { id: C7B, name: '7º B', schoolId: SCHOOL, schoolName: 'Escola Fictícia', gradeLevel: '7º ano', shift: 'morning', subjects: ['Matemática'], studentCount: 1, lessonsTaught: 6, attendancePct: 70 },
  ],
  students: [
    student(1, 'João Pedro Alves', C7A),
    student(2, 'Beatriz Nogueira', C7A, { attendancePct: 70, absences: 3, pendingGrades: 1 }),
    student(3, 'João Vitor Martins', C7B, { average: 4.5 }),
  ],
  todayLessons: [
    { id: id(100), classId: C7A, className: '7º A', schoolName: 'Escola Fictícia', subject: 'Matemática', teacher: 'Prof. Exemplo', startsAt: '09:00', endsAt: '09:50', status: 'scheduled' },
  ],
  assessments: [
    {
      id: id(200), title: 'Prova 1', type: 'exam', classId: C7A, className: '7º A', subject: 'Matemática', termName: '4º bimestre',
      date: '2026-10-27', weight: 2, maxScore: 10, studentCount: 2, gradedCount: 1, average: 8, scores: [{ studentId: id(1), score: 8 }],
    },
  ],
  events: [],
  attendanceTrend: [{ date: '2026-11-05', schoolId: SCHOOL, records: 10, absences: 2, pct: 80 }],
};

const ask = (...questions: string[]) =>
  answerDemoChat({ messages: questions.map((content, i) => ({ role: i % 2 === 0 ? 'user' : 'assistant', content })) }, data);

describe('assistente de demonstração', () => {
  it('normaliza acentos e ordinais', () => {
    expect(normalize('Frequência do 7º A')).toBe('frequencia do 7 a');
  });

  it('lista as aulas de hoje', () => {
    const r = ask('Quais aulas tenho hoje?');
    expect(r.tools[0]?.name).toBe('listar_aulas_do_dia');
    expect(r.reply).toContain('06/11/2026');
    expect(r.reply).toContain('09:00–09:50');
  });

  it('pede desambiguação quando há dois alunos com o mesmo nome', () => {
    const r = ask('Como está o João?');
    expect(r.reply).toContain('João Pedro Alves');
    expect(r.reply).toContain('João Vitor Martins');
    expect(r.pendingAction).toBeNull();
  });

  it('resolve o aluno pelo nome completo', () => {
    const r = ask('Como está o João Vitor?');
    expect(r.tools[0]?.name).toBe('consultar_aluno');
    expect(r.reply).toContain('média abaixo');
  });

  it('encaminha o registro de falta para o comando /cadastrar-falta (sem ação simulada)', () => {
    const r = ask('Registrar falta justificada para Beatriz hoje');
    expect(r.pendingAction).toBeNull();
    expect(r.reply).toContain('**Beatriz Nogueira**');
    expect(r.reply).toContain('Beatriz; justificada');
    expect(r.suggestions).toContain('/cadastrar-falta');
  });

  it('avisa quando a turma não tem aula registrada hoje', () => {
    const r = ask('Registrar falta para João Vitor hoje');
    expect(r.pendingAction).toBeNull();
    expect(r.reply).toContain('não tem aula registrada hoje');
    expect(r.suggestions).toContain('/cadastrar-falta');
  });

  it('valida a nota máxima ao lançar nota', () => {
    const r = ask('Lançar nota 12 para Beatriz na Prova 1');
    expect(r.pendingAction).toBeNull();
    expect(r.reply).toContain('maior que a nota máxima');
  });

  it('lista alunos que precisam de atenção', () => {
    const r = ask('Quais alunos precisam de atenção?');
    expect(r.reply).toContain('Beatriz Nogueira');
    expect(r.reply).toContain('João Vitor Martins');
    expect(r.reply).not.toContain('João Pedro Alves');
  });

  it('herda a intenção em perguntas de continuação', () => {
    const r = ask('Faltas do 7º A', 'ok', 'e do 7º B?');
    expect(r.tools[0]?.name).toBe('consultar_frequencia_turma');
    expect(r.reply).toContain('7º B');
  });

  it('não inventa resposta para perguntas fora do escopo', () => {
    const r = ask('Faltas do 7º A', 'ok', 'qual a capital da França?');
    expect(r.tools).toHaveLength(0);
    expect(r.reply).toContain('Não consegui entender');
  });
});
