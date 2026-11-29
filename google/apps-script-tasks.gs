// Metas da Isa ↔ Google Tasks e Google Agenda
// Este script roda dentro da sua conta Google e deixa o app Metas da Isa ler e escrever
// nas suas tarefas do Google Tasks. Só responde a quem souber a SENHA abaixo.
// Como instalar: veja as instruções que o Claude mandou (script.google.com → novo projeto →
// colar este código → Serviços: Google Tasks API → Implantar como "App da Web").
const SENHA = 'COLE_A_SENHA_AQUI';

function doPost(e) {
  let b = {};
  try { b = JSON.parse((e && e.postData && e.postData.contents) || '{}'); } catch (err) { return resposta({ erro: 'json' }); }
  if (b.senha !== SENHA) return resposta({ erro: 'senha' });
  try {
    const lista = b.lista || '@default';
    switch (b.acao) {
      case 'ping':
        return resposta({ ok: true, listas: (Tasks.Tasklists.list({ maxResults: 100 }).items || []).length });
      case 'listas':
        return resposta({ listas: (Tasks.Tasklists.list({ maxResults: 100 }).items || []).map(l => ({ id: l.id, titulo: l.title })) });
      case 'listar': {
        let itens = [], token;
        do {
          const op = { showCompleted: true, showHidden: true, maxResults: 100 };
          if (token) op.pageToken = token;
          if (b.desde) op.updatedMin = b.desde;
          const r = Tasks.Tasks.list(lista, op);
          itens = itens.concat(r.items || []);
          token = r.nextPageToken;
        } while (token);
        return resposta({ itens: itens.map(limpa) });
      }
      case 'criar':
        return resposta({ item: limpa(Tasks.Tasks.insert(b.tarefa, lista)) });
      case 'atualizar':
        return resposta({ item: limpa(Tasks.Tasks.patch(b.tarefa, lista, b.id)) });
      case 'apagar':
        Tasks.Tasks.remove(lista, b.id);
        return resposta({ ok: true });
      case 'agenda_criar':
        return resposta({ evento: criarEvento(b.evento || {}) });
      case 'agenda_listar':
        return resposta({ eventos: listarEventos(b.ini, b.fim) });
    }
    return resposta({ erro: 'acao' });
  } catch (err) {
    return resposta({ erro: String(err && err.message || err) });
  }
}

function doGet() { return resposta({ ok: true, app: 'metas-da-isa-tasks' }); }

function limpa(t) {
  return {
    id: t.id,
    titulo: t.title || null,
    notas: t.notes || null,
    status: t.status,
    prazo: t.due || null,
    feitaEm: t.completed || null,
    atualizada: t.updated,
    apagada: !!t.deleted,
    oculta: !!t.hidden
  };
}
function resposta(o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); }

// Rode esta função uma vez pelo editor (botão ▶ Executar) só para o Google pedir a autorização.
// Google Agenda (agenda principal da conta)
function criarEvento(ev) {
  const cal = CalendarApp.getDefaultCalendar();
  const op = {};
  if (ev.local) op.location = ev.local;
  if (ev.descricao) op.description = ev.descricao;
  let e;
  if (ev.inicio) e = cal.createEvent(ev.titulo, new Date(ev.inicio), new Date(ev.fim || ev.inicio), op);
  else e = cal.createAllDayEvent(ev.titulo, new Date(ev.data + 'T12:00:00'), op);
  return { id: e.getId(), titulo: e.getTitle() };
}
function listarEventos(ini, fim) {
  const cal = CalendarApp.getDefaultCalendar();
  return cal.getEvents(new Date(ini), new Date(fim)).map(e => ({
    id: e.getId(),
    titulo: e.getTitle(),
    inicio: e.getStartTime().toISOString(),
    fim: e.getEndTime().toISOString(),
    diaInteiro: e.isAllDayEvent()
  }));
}

function autorizar() {
  Tasks.Tasklists.list({ maxResults: 1 });
  CalendarApp.getDefaultCalendar().getName();
}
