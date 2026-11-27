import { filterCommands, parseSlashCommand } from '@planejai/shared';
import { describe, expect, it } from 'vitest';
import type { Database } from '../src/db/client';
import {
  CommandEngine,
  CommandFieldError,
  COMMAND_TTL_MS,
  type CommandDefinition,
  type CommandSessionRecord,
  type CommandSessionStore,
} from '../src/modules/commands/engine';
import {
  currentYear,
  inferGradeLevel,
  isSkip,
  isYes,
  matchOption,
  parseSchoolYear,
  formatScore,
  matchRosterStudent,
  parseGradeLines,
  parseScore,
  parseStudentList,
} from '../src/modules/commands/parsers';

describe('parseSlashCommand / filterCommands', () => {
  it('reconhece comando e argumentos, ignora texto comum', () => {
    expect(parseSlashCommand('/cadastrar-turma')).toEqual({ name: 'cadastrar-turma', args: '' });
    expect(parseSlashCommand('  /Ajuda agora ')).toEqual({ name: 'ajuda', args: 'agora' });
    expect(parseSlashCommand('Quais aulas tenho hoje?')).toBeNull();
    expect(parseSlashCommand('7º/8º')).toBeNull();
  });

  it('filtra o menu pelo início do nome primeiro', () => {
    expect(filterCommands('/cad')[0]?.name).toBe('cadastrar-turma');
    expect(filterCommands('/').length).toBeGreaterThanOrEqual(3);
    expect(filterCommands('/xyz')).toEqual([]);
  });
});

describe('parsers', () => {
  const shifts = [
    { value: 'morning', label: 'Manhã' },
    { value: 'afternoon', label: 'Tarde' },
  ];

  it('casa opção por rótulo sem acento, número, sinônimo e trecho único', () => {
    expect(matchOption('manha', shifts)?.value).toBe('morning');
    expect(matchOption('2', shifts)?.value).toBe('afternoon');
    expect(matchOption('vespertino', shifts, { vespertino: 'afternoon' })?.value).toBe('afternoon');
    expect(matchOption('tar', shifts)?.value).toBe('afternoon');
    expect(matchOption('noite', shifts)).toBeNull();
  });

  it('não confunde ano digitado com índice da lista', () => {
    const years = [{ value: '2026', label: '2026' }, { value: '2027', label: '2027' }];
    expect(matchOption('2027', years)?.value).toBe('2027');
  });

  it('valida ano letivo', () => {
    expect(parseSchoolYear('2027')).toBe(2027);
    expect(parseSchoolYear('27')).toBeNull();
    expect(parseSchoolYear('1999')).toBeNull();
  });

  it('sugere série a partir do nome da turma', () => {
    expect(inferGradeLevel('7º A')).toBe('7º ano');
    expect(inferGradeLevel('7 B')).toBe('7º ano');
    expect(inferGradeLevel('1ª série A')).toBe('1ª série');
    expect(inferGradeLevel('Turma Azul')).toBeNull();
  });

  it('reconhece pular e confirmar', () => {
    expect(isSkip('Pular')).toBe(true);
    expect(isSkip('Não')).toBe(true);
    expect(isYes('Confirmar')).toBe(true);
    expect(isYes('talvez')).toBe(false);
  });

  it('usa o ano do fuso de São Paulo', () => {
    // 31/12/2026 23:30 em São Paulo = 01/01/2027 02:30 UTC
    expect(currentYear(new Date('2027-01-01T02:30:00Z'))).toBe(2026);
  });
});

describe('parseStudentList', () => {
  it('aceita um por linha, matrícula após ; ou tabulação e ignora numeração', () => {
    const result = parseStudentList(
      ['1. Ana Clara Souza; JF-0101', '2) Bruno Lima', '', '- Carla Mendes\tJF-0103', 'Davi Rocha - JF-0104'].join('\n'),
      60,
    );
    expect(result).toEqual({
      ok: true,
      students: [
        { line: 1, fullName: 'Ana Clara Souza', registrationCode: 'JF-0101' },
        { line: 2, fullName: 'Bruno Lima', registrationCode: null },
        { line: 4, fullName: 'Carla Mendes', registrationCode: 'JF-0103' },
        { line: 5, fullName: 'Davi Rocha', registrationCode: 'JF-0104' },
      ],
    });
  });

  it('aceita nomes separados por vírgula numa linha só', () => {
    const result = parseStudentList('Ana Souza, Bruno Lima,  Carla Mendes', 60);
    expect(result.ok && result.students.map((s) => s.fullName)).toEqual(['Ana Souza', 'Bruno Lima', 'Carla Mendes']);
  });

  it('aponta linhas inválidas, repetidas e excesso de alunos', () => {
    const result = parseStudentList(['Ana Souza JF-0101', 'Bruno Lima; B-1', 'bruno lima', 'Carla; B-1', 'X'].join('\n'), 60);
    expect(result.ok).toBe(false);
    const errors = result.ok ? [] : result.errors;
    expect(errors).toEqual([
      expect.stringContaining('Linha 1: "Ana Souza JF-0101" tem números'),
      expect.stringContaining('Linha 5: o nome deve ter entre 2 e 120'),
      expect.stringContaining('Linhas 2 e 3: "bruno lima" está repetido'),
      expect.stringContaining('Linhas 2 e 4: a matrícula B-1 está repetida'),
    ]);
    expect(parseStudentList(['Ana Souza', 'Bruno Lima', 'Carla Mendes'].join('\n'), 2)).toMatchObject({
      ok: false,
      errors: ['São 3 alunos; envie no máximo 2 por vez.'],
    });
  });
});

describe('notas', () => {
  it('lê nota com vírgula ou ponto e formata em pt-BR', () => {
    expect(parseScore('7,5')).toBe(7.5);
    expect(parseScore('10')).toBe(10);
    expect(parseScore('7,555')).toBeNull();
    expect(parseScore('sete')).toBeNull();
    expect(formatScore(7.5)).toBe('7,5');
    expect(formatScore(10)).toBe('10');
  });

  it('aceita "Nome; nota", "Nome nota", matrícula e várias numa linha', () => {
    expect(parseGradeLines(['1. Pedro Henrique; 7,5', 'Beatriz 8', 'JF-0003 6.5', 'Ana: 10'].join('\n'), 60)).toEqual({
      ok: true,
      lines: [
        { line: 1, who: 'Pedro Henrique', score: 7.5 },
        { line: 2, who: 'Beatriz', score: 8 },
        { line: 3, who: 'JF-0003', score: 6.5 },
        { line: 4, who: 'Ana', score: 10 },
      ],
    });
    const inline = parseGradeLines('Pedro 7,5, Ana 8', 60);
    expect(inline.ok && inline.lines.map((l) => [l.who, l.score])).toEqual([['Pedro', 7.5], ['Ana', 8]]);
  });

  it('recusa linha sem nota', () => {
    expect(parseGradeLines(['Pedro 7', 'Beatriz'].join('\n'), 60)).toMatchObject({
      ok: false,
      errors: [expect.stringContaining('Linha 2: informe o aluno e a nota')],
    });
  });

  it('acha o aluno por matrícula, nome completo ou partes do nome', () => {
    const roster = [
      { id: '1', fullName: 'João Pedro Alves', registrationCode: 'JF-0001' },
      { id: '2', fullName: 'Pedro Henrique Costa', registrationCode: 'JF-0003' },
      { id: '3', fullName: 'Beatriz Nogueira', registrationCode: null },
    ];
    const pick = (who: string) => {
      const r = matchRosterStudent(who, roster);
      return r.ok ? r.student.id : r.error;
    };
    expect(pick('jf-0003')).toBe('2');
    expect(pick('joao pedro alves')).toBe('1');
    expect(pick('Bea')).toBe('3');
    expect(pick('Pedro H')).toBe('2');
    expect(pick('Pedro')).toContain('pode ser **João Pedro Alves** ou **Pedro Henrique Costa**');
    expect(pick('Carlos')).toContain('não encontrei "Carlos"');
  });
});

// ---------------------------------------------------------------------------
// Motor com um comando fictício e armazenamento em memória
// ---------------------------------------------------------------------------

function memoryStore(): CommandSessionStore & { sessions: Map<string, CommandSessionRecord> } {
  const sessions = new Map<string, CommandSessionRecord>();
  let seq = 0;
  return {
    sessions,
    async create(command, expiresAt) {
      seq += 1;
      const id = `00000000-0000-4000-8000-${String(seq).padStart(12, '0')}`;
      const session: CommandSessionRecord = { id, command, status: 'collecting', step: null, data: {}, expiresAt };
      sessions.set(id, structuredClone(session));
      return session;
    },
    async find(id) {
      const s = sessions.get(id);
      return s ? structuredClone(s) : null;
    },
    async save(session) {
      sessions.set(session.id, structuredClone(session));
    },
  };
}

function fakeCommand(executed: unknown[], failOnce = { value: false }): CommandDefinition {
  return {
    name: 'cadastrar-turma',
    intro: 'Intro.',
    fields: [
      {
        key: 'school',
        question: () => 'Escola?',
        autofill: async () => ({ value: 'Escola Única', note: 'Escola: **Escola Única**.' }),
        parse: async (raw) => ({ ok: true, value: raw }),
      },
      {
        key: 'name',
        question: () => 'Nome?',
        parse: async (raw) =>
          raw.length > 10 ? { ok: false, error: 'Nome longo demais.' } : { ok: true, value: raw },
      },
      {
        key: 'shift',
        optional: true,
        question: () => 'Turno?',
        options: async () => [{ value: 'morning', label: 'Manhã' }],
        parse: async (raw) => ({ ok: true, value: raw }),
      },
    ],
    confirmation: async (d) => ({ details: `Turma ${String(d.name)}`, summary: `Criar ${String(d.name)}` }),
    execute: async (d) => {
      if (failOnce.value) {
        failOnce.value = false;
        throw new CommandFieldError('name', 'Já existe.');
      }
      executed.push(d);
      return { reply: 'Pronto!', tools: [], result: { ok: true } };
    },
  };
}

function setup(now = new Date('2026-11-13T12:00:00Z')) {
  const executed: unknown[] = [];
  const failOnce = { value: false };
  const store = memoryStore();
  const ctx = { db: {} as Database, actorId: '11111111-1111-4111-8111-111111111111', now };
  const engine = new CommandEngine(new Map([['cadastrar-turma', fakeCommand(executed, failOnce)]]), store, ctx);
  return { engine, store, executed, failOnce, ctx };
}

describe('CommandEngine', () => {
  it('conduz o diálogo até gravar, com autofill, campo opcional e confirmação', async () => {
    const { engine, executed, store } = setup();

    const start = await engine.handle({ text: '/cadastrar-turma' });
    expect(start).toMatchObject({ status: 'collecting', command: 'cadastrar-turma', prompt: { field: 'name' } });
    expect(start.reply).toContain('Escola: **Escola Única**.');
    const sessionId = start.sessionId!;

    const invalid = await engine.handle({ text: 'Um nome muito comprido', sessionId });
    expect(invalid.prompt?.field).toBe('name');
    expect(invalid.reply).toContain('Nome longo demais.');

    const shift = await engine.handle({ text: '7º B', sessionId });
    expect(shift.prompt).toMatchObject({ field: 'shift', optional: true });
    expect(shift.prompt?.options.map((o) => o.label)).toEqual(['Manhã', 'Pular']);

    const confirm = await engine.handle({ text: 'Pular', sessionId });
    expect(confirm).toMatchObject({ status: 'confirming', confirmation: { summary: 'Criar 7º B' } });

    const unclear = await engine.handle({ text: 'hmm', sessionId });
    expect(unclear.status).toBe('confirming');
    expect(executed).toHaveLength(0);

    const done = await engine.handle({ text: 'Confirmar', sessionId });
    expect(done).toMatchObject({ status: 'completed', sessionId: null, reply: 'Pronto!' });
    expect(executed).toEqual([{ school: 'Escola Única', name: '7º B', shift: null }]);
    expect(store.sessions.get(sessionId)).toMatchObject({ status: 'completed', result: { ok: true } });

    // Sessão encerrada não aceita mais respostas.
    const after = await engine.handle({ text: 'Confirmar', sessionId });
    expect(after.status).toBe('idle');
    expect(executed).toHaveLength(1);
  });

  it('volta ao campo quando a gravação detecta conflito', async () => {
    const { engine, failOnce } = setup();
    const { sessionId } = await engine.handle({ text: '/cadastrar-turma' });
    await engine.handle({ text: '7º A', sessionId });
    await engine.handle({ text: 'Pular', sessionId });
    failOnce.value = true;

    const back = await engine.handle({ text: 'sim', sessionId });
    expect(back).toMatchObject({ status: 'collecting', prompt: { field: 'name' } });
    expect(back.reply).toContain('Já existe.');
  });

  it('/cancelar encerra sem gravar e /ajuda repete a pergunta pendente', async () => {
    const { engine, executed, store } = setup();
    const { sessionId } = await engine.handle({ text: '/cadastrar-turma' });

    const help = await engine.handle({ text: '/ajuda', sessionId });
    expect(help).toMatchObject({ status: 'collecting', sessionId, prompt: { field: 'name' } });
    expect(help.reply).toContain('/cadastrar-turma');

    const cancelled = await engine.handle({ text: '/cancelar', sessionId });
    expect(cancelled).toMatchObject({ status: 'cancelled', sessionId: null });
    expect(store.sessions.get(sessionId!)?.status).toBe('cancelled');
    expect(executed).toHaveLength(0);
  });

  it('expira sessão parada há mais de 30 minutos', async () => {
    const { engine, store, ctx } = setup();
    const { sessionId } = await engine.handle({ text: '/cadastrar-turma' });

    ctx.now = new Date(ctx.now.getTime() + COMMAND_TTL_MS + 1000);
    const late = await engine.handle({ text: '7º B', sessionId });
    expect(late.status).toBe('idle');
    expect(late.reply).toContain('expirou');
    expect(store.sessions.get(sessionId!)?.status).toBe('expired');
  });

  it('encerra o comando quando o autofill não tem o que oferecer', async () => {
    const store = memoryStore();
    const ctx = { db: {} as Database, actorId: '11111111-1111-4111-8111-111111111111', now: new Date() };
    const definition: CommandDefinition = {
      name: 'lancar-nota',
      intro: 'Intro.',
      fields: [{ key: 'class', question: () => 'Turma?', autofill: async () => ({ abort: 'Sem avaliações.' }), parse: async () => ({ ok: true, value: 1 }) }],
      confirmation: async () => ({ details: '', summary: '' }),
      execute: async () => ({ reply: '', tools: [], result: {} }),
    };
    const engine = new CommandEngine(new Map([['lancar-nota', definition]]), store, ctx);
    const reply = await engine.handle({ text: '/lancar-nota' });
    expect(reply).toMatchObject({ status: 'cancelled', sessionId: null });
    expect(reply.reply).toContain('Sem avaliações.');
    expect([...store.sessions.values()][0]?.status).toBe('cancelled');
  });

  it('responde a comando desconhecido e a texto sem sessão', async () => {
    const { engine } = setup();
    expect((await engine.handle({ text: '/voar' })).reply).toContain('Não conheço o comando `/voar`');
    expect((await engine.handle({ text: 'oi' })).reply).toContain('Não há nenhum comando em andamento');
  });
});

describe('CommandEngine · modo contínuo', () => {
  function continuous() {
    const executed: unknown[] = [];
    const store = memoryStore();
    const ctx = { db: {} as Database, actorId: '11111111-1111-4111-8111-111111111111', now: new Date('2026-11-13T12:00:00Z') };
    const definition = { ...fakeCommand(executed), again: 'Vamos cadastrar **outra turma**.' };
    const engine = new CommandEngine(new Map([['cadastrar-turma', definition]]), store, ctx);
    return { engine, executed, store };
  }

  const save = async (engine: CommandEngine, name: string, sessionId: string) => {
    await engine.handle({ text: name, sessionId });
    await engine.handle({ text: 'Pular', sessionId });
    return engine.handle({ text: 'Confirmar', sessionId });
  };

  it('depois de gravar, já abre a próxima rodada do mesmo comando', async () => {
    const { engine, executed, store } = continuous();
    const start = await engine.handle({ text: '/cadastrar-turma' });
    expect(start.reply).toContain('continua aberto para o próximo registro');

    const first = await save(engine, '7º A', start.sessionId!);
    expect(first).toMatchObject({ saved: true, status: 'collecting', command: 'cadastrar-turma', prompt: { field: 'name' } });
    expect(first.sessionId).not.toBe(start.sessionId);
    expect(first.reply).toContain('Pronto!');
    expect(first.reply).toContain('---');
    expect(first.reply).toContain('Vamos cadastrar **outra turma**.');
    expect(first.reply).toContain('/cancelar');
    expect(store.sessions.get(start.sessionId!)).toMatchObject({ status: 'completed' });

    const second = await save(engine, '7º B', first.sessionId!);
    expect(second.saved).toBe(true);
    // A contagem interna do modo contínuo não chega ao execute.
    expect(executed).toEqual([
      { school: 'Escola Única', name: '7º A', shift: null },
      { school: 'Escola Única', name: '7º B', shift: null },
    ]);

    const exit = await engine.handle({ text: '/cancelar', sessionId: second.sessionId });
    expect(exit).toMatchObject({ status: 'cancelled', saved: false });
    expect(exit.reply).toContain('Os 2 registros já confirmados continuam salvos');
  });

  it('cancelar no card de confirmação também sai, sem dizer que nada foi gravado', async () => {
    const { engine } = continuous();
    const start = await engine.handle({ text: '/cadastrar-turma' });
    const first = await save(engine, '7º A', start.sessionId!);
    await engine.handle({ text: '7º B', sessionId: first.sessionId });
    await engine.handle({ text: 'Pular', sessionId: first.sessionId });
    const no = await engine.handle({ text: 'Cancelar', sessionId: first.sessionId });
    expect(no.status).toBe('cancelled');
    expect(no.reply).toContain('O registro já confirmado continua salvo');
  });

  it('cancelar antes de gravar qualquer coisa continua dizendo que nada foi gravado', async () => {
    const { engine } = continuous();
    const start = await engine.handle({ text: '/cadastrar-turma' });
    const exit = await engine.handle({ text: '/cancelar', sessionId: start.sessionId });
    expect(exit.reply).toBe('Cancelei o `/cadastrar-turma`. Nada foi gravado.');
  });
});
