-- =============================================================================
-- Dados fictícios usados SOMENTE pelos testes de integração (banco PGlite em
-- memória, criado por test/integration/helpers.ts após as migrations).
-- Todos os nomes, e-mails e dados abaixo são FICTÍCIOS.
-- Nunca coloque dados reais de alunos neste arquivo.
--
-- Datas são relativas a current_date: sempre existe ano letivo corrente,
-- aulas nas últimas duas semanas e aulas "hoje" (exceto fins de semana).
--
-- Professores:
--   Ana Souza       (Escola Jardim das Flores, owner)
--   Bruno Carvalho  (Jardim das Flores: teacher; Vale Verde: owner)
-- =============================================================================

-- Origem das alterações para a trilha de auditoria.
select set_config('app.source', 'system', false);

-- -----------------------------------------------------------------------------
-- Usuários (auth.users → trigger cria public.profiles)
-- -----------------------------------------------------------------------------
insert into auth.users (id, email, raw_user_meta_data) values
  ('11111111-1111-4111-8111-111111111111', 'ana.professora@planejai.test', '{"full_name":"Ana Souza"}'),
  ('22222222-2222-4222-8222-222222222222', 'bruno.professor@planejai.test', '{"full_name":"Bruno Carvalho"}');

-- -----------------------------------------------------------------------------
-- Escolas e vínculos
-- -----------------------------------------------------------------------------
insert into public.schools (id, name, city, state, network, created_by) values
  ('a0000000-0000-4000-8000-000000000001', 'Escola Municipal Jardim das Flores', 'Cidade Exemplo', 'SP', 'municipal', '11111111-1111-4111-8111-111111111111'),
  ('a0000000-0000-4000-8000-000000000002', 'Colégio Estadual Vale Verde', 'Vila Fictícia', 'MG', 'estadual', '22222222-2222-4222-8222-222222222222');

insert into public.school_memberships (school_id, user_id, role) values
  ('a0000000-0000-4000-8000-000000000001', '11111111-1111-4111-8111-111111111111', 'owner'),
  ('a0000000-0000-4000-8000-000000000001', '22222222-2222-4222-8222-222222222222', 'teacher'),
  ('a0000000-0000-4000-8000-000000000002', '22222222-2222-4222-8222-222222222222', 'owner');

-- -----------------------------------------------------------------------------
-- Ano letivo corrente: bimestres, política de avaliação e calendário
-- -----------------------------------------------------------------------------
insert into public.academic_terms (school_id, school_year, name, ordinal, starts_on, ends_on)
select s.id, y.year, b.name, b.ordinal,
       make_date(y.year, b.start_month, b.start_day), make_date(y.year, b.end_month, b.end_day)
from (values ('a0000000-0000-4000-8000-000000000001'::uuid), ('a0000000-0000-4000-8000-000000000002'::uuid)) as s(id)
cross join (select extract(year from current_date)::int as year) y
cross join (values
  ('1º bimestre', 1, 2, 1, 4, 30),
  ('2º bimestre', 2, 5, 1, 7, 10),
  ('3º bimestre', 3, 8, 1, 9, 30),
  ('4º bimestre', 4, 10, 1, 12, 18)
) as b(name, ordinal, start_month, start_day, end_month, end_day);

insert into public.grading_policies (school_id, school_year, method, passing_grade, max_score, recovery_rule, min_attendance_pct, rounding)
select id, extract(year from current_date)::int, method, passing, 10, recovery, 75, rounding
from (values
  ('a0000000-0000-4000-8000-000000000001'::uuid, 'weighted', 6.0, 'replace_if_higher', 'one_decimal'),
  ('a0000000-0000-4000-8000-000000000002'::uuid, 'arithmetic', 5.0, 'average', 'half_point')
) as p(id, method, passing, recovery, rounding);

insert into public.school_calendar_events (school_id, event_date, type, description)
select 'a0000000-0000-4000-8000-000000000001', make_date(extract(year from current_date)::int, m, d), t, descr
from (values
  (11, 15, 'holiday', 'Proclamação da República'),
  (11, 20, 'holiday', 'Dia Nacional de Zumbi e da Consciência Negra'),
  (12, 5, 'event', 'Conselho de classe do 4º bimestre')
) as e(m, d, t, descr);

-- -----------------------------------------------------------------------------
-- Disciplinas, turmas e atribuições
-- -----------------------------------------------------------------------------
insert into public.subjects (id, school_id, name) values
  ('c0000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-000000000001', 'Matemática'),
  ('c0000000-0000-4000-8000-000000000002', 'a0000000-0000-4000-8000-000000000001', 'Língua Portuguesa'),
  ('c0000000-0000-4000-8000-000000000003', 'a0000000-0000-4000-8000-000000000002', 'Ciências');

insert into public.classes (id, school_id, name, school_year, grade_level, shift)
select id, school_id, name, extract(year from current_date)::int, grade_level, 'morning'
from (values
  ('d0000000-0000-4000-8000-000000000001'::uuid, 'a0000000-0000-4000-8000-000000000001'::uuid, '7º A', '7º ano'),
  ('d0000000-0000-4000-8000-000000000002'::uuid, 'a0000000-0000-4000-8000-000000000001'::uuid, '7º B', '7º ano'),
  ('d0000000-0000-4000-8000-000000000003'::uuid, 'a0000000-0000-4000-8000-000000000002'::uuid, '8º A', '8º ano')
) as c(id, school_id, name, grade_level);

insert into public.teaching_assignments (id, class_id, subject_id, teacher_id) values
  -- Ana: Matemática no 7º A e 7º B
  ('e0000000-0000-4000-8000-000000000001', 'd0000000-0000-4000-8000-000000000001', 'c0000000-0000-4000-8000-000000000001', '11111111-1111-4111-8111-111111111111'),
  ('e0000000-0000-4000-8000-000000000002', 'd0000000-0000-4000-8000-000000000002', 'c0000000-0000-4000-8000-000000000001', '11111111-1111-4111-8111-111111111111'),
  -- Bruno: Português no 7º A (mesma escola da Ana) e Ciências no 8º A (outra escola)
  ('e0000000-0000-4000-8000-000000000003', 'd0000000-0000-4000-8000-000000000001', 'c0000000-0000-4000-8000-000000000002', '22222222-2222-4222-8222-222222222222'),
  ('e0000000-0000-4000-8000-000000000004', 'd0000000-0000-4000-8000-000000000003', 'c0000000-0000-4000-8000-000000000003', '22222222-2222-4222-8222-222222222222');

-- Grade horária (weekday ISO: 1 = segunda … 5 = sexta). Toda turma tem aula em todo dia útil
-- com algum professor, então "o que tenho hoje?" sempre retorna algo em dias úteis.
insert into public.class_schedule_slots (teaching_assignment_id, weekday, starts_at, ends_at, valid_from)
select ta::uuid, wd, st::time, en::time, make_date(extract(year from current_date)::int, 2, 1)
from (values
  ('e0000000-0000-4000-8000-000000000001', 1, '07:00', '07:50'),
  ('e0000000-0000-4000-8000-000000000001', 3, '07:00', '07:50'),
  ('e0000000-0000-4000-8000-000000000001', 5, '09:00', '09:50'),
  ('e0000000-0000-4000-8000-000000000002', 2, '08:00', '08:50'),
  ('e0000000-0000-4000-8000-000000000002', 4, '08:00', '08:50'),
  ('e0000000-0000-4000-8000-000000000002', 5, '07:00', '07:50'),
  ('e0000000-0000-4000-8000-000000000003', 1, '10:00', '10:50'),
  ('e0000000-0000-4000-8000-000000000003', 4, '10:00', '10:50'),
  ('e0000000-0000-4000-8000-000000000004', 2, '13:00', '13:50'),
  ('e0000000-0000-4000-8000-000000000004', 5, '13:00', '13:50')
) as s(ta, wd, st, en);

-- -----------------------------------------------------------------------------
-- Alunos e matrículas (nomes fictícios; dois "João" para testar ambiguidade)
-- -----------------------------------------------------------------------------
insert into public.students (id, school_id, full_name, registration_code) values
  ('f0000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-000000000001', 'João Pedro Alves', 'JF-0001'),
  ('f0000000-0000-4000-8000-000000000002', 'a0000000-0000-4000-8000-000000000001', 'Maria Eduarda Santos', 'JF-0002'),
  ('f0000000-0000-4000-8000-000000000003', 'a0000000-0000-4000-8000-000000000001', 'Pedro Henrique Costa', 'JF-0003'),
  ('f0000000-0000-4000-8000-000000000004', 'a0000000-0000-4000-8000-000000000001', 'Ana Clara Ribeiro', 'JF-0004'),
  ('f0000000-0000-4000-8000-000000000005', 'a0000000-0000-4000-8000-000000000001', 'Lucas Gabriel Rocha', 'JF-0005'),
  ('f0000000-0000-4000-8000-000000000006', 'a0000000-0000-4000-8000-000000000001', 'Beatriz Nogueira', 'JF-0006'),
  ('f0000000-0000-4000-8000-000000000007', 'a0000000-0000-4000-8000-000000000001', 'João Vitor Martins', 'JF-0007'),
  ('f0000000-0000-4000-8000-000000000008', 'a0000000-0000-4000-8000-000000000001', 'Gabriela Ferreira', 'JF-0008'),
  ('f0000000-0000-4000-8000-000000000009', 'a0000000-0000-4000-8000-000000000001', 'Rafael Moreira', 'JF-0009'),
  ('f0000000-0000-4000-8000-000000000010', 'a0000000-0000-4000-8000-000000000001', 'Sofia Andrade', 'JF-0010'),
  ('f0000000-0000-4000-8000-000000000011', 'a0000000-0000-4000-8000-000000000002', 'Joaquim Prado', 'VV-0001'),
  ('f0000000-0000-4000-8000-000000000012', 'a0000000-0000-4000-8000-000000000002', 'Larissa Teixeira', 'VV-0002');

insert into public.enrollments (class_id, student_id, enrolled_on)
select class_id::uuid, student_id::uuid, make_date(extract(year from current_date)::int, 2, 1)
from (values
  ('d0000000-0000-4000-8000-000000000001', 'f0000000-0000-4000-8000-000000000001'),
  ('d0000000-0000-4000-8000-000000000001', 'f0000000-0000-4000-8000-000000000002'),
  ('d0000000-0000-4000-8000-000000000001', 'f0000000-0000-4000-8000-000000000003'),
  ('d0000000-0000-4000-8000-000000000001', 'f0000000-0000-4000-8000-000000000004'),
  ('d0000000-0000-4000-8000-000000000001', 'f0000000-0000-4000-8000-000000000005'),
  ('d0000000-0000-4000-8000-000000000001', 'f0000000-0000-4000-8000-000000000006'),
  ('d0000000-0000-4000-8000-000000000002', 'f0000000-0000-4000-8000-000000000007'),
  ('d0000000-0000-4000-8000-000000000002', 'f0000000-0000-4000-8000-000000000008'),
  ('d0000000-0000-4000-8000-000000000002', 'f0000000-0000-4000-8000-000000000009'),
  ('d0000000-0000-4000-8000-000000000002', 'f0000000-0000-4000-8000-000000000010'),
  ('d0000000-0000-4000-8000-000000000003', 'f0000000-0000-4000-8000-000000000011'),
  ('d0000000-0000-4000-8000-000000000003', 'f0000000-0000-4000-8000-000000000012')
) as e(class_id, student_id);

-- -----------------------------------------------------------------------------
-- Aulas das últimas duas semanas (dadas) e de hoje (previstas), conforme a grade
-- -----------------------------------------------------------------------------
insert into public.lessons (teaching_assignment_id, lesson_date, sequence, slot_id, status, topic)
select s.teaching_assignment_id, d::date, 1, s.id,
       case when d::date < current_date then 'taught' else 'scheduled' end,
       case when d::date < current_date then 'Conteúdo da aula (exemplo)' end
from public.class_schedule_slots s
cross join generate_series(current_date - 14, current_date, interval '1 day') as d
where extract(isodow from d) = s.weekday
  and not exists (
    select 1 from public.school_calendar_events e
    join public.teaching_assignments ta on ta.id = s.teaching_assignment_id
    join public.classes c on c.id = ta.class_id
    where e.school_id = c.school_id and e.event_date = d::date and e.type in ('holiday', 'no_class')
  );

-- Frequência das aulas já dadas: ~1 falta a cada 6 registros (determinístico).
insert into public.attendances (lesson_id, student_id, status, recorded_by)
select l.id, en.student_id,
       case when abs(hashtext(en.student_id::text || l.lesson_date::text)) % 6 = 0 then 'absent' else 'present' end,
       ta.teacher_id
from public.lessons l
join public.teaching_assignments ta on ta.id = l.teaching_assignment_id
join public.enrollments en on en.class_id = ta.class_id and en.status = 'active'
where l.status = 'taught';

-- -----------------------------------------------------------------------------
-- Avaliações e notas (Matemática 7º A, bimestre corrente)
-- -----------------------------------------------------------------------------
insert into public.assessments (id, teaching_assignment_id, term_id, title, type, weight, max_score, assessment_date)
select a.id::uuid, 'e0000000-0000-4000-8000-000000000001', t.id, a.title, a.type, a.weight, 10, current_date - a.days_ago
from (values
  ('90000000-0000-4000-8000-000000000001', 'Prova 1', 'exam', 2.0, 10),
  ('90000000-0000-4000-8000-000000000002', 'Trabalho em grupo: frações', 'assignment', 1.0, 5)
) as a(id, title, type, weight, days_ago)
join public.academic_terms t
  on t.school_id = 'a0000000-0000-4000-8000-000000000001'
 and current_date between t.starts_on and t.ends_on;

insert into public.grades (assessment_id, student_id, score, recorded_by)
select g.assessment_id::uuid, g.student_id::uuid, g.score, '11111111-1111-4111-8111-111111111111'
from (values
  ('90000000-0000-4000-8000-000000000001', 'f0000000-0000-4000-8000-000000000001', 7.5),
  ('90000000-0000-4000-8000-000000000001', 'f0000000-0000-4000-8000-000000000002', 9.0),
  ('90000000-0000-4000-8000-000000000001', 'f0000000-0000-4000-8000-000000000003', 4.5),
  ('90000000-0000-4000-8000-000000000001', 'f0000000-0000-4000-8000-000000000004', 6.0),
  ('90000000-0000-4000-8000-000000000001', 'f0000000-0000-4000-8000-000000000005', 5.0),
  ('90000000-0000-4000-8000-000000000001', 'f0000000-0000-4000-8000-000000000006', 8.0),
  ('90000000-0000-4000-8000-000000000002', 'f0000000-0000-4000-8000-000000000001', 8.0),
  ('90000000-0000-4000-8000-000000000002', 'f0000000-0000-4000-8000-000000000002', 10.0),
  ('90000000-0000-4000-8000-000000000002', 'f0000000-0000-4000-8000-000000000003', 6.0),
  ('90000000-0000-4000-8000-000000000002', 'f0000000-0000-4000-8000-000000000004', 7.0),
  ('90000000-0000-4000-8000-000000000002', 'f0000000-0000-4000-8000-000000000005', 4.0)
  -- Beatriz (…006) sem nota no trabalho: útil para testar "notas pendentes".
) as g(assessment_id, student_id, score)
where exists (select 1 from public.assessments a where a.id = g.assessment_id::uuid);
