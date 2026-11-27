-- =============================================================================
-- command_sessions: mesmas regras das demais tabelas (ver 20261106204810_security).
-- Migration manual (não gerada pelo drizzle-kit).
-- =============================================================================

create trigger set_updated_at before update on public.command_sessions
  for each row execute function public.set_updated_at();
--> statement-breakpoint

revoke all on public.command_sessions from anon, authenticated;
--> statement-breakpoint
grant select, insert, update, delete on public.command_sessions to planejai_api;
--> statement-breakpoint

alter table public.command_sessions enable row level security;
--> statement-breakpoint
create policy planejai_api_all on public.command_sessions
  for all to planejai_api using (true) with check (true);
