-- =============================================================================
-- Segurança e integridade: triggers, auditoria, RLS e papel da API.
-- Migration manual (não gerada pelo drizzle-kit).
-- =============================================================================


-- -----------------------------------------------------------------------------
-- 1. updated_at automático em toda tabela que tem a coluna
-- -----------------------------------------------------------------------------
create or replace function public.set_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;
--> statement-breakpoint

do $$
declare
  t record;
begin
  for t in
    select c.table_name
    from information_schema.columns c
    join information_schema.tables tb
      on tb.table_schema = c.table_schema and tb.table_name = c.table_name
    where c.table_schema = 'public'
      and c.column_name = 'updated_at'
      and tb.table_type = 'BASE TABLE'
  loop
    execute format(
      'create trigger set_updated_at before update on public.%I
         for each row execute function public.set_updated_at()',
      t.table_name
    );
  end loop;
end;
$$;
--> statement-breakpoint


-- -----------------------------------------------------------------------------
-- 2. Perfil criado automaticamente no cadastro (Supabase Auth)
-- -----------------------------------------------------------------------------
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.profiles (id, full_name, email)
  values (
    new.id,
    coalesce(
      nullif(trim(new.raw_user_meta_data ->> 'full_name'), ''),
      split_part(coalesce(new.email, 'Professor'), '@', 1)
    ),
    new.email
  )
  on conflict (id) do nothing;
  return new;
end;
$$;
--> statement-breakpoint

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();
--> statement-breakpoint


-- -----------------------------------------------------------------------------
-- 3. Integridade entre tabelas (não expressável com CHECK)
-- -----------------------------------------------------------------------------

-- Nota nunca maior que a nota máxima da avaliação.
create or replace function public.check_grade_score()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_max numeric;
begin
  select a.max_score into v_max from public.assessments a where a.id = new.assessment_id;
  if new.score > v_max then
    raise exception 'Nota % maior que a nota máxima da avaliação (%).', new.score, v_max
      using errcode = 'check_violation', constraint = 'grades_score_max_check';
  end if;
  return new;
end;
$$;
--> statement-breakpoint

create trigger check_grade_score
  before insert or update of score, assessment_id on public.grades
  for each row execute function public.check_grade_score();
--> statement-breakpoint

-- Reduzir a nota máxima não pode deixar notas já lançadas acima do limite.
create or replace function public.check_assessment_max_score()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if exists (
    select 1 from public.grades g
    where g.assessment_id = new.id and g.score > new.max_score
  ) then
    raise exception 'Há notas lançadas acima da nova nota máxima (%).', new.max_score
      using errcode = 'check_violation', constraint = 'grades_score_max_check';
  end if;
  return new;
end;
$$;
--> statement-breakpoint

create trigger check_assessment_max_score
  before update of max_score on public.assessments
  for each row
  when (new.max_score < old.max_score)
  execute function public.check_assessment_max_score();
--> statement-breakpoint

-- Isolamento entre escolas: turma, disciplina e aluno vinculados precisam ser da mesma escola.
create or replace function public.check_same_school()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_class_school uuid;
  v_other_school uuid;
begin
  select c.school_id into v_class_school from public.classes c where c.id = new.class_id;

  if tg_table_name = 'enrollments' then
    select s.school_id into v_other_school from public.students s where s.id = new.student_id;
  elsif tg_table_name = 'teaching_assignments' then
    select s.school_id into v_other_school from public.subjects s where s.id = new.subject_id;
  end if;

  if v_class_school is distinct from v_other_school then
    raise exception 'Turma e % pertencem a escolas diferentes.',
      case tg_table_name when 'enrollments' then 'aluno' else 'disciplina' end
      using errcode = 'check_violation', constraint = tg_table_name || '_same_school_check';
  end if;
  return new;
end;
$$;
--> statement-breakpoint

create trigger check_same_school
  before insert or update of class_id, student_id on public.enrollments
  for each row execute function public.check_same_school();
--> statement-breakpoint

create trigger check_same_school
  before insert or update of class_id, subject_id on public.teaching_assignments
  for each row execute function public.check_same_school();
--> statement-breakpoint


-- -----------------------------------------------------------------------------
-- 4. Auditoria por trigger
--
-- Cada transação de escrita da API executa (ver apps/api/src/db/transaction.ts):
--   set_config('app.actor_id', <uuid>, true)
--   set_config('app.source', 'chat' | 'ui' | 'system', true)
--   set_config('app.conversation_id', <uuid>, true)   -- opcional
-- Alterações feitas fora da aplicação também são registradas (actor nulo, source 'system').
-- -----------------------------------------------------------------------------
create or replace function public.audit_row()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_row jsonb := case when tg_op = 'DELETE' then to_jsonb(old) else to_jsonb(new) end;
  v_old jsonb := case when tg_op = 'INSERT' then null else to_jsonb(old) end;
  v_new jsonb := case when tg_op = 'DELETE' then null else to_jsonb(new) end;
  v_school uuid;
  v_source text := nullif(current_setting('app.source', true), '');
begin
  -- UPDATE que não mudou nada (ex.: upsert idempotente) não polui a trilha.
  if tg_op = 'UPDATE' and (v_old - 'updated_at') = (v_new - 'updated_at') then
    return null;
  end if;

  if tg_table_name = 'students' then
    v_school := (v_row ->> 'school_id')::uuid;
  elsif tg_table_name = 'enrollments' then
    select c.school_id into v_school
    from public.classes c where c.id = (v_row ->> 'class_id')::uuid;
  elsif tg_table_name = 'attendances' then
    select c.school_id into v_school
    from public.lessons l
    join public.teaching_assignments ta on ta.id = l.teaching_assignment_id
    join public.classes c on c.id = ta.class_id
    where l.id = (v_row ->> 'lesson_id')::uuid;
  elsif tg_table_name = 'grades' then
    select c.school_id into v_school
    from public.assessments a
    join public.teaching_assignments ta on ta.id = a.teaching_assignment_id
    join public.classes c on c.id = ta.class_id
    where a.id = (v_row ->> 'assessment_id')::uuid;
  end if;

  insert into public.audit_logs
    (actor_id, school_id, entity, entity_id, action, old_data, new_data, source, conversation_id)
  values (
    nullif(current_setting('app.actor_id', true), '')::uuid,
    v_school,
    tg_table_name,
    (v_row ->> 'id')::uuid,
    lower(tg_op),
    v_old,
    v_new,
    case when v_source in ('chat', 'ui', 'system') then v_source else 'system' end,
    nullif(current_setting('app.conversation_id', true), '')::uuid
  );
  return null;
end;
$$;
--> statement-breakpoint

create trigger audit_row after insert or update or delete on public.grades
  for each row execute function public.audit_row();
--> statement-breakpoint
create trigger audit_row after insert or update or delete on public.attendances
  for each row execute function public.audit_row();
--> statement-breakpoint
create trigger audit_row after insert or update or delete on public.enrollments
  for each row execute function public.audit_row();
--> statement-breakpoint
create trigger audit_row after insert or update or delete on public.students
  for each row execute function public.audit_row();
--> statement-breakpoint

-- audit_logs é somente inserção, inclusive para o dono da tabela.
-- O expurgo por retenção (LGPD) será uma rotina própria que desabilita este trigger.
create or replace function public.prevent_audit_log_changes()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception 'audit_logs é somente inserção.' using errcode = 'insufficient_privilege';
end;
$$;
--> statement-breakpoint

create trigger prevent_audit_log_changes
  before update or delete on public.audit_logs
  for each row execute function public.prevent_audit_log_changes();
--> statement-breakpoint

create trigger prevent_audit_log_truncate
  before truncate on public.audit_logs
  for each statement execute function public.prevent_audit_log_changes();
--> statement-breakpoint


-- -----------------------------------------------------------------------------
-- 5. Papel da API, RLS e permissões
--
-- - anon/authenticated (PostgREST): sem acesso a nada. O frontend usa o
--   Supabase só para login; os dados passam sempre pela API.
-- - planejai_api: papel dedicado com permissões mínimas (não é service_role).
--   Criado sem login; a senha é definida fora das migrations
--   (seed.sql no ambiente local, painel/CLI em staging e produção).
-- -----------------------------------------------------------------------------
do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'planejai_api') then
    create role planejai_api nologin noinherit;
  end if;
end;
$$;
--> statement-breakpoint

-- search_path no papel (e não na conexão) funciona também atrás do pooler.
alter role planejai_api set search_path = public, extensions;
--> statement-breakpoint
-- Evita consultas presas segurando conexões do pool.
alter role planejai_api set statement_timeout = '15s';
--> statement-breakpoint
alter role planejai_api set idle_in_transaction_session_timeout = '30s';
--> statement-breakpoint

grant usage on schema public to planejai_api;
--> statement-breakpoint
-- similarity(), unaccent() etc. para busca aproximada de nomes.
grant usage on schema extensions to planejai_api;
--> statement-breakpoint

revoke all on all tables in schema public from anon, authenticated;
--> statement-breakpoint
revoke all on all sequences in schema public from anon, authenticated;
--> statement-breakpoint
revoke execute on all functions in schema public from anon, authenticated, public;
--> statement-breakpoint
grant execute on function public.normalize_text(text) to planejai_api;
--> statement-breakpoint

grant select, insert, update, delete on all tables in schema public to planejai_api;
--> statement-breakpoint
grant usage, select on all sequences in schema public to planejai_api;
--> statement-breakpoint
-- A API só lê a auditoria; quem escreve são os triggers (security definer).
revoke insert, update, delete, truncate on public.audit_logs from planejai_api;
--> statement-breakpoint
-- Habilidades BNCC são dados de referência: carga via migration/script, não pela API.
revoke insert, update, delete, truncate on public.bncc_skills from planejai_api;
--> statement-breakpoint

-- Tabelas futuras não ficam expostas ao PostgREST por padrão.
alter default privileges in schema public revoke all on tables from anon, authenticated;
--> statement-breakpoint
alter default privileges in schema public revoke all on sequences from anon, authenticated;
--> statement-breakpoint
alter default privileges in schema public revoke execute on functions from anon, authenticated, public;
--> statement-breakpoint

-- RLS em TODAS as tabelas. anon/authenticated não têm policy (acesso negado);
-- planejai_api tem policy permissiva porque o isolamento entre professores é
-- feito na camada de serviços (AccessControl), com escopo vindo do JWT.
do $$
declare
  t record;
begin
  for t in
    select tablename from pg_tables where schemaname = 'public'
  loop
    execute format('alter table public.%I enable row level security', t.tablename);

    if t.tablename in ('audit_logs', 'bncc_skills') then
      execute format(
        'create policy planejai_api_read on public.%I for select to planejai_api using (true)',
        t.tablename
      );
    else
      execute format(
        'create policy planejai_api_all on public.%I for all to planejai_api using (true) with check (true)',
        t.tablename
      );
    end if;
  end loop;
end;
$$;
