-- Lista da Liz: lista de presentes aberta pra quem tem o link (página na pasta liz/).
-- Já aplicado no projeto uptoisa (migração "liz_lista_de_presentes"). Fica aqui como registro.
-- Qualquer pessoa lê os itens e marca "comprei" (pelas funções abaixo). Só quem está em config.liz_usuarios edita.

insert into public.config (chave, valor)
select 'liz_usuarios', valor from public.config where chave = 'direct_usuarios'
on conflict (chave) do nothing;

create table public.liz_itens (
  id uuid primary key default gen_random_uuid(),
  titulo text not null check (char_length(titulo) between 1 and 200),
  link text check (link is null or link ~* '^https?://'),
  preco numeric(10,2) check (preco is null or preco >= 0),
  imagem text check (imagem is null or imagem ~* '^https://'),
  loja text,
  nota text,
  precisa boolean not null default false,
  comprado_em timestamptz,
  criado_em timestamptz not null default now()
);

-- quem comprou (nome opcional) e a senha pra desfazer no mesmo aparelho. Fica fora da tabela pública.
create table public.liz_compras (
  item_id uuid primary key references public.liz_itens(id) on delete cascade,
  nome text,
  token_hash text not null,
  criado_em timestamptz not null default now()
);

create or replace function public.liz_admin() returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce((
    select (select auth.uid())::text = any (string_to_array(replace(valor, ' ', ''), ','))
    from public.config where chave = 'liz_usuarios'
  ), false);
$$;
revoke all on function public.liz_admin() from public, anon;
grant execute on function public.liz_admin() to authenticated;

alter table public.liz_itens enable row level security;
alter table public.liz_compras enable row level security;

create policy "liz_itens todo mundo le" on public.liz_itens for select to anon, authenticated using (true);
create policy "liz_itens admin cria" on public.liz_itens for insert to authenticated with check ((select public.liz_admin()));
create policy "liz_itens admin edita" on public.liz_itens for update to authenticated using ((select public.liz_admin())) with check ((select public.liz_admin()));
create policy "liz_itens admin apaga" on public.liz_itens for delete to authenticated using ((select public.liz_admin()));

create policy "liz_compras admin le" on public.liz_compras for select to authenticated using ((select public.liz_admin()));
create policy "liz_compras admin apaga" on public.liz_compras for delete to authenticated using ((select public.liz_admin()));

revoke all on public.liz_itens from anon, authenticated;
grant select on public.liz_itens to anon, authenticated;
grant insert, update, delete on public.liz_itens to authenticated;
revoke all on public.liz_compras from anon, authenticated;
grant select, delete on public.liz_compras to authenticated;

-- "Comprei": marca o item e devolve uma senha pra desfazer. Devolve null se alguém já marcou antes (ou o item saiu da lista).
create or replace function public.liz_comprar(p_item uuid, p_nome text default null) returns text
language plpgsql security definer set search_path = '' as $$
declare
  v_token text := replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
  v_n int;
begin
  update public.liz_itens set comprado_em = now() where id = p_item and comprado_em is null;
  get diagnostics v_n = row_count;
  if v_n = 0 then return null; end if;
  insert into public.liz_compras (item_id, nome, token_hash)
  values (p_item, nullif(left(btrim(coalesce(p_nome, '')), 60), ''), encode(sha256(convert_to(v_token, 'UTF8')), 'hex'))
  on conflict (item_id) do update set nome = excluded.nome, token_hash = excluded.token_hash, criado_em = now();
  return v_token;
end $$;

-- "Desfazer": só com a senha que o "Comprei" devolveu.
create or replace function public.liz_desfazer(p_item uuid, p_token text) returns boolean
language plpgsql security definer set search_path = '' as $$
declare v_n int;
begin
  delete from public.liz_compras
  where item_id = p_item and token_hash = encode(sha256(convert_to(coalesce(p_token, ''), 'UTF8')), 'hex');
  get diagnostics v_n = row_count;
  if v_n = 0 then return false; end if;
  update public.liz_itens set comprado_em = null where id = p_item;
  return true;
end $$;

revoke all on function public.liz_comprar(uuid, text) from public;
revoke all on function public.liz_desfazer(uuid, text) from public;
grant execute on function public.liz_comprar(uuid, text) to anon, authenticated;
grant execute on function public.liz_desfazer(uuid, text) to anon, authenticated;

-- Fotos dos itens: balde público (só leitura pelo endereço da foto), só o admin envia e apaga.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('liz', 'liz', true, 6291456, array['image/jpeg','image/png','image/webp','image/gif','image/avif'])
on conflict (id) do nothing;

create policy "liz fotos admin le" on storage.objects for select to authenticated using (bucket_id = 'liz' and (select public.liz_admin()));
create policy "liz fotos admin envia" on storage.objects for insert to authenticated with check (bucket_id = 'liz' and (select public.liz_admin()));
create policy "liz fotos admin troca" on storage.objects for update to authenticated using (bucket_id = 'liz' and (select public.liz_admin())) with check (bucket_id = 'liz' and (select public.liz_admin()));
create policy "liz fotos admin apaga" on storage.objects for delete to authenticated using (bucket_id = 'liz' and (select public.liz_admin()));
