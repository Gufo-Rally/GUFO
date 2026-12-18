-- GUFO / PitStop-Sports — licença por ID + e-mail (v3.0.04)
--
-- Rodar UMA VEZ no Supabase: painel do projeto > SQL Editor > colar e executar.
-- É seguro rodar de novo: tudo usa "if not exists".
--
-- O que muda: a tabela `dispositivos` ganha a coluna `email`. A partir daí o
-- controle de licenças/acessos do admin passa a ser pelo par ID do aparelho +
-- e-mail vinculado:
--   * aparelho novo já nasce vinculado ao e-mail logado;
--   * aparelho antigo sem e-mail vincula no primeiro login com e-mail;
--   * login com e-mail diferente do vinculado bloqueia (email_mismatch);
--   * sem e-mail logado, nada muda (não tranca quem usa sem login).
--
-- Enquanto este SQL não for rodado, o app continua funcionando como hoje
-- (só por ID): ele tenta gravar o e-mail, o Supabase recusa por falta da
-- coluna e o app repete a gravação sem o e-mail.

-- 1) Coluna do e-mail vinculado à licença do aparelho.
alter table public.dispositivos
  add column if not exists email text;

-- 2) Índice para buscar licenças pelo e-mail no painel do admin.
create index if not exists dispositivos_email_idx
  on public.dispositivos (email);

-- 3) Documentação da coluna no próprio banco.
comment on column public.dispositivos.email is
  'E-mail vinculado à licença do aparelho (controle por ID + e-mail). Nulo = ainda sem vínculo; vincula no primeiro login com e-mail.';
