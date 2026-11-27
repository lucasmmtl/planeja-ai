import { describe, expect, it } from 'vitest';
import { inferAssessmentType } from '../src/modules/commands/create-assessment.command';
import { addDays, formatDateBr, isNobody, parseAbsenceLines, parseDate, parseTime, todayIso } from '../src/modules/commands/parsers';

// Sexta-feira, 27/11/2026.
const TODAY = '2026-11-27';

describe('datas', () => {
  it('hoje no fuso de São Paulo (não vira o dia às 21h)', () => {
    expect(todayIso(new Date('2026-11-28T01:30:00Z'))).toBe('2026-11-27');
    expect(todayIso(new Date('2026-11-28T03:30:00Z'))).toBe('2026-11-28');
  });

  it('formata no padrão brasileiro, com dia da semana', () => {
    expect(formatDateBr(TODAY)).toBe('27/11/2026 (sex)');
    expect(formatDateBr(TODAY, false)).toBe('27/11/2026');
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
  });

  it.each([
    ['hoje', '2026-11-27'],
    ['Ontem', '2026-11-26'],
    ['anteontem', '2026-11-25'],
    ['amanhã', '2026-11-28'],
    ['sexta', '2026-11-27'],
    ['segunda-feira', '2026-11-23'],
    ['quarta', '2026-11-25'],
    ['sáb', '2026-11-21'],
    ['25/11', '2026-11-25'],
    ['dia 3/11', '2026-11-03'],
    ['25/11/2025', '2025-11-25'],
    ['25/11/25', '2025-11-25'],
    ['25-11-2026', '2026-11-25'],
    ['2026-11-25', '2026-11-25'],
  ])('"%s" → %s', (raw, expected) => {
    expect(parseDate(raw, TODAY)).toBe(expected);
  });

  it('sem ano, data muito à frente é do ano passado', () => {
    expect(parseDate('20/12', '2027-01-10')).toBe('2026-12-20');
    expect(parseDate('15/02', '2027-01-10')).toBe('2027-02-15');
  });

  it.each(['31/02', '32/01', '25/13', 'semana passada', '', '1'])('recusa "%s"', (raw) => {
    expect(parseDate(raw, TODAY)).toBeNull();
  });
});

describe('lista de faltas', () => {
  it('um por linha, com falta justificada', () => {
    const result = parseAbsenceLines(['1. Pedro Henrique', 'Beatriz; justificada', '- Ana (atestado)', 'JF-0005', 'Maria justificada'].join('\n'), 60);
    expect(result).toEqual({
      ok: true,
      lines: [
        { line: 1, who: 'Pedro Henrique', justified: false },
        { line: 2, who: 'Beatriz', justified: true },
        { line: 3, who: 'Ana', justified: true },
        { line: 4, who: 'JF-0005', justified: false },
        { line: 5, who: 'Maria', justified: true },
      ],
    });
  });

  it('vários na mesma linha, separados por vírgula', () => {
    const result = parseAbsenceLines('Pedro, Beatriz; j, Ana Clara', 60);
    expect(result.ok && result.lines.map((l) => [l.who, l.justified])).toEqual([
      ['Pedro', false],
      ['Beatriz', true],
      ['Ana Clara', false],
    ]);
  });

  it('recusa texto desconhecido depois do nome', () => {
    const result = parseAbsenceLines('Pedro; chegou atrasado', 60);
    expect(result.ok).toBe(false);
  });

  it('"ninguém" significa chamada sem faltas', () => {
    expect(isNobody('Ninguém faltou')).toBe(true);
    expect(isNobody('todos presentes.')).toBe(true);
    expect(isNobody('Pedro')).toBe(false);
  });
});

describe('horário e tipo de avaliação', () => {
  it.each([
    ['8h', '08:00'],
    ['8', '08:00'],
    ['08:30', '08:30'],
    ['14h30', '14:30'],
    ['14 h 30', '14:30'],
    ['às 9h', '09:00'],
    ['7h05', '07:05'],
  ])('"%s" → %s', (raw, expected) => {
    expect(parseTime(raw)).toBe(expected);
  });

  it.each(['24:00', '8:75', 'manhã', ''])('recusa "%s"', (raw) => {
    expect(parseTime(raw)).toBeNull();
  });

  it.each([
    ['Prova 1', 'exam'],
    ['Avaliação bimestral', 'exam'],
    ['Simulado ENEM', 'quiz'],
    ['Trabalho em grupo: frações', 'assignment'],
    ['Lista de exercícios 3', 'assignment'],
    ['Projeto Feira de Ciências', 'project'],
    ['Participação', 'participation'],
    ['Apresentação oral', 'other'],
  ])('"%s" é do tipo %s', (title, type) => {
    expect(inferAssessmentType(title)).toBe(type);
  });
});
