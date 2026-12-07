-- Equipe da Isa: tudo que a equipe de agentes propõe e tudo que a Isa conta pra equipe.
-- Projeto uptoisa. Tabela nova, trancada: sem política de acesso, só a função "equipe" (com a chave de servidor) lê e grava.
--
-- tipo:   resumo | threads | instagram | tiktok   (feitos pela equipe)
--         historia | pedido                       (feitos pela Isa no painel)
--         aviso                                   (a equipe avisando algo que precisa dela)
-- status: proposta -> aprovada | recusada         (instagram, tiktok)
--         agendada -> publicada | falhou | recusada (threads: a equipe agenda direto; a Isa pode tirar da fila)
--         aprovada -> feita                       (tiktok: "gravei")
--         nova -> lida                            (historia, pedido, resumo, aviso)
--         arquivada                               (qualquer um)
create table if not exists public.equipe_itens (
  id uuid primary key default gen_random_uuid(),
  tipo text not null check (tipo in ('resumo','threads','instagram','tiktok','historia','pedido','aviso')),
  status text not null check (status in ('nova','lida','proposta','aprovada','recusada','agendada','publicada','falhou','feita','arquivada')),
  titulo text,
  conteudo jsonb not null default '{}'::jsonb,
  autor text not null,
  nota text,
  quando timestamptz,
  zernio_post_id text,
  criado_em timestamptz not null default now(),
  atualizado_em timestamptz not null default now()
);
alter table public.equipe_itens enable row level security;
create index if not exists equipe_itens_criado on public.equipe_itens (criado_em desc);
create index if not exists equipe_itens_quando on public.equipe_itens (tipo, quando);

-- A senha dos agentes NÃO fica aqui: em config.equipe_token_hash fica só o SHA-256 dela (em hexadecimal).
-- A senha em si fica no cofre (vault) do Claude Console, que só a injeta nos pedidos para este projeto.
