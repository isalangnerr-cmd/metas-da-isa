"""Monta (ou atualiza) a equipe de marketing da @uptoisa.achadinhos no Claude Console.

Uso (precisa de ANTHROPIC_API_KEY no ambiente; chave do Console da Isa):
    python3 equipe/montar.py                  # cria ou atualiza tudo e grava os ids em equipe/ids.json
    python3 equipe/montar.py --testar diaria  # roda a rodada diária agora (sem esperar o horário)
    python3 equipe/montar.py --pausar-antigo  # pausa o agendamento antigo da redatora (sexta 20h)

A senha que os agentes usam pra falar com a função "equipe" (Supabase uptoisa):
  - fica num arquivo local (--senha, padrão ~/.equipe_token, criado se não existir, permissão 600);
  - vai pro cofre do Console como variável EQUIPE_TOKEN, que só é trocada pelo valor de verdade
    nos pedidos pro Supabase do painel;
  - o script imprime só o SHA-256 dela, que vai em config.equipe_token_hash no Supabase.
Nunca imprima, nunca commite a senha.
"""
import argparse, hashlib, json, os, pathlib, secrets, sys

import anthropic

AQUI = pathlib.Path(__file__).resolve().parent
IDS = AQUI / "ids.json"
SUPABASE = "oojnqitywbasfxuispiw.supabase.co"
HOSTS = [SUPABASE, "docs.google.com", "down-zl-br.img.susercontent.com", "down-bs-br.img.susercontent.com"]
MEMORIA = "memstore_01LtpvpNxy8d33v14Pq9rT93"          # "uptoisa" (regras.md, links.md, semanas/...)
REDATORA_ANTIGA = "agent_01VYB18M6JCq5pSQBjoZf3my"     # "Up to Isa - redatora": vira a redatora da equipe (nova versão)
AGENDAMENTO_ANTIGO = "depl_01DjRfeUfX5HftFCCGB6J9Gk"   # sexta 20h, fluxo antigo
FUSO = "America/Sao_Paulo"
MODELO = {"id": "claude-sonnet-5-5", "effort": "medium"}
NOME_AMBIENTE = "equipe-uptoisa"
NOME_COFRE = "equipe-uptoisa"

FERRAMENTAS = [{
    "type": "agent_toolset_20260401",
    "default_config": {"enabled": True, "permission_policy": {"type": "auto"}},
    "configs": [{"name": "web_fetch", "enabled": False}, {"name": "web_search", "enabled": False}],
}]
AGENTES = {
    "analista": {
        "name": "Equipe uptoisa - analista",
        "description": "Analista de dados. Lê os números do Instagram e do Threads (só leitura) e devolve um relatório curto com números, o que funciona, o que não funciona e 3 recomendações. Dê o período e o que comparar.",
    },
    "roteirista": {
        "name": "Equipe uptoisa - roteirista",
        "description": "Roteirista de TikTok da Isa (ela aparece; humor de mãe e de rotina, sem mostrar a bebê, sem achadinhos). Recebe as histórias da Isa com o id e devolve roteiros enviados ao painel como propostas.",
    },
    "redatora": {
        "name": "Up to Isa - redatora",
        "description": "Redatora na voz da Isa. Agenda os posts do Threads (até 3 por dia) e escreve propostas de carrossel de produtos do Instagram. Diga o que precisa: quantos, que dias, que tema.",
    },
    "coordenadora": {
        "name": "Equipe uptoisa - coordenadora",
        "description": "Coordena a rodada semanal: análise, estratégia, roteiros de TikTok, carrosséis e resumo pra Isa.",
    },
}
AGENDAMENTOS = {
    "diaria": {"name": "Equipe uptoisa - Threads diário", "agente": "redatora", "cron": "40 20 * * *", "teto": "150"},   # US$ 1,50
    "semanal": {"name": "Equipe uptoisa - rodada semanal", "agente": "coordenadora", "cron": "10 19 * * 0", "teto": "600"},  # US$ 6,00
}


def ler(p):
    return (AQUI / p).read_text(encoding="utf-8").strip()


def sistema(papel):
    return ler(f"agentes/{papel}.md") + "\n\n---\n\n" + ler("regras.md")


def achar(lista, nome):
    for x in lista:
        if getattr(x, "name", None) == nome or getattr(x, "display_name", None) == nome:
            return x
    return None


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--senha", default=str(pathlib.Path.home() / ".equipe_token"))
    ap.add_argument("--testar", choices=["diaria", "semanal"])
    ap.add_argument("--pausar-antigo", action="store_true")
    a = ap.parse_args()
    if not os.environ.get("ANTHROPIC_API_KEY"):
        sys.exit("Falta ANTHROPIC_API_KEY (chave do Console) no ambiente.")
    c = anthropic.Anthropic()
    b = c.beta
    ids = json.loads(IDS.read_text()) if IDS.exists() else {}

    # senha da equipe (local, nunca impressa)
    arq = pathlib.Path(a.senha)
    if not arq.exists():
        arq.write_text(secrets.token_urlsafe(36))
        arq.chmod(0o600)
    senha = arq.read_text().strip()
    print("sha256 da senha (vai em config.equipe_token_hash):", hashlib.sha256(senha.encode()).hexdigest())

    # memória
    mem = b.memory_stores.retrieve(MEMORIA)
    print("memória:", mem.id, mem.name)

    # ambiente
    amb = achar(b.environments.list(), NOME_AMBIENTE)
    rede = {"type": "limited", "allowed_hosts": HOSTS, "allow_package_managers": True, "allow_mcp_servers": False}
    if not amb:
        amb = b.environments.create(name=NOME_AMBIENTE, description="Equipe de marketing da @uptoisa.achadinhos",
                                    config={"type": "cloud", "networking": rede})
        print("ambiente criado:", amb.id)
    else:
        b.environments.update(amb.id, config={"type": "cloud", "networking": rede})
        print("ambiente atualizado:", amb.id)
    ids["ambiente"] = amb.id

    # cofre com a senha
    cofre = achar(b.vaults.list(), NOME_COFRE) or b.vaults.create(display_name=NOME_COFRE)
    ids["cofre"] = cofre.id
    auth = {"type": "environment_variable", "secret_name": "EQUIPE_TOKEN", "secret_value": senha,
            "networking": {"type": "limited", "allowed_hosts": [SUPABASE]}, "injection_location": {"header": True, "body": False}}
    cred = achar(b.vaults.credentials.list(cofre.id), "senha da equipe")
    if cred:
        b.vaults.credentials.update(cred.id, vault_id=cofre.id, auth=auth)
    else:
        cred = b.vaults.credentials.create(cofre.id, display_name="senha da equipe", auth=auth)
    print("cofre:", cofre.id, "credencial:", cred.id)

    # agentes (os três de baixo primeiro: a coordenadora aponta pra eles)
    existentes = list(b.agents.list())
    for papel in ["analista", "roteirista", "redatora", "coordenadora"]:
        cfg = AGENTES[papel]
        campos = dict(name=cfg["name"], description=cfg["description"], model=MODELO, system=sistema(papel), tools=FERRAMENTAS)
        if papel == "coordenadora":
            campos["multiagent"] = {"type": "multiagent_20261001",
                                    "subagents": {"type": "enabled", "inline_agents": {"type": "disabled"},
                                                  "predefined_agents": [ids["analista"], ids["roteirista"], ids["redatora"]]},
                                    "workflows": {"type": "disabled"}}
        atual = ids.get(papel) or (REDATORA_ANTIGA if papel == "redatora" else None)
        if not atual:
            x = achar(existentes, cfg["name"])
            atual = x.id if x else None
        ag = b.agents.update(atual, **campos) if atual else b.agents.create(**campos)
        ids[papel] = ag.id
        print(f"agente {papel}: {ag.id} v{ag.version}")

    # agendamentos
    recursos = [{"type": "memory_store", "memory_store_id": MEMORIA, "access": "read_write",
                 "instructions": "Memória da equipe da @uptoisa.achadinhos: regras, estratégia e aprendizados. Leia antes de começar."}]
    agds = list(b.deployments.list())
    for chave, d in AGENDAMENTOS.items():
        campos = dict(name=d["name"], agent=ids[d["agente"]], environment_id=amb.id, vault_ids=[cofre.id], resources=recursos,
                      initial_events=[{"type": "user.message", "content": [{"type": "text", "text": ler(f"rodadas/{chave}.md")}]}],
                      schedule={"type": "cron", "expression": d["cron"], "timezone": FUSO},
                      budget={"type": "limit", "max_list_cost": {"amount": d["teto"], "currency": "USD"}})
        atual = ids.get("agendamento_" + chave) or getattr(achar(agds, d["name"]), "id", None)
        dep = b.deployments.update(atual, **campos) if atual else b.deployments.create(**campos)
        ids["agendamento_" + chave] = dep.id
        print(f"agendamento {chave}: {dep.id} próximos: {getattr(dep.schedule, 'upcoming_runs_at', None)}")

    antigo = b.deployments.retrieve(AGENDAMENTO_ANTIGO)
    print("agendamento antigo:", antigo.id, antigo.status, getattr(antigo, "paused_reason", None))
    if a.pausar_antigo and antigo.status == "active":
        b.deployments.pause(AGENDAMENTO_ANTIGO)
        print("agendamento antigo pausado")

    IDS.write_text(json.dumps(ids, indent=2, ensure_ascii=False) + "\n")
    print("ids gravados em", IDS)

    if a.testar:
        run = b.deployments.run(ids["agendamento_" + a.testar])
        print("rodada de teste:", run.id, "sessão:", getattr(run, "session_id", None))


if __name__ == "__main__":
    main()
