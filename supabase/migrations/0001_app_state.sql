-- bosnien-endurotours: cijelo stanje stranice (termini, rezervacije, lista čekanja, cijene, banka)
-- kao jedan JSON dokument s brojem verzije. Aplikacija piše samo ako se verzija nije promijenila
-- (compare-and-swap), pa se ista mjesta ne mogu rezervisati dvaput.
-- Pokreni jednom: Supabase → SQL Editor → New query → zalijepi → Run.

create table if not exists public.app_state (
  id         smallint primary key default 1 check (id = 1),
  data       jsonb       not null,
  version    bigint      not null default 1,
  updated_at timestamptz not null default now()
);

-- Samo server (service_role ključ) smije čitati i pisati: RLS uključen, bez ijedne policy.
-- anon/authenticated ključ (javni) time nema nikakav pristup.
alter table public.app_state enable row level security;
revoke all on public.app_state from anon, authenticated;

-- Sigurnosna kopija: svaka prethodna verzija se čuva (za vraćanje u slučaju greške).
create table if not exists public.app_state_history (
  version    bigint      primary key,
  data       jsonb       not null,
  saved_at   timestamptz not null default now()
);
alter table public.app_state_history enable row level security;
revoke all on public.app_state_history from anon, authenticated;

create or replace function public.app_state_keep_history() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into public.app_state_history (version, data) values (old.version, old.data)
  on conflict (version) do nothing;
  -- zadrži zadnjih 500 verzija
  delete from public.app_state_history where version < old.version - 500;
  return new;
end $$;

drop trigger if exists app_state_history on public.app_state;
create trigger app_state_history before update on public.app_state
  for each row execute function public.app_state_keep_history();

-- Dozvole za server (service_role). Potrebno kad je u projektu isključen automatski grant
-- novim tabelama. Upis u historiju radi trigger (security definer), pa insert tamo ne treba.
grant select, insert, update on public.app_state to service_role;
grant select on public.app_state_history to service_role;

-- Vraćanje na neku verziju (primjer):
--   update public.app_state set data = (select data from public.app_state_history where version = 123),
--          version = version + 1, updated_at = now() where id = 1;
