// Lista da Liz: abre o link de um produto e devolve nome, preço, foto e loja pra página da lista (pasta liz/).
//
// Publicar: função "liz-link" no projeto uptoisa, com verify_jwt desligado (o login é conferido aqui dentro).
// Quem pode usar: só quem está em config.liz_usuarios (a função pergunta ao banco, com o login de quem pediu).
//
// Pedidos (sempre POST, com o login do app no Authorization):
//   { url: "https://loja.com/produto" }        -> { ok, titulo, preco, imagem, loja, foto_externa }
//   { acao: "foto", url: "https://.../a.jpg" } -> { ok, imagem }   (guarda uma foto a partir do endereço dela)
//
// A foto é copiada pro balde "liz" do Supabase, pra não sumir se a loja trocar o endereço.
// Lojas que barram robôs (acontece) devolvem menos coisa ou nada: a página deixa completar à mão.

const SB_URL = Deno.env.get("SUPABASE_URL")!;
const SB_PUBLICA = "sb_publishable_BuWlm09MZg6kgfcoqhpBpQ_OMkEsxGX"; // a mesma chave pública que o app usa
const BALDE = "liz";
const MAX_HTML = 3_000_000;
const MAX_FOTO = 6 * 1024 * 1024;

// deno-lint-ignore no-explicit-any
type A = any;
export type Achado = { titulo: string | null; preco: number | null; imagem: string | null; site: string | null };

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (o: unknown, status = 200) =>
  new Response(JSON.stringify(o), { status, headers: { ...cors, "Content-Type": "application/json" } });

// ---------- login: o banco diz se quem pediu cuida da lista ----------
async function podeUsar(auth: string): Promise<"sim" | "login" | "sem_acesso"> {
  if (!/^Bearer\s+\S+/.test(auth)) return "login";
  const r = await fetch(`${SB_URL}/rest/v1/rpc/liz_admin`, {
    method: "POST",
    headers: { apikey: SB_PUBLICA, Authorization: auth, "Content-Type": "application/json" },
    body: "{}",
  });
  if (r.status === 401) return "login";
  if (!r.ok) return "sem_acesso";
  return (await r.json().catch(() => false)) === true ? "sim" : "sem_acesso";
}

// ---------- endereços: só sites públicos, http ou https ----------
export function enderecoPublico(texto: string, base?: string): URL | null {
  let u: URL;
  try {
    const t = String(texto || "").trim();
    u = base ? new URL(t, base) : new URL(/^[a-z][a-z0-9+.-]*:/i.test(t) ? t : "https://" + t);
  } catch (_) { return null; }
  if (u.protocol !== "http:" && u.protocol !== "https:") return null;
  if (u.username || u.password) return null;
  if (u.port && u.port !== "80" && u.port !== "443") return null;
  const h = u.hostname.toLowerCase();
  if (!h.includes(".") || h.includes(":") || h.startsWith("[")) return null; // sem ponto, ou IPv6
  if (/^[\d.]+$/.test(h)) return null; // IP direto
  if (/(^|\.)(localhost|local|internal|lan|home|corp|test|invalid)$/.test(h)) return null;
  return u;
}

const NAVEGADOR: Record<string, string> = {
  "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8",
  "Accept-Language": "pt-BR,pt;q=0.9,en;q=0.6",
  "Upgrade-Insecure-Requests": "1",
};
// Muitas lojas só entregam nome e foto pra quem monta a prévia de link (WhatsApp, Facebook).
const PREVIA_FB: Record<string, string> = {
  "User-Agent": "facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)",
  "Accept": "*/*", "Accept-Language": "pt-BR,pt;q=0.9",
};
const PREVIA_WA: Record<string, string> = { "User-Agent": "WhatsApp/2.23.20.0", "Accept": "*/*", "Accept-Language": "pt-BR,pt;q=0.9" };

// Segue os redirecionamentos na mão, conferindo cada endereço.
async function buscar(inicio: URL, headers: Record<string, string>, ms = 9000): Promise<{ r: Response; final: URL } | null> {
  let u = inicio;
  const sinal = AbortSignal.timeout(ms);
  for (let i = 0; i < 7; i++) {
    const r = await fetch(u, { headers, redirect: "manual", signal: sinal });
    if (r.status >= 300 && r.status < 400 && r.headers.get("location")) {
      await r.body?.cancel();
      const prox = enderecoPublico(r.headers.get("location")!, u.href);
      if (!prox) return null;
      u = prox;
      continue;
    }
    return { r, final: u };
  }
  return null;
}

async function lerAte(r: Response, max: number): Promise<Uint8Array | null> {
  if (!r.body) return new Uint8Array();
  const leitor = r.body.getReader();
  const partes: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await leitor.read();
    if (done) break;
    total += value.length;
    if (total > max) { await leitor.cancel(); return null; }
    partes.push(value);
  }
  const tudo = new Uint8Array(total);
  let p = 0;
  for (const x of partes) { tudo.set(x, p); p += x.length; }
  return tudo;
}

async function abrirPagina(u: URL, headers: Record<string, string>): Promise<{ html: string; final: URL } | null> {
  try {
    const b = await buscar(u, headers);
    if (!b) return null;
    if (!b.r.ok) { await b.r.body?.cancel(); return null; }
    const tipo = b.r.headers.get("content-type") || "";
    if (tipo && !/html|xml|text\/plain/i.test(tipo)) { await b.r.body?.cancel(); return null; }
    // páginas enormes: fica com o começo (é onde estão os dados do produto)
    if (!b.r.body) return null;
    const leitor = b.r.body.getReader();
    const partes: Uint8Array[] = [];
    let total = 0;
    while (total < MAX_HTML) {
      const { done, value } = await leitor.read();
      if (done) break;
      partes.push(value); total += value.length;
    }
    leitor.cancel().catch(() => {});
    const bytes = new Uint8Array(total);
    let p = 0;
    for (const x of partes) { bytes.set(x, p); p += x.length; }
    const comeco = new TextDecoder("latin1").decode(bytes.subarray(0, 3000));
    const cs = (tipo.match(/charset=["']?([\w-]+)/i) || comeco.match(/<meta[^>]+charset=["']?([\w-]+)/i) || [])[1] || "utf-8";
    let html: string;
    try { html = new TextDecoder(cs).decode(bytes); } catch (_) { html = new TextDecoder().decode(bytes); }
    return { html, final: b.final };
  } catch (_) { return null; }
}

// ---------- leitura da página ----------
const ENT: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", ndash: "–", mdash: "—", hellip: "…",
  aacute: "á", eacute: "é", iacute: "í", oacute: "ó", uacute: "ú", atilde: "ã", otilde: "õ", acirc: "â", ecirc: "ê", ocirc: "ô", ccedil: "ç", agrave: "à",
  Aacute: "Á", Eacute: "É", Iacute: "Í", Oacute: "Ó", Uacute: "Ú", Atilde: "Ã", Otilde: "Õ", Acirc: "Â", Ecirc: "Ê", Ocirc: "Ô", Ccedil: "Ç", Agrave: "À",
  ordm: "º", ordf: "ª", reg: "®", trade: "™", deg: "°" };
export function semEntidades(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (tudo, c: string) => {
    if (c[0] === "#") {
      const n = c[1].toLowerCase() === "x" ? parseInt(c.slice(2), 16) : parseInt(c.slice(1), 10);
      try { return n > 0 ? String.fromCodePoint(n) : tudo; } catch (_) { return tudo; }
    }
    return ENT[c] ?? tudo;
  });
}
const limpo = (s: unknown) => semEntidades(String(s ?? "").replace(/<[^>]*>/g, " ")).replace(/\s+/g, " ").trim();

function atributos(tag: string): Record<string, string> {
  const o: Record<string, string> = {};
  for (const m of tag.matchAll(/([a-zA-Z_:][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/g)) {
    const k = m[1].toLowerCase();
    if (!(k in o)) o[k] = m[2] ?? m[3] ?? m[4] ?? "";
  }
  return o;
}
function metas(html: string): Map<string, string> {
  const mapa = new Map<string, string>();
  for (const m of html.matchAll(/<meta\b[^>]*>/gi)) {
    const a = atributos(m[0]);
    const chave = (a.property || a.name || a.itemprop || "").toLowerCase();
    if (chave && a.content && !mapa.has(chave)) mapa.set(chave, a.content);
  }
  return mapa;
}

// Preço em número. Aceita "129,90", "129.90", "1.299,00", "1,299.00" e "1.299" (mil duzentos e noventa e nove).
export function lerPreco(v: unknown): number | null {
  if (typeof v === "number") return Number.isFinite(v) && v > 0 && v < 1e6 ? Math.round(v * 100) / 100 : null;
  let s = String(v ?? "").replace(/[^\d.,]/g, "").replace(/^[.,]+|[.,]+$/g, "");
  if (!s) return null;
  const pv = s.lastIndexOf(","), pp = s.lastIndexOf(".");
  if (pv >= 0 && pp >= 0) {
    s = pv > pp ? s.replace(/\./g, "").replace(",", ".") : s.replace(/,/g, "");
  } else if (pv >= 0) {
    s = /,\d{1,2}$/.test(s) && s.indexOf(",") === pv ? s.replace(",", ".") : s.replace(/,/g, "");
  } else if (/^\d{1,3}(\.\d{3})+$/.test(s)) {
    s = s.replace(/\./g, ""); // ponto de milhar
  }
  const n = Number(s);
  return Number.isFinite(n) && n > 0 && n < 1e6 ? Math.round(n * 100) / 100 : null;
}

function primeiraImagem(v: A): string | null {
  if (!v) return null;
  if (typeof v === "string") return v;
  if (Array.isArray(v)) { for (const x of v) { const i = primeiraImagem(x); if (i) return i; } return null; }
  if (typeof v === "object") return primeiraImagem(v.url || v.contentUrl || v["@id"]);
  return null;
}
function precoDaOferta(o: A): number | null {
  if (!o) return null;
  if (Array.isArray(o)) {
    const ps = o.map(precoDaOferta).filter((x): x is number => x != null);
    return ps.length ? Math.min(...ps) : null;
  }
  if (typeof o !== "object") return null;
  return lerPreco(o.price) ?? lerPreco(o.lowPrice) ?? precoDaOferta(o.priceSpecification) ?? precoDaOferta(o.offers) ?? lerPreco(o.highPrice);
}
// Procura um "Product" nos dados estruturados da página (JSON-LD).
function produtoJsonLd(html: string): Partial<Achado> {
  const achados: A[] = [];
  const ehProduto = (t: A) => [t].flat().some((x) => typeof x === "string" && /^(Product|ProductGroup|IndividualProduct)$/i.test(x.replace(/^.*[/:]/, "")));
  const andar = (n: A, fundo: number) => {
    if (!n || fundo > 6) return;
    if (Array.isArray(n)) { n.forEach((x) => andar(x, fundo + 1)); return; }
    if (typeof n !== "object") return;
    if (ehProduto(n["@type"])) achados.push(n);
    if (n["@graph"]) andar(n["@graph"], fundo + 1);
    if (n.mainEntity) andar(n.mainEntity, fundo + 1);
    if (n.mainEntityOfPage && typeof n.mainEntityOfPage === "object") andar(n.mainEntityOfPage, fundo + 1);
  };
  for (const m of html.matchAll(/<script\b[^>]*type\s*=\s*["']?application\/ld\+json["']?[^>]*>([\s\S]*?)<\/script>/gi)) {
    const bruto = m[1].replace(/^\s*<!--|-->\s*$/g, "").replace(/^\s*\/\*<!\[CDATA\[\*\/|\/\*\]\]>\*\/\s*$/g, "").trim();
    let d: A = null;
    try { d = JSON.parse(bruto); } catch (_) {
      try { d = JSON.parse(bruto.replace(/[\u0000-\u001f]+/g, " ")); } catch (_) { /* dado quebrado: ignora */ }
    }
    andar(d, 0);
  }
  const r: Partial<Achado> = {};
  for (const p of achados) {
    if (!r.titulo && typeof p.name === "string" && p.name.trim()) r.titulo = p.name;
    if (!r.imagem) r.imagem = primeiraImagem(p.image) || undefined;
    if (r.preco == null) r.preco = precoDaOferta(p.offers) ?? precoDaOferta(p.hasVariant) ?? undefined;
  }
  return r;
}

const LOJAS: [RegExp, string][] = [
  [/(^|\.)(amazon\.[a-z.]+|amzn\.[a-z]+|a\.co)$/, "Amazon"], [/mercadoli[vb]re|(^|\.)meli\./, "Mercado Livre"], [/shopee/, "Shopee"], [/shein/, "Shein"],
  [/tiktok/, "TikTok Shop"], [/magazineluiza|magalu|magazinevoce/, "Magalu"], [/americanas/, "Americanas"], [/aliexpress/, "AliExpress"], [/(^|\.)temu\./, "Temu"],
  [/riachuelo/, "Riachuelo"], [/lojasrenner|(^|\.)renner\./, "Renner"], [/(^|\.)cea\.com/, "C&A"], [/rihappy/, "Ri Happy"], [/pbkids/, "PBKids"],
  [/tricae/, "Tricae"], [/dafiti/, "Dafiti"], [/netshoes/, "Netshoes"], [/centauro/, "Centauro"], [/casasbahia/, "Casas Bahia"], [/pontofrio|(^|\.)ponto\.com/, "Ponto"],
  [/kabum/, "KaBuM!"], [/submarino/, "Submarino"], [/elo7/, "Elo7"], [/(^|\.)etsy\./, "Etsy"], [/(^|\.)zara\./, "Zara"], [/alobebe/, "Alô Bebê"],
  [/puket/, "Puket"], [/carters/, "Carter's"], [/tiptop/, "Tip Top"], [/leiturinha/, "Leiturinha"], [/decathlon/, "Decathlon"], [/tokstok/, "Tok&Stok"],
  [/leroymerlin/, "Leroy Merlin"], [/camicado/, "Camicado"], [/(^|\.)lego\./, "LEGO"], [/natura\./, "Natura"], [/boticario/, "O Boticário"], [/enjoei/, "Enjoei"],
];
export function nomeDaLoja(host: string, site?: string | null): string {
  const h = host.toLowerCase().replace(/^www\./, "");
  for (const [re, nome] of LOJAS) if (re.test(h)) return nome;
  const s = limpo(site);
  if (s && s.length <= 40 && !/^https?:/i.test(s)) return s;
  return h;
}

// Títulos de página de bloqueio ou de vitrine geral: não servem como nome de produto.
const TITULO_RUIM = /^(just a moment|attention required|access denied|acesso negado|robot check|captcha|are you (a )?(human|robot)|verifica[çc][ãa]o|security check|pardon our interruption|403|404|error|erro|p[áa]gina n[ãa]o encontrada|page not found|not found|request blocked|blocked|bot verification|un momento|please wait|aguarde|login|entrar|sign in|amazon\.com\.br|amazon|shopee brasil|shopee|mercado livre|mercado libre|shein)\b[\s.!…|:-]*/i;
export function arrumarTitulo(bruto: unknown, loja: string, site?: string | null): string | null {
  let t = limpo(bruto);
  if (!t) return null;
  const nomes = [loja, limpo(site), "Amazon.com.br", "Amazon.com", "Mercado Livre", "MercadoLivre", "Shopee Brasil", "Magazine Luiza", "SHEIN Brasil", "SHEIN"]
    .filter((x) => x && x.length > 1).map((x) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const lojas = `(?:${nomes.join("|")})`;
  for (let i = 0; i < 2; i++) {
    t = t.replace(new RegExp(`\\s*[|\\-–—:•·]\\s*${lojas}(?:\\s*[|\\-–—:•·]\\s*[^|]{0,40})?\\s*$`, "i"), "")
      .replace(new RegExp(`^${lojas}\\s*[|\\-–—:•·]\\s*`, "i"), "")
      .replace(/\s*[|]\s*(frete gr[áa]tis|parcelamento sem juros|compre (agora|online)|ofertas?)[^|]*$/i, "").trim();
  }
  t = t.replace(/\s*[|\-–—]\s*R\$\s*[\d.,]+\s*$/, "").trim(); // "Boneca tal - R$ 58,09"
  if (!t || (TITULO_RUIM.test(t) && t.replace(TITULO_RUIM, "").length < 12)) return null;
  return t.length > 160 ? t.slice(0, 159).trimEnd() + "…" : t;
}

// Junta tudo que a página diz sobre o produto.
export function lerProduto(html: string, final: URL): Achado {
  const m = metas(html);
  const ld = produtoJsonLd(html);
  const host = final.hostname.toLowerCase();
  const site = m.get("og:site_name") || m.get("application-name") || null;
  const loja = nomeDaLoja(host, site);
  let tituloBruto: unknown = ld.titulo || m.get("og:title") || m.get("twitter:title") || null;
  let imagem: string | null = ld.imagem || m.get("og:image:secure_url") || m.get("og:image") || m.get("og:image:url") || m.get("twitter:image") || m.get("twitter:image:src") || null;
  let preco: number | null = ld.preco ?? lerPreco(m.get("product:price:amount")) ?? lerPreco(m.get("og:price:amount")) ?? lerPreco(m.get("product:sale_price:amount")) ?? lerPreco(m.get("price")) ?? null;

  if (/amazon\.|amzn\./.test(host)) {
    const t = html.match(/<span[^>]*id=["']productTitle["'][^>]*>([\s\S]*?)<\/span>/i);
    if (t && limpo(t[1])) tituloBruto = t[1];
    const foto = html.match(/data-old-hires=["'](https:[^"']+)["']/i) || html.match(/"hiRes"\s*:\s*"(https:[^"]+)"/) || html.match(/"large"\s*:\s*"(https:[^"]+)"/) ||
      html.match(/<img[^>]*id=["']landingImage["'][^>]*src=["'](https:[^"']+)["']/i);
    if (foto) imagem = foto[1];
    if (preco == null) {
      const ini = html.search(/corePriceDisplay_desktop_feature_div|corePrice_feature_div|corePrice_desktop|apex_desktop|id=["']price["']/);
      const trecho = ini >= 0 ? html.slice(ini, ini + 8000) : "";
      const p = trecho.match(/class=["'][^"']*a-offscreen[^"']*["'][^>]*>\s*R\$\s*(?:&nbsp;)?\s*([\d.,]+)/i) || html.match(/"priceAmount"\s*:\s*([\d.]+)/);
      if (p) preco = /priceAmount/.test(p[0]) ? lerPreco(Number(p[1])) : lerPreco(p[1]);
    }
  }
  if (preco == null && /tiktok\./.test(host)) {
    // TikTok Shop: o preço vem nos dados da página, não nas etiquetas. Com variações (tamanho, cor) vem uma faixa
    // ("R$ 45,49 - 80,98"): fica o menor.
    for (const chave of ["min_sku_price", "real_price", "sale_price_format"]) {
      const p = html.match(new RegExp(`\\\\?"${chave}\\\\?"\\s*:\\s*\\\\?"([^"\\\\]{1,40})`));
      const v = p ? lerPreco(p[1].split(/\s+[-–]\s+/)[0]) : null;
      if (v != null) { preco = v; break; }
    }
  }
  if (preco == null) {
    // qualquer etiqueta com itemprop="price" (com o valor no content ou dentro dela)
    const tag = html.match(/<[a-z0-9]+\b[^>]*itemprop=["']price["'][^>]*>/i);
    if (tag) {
      const a = atributos(tag[0]);
      preco = lerPreco(a.content);
      if (preco == null) {
        const dentro = html.slice(tag.index! + tag[0].length, tag.index! + tag[0].length + 120).split("<")[0];
        preco = lerPreco(dentro);
      }
    }
  }
  if (preco == null) {
    // prévia de link de algumas lojas traz o preço no título ou na descrição: "R$ 129,90"
    const d = `${m.get("og:title") || ""} ${m.get("og:description") || ""} ${m.get("twitter:data1") || ""}`.match(/R\$\s*([\d.]+(?:,\d{1,2})?)/);
    if (d) preco = lerPreco(d[1]);
  }
  if (/shopee\./.test(host)) {
    // A Shopee corta o nome na prévia ("Boneca tal 34 Cm |...") mas repete inteiro na descrição: "Compre <nome> na Shopee Brasil!"
    const d = limpo(m.get("og:description") || m.get("description") || "").match(/^Compre\s+(.{8,300}?)\s+na Shopee\b/i);
    if (d && (!tituloBruto || /(\.\.\.|…)\s*$/.test(limpo(tituloBruto)))) tituloBruto = d[1];
  }
  if (!tituloBruto) {
    const t = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
    if (t) tituloBruto = t[1];
  }
  let img: string | null = null;
  if (imagem) {
    const u = enderecoPublico(semEntidades(String(imagem)).trim(), final.href);
    if (u) img = u.href;
  }
  return { titulo: arrumarTitulo(tituloBruto, loja, site), preco, imagem: img, site: loja };
}

// ---------- foto: baixa e guarda no balde ----------
const EXT: Record<string, string> = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/gif": "gif", "image/avif": "avif" };
function tipoDaFoto(b: Uint8Array, declarado: string): string | null {
  const h = (i: number) => b[i];
  if (h(0) === 0xff && h(1) === 0xd8) return "image/jpeg";
  if (h(0) === 0x89 && h(1) === 0x50 && h(2) === 0x4e && h(3) === 0x47) return "image/png";
  if (h(0) === 0x47 && h(1) === 0x49 && h(2) === 0x46) return "image/gif";
  if (h(0) === 0x52 && h(1) === 0x49 && h(8) === 0x57 && h(9) === 0x45 && h(10) === 0x42 && h(11) === 0x50) return "image/webp";
  if (h(4) === 0x66 && h(5) === 0x74 && h(6) === 0x79 && h(7) === 0x70 && /avif/.test(declarado)) return "image/avif";
  return null;
}
async function guardarFoto(endereco: string, referencia: string | null, auth: string): Promise<string | null> {
  try {
    const u = enderecoPublico(endereco);
    if (!u) return null;
    const cab: Record<string, string> = { "User-Agent": NAVEGADOR["User-Agent"], "Accept": "image/avif,image/webp,image/png,image/jpeg,*/*;q=0.8", "Accept-Language": "pt-BR,pt;q=0.9" };
    if (referencia) cab["Referer"] = referencia;
    const b = await buscar(u, cab, 15000);
    if (!b) return null;
    if (!b.r.ok) { await b.r.body?.cancel(); return null; }
    const bytes = await lerAte(b.r, MAX_FOTO);
    if (!bytes || bytes.length < 200) return null;
    const tipo = tipoDaFoto(bytes, (b.r.headers.get("content-type") || "").toLowerCase());
    if (!tipo) return null;
    const caminho = `${crypto.randomUUID()}.${EXT[tipo]}`;
    const s = await fetch(`${SB_URL}/storage/v1/object/${BALDE}/${caminho}`, {
      method: "POST",
      headers: { apikey: SB_PUBLICA, Authorization: auth, "Content-Type": tipo, "Cache-Control": "max-age=31536000" },
      body: bytes,
    });
    if (!s.ok) { console.error("foto: balde", s.status, await s.text()); return null; }
    return `${SB_URL}/storage/v1/object/public/${BALDE}/${caminho}`;
  } catch (e) { console.error("foto:", String(e)); return null; }
}

// ---------- o pedido ----------
async function atender(req: Request): Promise<Response> {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ erro: "metodo" }, 405);
  const auth = req.headers.get("authorization") || "";
  const pode = await podeUsar(auth);
  if (pode === "login") return json({ erro: "login" }, 401);
  if (pode !== "sim") return json({ erro: "sem_acesso" }, 403);

  const corpo: A = await req.json().catch(() => ({}));
  const u = enderecoPublico(String(corpo.url || "").slice(0, 2000));
  if (!u) return json({ erro: "link_invalido" }, 400);

  if (corpo.acao === "foto") {
    const imagem = await guardarFoto(u.href, null, auth);
    return imagem ? json({ ok: true, imagem }) : json({ erro: "foto_nao_abriu" }, 422);
  }

  // Tenta como navegador; se faltar coisa, tenta como quem monta prévia de link. Junta o que cada um achou.
  const junto: Achado = { titulo: null, preco: null, imagem: null, site: null };
  let abriu = false, host = u.hostname;
  for (const cab of [NAVEGADOR, PREVIA_FB, PREVIA_WA]) {
    const p = await abrirPagina(u, cab);
    if (p) {
      abriu = true; host = p.final.hostname;
      const a = lerProduto(p.html, p.final);
      junto.titulo ??= a.titulo; junto.preco ??= a.preco; junto.imagem ??= a.imagem; junto.site ??= a.site;
    }
    if (junto.titulo && junto.imagem && (junto.preco != null || cab !== NAVEGADOR)) break;
  }
  const loja = junto.site || nomeDaLoja(host);
  if (!junto.titulo && !junto.imagem && junto.preco == null) return json({ erro: abriu ? "sem_dados" : "nao_abriu", loja }, 422);

  let imagem = junto.imagem, fotoExterna = false;
  if (imagem) {
    const guardada = await guardarFoto(imagem, u.origin + "/", auth);
    if (guardada) imagem = guardada;
    else if (imagem.startsWith("https://")) fotoExterna = true; // não deu pra copiar: usa o endereço da loja
    else imagem = null;
  }
  return json({ ok: true, titulo: junto.titulo, preco: junto.preco, imagem, loja, foto_externa: fotoExterna });
}

Deno.serve(async (req) => {
  try { return await atender(req); }
  catch (e) { console.error(e); return json({ erro: "interno" }, 500); }
});
