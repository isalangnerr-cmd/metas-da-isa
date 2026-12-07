// Equipe da Isa: o ponto de encontro entre a equipe de agentes (Claude Console) e o painel (aba Equipe).
//
// Publicar: função "equipe" no projeto uptoisa, com verify_jwt desligado (quem pede é conferido aqui dentro).
// Tabela: equipe_itens (supabase/equipe.sql). Chaves: config.zernio_api_key, config.direct_usuarios, config.equipe_token_hash.
//
// Dois tipos de quem pede:
//  - a Isa, pelo painel (login do app no Authorization, igual à direct-zernio);
//  - a equipe, pelo Console (cabeçalho x-equipe-token; aqui só se guarda o SHA-256 da senha).
//
// O que a equipe pode fazer:
//   contexto                      -> data/hora de Brasília, o que a Isa contou, o que ela decidiu, a fila do Threads
//   zernio { caminho, query }     -> só LEITURA de números, posts, comentários e automações
//   vitrine                       -> os produtos da vitrine (nome, preço, link, foto, categoria, comentário)
//   propor { tipo, titulo, conteudo } -> resumo, instagram, tiktok ou aviso, pra Isa ver no painel
//   agendar_threads { texto, quando, primeiro_comentario? } -> agenda um post no Threads (ela autorizou), com as regras conferidas aqui
//   marcar { id }                 -> marca como lida uma história ou pedido da Isa
// O que a Isa pode fazer:
//   listar                        -> tudo dos últimos 45 dias
//   contar { tipo: historia|pedido, texto }
//   decidir { id, decisao: aprovar|recusar|gravei|tirar|arquivar|lida, nota? }

const SB_URL = Deno.env.get("SUPABASE_URL")!;
const SB_PUBLICA = "sb_publishable_BuWlm09MZg6kgfcoqhpBpQ_OMkEsxGX";
const ZERNIO = "https://zernio.com/api";
const VITRINE = "https://docs.google.com/spreadsheets/d/1DqJTHgdRb_HHUJFsIf_f1OszG-P1jaBCXP3joOsn0yU/gviz/tq?tqx=out:csv&gid=0";
const FUSO = "America/Sao_Paulo";
const POR_DIA = 3;            // posts da equipe no Threads por dia
const INTERVALO_MIN = 120;    // minutos entre dois posts da equipe no mesmo dia
const PROPOSTAS_DIA = 40;     // trava contra a equipe entrar em loop

// deno-lint-ignore no-explicit-any
type A = any;

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (o: unknown, status = 200) =>
  new Response(JSON.stringify(o), { status, headers: { ...cors, "Content-Type": "application/json" } });
class Recusa extends Error {
  codigo: string; detalhe: string; status: number;
  constructor(codigo: string, detalhe = "", status = 400) { super(codigo); this.codigo = codigo; this.detalhe = detalhe; this.status = status; }
}

function chaveServidor(): string {
  const antiga = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (antiga) return antiga;
  const novas = Deno.env.get("SUPABASE_SECRET_KEYS");
  if (novas) {
    const obj = JSON.parse(novas);
    const primeira = obj.default ?? Object.values(obj)[0];
    if (primeira) return primeira as string;
  }
  throw new Error("Chave de servidor do Supabase não encontrada");
}

// ---------- banco (PostgREST com a chave de servidor) ----------
async function rest(metodo: string, caminho: string, corpo?: unknown, prefer?: string) {
  const k = chaveServidor();
  const r = await fetch(`${SB_URL}/rest/v1/${caminho}`, {
    method: metodo,
    headers: {
      apikey: k, Authorization: `Bearer ${k}`,
      ...(corpo !== undefined ? { "Content-Type": "application/json" } : {}),
      ...(prefer ? { Prefer: prefer } : {}),
    },
    body: corpo !== undefined ? JSON.stringify(corpo) : undefined,
  });
  const t = await r.text();
  if (!r.ok) throw new Error(`banco ${r.status}: ${t.slice(0, 200)}`);
  return t ? JSON.parse(t) : null;
}
async function lerConfig(chaves: string[]): Promise<Record<string, string>> {
  const linhas: A[] = await rest("GET", `config?select=chave,valor&chave=in.(${chaves.map((c) => `"${c}"`).join(",")})`);
  return Object.fromEntries(linhas.map((l) => [l.chave, l.valor]));
}
const CAMPOS = "id,tipo,status,titulo,conteudo,autor,nota,quando,zernio_post_id,criado_em,atualizado_em";
const inserir = async (linha: A) => (await rest("POST", "equipe_itens", linha, "return=representation"))[0];
const atualizar = async (id: string, campos: A) =>
  (await rest("PATCH", `equipe_itens?id=eq.${encodeURIComponent(id)}`, { ...campos, atualizado_em: new Date().toISOString() }, "return=representation"))[0];
const umItem = async (id: string) => {
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw new Recusa("id");
  const r = await rest("GET", `equipe_itens?select=${CAMPOS}&id=eq.${id}`);
  if (!r[0]) throw new Recusa("nao_achei", "", 404);
  return r[0];
};

// ---------- quem está pedindo ----------
async function sha256(t: string) {
  const b = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(t));
  return [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");
}
function iguais(a: string, b: string) { // comparação sem atalho, pra não vazar pelo tempo
  if (a.length !== b.length) return false;
  let d = 0; for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}
async function quem(req: Request, cfg: Record<string, string>): Promise<"equipe" | "isa" | null> {
  const token = req.headers.get("x-equipe-token") || "";
  if (token) {
    const h = (cfg.equipe_token_hash || "").trim().toLowerCase();
    return h.length === 64 && token.length >= 32 && iguais(await sha256(token), h) ? "equipe" : null;
  }
  const auth = req.headers.get("Authorization") || "";
  if (!/^Bearer\s+\S+/.test(auth)) return null;
  const r = await fetch(`${SB_URL}/auth/v1/user`, { headers: { apikey: SB_PUBLICA, Authorization: auth } });
  if (!r.ok) return null;
  const u = await r.json().catch(() => null);
  const donos = (cfg.direct_usuarios || "").split(",").map((s) => s.trim()).filter(Boolean);
  return u && u.id && donos.includes(u.id) ? "isa" : null;
}

// ---------- Zernio ----------
async function zernio(chave: string, metodo: string, caminho: string, query?: Record<string, unknown>, corpo?: unknown, idem?: string) {
  const u = new URL(ZERNIO + caminho);
  for (const [k, v] of Object.entries(query || {})) if (v !== undefined && v !== null && v !== "") u.searchParams.set(k, String(v));
  const r = await fetch(u, {
    method: metodo,
    headers: {
      Authorization: `Bearer ${chave}`,
      ...(corpo !== undefined ? { "Content-Type": "application/json" } : {}),
      ...(idem ? { "Idempotency-Key": idem } : {}),
    },
    body: corpo !== undefined ? JSON.stringify(corpo) : undefined,
  });
  const t = await r.text();
  let dados: A = null;
  try { dados = t ? JSON.parse(t) : null; } catch { dados = { error: t.slice(0, 300) }; }
  return { status: r.status, dados };
}
const ID = "[A-Za-z0-9_.:-]+";
const LEITURA = [
  /^\/v1\/accounts$/, /^\/v1\/accounts\/follower-stats$/, new RegExp(`^/v1/accounts/${ID}/posts$`),
  /^\/v1\/analytics$/, /^\/v1\/analytics\/daily-metrics$/, /^\/v1\/analytics\/instagram\/account-insights$/,
  /^\/v1\/posts$/, new RegExp(`^/v1/posts/${ID}$`),
  /^\/v1\/inbox\/comments$/, new RegExp(`^/v1/inbox/comments/${ID}$`),
  /^\/v1\/comment-automations$/, new RegExp(`^/v1/comment-automations/${ID}/logs$`),
];

// ---------- vitrine ----------
function lerCsv(t: string): string[][] {
  const linhas: string[][] = []; let campo = "", linha: string[] = [], aspas = false;
  for (let i = 0; i < t.length; i++) {
    const c = t[i];
    if (aspas) {
      if (c === '"' && t[i + 1] === '"') { campo += '"'; i++; } else if (c === '"') aspas = false; else campo += c;
    } else if (c === '"') aspas = true;
    else if (c === ",") { linha.push(campo); campo = ""; }
    else if (c === "\n" || c === "\r") { if (c === "\r" && t[i + 1] === "\n") i++; linha.push(campo); linhas.push(linha); linha = []; campo = ""; }
    else campo += c;
  }
  if (campo || linha.length) { linha.push(campo); linhas.push(linha); }
  return linhas.filter((l) => l.some((x) => x.trim()));
}
let vitrineCache: A[] | null = null, vitrineEm = 0; // guarda a lista por 10 minutos
async function vitrine(): Promise<A[]> {
  if (vitrineCache && Date.now() - vitrineEm < 10 * 60e3) return vitrineCache;
  const r = await fetch(VITRINE);
  if (!r.ok) throw new Recusa("vitrine_fora", String(r.status), 502);
  const [cab, ...resto] = lerCsv(await r.text());
  const nomes = cab.map((c) => c.trim().toLowerCase());
  vitrineCache = resto.map((l) => Object.fromEntries(nomes.map((n, i) => [n, (l[i] || "").trim()]))).filter((p) => p.nome && p.link);
  vitrineEm = Date.now();
  return vitrineCache;
}

// ---------- regras do perfil (conferidas antes de qualquer post da equipe sair) ----------
const PROIBIDO: [RegExp, string][] = [
  [/\btestad[oa]s?\b/i, 'não dizer que o produto foi "testado"'],
  [/\bcrias?\b/i, 'não usar a palavra "cria"'],
  [/link\s+de\s+afiliad/i, 'no Threads não escrever "link de afiliada"'],
  [/\bcasa\s+bege\b/i, 'nada de tema "casa bege"'],
];
async function conferirTexto(...textos: string[]) {
  const tudo = textos.join("\n");
  for (const [re, motivo] of PROIBIDO) if (re.test(tudo)) throw new Recusa("regra", motivo);
  const links = tudo.match(/https?:\/\/[^\s)>\]"'<\\]+/gi) || [];
  if (links.length) {
    // links e fotos da vitrine (as fotos vão nas propostas de carrossel, de referência pro ChatGPT)
    const daVitrine = new Set((await vitrine()).flatMap((p) => [p.link, p.foto || ""]).filter(Boolean).map((l) => l.replace(/\/+$/, "")));
    for (const l of links) {
      const limpo = l.replace(/[.,!?;:]+$/, "").replace(/\/+$/, "");
      if (/^https?:\/\/uptoisa\.netlify\.app(\/|$)/i.test(limpo)) continue;
      if (!daVitrine.has(limpo)) throw new Recusa("regra", `link fora da vitrine: ${limpo.slice(0, 80)}`);
    }
  }
}

// todos os textos de um objeto (pra conferir as regras campo por campo, sem as aspas do JSON grudarem nos links)
function textosDe(v: unknown): string[] {
  if (typeof v === "string") return [v];
  if (Array.isArray(v)) return v.flatMap(textosDe);
  if (v && typeof v === "object") return Object.values(v).flatMap(textosDe);
  return [];
}

// "2026-12-08T09:00" (hora de Brasília) ou ISO com fuso -> Date
function lerQuando(q: string): Date {
  const s = String(q || "").trim();
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::\d{2})?$/);
  const d = m ? new Date(`${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:00-03:00`) : new Date(s);
  if (isNaN(d.getTime())) throw new Recusa("quando", "use AAAA-MM-DDTHH:MM, hora de Brasília");
  return d;
}
const fmt = new Intl.DateTimeFormat("sv-SE", { timeZone: FUSO, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
const brt = (d: Date) => fmt.format(d).replace(" ", "T"); // "2026-12-08T09:00"

// itens com "quando" que já passou: pergunta à Zernio se saiu
async function sincronizarThreads(chave: string, itens: A[]) {
  const vencidos = itens.filter((i) => i.tipo === "threads" && i.status === "agendada" && i.zernio_post_id && new Date(i.quando) < new Date()).slice(0, 12);
  await Promise.all(vencidos.map(async (i) => {
    const r = await zernio(chave, "GET", `/v1/posts/${i.zernio_post_id}`).catch(() => null);
    const p = r && r.status < 400 ? (r.dados.post || r.dados) : null;
    if (!p) { if (r && r.status === 404) Object.assign(i, await atualizar(i.id, { status: "recusada", nota: i.nota || "apagado na Zernio" })); return; }
    const novo = p.status === "published" ? "publicada" : p.status === "failed" || p.status === "partial" ? "falhou" : null;
    if (novo) Object.assign(i, await atualizar(i.id, { status: novo, conteudo: { ...i.conteudo, url: (p.platforms || [])[0]?.platformPostUrl || i.conteudo.url || null } }));
  }));
}

async function itensRecentes(dias: number) {
  const desde = new Date(Date.now() - dias * 864e5).toISOString();
  return await rest("GET", `equipe_itens?select=${CAMPOS}&or=(criado_em.gte.${desde},quando.gte.${desde})&order=criado_em.desc&limit=400`);
}

// ---------- ações da equipe ----------
async function acaoEquipe(p: A, chave: string) {
  switch (p.acao) {
    case "contexto": {
      const itens = await itensRecentes(30);
      if (chave) await sincronizarThreads(chave, itens).catch(() => {});
      return {
        agora_brasilia: brt(new Date()),
        regras_do_servidor: { threads_por_dia: POR_DIA, intervalo_minimo_min: INTERVALO_MIN, links: "só da vitrine ou uptoisa.netlify.app", proibido: PROIBIDO.map(([, m]) => m) },
        da_isa_novos: itens.filter((i: A) => i.autor === "isa" && i.status === "nova"),
        decisoes_da_isa: itens.filter((i: A) => i.autor !== "isa" && (["aprovada", "recusada", "feita"].includes(i.status) || i.nota)),
        fila_threads: itens.filter((i: A) => i.tipo === "threads").map((i: A) => ({ id: i.id, status: i.status, quando: i.quando && brt(new Date(i.quando)), texto: i.conteudo.texto, url: i.conteudo.url || null })),
        propostas_abertas: itens.filter((i: A) => i.status === "proposta").map((i: A) => ({ id: i.id, tipo: i.tipo, titulo: i.titulo, criado_em: i.criado_em })),
      };
    }
    case "zernio": {
      if (!chave) throw new Recusa("sem_chave_zernio", "", 503);
      const caminho = String(p.caminho || "");
      if (!LEITURA.some((re) => re.test(caminho))) throw new Recusa("caminho", "a equipe só lê: números, posts, comentários e automações");
      return await zernio(chave, "GET", caminho, p.query);
    }
    case "vitrine":
      return { produtos: await vitrine() };
    case "propor": {
      const tipo = String(p.tipo || "");
      if (!["resumo", "instagram", "tiktok", "aviso"].includes(tipo)) throw new Recusa("tipo", "resumo, instagram, tiktok ou aviso");
      const conteudo = p.conteudo && typeof p.conteudo === "object" ? p.conteudo : null;
      if (!conteudo) throw new Recusa("conteudo");
      if (JSON.stringify(conteudo).length > 20000) throw new Recusa("grande_demais");
      const hoje = new Date(Date.now() - 864e5).toISOString();
      const n = await rest("GET", `equipe_itens?select=id&autor=eq.equipe&criado_em=gte.${hoje}&limit=${PROPOSTAS_DIA + 1}`);
      if (n.length >= PROPOSTAS_DIA) throw new Recusa("limite_do_dia", "", 429);
      if (tipo === "instagram" || tipo === "tiktok") await conferirTexto(...textosDe(conteudo));
      const item = await inserir({
        tipo, status: tipo === "resumo" || tipo === "aviso" ? "nova" : "proposta", autor: "equipe",
        titulo: String(p.titulo || "").slice(0, 140) || null, conteudo,
        quando: p.quando ? lerQuando(p.quando).toISOString() : null,
      });
      return { ok: true, id: item.id };
    }
    case "agendar_threads": {
      if (!chave) throw new Recusa("sem_chave_zernio", "", 503);
      const texto = String(p.texto || "").trim(), pc = String(p.primeiro_comentario || "").trim();
      if (!texto) throw new Recusa("vazio");
      if (texto.length > 500 || pc.length > 500) throw new Recusa("longo_demais", "Threads aceita até 500 letras");
      await conferirTexto(texto, pc);
      const quando = lerQuando(p.quando);
      const agora = Date.now();
      if (quando.getTime() < agora + 20 * 60e3) throw new Recusa("quando", "precisa ser daqui a pelo menos 20 minutos");
      if (quando.getTime() > agora + 10 * 864e5) throw new Recusa("quando", "no máximo 10 dias pra frente");
      const dia = brt(quando).slice(0, 10);
      const ini = new Date(`${dia}T00:00:00-03:00`), fim = new Date(ini.getTime() + 864e5);
      const doDia: A[] = await rest("GET", `equipe_itens?select=id,quando,conteudo&tipo=eq.threads&status=in.(agendada,publicada)&quando=gte.${ini.toISOString()}&quando=lt.${fim.toISOString()}`);
      if (doDia.length >= POR_DIA) throw new Recusa("limite_do_dia", `já tem ${POR_DIA} posts da equipe em ${dia}`, 429);
      const perto = doDia.find((i) => Math.abs(new Date(i.quando).getTime() - quando.getTime()) < INTERVALO_MIN * 60e3);
      if (perto) throw new Recusa("perto_demais", `outro post às ${brt(new Date(perto.quando)).slice(11)}; deixe ${INTERVALO_MIN} minutos entre eles`);
      const repetido = doDia.find((i) => (i.conteudo?.texto || "").trim() === texto);
      if (repetido) throw new Recusa("repetido");
      const contas = await zernio(chave, "GET", "/v1/accounts");
      const th = ((contas.dados && contas.dados.accounts) || []).find((c: A) => c.platform === "threads" && c.isActive !== false);
      if (!th) throw new Recusa("sem_threads", "a conta do Threads não está conectada na Zernio", 409);
      const alvo: A = { platform: "threads", accountId: th._id };
      if (pc) alvo.platformSpecificData = { firstComment: pc };
      const corpo = { content: texto, platforms: [alvo], scheduledFor: brt(quando) + ":00", timezone: FUSO, isDraft: false };
      const r = await zernio(chave, "POST", "/v1/posts", undefined, corpo, "equipe-" + (await sha256(texto + "|" + quando.toISOString())).slice(0, 40));
      if (r.status >= 400) throw new Recusa("zernio", String((r.dados && (r.dados.error || r.dados.message)) || r.status).slice(0, 200), 502);
      const post = r.dados.post || r.dados;
      const item = await inserir({
        tipo: "threads", status: "agendada", autor: "equipe", titulo: texto.slice(0, 80),
        conteudo: { texto, primeiro_comentario: pc || null, formato: String(p.formato || "").slice(0, 40) || null, motivo: String(p.motivo || "").slice(0, 300) || null },
        quando: quando.toISOString(), zernio_post_id: post._id || post.id || null,
      });
      return { ok: true, id: item.id, quando_brasilia: brt(quando) };
    }
    case "marcar": {
      const i = await umItem(String(p.id || ""));
      if (i.autor !== "isa" || i.status !== "nova") throw new Recusa("nao_pode", "só história ou pedido novo da Isa");
      await atualizar(i.id, { status: "lida" });
      return { ok: true };
    }
  }
  throw new Recusa("acao");
}

// ---------- ações da Isa ----------
const DECISOES: Record<string, [string[], string]> = {
  aprovar: [["proposta"], "aprovada"],
  recusar: [["proposta"], "recusada"],
  gravei: [["proposta", "aprovada"], "feita"],
  lida: [["nova"], "lida"],
  arquivar: [["nova", "lida", "proposta", "aprovada", "recusada", "feita", "publicada", "falhou"], "arquivada"],
  tirar: [["agendada"], "recusada"],
};
async function acaoIsa(p: A, chave: string) {
  switch (p.acao) {
    case "listar": {
      const itens = await itensRecentes(45);
      if (chave) await sincronizarThreads(chave, itens).catch(() => {});
      return { itens, agora: new Date().toISOString() };
    }
    case "contar": {
      const tipo = p.tipo === "pedido" ? "pedido" : "historia";
      const texto = String(p.texto || "").trim().slice(0, 4000);
      if (!texto) throw new Recusa("vazio");
      const item = await inserir({ tipo, status: "nova", autor: "isa", titulo: texto.slice(0, 80), conteudo: { texto } });
      return { ok: true, item };
    }
    case "decidir": {
      const i = await umItem(String(p.id || ""));
      const regra = DECISOES[String(p.decisao || "")];
      if (!regra) throw new Recusa("decisao");
      const [de, para] = regra;
      if (!de.includes(i.status)) throw new Recusa("estado", `está "${i.status}"`, 409);
      if (p.decisao === "tirar") {
        if (!chave) throw new Recusa("sem_chave_zernio", "", 503);
        if (i.zernio_post_id) {
          const r = await zernio(chave, "DELETE", `/v1/posts/${i.zernio_post_id}`);
          if (r.status >= 400 && r.status !== 404) throw new Recusa("zernio", String(r.status), 502);
        }
      }
      const nota = p.nota !== undefined ? String(p.nota || "").trim().slice(0, 1000) || null : i.nota;
      return { ok: true, item: await atualizar(i.id, { status: para, nota }) };
    }
  }
  throw new Recusa("acao");
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ erro: "metodo" }, 405);
  try {
    const cfg = await lerConfig(["direct_usuarios", "zernio_api_key", "equipe_token_hash"]);
    const q = await quem(req, cfg);
    if (!q) return json({ erro: "login" }, 401);
    const p = await req.json().catch(() => ({}));
    const chave = Deno.env.get("ZERNIO_API_KEY") || cfg.zernio_api_key || "";
    return json(q === "equipe" ? await acaoEquipe(p, chave) : await acaoIsa(p, chave));
  } catch (e) {
    if (e instanceof Recusa) return json({ erro: e.codigo, detalhe: e.detalhe }, e.status);
    console.error(e);
    return json({ erro: "interno", detalhe: String((e as Error).message || e).slice(0, 200) }, 500);
  }
});
