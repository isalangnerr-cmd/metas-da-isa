// Metas da Isa ↔ Google (Tasks e Agenda), pelo Apps Script que roda na conta Google da Isa.
//  - modo "sync": sincroniza as tarefas do app com a lista principal do Google Tasks, nos dois sentidos.
//  - modo "agenda_criar": cria um compromisso na agenda principal do Google.
//  - modo "status": diz se a ligação com o Google está funcionando.
// O endereço do Apps Script, a senha dele e a conta dona ficam no Vault (função metas_google_cfg,
// que só o service_role pode chamar). As tarefas continuam na tabela metas_docs de sempre.
import { createClient } from "npm:@supabase/supabase-js@2.45.4";

// deno-lint-ignore no-explicit-any
type A = any;

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { ...cors, "Content-Type": "application/json" } });
const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
const TZ = "America/Sao_Paulo";
const diaEm = (d: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
const uid = (p: string) => p + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);

async function cfg() {
  const { data, error } = await admin.rpc("metas_google_cfg");
  if (error) throw new Error("cfg: " + error.message);
  const c = Object.fromEntries((data || []).map((x: A) => [x.nome, x.valor]));
  return { url: c.metas_google_url as string, senha: c.metas_tasks_segredo as string, dono: c.metas_google_dono as string };
}
async function script(c: { url: string; senha: string }, acao: string, extra: A = {}) {
  const r = await fetch(c.url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ acao, senha: c.senha, ...extra }), redirect: "follow" });
  const t = await r.text();
  let j: A; try { j = JSON.parse(t); } catch { throw new Error("google_resposta"); }
  if (j.erro) throw new Error("google: " + j.erro);
  return j;
}

// ---------- estrelas (mesma regra do app: tarefa +1, tarefa no foco +2) ----------
function addStars(g: A, n: number) { g.estrelas = Math.max(0, (g.estrelas || 0) + n); g.total = Math.max(0, (g.total || 0) + n); }
function histAdd(g: A, dia: string, delta: number) {
  g.historico = g.historico || {}; g.historico[dia] = (g.historico[dia] || 0) + delta;
  if (g.historico[dia] <= 0) delete g.historico[dia];
  const ks = Object.keys(g.historico).sort(); while (ks.length > 400) delete g.historico[ks.shift()!];
}
function marcaFeita(t: A, g: A, quando: Date) {
  const pts = t.foco ? 2 : 1, dia = diaEm(quando);
  t.feita = true; t.feitaEm = dia; t.pts = pts;
  addStars(g, pts); histAdd(g, diaEm(new Date()), 1);
  g.vitorias = (g.vitorias || 0) + 1;
  g.ultimas = [{ n: g.vitorias, t: t.titulo, meta: "tarefa", pid: "t:" + t.id, em: new Date().toISOString() }, ...(g.ultimas || [])].slice(0, 40);
}
function desmarca(t: A, g: A) {
  const pts = "pts" in t ? +t.pts || 0 : 1, dia = t.feitaEm;
  t.feita = false; delete t.feitaEm; delete t.pts; addStars(g, -pts);
  if (pts) { if (dia) histAdd(g, dia, -1); g.vitorias = Math.max(0, (g.vitorias || 0) - 1); g.ultimas = (g.ultimas || []).filter((u: A) => u.pid !== "t:" + t.id); }
}
const snap = (t: A) => ({ feita: !!t.feita, titulo: String(t.titulo || ""), data: String(t.data || "") });
const doGoogle = (gt: A) => ({ feita: gt.status === "completed", titulo: String(gt.titulo || ""), data: gt.prazo ? String(gt.prazo).slice(0, 10) : "" });
const igual = (a: A, b: A) => a.feita === b.feita && a.titulo === b.titulo && a.data === b.data;
const paraGoogle = (t: A) => ({ title: String(t.titulo || "").slice(0, 1024), due: t.data ? t.data + "T00:00:00.000Z" : null, status: t.feita ? "completed" : "needsAction" });

async function sincroniza(user: string, c: A) {
  const { data: docs, error } = await admin.from("metas_docs").select("colecao,id,dados").eq("user_id", user).in("colecao", ["tarefas", "estado", "config"]);
  if (error) throw new Error("db: " + error.message);
  const tarefas: Record<string, A> = {};
  let geral: A = {}, conf: A = {};
  for (const d of docs || []) {
    if (d.colecao === "tarefas" && d.dados) tarefas[d.id] = d.dados;
    if (d.colecao === "estado" && d.id === "geral") geral = d.dados || {};
    if (d.colecao === "config" && d.id === "gtasks") conf = d.dados || {};
  }
  const ligados: Record<string, string> = conf.ligados || {}; // gid -> id da tarefa no app
  const inicio: string = conf.inicio || new Date().toISOString();
  const { itens } = await script(c, "listar");
  const porGid: Record<string, A> = {}; for (const gt of itens || []) if (!gt.apagada) porGid[gt.id] = gt;

  const mudou = new Set<string>(); let geralMudou = false; const log: string[] = [];
  const salvaT = (t: A) => { tarefas[t.id] = t; mudou.add(t.id); };

  // 1) pares já ligados
  for (const [gid, tid] of Object.entries(ligados)) {
    const t = tarefas[tid], gt = porGid[gid];
    if (!t && !gt) { delete ligados[gid]; continue; }
    if (!t && gt) { // apagada no app -> apaga no Google
      await script(c, "apagar", { id: gid }).catch(() => {}); delete ligados[gid]; log.push("apagada no google: " + gt.titulo); continue;
    }
    if (t && !gt) { // apagada no Google -> apaga no app
      delete ligados[gid]; delete tarefas[tid]; mudou.add(tid); log.push("apagada no app: " + t.titulo); continue;
    }
    const ant = t.gSync || snap(t), app = snap(t), goo = doGoogle(gt);
    const appMudou = !igual(app, ant), gooMudou = !igual(goo, ant);
    if (appMudou) { // o app ganha quando os dois mudaram
      if (!igual(app, goo)) await script(c, "atualizar", { id: gid, tarefa: paraGoogle(t) });
      t.gSync = app; salvaT(t);
    } else if (gooMudou) {
      t.titulo = goo.titulo || t.titulo; t.data = goo.data;
      if (goo.feita && !t.feita) { marcaFeita(t, geral, gt.feitaEm ? new Date(gt.feitaEm) : new Date()); geralMudou = true; log.push("feita no google: " + t.titulo); }
      else if (!goo.feita && t.feita) { desmarca(t, geral); geralMudou = true; }
      t.gSync = snap(t); salvaT(t);
    }
  }
  const ligadosApp = new Set(Object.values(ligados));

  // 2) tarefas do app sem par -> cria no Google (só as não feitas)
  for (const t of Object.values(tarefas)) {
    if (!t || !t.titulo || ligadosApp.has(t.id) || t.feita) continue;
    if (t.gid && porGid[t.gid]) { ligados[t.gid] = t.id; continue; }
    const { item } = await script(c, "criar", { tarefa: { ...paraGoogle(t), notes: "criada no Metas da Isa" } });
    ligados[item.id] = t.id; t.gid = item.id; t.gSync = snap(t); salvaT(t); log.push("criada no google: " + t.titulo);
  }
  const ligadosG = new Set(Object.keys(ligados));

  // 3) tarefas do Google sem par -> cria no app (não traz as já concluídas antes da ligação)
  for (const gt of Object.values(porGid)) {
    if (ligadosG.has(gt.id) || !gt.titulo) continue;
    if (gt.status === "completed" && (!gt.feitaEm || gt.feitaEm < inicio)) continue;
    const id = uid("t"), goo = doGoogle(gt);
    const t: A = { id, titulo: goo.titulo.slice(0, 140), area: "eu", data: goo.data, foco: false, feita: false, criadoEm: new Date().toISOString(), gid: gt.id, origem: "google" };
    if (goo.feita) { marcaFeita(t, geral, gt.feitaEm ? new Date(gt.feitaEm) : new Date()); geralMudou = true; }
    t.gSync = snap(t); ligados[gt.id] = id; salvaT(t); log.push("veio do google: " + t.titulo);
  }

  // grava
  const agora = new Date().toISOString();
  const linhas: A[] = [];
  for (const id of mudou) {
    if (tarefas[id]) linhas.push({ user_id: user, colecao: "tarefas", id, dados: tarefas[id], atualizado: agora });
    else await admin.from("metas_docs").delete().eq("user_id", user).eq("colecao", "tarefas").eq("id", id);
  }
  if (geralMudou) linhas.push({ user_id: user, colecao: "estado", id: "geral", dados: geral, atualizado: agora });
  linhas.push({ user_id: user, colecao: "config", id: "gtasks", dados: { ligados, inicio, ultima: agora }, atualizado: agora });
  const { error: e2 } = await admin.from("metas_docs").upsert(linhas);
  if (e2) throw new Error("db: " + e2.message);
  return { ok: true, mudancas: log, total: Object.keys(ligados).length };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ erro: "metodo" }, 405);
  try {
    const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!, {
      global: { headers: { Authorization: req.headers.get("Authorization") || "" } },
    });
    const { data: { user } } = await sb.auth.getUser();
    if (!user) return json({ erro: "login" }, 401);
    const c = await cfg();
    if (!c.url || !c.senha) return json({ erro: "sem_google" }, 503);
    if (c.dono && c.dono !== user.id) return json({ erro: "proibido" }, 403);
    const body = await req.json().catch(() => ({}));

    if (body.modo === "status") return json(await script(c, "ping"));
    if (body.modo === "sync") return json(await sincroniza(user.id, c));
    if (body.modo === "agenda_criar") {
      const ev = body.evento || {};
      if (!ev.titulo || (!ev.inicio && !/^\d{4}-\d{2}-\d{2}$/.test(String(ev.data || "")))) return json({ erro: "evento_incompleto" }, 400);
      return json(await script(c, "agenda_criar", { evento: { titulo: String(ev.titulo).slice(0, 200), inicio: ev.inicio || "", fim: ev.fim || "", data: ev.data || "", local: String(ev.local || "").slice(0, 300), descricao: String(ev.descricao || "").slice(0, 2000) } }));
    }
    return json({ erro: "modo" }, 400);
  } catch (e) {
    console.error("metas-google", String(e));
    return json({ erro: "falha", detalhe: String(e).slice(0, 300) }, 500);
  }
});
