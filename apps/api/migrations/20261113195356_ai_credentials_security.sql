-- =============================================================================
-- ai_credentials: mesmas regras das demais tabelas (ver 20261106204810_security).
-- Migration manual (não gerada pelo drizzle-kit).
-- A coluna encrypted_key guarda só o texto cifrado (AES-256-GCM); a chave de
-- criptografia fica fora do banco (CREDENTIALS_ENCRYPTION_KEY na API).
-- =============================================================================

create trigger set_updated_at before update on public.ai_credentials
  for each row execute function public.set_updated_at();
--> statement-breakpoint

revoke all on public.ai_credentials from anon, authenticated;
--> statement-breakpoint
grant select, insert, update, delete on public.ai_credentials to planejai_api;
--> statement-breakpoint

alter table public.ai_credentials enable row level security;
--> statement-breakpoint
create policy planejai_api_all on public.ai_credentials
  for all to planejai_api using (true) with check (true);
