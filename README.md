# Metas da Isa

App pessoal de metas, rotina e leituras. Os dados ficam no Supabase, protegidos por login.

## Roda do Tempo

App da família (código em [`roda-do-tempo/`](roda-do-tempo/), versão publicada em `roda/`). Veja o [README do Roda do Tempo](roda-do-tempo/README.md).

## Direct da Isa

Painel das automações do direct da @uptoisa.achadinhos (pasta [`direct/`](direct/), publicado em `/direct/`):
quem comenta a palavra no post recebe o link na DM e uma resposta pública, e os posts de Instagram e TikTok
são programados no mesmo lugar. A aba Métricas mostra os números do Instagram e do Threads (seguidores, alcance, visualizações, interações e os posts mais vistos) em 7, 30 ou 90 dias.

- Quem conversa com o Instagram e o TikTok é a [Zernio](https://zernio.com). O painel fala com ela pela função
  [`supabase/direct-zernio.ts`](supabase/direct-zernio.ts) (projeto uptoisa, `verify_jwt` desligado, login conferido dentro da função).
- A chave da Zernio é colada uma vez no próprio painel e fica guardada na tabela `config` (`zernio_api_key`), que só a chave de servidor lê.
- Só entram os usuários listados em `config.direct_usuarios` (ids separados por vírgula).
- A aba Comentários junta quem comentou nos posts do Instagram e do Threads e deixa responder dali. O botão "Sugerir resposta" usa a função
  [`supabase/direct-ia.ts`](supabase/direct-ia.ts) (Claude, na voz da Isa). Ela é publicada no projeto do Supabase que tem a chave do Claude (hoje, o do Roda do Tempo, como a `metas-ia`)
  e pergunta à `direct-zernio` quem pode usar. Sem a chave, a aba funciona igual, só sem a sugestão.
- O login é o mesmo do Metas da Isa.

## Lista da Liz

Lista de presentes da Liz, aberta pra quem tem o link (pasta [`liz/`](liz/), publicada em `/liz/`).
Quem visita vê os itens com foto, preço e loja e toca em "Comprei": o item fica em preto e branco no fim da lista, pra ninguém comprar igual.
Quem marcou pode desfazer no mesmo aparelho.

- Pra montar a lista, toque em "Cuidar da lista" no rodapé e entre com o login do Metas da Isa. Cole o link do produto: a função
  [`supabase/liz-link.ts`](supabase/liz-link.ts) (projeto uptoisa, `verify_jwt` desligado, login conferido dentro da função) abre a página,
  pega nome, preço, foto e loja e copia a foto pro balde `liz`. Dá pra conferir e corrigir tudo antes de salvar.
- Algumas lojas barram robôs ou não mostram o preço na página (a Magalu não abre; a Shopee nunca mostra o preço pra quem lê o link de fora, então ele é digitado à mão). Aí é só completar à mão e escolher uma foto.
- TikTok Shop funciona (nome, foto e preço). Se o produto tem variações com preços diferentes, fica o menor.
- Só quem cuida da lista vê quem comprou cada item, e pode desmarcar, editar ou tirar itens.
- As figurinhas da Liz (o rosto dela recortado, com coroa, balãozinho e enfeites) aparecem no topo, nos botões "Comprei", depois de marcar um presente e no rodapé. Ficam em `liz/fotos/`.
- As tabelas (`liz_itens`, `liz_compras`), as regras de acesso e as funções "comprei" e "desfazer" estão em [`supabase/liz.sql`](supabase/liz.sql).
  Quem pode editar: os usuários de `config.liz_usuarios` (ids separados por vírgula).
