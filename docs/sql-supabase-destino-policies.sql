-- Destino dphncgdvddvfcfgxzeds: habilitar Data API no painel + rodar isto
alter table public.contas_email enable row level security;
alter table public.dispositivos enable row level security;
alter table public.pistas_nuvem enable row level security;
do $$ declare t text; begin foreach t in array array['contas_email','dispositivos','pistas_nuvem'] loop
 execute format('drop policy if exists %I_anon_all on public.%I',t,t);
 execute format('create policy %I_anon_all on public.%I for all to anon using(true) with check(true)',t,t);
end loop; end $$;
insert into public.contas_email(email,nome,criar_pistas,regularidade,velocidade,ativo) values('54991076815','Márlon Zill',true,true,true,true) on conflict(email) do update set criar_pistas=true,regularidade=true,velocidade=true,ativo=true;
