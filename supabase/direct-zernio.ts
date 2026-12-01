// Direct da Isa: ponte entre o painel (pasta direct/) e a Zernio.
// A Zernio é quem conversa com o Instagram e o TikTok (comentário -> DM, resposta pública, agendamento).
// O painel nunca vê a chave da Zernio: ela fica guardada aqui no servidor, na tabela "config"
// (trancada, só a chave de servidor lê), ou no secret ZERNIO_API_KEY se preferir.
//
// Publicar: função "direct-zernio" no projeto uptoisa, com verify_jwt desligado (o login é conferido aqui dentro).
// Quem pode usar: só os usuários listados em config.direct_usuarios (ids separados por vírgula).
//
// Pedidos (sempre POST, com o login do app no Authorization):
//   { acao: "status" }                          -> diz se a chave está guardada e se a Zernio aceita ela
//   { acao: "chave", chave: "sk_..." }          -> confere a chave na Zernio e guarda
//   { acao: "api", metodo, caminho, query, corpo } -> repassa pra Zernio (só os caminhos da lista ROTAS)
//   { acao: "quem" }                            -> só confirma que o login pode usar o painel (a função direct-ia usa isso)

const SB_URL = Deno.env.get("SUPABASE_URL")!;
const SB_PUBLICA = "sb_publishable_BuWlm09MZg6kgfcoqhpBpQ_OMkEsxGX"; // a mesma chave pública que o app usa
const ZERNIO = "https://zernio.com/api";

// deno-lint-ignore no-explicit-any
type A = any;

// Chave de servidor: aceita o formato antigo (service_role) e o novo (sb_secret_...)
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

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (o: unknown, status = 200) =>
  new Response(JSON.stringify(o), { status, headers: { ...cors, "Content-Type": "application/json" } });

// ---------- tabela config (chave/valor), só com a chave de servidor ----------
async function lerConfig(chaves: string[]): Promise<Record<string, string>> {
  const k = chaveServidor();
  const lista = chaves.map((c) => `"${c}"`).join(",");
  const r = await fetch(`${SB_URL}/rest/v1/config?select=chave,valor&chave=in.(${lista})`, {
    headers: { apikey: k, Authorization: `Bearer ${k}` },
  });
  if (!r.ok) throw new Error(`config ${r.status}`);
  const linhas: A[] = await r.json();
  return Object.fromEntries(linhas.map((l) => [l.chave, l.valor]));
}
async function gravarConfig(chave: string, valor: string) {
  const k = chaveServidor();
  const r = await fetch(`${SB_URL}/rest/v1/config?on_conflict=chave`, {
    method: "POST",
    headers: {
      apikey: k, Authorization: `Bearer ${k}`, "Content-Type": "application/json",
      Prefer: "resolution=merge-duplicates,return=minimal",
    },
    body: JSON.stringify({ chave, valor, atualizado_em: new Date().toISOString() }),
  });
  if (!r.ok) throw new Error(`config ${r.status}: ${await r.text()}`);
}

// ---------- login ----------
async function usuario(auth: string): Promise<A | null> {
  if (!/^Bearer\s+\S+/.test(auth)) return null;
  const r = await fetch(`${SB_URL}/auth/v1/user`, { headers: { apikey: SB_PUBLICA, Authorization: auth } });
  if (!r.ok) return null;
  const u = await r.json().catch(() => null);
  return u && u.id ? u : null;
}

// ---------- o que o painel pode pedir pra Zernio ----------
const ID = "[A-Za-z0-9_.:-]+";
const ROTAS: [string, RegExp][] = [
  ["GET", /^\/v1\/profiles$/],
  ["GET", /^\/v1\/accounts$/],
  ["GET", new RegExp(`^/v1/accounts/${ID}/posts$`)],
  ["GET", new RegExp(`^/v1/accounts/${ID}/instagram/publishing-limit$`)],
  ["GET", new RegExp(`^/v1/accounts/${ID}/tiktok/creator-info$`)],
  ["GET", /^\/v1\/comment-automations$/],
  ["POST", /^\/v1\/comment-automations$/],
  ["GET", new RegExp(`^/v1/comment-automations/${ID}$`)],
  ["PATCH", new RegExp(`^/v1/comment-automations/${ID}$`)],
  ["DELETE", new RegExp(`^/v1/comment-automations/${ID}$`)],
  ["GET", new RegExp(`^/v1/comment-automations/${ID}/logs$`)],
  ["GET", /^\/v1\/posts$/],
  ["POST", /^\/v1\/posts$/],
  ["GET", new RegExp(`^/v1/posts/${ID}$`)],
  ["PUT", new RegExp(`^/v1/posts/${ID}$`)],
  ["DELETE", new RegExp(`^/v1/posts/${ID}$`)],
  ["POST", new RegExp(`^/v1/posts/${ID}/retry$`)],
  ["POST", /^\/v1\/media\/presign$/],
  ["GET", /^\/v1\/analytics$/],
  // métricas (aba Métricas do painel)
  ["GET", /^\/v1\/analytics\/daily-metrics$/],
  ["GET", /^\/v1\/analytics\/instagram\/account-insights$/],
  ["GET", /^\/v1\/accounts\/follower-stats$/],
  // comentários nos posts da própria conta (aba Comentários): ler e responder. Apagar e esconder ficam de fora.
  ["GET", /^\/v1\/inbox\/comments$/],
  ["GET", new RegExp(`^/v1/inbox/comments/${ID}$`)],
  ["POST", new RegExp(`^/v1/inbox/comments/${ID}$`)],
];
const permitido = (metodo: string, caminho: string) => ROTAS.some(([m, re]) => m === metodo && re.test(caminho));

async function zernio(chave: string, metodo: string, caminho: string, query?: Record<string, unknown>, corpo?: unknown) {
  const u = new URL(ZERNIO + caminho);
  for (const [k, v] of Object.entries(query || {})) {
    if (v !== undefined && v !== null && v !== "") u.searchParams.set(k, String(v));
  }
  const r = await fetch(u, {
    method: metodo,
    headers: { Authorization: `Bearer ${chave}`, ...(corpo !== undefined ? { "Content-Type": "application/json" } : {}) },
    body: corpo !== undefined ? JSON.stringify(corpo) : undefined,
  });
  const texto = await r.text();
  let dados: A = null;
  try { dados = texto ? JSON.parse(texto) : null; } catch { dados = { error: texto.slice(0, 300) }; }
  return { status: r.status, dados };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ erro: "metodo" }, 405);
  try {
    const user = await usuario(req.headers.get("Authorization") || "");
    if (!user) return json({ erro: "login" }, 401);

    const cfg = await lerConfig(["direct_usuarios", "zernio_api_key"]);
    const donos = (cfg.direct_usuarios || "").split(",").map((s) => s.trim()).filter(Boolean);
    if (!donos.includes(user.id)) return json({ erro: "sem_acesso" }, 403);

    const p = await req.json().catch(() => ({}));
    if (p.acao === "quem") return json({ ok: true });
    const chave = Deno.env.get("ZERNIO_API_KEY") || cfg.zernio_api_key || "";

    if (p.acao === "chave") {
      const nova = String(p.chave || "").trim();
      if (nova.length < 10 || nova.length > 300 || /\s/.test(nova)) return json({ erro: "chave_invalida" }, 400);
      const teste = await zernio(nova, "GET", "/v1/profiles");
      if (teste.status === 401 || teste.status === 403) return json({ erro: "chave_recusada" }, 400);
      if (teste.status >= 400) return json({ erro: "zernio_fora", status: teste.status }, 502);
      await gravarConfig("zernio_api_key", nova);
      return json({ ok: true });
    }

    if (p.acao === "status") {
      if (!chave) return json({ chave: false });
      const teste = await zernio(chave, "GET", "/v1/profiles");
      return json({ chave: true, valida: teste.status < 400, status: teste.status });
    }

    if (p.acao === "api") {
      if (!chave) return json({ erro: "sem_chave" }, 400);
      const metodo = String(p.metodo || "GET").toUpperCase();
      const caminho = String(p.caminho || "");
      if (!permitido(metodo, caminho)) return json({ erro: "caminho" }, 400);
      const semCorpo = metodo === "GET" || metodo === "DELETE";
      const r = await zernio(chave, metodo, caminho, p.query, semCorpo ? undefined : (p.corpo ?? {}));
      return json({ status: r.status, dados: r.dados });
    }

    return json({ erro: "acao" }, 400);
  } catch (e) {
    console.error(e);
    return json({ erro: "interno", detalhe: String((e as Error).message || e).slice(0, 200) }, 500);
  }
});
