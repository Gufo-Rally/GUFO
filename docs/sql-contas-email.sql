-- GUFO / PitStop-Sports — controle de acesso por e-mail (v3.0.12)
--
-- Rodar UMA VEZ no Supabase: painel do projeto > SQL Editor > colar e executar.
-- É seguro rodar de novo: tudo usa "if not exists" / "on conflict do nothing".
--
-- O que muda: nasce a tabela `contas_email`. O controle de acesso passa a ser
-- tudo pelo e-mail: no painel do admin (Configurações > Perfil & Licença >
-- Painel Admin > Contas), o Márlon cadastra o e-mail e marca os perfis:
--   * criar_pistas  -> pode criar pistas/eventos (organizador);
--   * regularidade  -> vê o menu Regularidade;
--   * velocidade    -> vê o menu Velocidade.
-- Perfis são combináveis. Super Admin (marlon@infoviasistemas.com.br) tem tudo.
--
-- Um aparelho por vez: o primeiro login do e-mail vincula `device_id`.
-- Tentar logar em outro aparelho mostra "já está logado em outro aparelho"
-- até o admin liberar o vínculo no painel (botão "Liberar aparelho") ou o
-- aparelho vinculado trocar de conta no app.
--
-- Enquanto este SQL não for rodado, o app NÃO trava: mantém o comportamento
-- anterior (menus de competidor liberados; criar pistas só para a lista
-- local de organizadores). E mesmo depois do SQL, e-mail sem conta criada
-- pelo admin continua no comportamento anterior — os perfis e o vínculo só
-- passam a valer quando o admin cria a conta daquele e-mail no painel.

-- 1) Tabela de contas por e-mail.
create table if not exists public.contas_email (
  email text primary key,
  nome text,
  criar_pistas boolean not null default false,
  regularidade boolean not null default true,
  velocidade boolean not null default true,
  ativo boolean not null default true,
  device_id text,
  device_model text,
  last_seen_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- 2) Colunas (caso a tabela já exista de uma tentativa anterior).
alter table public.contas_email add column if not exists nome text;
alter table public.contas_email add column if not exists criar_pistas boolean not null default false;
alter table public.contas_email add column if not exists regularidade boolean not null default true;
alter table public.contas_email add column if not exists velocidade boolean not null default true;
alter table public.contas_email add column if not exists ativo boolean not null default true;
alter table public.contas_email add column if not exists device_id text;
alter table public.contas_email add column if not exists device_model text;
alter table public.contas_email add column if not exists last_seen_at timestamptz;
alter table public.contas_email add column if not exists created_at timestamptz not null default now();
alter table public.contas_email add column if not exists updated_at timestamptz not null default now();

-- 3) Índice para achar a conta pelo aparelho vinculado.
create index if not exists contas_email_device_idx
  on public.contas_email (device_id);

-- 4) RLS: o app usa a chave publicável (anon) via REST, igual à tabela
--    `dispositivos`. Habilita RLS com políticas abertas para anon, senão o
--    REST devolve lista vazia / nega escrita.
alter table public.contas_email enable row level security;

drop policy if exists contas_email_anon_select on public.contas_email;
create policy contas_email_anon_select on public.contas_email
  for select to anon using (true);

drop policy if exists contas_email_anon_insert on public.contas_email;
create policy contas_email_anon_insert on public.contas_email
  for insert to anon with check (true);

drop policy if exists contas_email_anon_update on public.contas_email;
create policy contas_email_anon_update on public.contas_email
  for update to anon using (true) with check (true);

drop policy if exists contas_email_anon_delete on public.contas_email;
create policy contas_email_anon_delete on public.contas_email
  for delete to anon using (true);

-- 5) Super Admin já nasce com todos os perfis (sem vínculo de aparelho).
insert into public.contas_email (email, nome, criar_pistas, regularidade, velocidade, ativo)
values ('marlon@infoviasistemas.com.br', 'Márlon Zill (Super Admin)', true, true, true, true)
on conflict (email) do nothing;

comment on table public.contas_email is
  'Contas por e-mail do GUFO: perfis criar_pistas/regularidade/velocidade + vínculo de um aparelho por vez (device_id).';
