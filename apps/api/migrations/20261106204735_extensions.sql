-- Extensões e funções base. Precisa rodar ANTES das tabelas:
-- colunas geradas usam public.normalize_text e índices usam gin_trgm_ops.

create extension if not exists pg_trgm with schema extensions;
--> statement-breakpoint
create extension if not exists unaccent with schema extensions;
--> statement-breakpoint

-- Normaliza nomes para busca e unicidade: sem acento, minúsculo, espaços colapsados.
-- "  João   Pedro " → "joao pedro".
-- unaccent() é STABLE (depende do dicionário); a forma com dicionário explícito
-- e search_path fixo pode ser declarada IMMUTABLE com segurança, o que permite
-- usar a função em colunas geradas e índices.
create or replace function public.normalize_text(value text)
returns text
language sql
immutable
parallel safe
strict
set search_path = ''
as $$
  select regexp_replace(
    lower(extensions.unaccent('extensions.unaccent'::regdictionary, trim(value))),
    '\s+', ' ', 'g'
  );
$$;
