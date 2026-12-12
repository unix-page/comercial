// ==UserScript==
// @name         Bluesoft • Verificador SEFAZ Independente
// @namespace    clncentral/bluesoft-sefaz-independente
// @version      1.4.0
// @description  Verificação SEFAZ no menu e acesso direto, leitura dos logs da grade, cache local e fila exclusiva; zero Firebase.
// @match        https://erp.bluesoft.com.br/flex/*
// @run-at       document-idle
// @grant        none
// ==/UserScript==

(() => {
  'use strict';
  // v1.4: localiza a tela real inclusive em frames do menu e HTML carregado via AJAX.
  // Não acessa frames de outra origem. A proteção por documento evita duplicação.
  const host = window;
  const CHAVE_INSTANCIA = '__CLN_SEFAZ_INDEPENDENTE_V14__';
  function tela(document) {
    const form = [...document.querySelectorAll('form#formIndex')].find(f =>
      f.querySelector('[name="filtroDeStatusDaNotaFiscal"]') &&
      f.querySelector('[name="tipoStatusArquivoKey"]') &&
      f.querySelector('[name="tipoArquivoNfeKey"]') &&
      f.querySelector('#reportUrlConsultaProcessamentoNfe'));
    const resultado = document.querySelector('#resultado');
    return form && resultado ? {form, resultado} : null;
  }
  function detectar(win, vistos = new Set()) {
    try {
      if (vistos.has(win)) return;
      vistos.add(win);
      const doc = win.document;
      if (doc.body && doc.head && tela(doc) && !doc[CHAVE_INSTANCIA]) {
        doc[CHAVE_INSTANCIA] = true;
        try { iniciar(win, doc); }
        catch (erro) { console.warn('[SEFAZ independente] Falha na inicialização:', erro); }
      }
      for (const frame of doc.querySelectorAll('iframe, frame')) {
        if (frame.contentWindow) detectar(frame.contentWindow, vistos);
      }
    } catch (_) { /* frame indisponível ou de outra origem */ }
  }
  if (host.document.__CLN_SEFAZ_DETECTOR_V14__) return;
  host.document.__CLN_SEFAZ_DETECTOR_V14__ = true;
  detectar(host);
  host.setInterval(() => detectar(host), 1200);

  function iniciar(window, document) {
  // APIs do documento real, não da janela do menu que o encontrou.
  const {localStorage, performance, Element, Event, MutationObserver, AbortController, URL} = window;
  const fetch = window.fetch.bind(window);
  const setTimeout = window.setTimeout.bind(window);
  const clearTimeout = window.clearTimeout.bind(window);
  const setInterval = window.setInterval.bind(window);
  const getComputedStyle = window.getComputedStyle.bind(window);
  // Proteção também contra execução simultânea com a versão antiga.
  if (window.__CLN_SEFAZ_INDEPENDENTE_V1__) return;
  window.__CLN_SEFAZ_INDEPENDENTE_V1__ = true;
  let telaAnterior = null;
  function telaAtiva() {
    const atual = tela(document);
    if (!atual || !visivelNoResultado(atual.form) || !visivelNoResultado(atual.resultado)) return null;
    try {
      for (let w = window; w !== w.parent; w = w.parent) {
        const frame = w.frameElement;
        if (!frame || !frame.getClientRects().length) return null;
        for (let el = frame; el; el = el.parentElement) {
          const css = el.ownerDocument.defaultView.getComputedStyle(el);
          if (css.display === 'none' || css.visibility === 'hidden') return null;
        }
      }
    } catch (_) { return null; }
    return atual;
  }

  const PREF_KEY = 'cln:sefaz-independente:auto:v1';
  const PERFIL_KEY = 'cln:sefaz-independente:modo-rapido:v1';
  const CACHE_KEY = 'cln:sefaz-independente:resultados:v1';
  const CANCELADO = 'C', INCONCLUSIVO = 'I';
  const TTL_CANCELADO = 365 * 24 * 3600e3;
  const TTL_INCONCLUSIVO = 12 * 3600e3;
  const CACHE_MAX = 12000;
  const TIMEOUT_MS = 23000; // respostas reais em ~13 s; margem para notas mais lentas
  const ESPERA_ENTRE_CONSULTAS = 220; // evita disparar requisições num único instante
  const MAX_SIMULTANEAS = 3; // modo moderado limita a 2
  const ESTILO_ID = 'cln-sefaz-isolado-estilo';
  const BOTAO_ID = 'cln-sefaz-isolado-toggle';

  const estado = {
    ligado: localStorage.getItem(PREF_KEY) === '1',
    rapido: localStorage.getItem(PERFIL_KEY) !== '0',
    cache: new Map(),
    descobertas: new Map(),
    falhasTemporarias: new Map(),
    emConsulta: new Map(),
    geracao: 0,
    ativaNf: '',
    totalRodape: null,
    ultimaLeituraTotalEm: 0,
    ultimoTotalLido: null,
    consultaEm: 0,
    filtrosEmTransicaoAte: 0,
    buscaAguardada: null,
    ultimoHumano: Date.now(),
    ultimoScrollAutomatico: 0,
    cursor: { elemento: null, posicao: 0 },
    rolando: false,
    sessao: 0,
    erros: 0,
    ciclo: 0,
    primeiraBusca: true,
    linhasDoCiclo: new Map(),
    ultimoInicio: 0,
    duracoes: [],
    temposServidor: [],
    temposCorpo: [],
    totalIniciadas: 0,
    totalConcluidas: 0,
    tentativas: new Set(),
    concluidas: new Set(),
    falhadas: new Set(),
    recuoAte: 0,
    respostasLimitadas: 0
  };

  function normal(texto) {
    return String(texto || '').normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
  }

  function carregarCache() {
    try {
      const salvo = JSON.parse(localStorage.getItem(CACHE_KEY) || 'null');
      if (salvo?.v !== 1 || !Array.isArray(salvo.r)) return;
      const agora = Date.now();
      for (const item of salvo.r) {
        if (!Array.isArray(item) || item.length !== 3) continue;
        const [nf, valor, quando] = item;
        if (!/^\d+$/.test(nf) || ![CANCELADO, INCONCLUSIVO].includes(valor)) continue;
        const ttl = valor === CANCELADO ? TTL_CANCELADO : TTL_INCONCLUSIVO;
        if (agora - Number(quando) < ttl && Number(quando) <= agora) {
          estado.cache.set(nf, [valor, Number(quando)]);
        }
      }
    } catch (erro) { console.warn('[SEFAZ independente] Cache antigo inválido:', erro); }
  }

  let salvarTimer = null;
  function persistirCache(imediato = false) {
    if (salvarTimer) clearTimeout(salvarTimer);
    salvarTimer = setTimeout(() => {
      salvarTimer = null;
      try {
        const agora = Date.now();
        let entradas = [...estado.cache].filter(([_, [v,t]]) =>
          agora - t < (v === CANCELADO ? TTL_CANCELADO : TTL_INCONCLUSIVO));
        if (entradas.length > CACHE_MAX) {
          entradas.sort((a,b) => b[1][1] - a[1][1]);
          entradas = entradas.slice(0, CACHE_MAX);
          estado.cache = new Map(entradas);
        }
        // Formato enxuto: cada NF guarda apenas [nfKey, C/I, horário].
        localStorage.setItem(CACHE_KEY, JSON.stringify({v:1,r:entradas.map(([nf,[v,t]])=>[nf,v,t])}));
      } catch (erro) {
        console.warn('[SEFAZ independente] Sem espaço para cache local:', erro);
      }
    }, imediato ? 0 : 850);
  }

  function cacheValido(nf) {
    const item = estado.cache.get(nf);
    if (!item) return '';
    const [valor, horario] = item;
    const ttl = valor === CANCELADO ? TTL_CANCELADO : TTL_INCONCLUSIVO;
    return (Date.now() - horario < ttl) ? valor : '';
  }

  function salvarEstado(nf, resultado) {
    if (!/^\d+$/.test(nf)) return;
    // Confirmação positiva nunca é substituída por resposta inconclusiva.
    if (resultado !== CANCELADO && cacheValido(nf) === CANCELADO) return;
    estado.cache.set(nf, [resultado, Date.now()]);
    persistirCache(resultado === CANCELADO);
    const tr = estado.linhasDoCiclo.get(nf);
    if (tr?.isConnected) tr.classList.toggle('cln-sefaz-isolado-cancelada', resultado === CANCELADO);
  }

  function visivelNoResultado(elemento) {
    if (!elemento?.isConnected || !elemento.getClientRects().length) return false;
    for (let el = elemento; el && el !== document.body; el = el.parentElement) {
      const css = getComputedStyle(el);
      if (css.display === 'none' || css.visibility === 'hidden') return false;
    }
    return true;
  }

  function limiteSimultaneo() {
    return estado.rapido ? MAX_SIMULTANEAS : 2;
  }

  function linhasAtuais() {
    const mapa = new Map();
    // Usa somente o DOM do resultado ATUAL, não uma lista acumulada de pesquisas passadas.
    const resultado = tela(document)?.resultado;
    if (!resultado) return mapa;
    for (const campo of resultado.querySelectorAll(
      'tr input[type="hidden"][name^="notaFiscalKey"], tr input[type="hidden"][id^="notaFiscalKey"]')) {
      const tr = campo.closest('tr');
      const nf = String(campo.value || '').trim();
      if (!tr || !/^\d+$/.test(nf) || !visivelNoResultado(tr)) continue;
      if (!tr.querySelector('td.linkNotaFiscal, .coluna-remetente, .coluna-cpf-cnpj')) continue;
      mapa.set(nf, tr);
    }
    return mapa;
  }

  // Fonte de verdade do tamanho da pesquisa: rodapé da Bluesoft.
  // A tabela pode preservar dezenas de linhas antigas no HTML após um novo Buscar.
  function totalDeArquivos() {
    if (Date.now() - estado.ultimaLeituraTotalEm < 900) return estado.ultimoTotalLido;
    estado.ultimaLeituraTotalEm = Date.now();
    // innerText descarta rodapés antigos ocultos; não misturar resultados anteriores.
    const texto = tela(document)?.resultado.innerText || '';
    const achados = [...texto.matchAll(/([\d.,]+)\s*Arquivo\(s\)\s*Encontrado\(s\)/gi)];
    if (!achados.length) return estado.ultimoTotalLido = null;
    const bruto = achados[achados.length-1][1].replace(/\D/g,'');
    return estado.ultimoTotalLido = bruto ? Number(bruto) : null;
  }

  // Descarta SOMENTE a fila de tela, sem apagar os resultados históricos do navegador.
  function descartarFilaDaPesquisa() {
    estado.geracao++;
    for (const controller of estado.emConsulta.values()) controller.abort();
    estado.emConsulta.clear();
    estado.descobertas.clear();
    estado.falhasTemporarias.clear();
    estado.cursor = {elemento:null,posicao:0};
    estado.ultimoScrollAutomatico = Date.now();
    estado.consultaEm = 0;
    estado.sessao = 0;
    estado.erros = 0;
    estado.linhasDoCiclo.clear();
    estado.ultimoInicio = 0;
    estado.duracoes = [];
    estado.temposServidor = [];
    estado.temposCorpo = [];
    estado.totalIniciadas = 0;
    estado.totalConcluidas = 0;
    estado.tentativas.clear();
    estado.concluidas.clear();
    estado.falhadas.clear();
    estado.recuoAte = 0;
    estado.respostasLimitadas = 0;
    if (bombaTimer) { clearTimeout(bombaTimer); bombaTimer = null; }
  }

  function observarTotalDaPesquisa() {
    const total = totalDeArquivos();
    if (total === null) return;
    if (estado.totalRodape !== null && total !== estado.totalRodape) {
      descartarFilaDaPesquisa();
      estado.buscaAguardada = null;
    }
    estado.totalRodape = total;
  }

  function sinalCancelamentoNaLinha(tr) {
    if (!tr) return false;
    return Array.from(tr.querySelectorAll('td.colunaDeStatus img[title], td.colunaDeStatus img[alt]'))
      .some(img => normal(`${img.getAttribute('title') || ''} ${img.getAttribute('alt') || ''}`)
        .includes('cancelada pelo emitente na sefaz'));
  }

  // O log é vinculado ao ID do arquivo na grade, não ao nfKey interno.
  // Não examinar mensagens de outras notas ou o HTML inteiro da listagem.
  function sinalCancelamentoNoLog(tr) {
    const id = String(tr?.id || '');
    if (!/^\d+$/.test(id)) return false;
    const log = tr.nextElementSibling;
    if (!log || log.id !== `log_${id}` || !log.classList.contains('logs')) return false;
    return [...log.querySelectorAll('li')].some(li =>
      evidenciasNoHtml(`${li.getAttribute('title') || ''} ${li.textContent || ''}`).confirmada);
  }

  function estilos() {
    if (document.getElementById(ESTILO_ID)) return;
    const css = document.createElement('style');
    css.id = ESTILO_ID;
    css.textContent = `
      #${BOTAO_ID} { margin-left:4px; padding:1px 4px; height:17px;
        border:1px solid #b9c3ca; border-radius:4px; background:#fff; color:#475569;
        font:700 9px/13px Arial,sans-serif; cursor:pointer; vertical-align:middle; }
      #${BOTAO_ID}.ligado { color:#166534; background:#dcfce7; border-color:#86efac; }
      tr.cln-sefaz-isolado-cancelada td.colunaDeStatus::after { content:'✕'; display:inline-block;
        margin-left:3px; padding:0 3px; border-radius:4px; border:1px solid #fecaca;
        background:#fee2e2; color:#991b1b; font:800 11px/16px Arial,sans-serif;
        vertical-align:middle; }
    `;
    document.head.appendChild(css);
  }

  function garantirCabecalho() {
    const seletores = [
      '.scrollGrid.headerTable th[title="Status de processamento do XML"]',
      '.scrollGrid.headerTable th[title*="Status"]',
      'thead th[title="Status de processamento do XML"]'
    ];
    let candidato = null;
    for (const seletor of seletores) {
      candidato = [...(tela(document)?.resultado.querySelectorAll(seletor) || [])].find(visivelNoResultado);
      if (candidato) break;
    }
    if (!candidato) return null;
    let btn = document.getElementById(BOTAO_ID);
    if (!btn) {
      btn = document.createElement('button');
      btn.id = BOTAO_ID;
      btn.type = 'button';
      btn.textContent = 'C?';
      btn.addEventListener('click', evento => {
        evento.preventDefault(); evento.stopPropagation();
        if (evento.ctrlKey || evento.metaKey) {
          // Atalho para reduzir carga quando os compradores precisarem de prioridade.
          estado.rapido = !estado.rapido;
          localStorage.setItem(PERFIL_KEY, estado.rapido ? '1' : '0');
          atualizarCabecalho();
          if (estado.ligado) agendarBomba(40);
          return;
        }
        if (evento.shiftKey) {
          // Uma ação explícita de rechecagem SEM criar outro botão na grade.
          const linhas = linhasAtuais();
          for (const nf of linhas.keys()) {
            if (cacheValido(nf) === INCONCLUSIVO) estado.cache.delete(nf);
          }
          persistirCache();
          atualizarCabecalho();
          if (estado.ligado) agendarVarredura(40);
          return;
        }
        estado.ligado = !estado.ligado;
        localStorage.setItem(PREF_KEY, estado.ligado ? '1' : '0');
        if (!estado.ligado) {
          estado.geracao++;
          for (const ctrl of estado.emConsulta.values()) ctrl.abort();
          estado.emConsulta.clear();
        }
        if (estado.ligado) estado.consultaEm = 0;
        atualizarCabecalho();
        if (estado.ligado) { agendarVarredura(40); agendarBomba(80); }
      });
    }
    if (btn.parentElement !== candidato) candidato.appendChild(btn);
    return btn;
  }

  function mediaSegundos(valores) {
    if (!valores.length) return '—';
    return (valores.reduce((a,b)=>a+b,0)/valores.length/1000).toFixed(1)+' s';
  }

  function atualizarCabecalho() {
    const btn = garantirCabecalho();
    if (!btn) return;
    btn.classList.toggle('ligado', estado.ligado);
    btn.setAttribute('aria-pressed', String(estado.ligado));
    let confirmadas = 0, inconclusivas = 0, pendentes = 0, atuaisProcessadas = 0;
    for (const nf of estado.descobertas.keys()) {
      const v = cacheValido(nf);
      if (v === CANCELADO) confirmadas++;
      else if (v === INCONCLUSIVO) inconclusivas++;
      else pendentes++;
      if (estado.concluidas.has(nf)) atuaisProcessadas++;
    }
    const total = estado.descobertas.size;
    const ativo = [...estado.emConsulta.keys()].filter(nf => estado.descobertas.has(nf)).length;
    const concluiu = total > 0 && pendentes === 0 && ativo === 0;
    const situacao = !estado.ligado ? 'Pausado' : ativo ? `Consultando (${ativo})` :
      concluiu ? 'Concluído' : Date.now()<estado.recuoAte ? 'Aguardando limite da Bluesoft' :
      pendentes ? 'Na fila' : 'Aguardando novas notas';
    const falhasAtuais = [...estado.falhadas].filter(nf=>estado.descobertas.has(nf)).length;
    const referencia = estado.totalRodape === null ? '' : ` de ${estado.totalRodape} resultado(s) do ERP`;
    btn.title = `${estado.ligado ? 'LIGADO' : 'DESLIGADO'} • SEFAZ independente • ${estado.rapido ? 'RÁPIDO: 3' : 'MODERADO: 2'} consultas simultâneas.\n` +
      `${total} NF(s) descobertas${referencia} • ${confirmadas} cancelada(s) • ${inconclusivas} inconclusiva(s) • ${pendentes} pendente(s).\n` +
      `${situacao} • ${atuaisProcessadas}/${total} verificadas nesta abertura ou busca (cache reaproveitado).\n` +
      `Requisições iniciadas: ${estado.totalIniciadas}; concluídas: ${estado.totalConcluidas}; falhas: ${falhasAtuais}.\n` +
      `Tempo médio (últimas ${estado.duracoes.length}): total ${mediaSegundos(estado.duracoes)}, servidor ${mediaSegundos(estado.temposServidor)}, download ${mediaSegundos(estado.temposCorpo)}.\n` +
      `Clique: ligar/desligar. Ctrl+clique: alternar rápido/moderado. Shift+clique: reconsultar inconclusivas.\n` +
      `Sem Firebase. Inconclusivo NÃO significa não cancelada.`;
    btn.dataset.estado = situacao;
    btn.dataset.progresso = `${total-pendentes}/${total}`;
  }

  function pintarLinhas(linhas = linhasAtuais()) {
    for (const [nf,tr] of linhas) {
      tr.classList.toggle('cln-sefaz-isolado-cancelada', cacheValido(nf) === CANCELADO);
    }
  }

  function guardarDescobertas(linhas) {
    estado.linhasDoCiclo = linhas;
    for (const [nf, tr] of linhas) {
      // A lista pode estar virtualizada; o total do ERP limita as notas distintas.
      if (!estado.descobertas.has(nf) && estado.descobertas.size < 5000 &&
          (estado.totalRodape === null || estado.descobertas.size < estado.totalRodape)) {
        estado.descobertas.set(nf, true);
      }
      if (cacheValido(nf) !== CANCELADO && (sinalCancelamentoNaLinha(tr) || sinalCancelamentoNoLog(tr)))
        salvarEstado(nf, CANCELADO);
    }
    pintarLinhas(linhas);
  }

  function evidenciasNoHtml(html) {
    const texto = normal(String(html || ''));
    // HTML da Bluesoft pode conter a mensagem em <script> e não em texto visível.
    const homologado = /cancelamento\s+de\s+nf[\s.\-]*e\s+homologado/.test(texto);
    const impedida = /nao\s+pode\s+ser\s+recebida[\s\S]{0,280}cancelada\s+na\s+sefaz/.test(texto);
    const icone = /(?:title|alt)\s*=\s*["'][^"']*cancelada\s+pelo\s+emitente\s+na\s+sefaz/i.test(texto);
    return {confirmada: (homologado && impedida) || icone, homologado, impedida, icone};
  }

  function registrarTempo(vetor, tempo) {
    vetor.push(tempo);
    if (vetor.length > 15) vetor.shift();
  }

  async function consultarDetalhe(nf) {
    if (!telaAtiva() || !estado.ligado || estado.emConsulta.has(nf) || estado.emConsulta.size >= limiteSimultaneo()) return;
    const geracao = estado.geracao;
    const controller = new AbortController();
    const iniciouEm = performance.now();
    estado.emConsulta.set(nf, controller);
    estado.ultimoInicio = Date.now();
    estado.totalIniciadas++;
    estado.tentativas.add(nf);
    const timeout = setTimeout(() => controller.abort(), TIMEOUT_MS);
    atualizarCabecalho();
    try {
      const url = `/flex/comercial/recebimentoMercadorias/prosseguirComRecebimento.action?nfKey=${encodeURIComponent(nf)}`;
      const resposta = await fetch(url, {
        method:'GET', credentials:'same-origin', redirect:'follow', cache:'no-store',
        headers:{Accept:'text/html,application/xhtml+xml'}, signal:controller.signal
      });
      const recebeuCabecalhosEm = performance.now();
      if (!resposta.ok) {
        if (geracao === estado.geracao) {
          estado.falhasTemporarias.set(nf, Date.now() + (resposta.status === 429 ? 10*60e3 : 4*60e3));
          estado.falhadas.add(nf);
          estado.erros++;
          if ([429,502,503,504].includes(resposta.status)) {
            // Não insistir com três requisições quando o servidor pede alívio.
            estado.recuoAte = Date.now() + (resposta.status === 429 ? 30e3 : 10e3);
            estado.respostasLimitadas++;
            console.warn('[SEFAZ independente] Bluesoft limitando consultas', resposta.status);
          }
        }
        return;
      }
      const html = await resposta.text();
      const recebeuCorpoEm = performance.now();
      if (!telaAtiva() || !estado.ligado || geracao !== estado.geracao || controller.signal.aborted) return;
      const destino = new URL(resposta.url || url, 'https://erp.bluesoft.com.br');
      const login = /login|autenticacao|signin/i.test(destino.pathname) ||
        (html.length < 15000 && /<input[^>]+type=["']password["']/i.test(html));
      if (login) {
        estado.falhasTemporarias.set(nf, Date.now() + 4 * 60e3);
        estado.falhadas.add(nf);
        return;
      }
      const prova = evidenciasNoHtml(html);
      salvarEstado(nf, prova.confirmada ? CANCELADO : INCONCLUSIVO);
      estado.sessao++;
      estado.concluidas.add(nf);
      estado.falhadas.delete(nf);
      estado.totalConcluidas++;
      registrarTempo(estado.duracoes, recebeuCorpoEm-iniciouEm);
      registrarTempo(estado.temposServidor, recebeuCabecalhosEm-iniciouEm);
      registrarTempo(estado.temposCorpo, recebeuCorpoEm-recebeuCabecalhosEm);
    } catch (erro) {
      if (geracao === estado.geracao) {
        estado.erros++;
        estado.falhadas.add(nf);
        if (erro?.name !== 'AbortError') console.warn('[SEFAZ independente] Falha consultando NF', nf, erro);
        estado.falhasTemporarias.set(nf, Date.now() + 2 * 60e3);
      }
    } finally {
      clearTimeout(timeout);
      if (estado.emConsulta.get(nf) === controller) estado.emConsulta.delete(nf);
      atualizarCabecalho();
      if (estado.ligado && geracao === estado.geracao) agendarBomba(ESPERA_ENTRE_CONSULTAS);
    }
  }

  function proximaNf() {
    for (const nf of estado.descobertas.keys()) {
      if (estado.emConsulta.has(nf)) continue;
      if (cacheValido(nf)) continue;
      if ((estado.falhasTemporarias.get(nf) || 0) > Date.now()) continue;
      return nf;
    }
    return '';
  }

  // Fila rápida: inicia duas consultas assim que existem notas disponíveis.
  // A varredura do DOM serve APENAS para descobrir novas linhas.
  let bombaTimer = null;
  function agendarBomba(ms = 0) {
    if (bombaTimer || !estado.ligado) return;
    bombaTimer = setTimeout(() => { bombaTimer = null; despacharBomba(); }, ms);
  }
  function despacharBomba() {
    if (!telaAtiva() || !estado.ligado || modalAberta() || estado.buscaAguardada) return;
    if (estado.emConsulta.size >= limiteSimultaneo()) return;
    if (Date.now() < estado.recuoAte) { agendarBomba(Math.max(500, estado.recuoAte-Date.now())); return; }
    const aguardar = ESPERA_ENTRE_CONSULTAS - (Date.now() - estado.ultimoInicio);
    if (aguardar > 0) { agendarBomba(aguardar); return; }
    const nf = proximaNf();
    if (!nf) return;
    consultarDetalhe(nf); // síncrono até registrar a NF em emConsulta
    if (estado.emConsulta.size < limiteSimultaneo()) agendarBomba(ESPERA_ENTRE_CONSULTAS);
  }

  function usuarioInteragindo() { return Date.now() - estado.ultimoHumano < 9000; }
  function modalAberta() {
    return !!document.querySelector('#modal-manifestacao.show, #modal-manifestacao.in, .modal.show, .modal.in');
  }

  function encontrarRolagem(linhas) {
    const primeira = linhas.values().next().value;
    if (!primeira) return null;
    let sc = primeira.parentElement;
    while (sc && sc !== document.body) {
      const st = getComputedStyle(sc);
      if (/(auto|scroll)/.test(st.overflowY) && sc.scrollHeight > sc.clientHeight + 100) return sc;
      sc = sc.parentElement;
    }
    const pagina = document.scrollingElement || document.documentElement;
    return pagina.scrollHeight > pagina.clientHeight + 100 ? pagina : null;
  }

  async function descobrirRolando(linhas) {
    if (!telaAtiva() || !estado.ligado || estado.rolando || usuarioInteragindo() || modalAberta()) return;
    if (Date.now() - estado.ultimoScrollAutomatico < 5000) return;
    if (estado.descobertas.size >= 5000) return;
    const sc = encontrarRolagem(linhas);
    if (!sc) return;
    estado.ultimoScrollAutomatico = Date.now();
    const max = sc.scrollHeight - sc.clientHeight;
    if (max <= 0) return;
    const pos = estado.cursor.elemento === sc ? estado.cursor.posicao : 0;
    let proxima = Math.min(max, pos + Math.max(120, Math.floor(sc.clientHeight * .78)));
    if (proxima <= pos) { // chegou ao final da grade; não fica voltando infinitamente.
      estado.ultimoScrollAutomatico = Date.now() + 60000;
      return;
    }
    estado.cursor = {elemento:sc, posicao:proxima};
    estado.rolando = true;
    const original = sc.scrollTop;
    const humanoAntes = estado.ultimoHumano;
    const geracao = estado.geracao;
    try {
      sc.scrollTop = proxima;
      sc.dispatchEvent(new Event('scroll',{bubbles:true}));
      await new Promise(resolve => setTimeout(resolve, 550));
      if (telaAtiva() && geracao === estado.geracao) guardarDescobertas(linhasAtuais());
    } finally {
      if (estado.ultimoHumano === humanoAntes) sc.scrollTop = original;
      estado.rolando = false;
    }
  }

  let agendado = null;
  function agendarVarredura(ms = 260) {
    if (agendado) return;
    agendado = setTimeout(() => { agendado = null; ciclo().catch(e => console.warn('[SEFAZ independente]',e)); }, ms);
  }

  async function ciclo() {
    if (estado.ciclo) return;
    estado.ciclo = 1;
    try {
      const atual = telaAtiva();
      if (!atual) {
        if (telaAnterior) {
          descartarFilaDaPesquisa();
          estado.buscaAguardada = null;
          estado.totalRodape = null;
          estado.ultimaLeituraTotalEm = 0;
          telaAnterior = null;
        }
        return;
      }
      if (!telaAnterior || telaAnterior.form !== atual.form || telaAnterior.resultado !== atual.resultado) {
        descartarFilaDaPesquisa();
        estado.buscaAguardada = null;
        estado.totalRodape = null;
        estado.ultimaLeituraTotalEm = 0;
        carregarCache();
        telaAnterior = atual;
      }
      garantirCabecalho();
      observarTotalDaPesquisa();
      const linhas = linhasAtuais();
      const aguardando = estado.buscaAguardada;
      if (aguardando) {
        const atual = [...linhas.keys()].sort().join(',');
        if (atual === aguardando.assinatura && Date.now() < aguardando.ate) {
          atualizarCabecalho(); return;
        }
        estado.buscaAguardada = null;
        // O novo resultado substituiu a tabela anterior. Descartar linhas vistas
        // durante a transição antes de liberar qualquer consulta.
        estado.descobertas.clear();
      }
      if (estado.totalRodape !== null && linhas.size > estado.totalRodape) {
        // Rodapé novo, tabela antiga: aguardar substituição da grade.
        atualizarCabecalho();
        return;
      }
      guardarDescobertas(linhas);
      atualizarCabecalho();
      if (!estado.ligado || modalAberta()) return;
      agendarBomba(0);
      if (!usuarioInteragindo() && linhas.size) descobrirRolando(linhas);
    } finally { estado.ciclo = 0; }
  }

  function novaPesquisa() {
    const assinatura = [...linhasAtuais().keys()].sort().join(',');
    descartarFilaDaPesquisa();
    estado.buscaAguardada = {assinatura, ate:Date.now()+4200};
    estado.totalRodape = null; // próximo rodapé valerá apenas para a nova pesquisa.
    estado.ultimaLeituraTotalEm = 0;
    atualizarCabecalho();
    agendarVarredura(450);
  }

  function observar() {
    document.addEventListener('click', evento => {
      const el = evento.target?.closest?.('button, input[type="submit"], input[type="button"], a');
      const atual = telaAtiva();
      if (!el || el.id === BOTAO_ID || !atual || !atual.form.contains(el)) return;
      const titulo = normal([
        el.textContent, el.value, el.getAttribute('title'),
        el.getAttribute('aria-label')
      ].filter(Boolean).join(' '));
      if (/\b(buscar|pesquisar)\b/.test(titulo)) novaPesquisa();
    }, true);
    // Enter no formulário de filtros também inicia uma nova pesquisa.
    document.addEventListener('submit', evento => {
      const atual = telaAtiva();
      if (!atual || evento.target !== atual.form) return;
      novaPesquisa();
    }, true);
    for (const tipo of ['pointerdown','wheel','keydown','touchstart']) {
      document.addEventListener(tipo, () => {estado.ultimoHumano=Date.now();}, {capture:true,passive:tipo!=='keydown'});
    }
    const obs = new MutationObserver(mudancas => {
      if (mudancas.some(m => [...m.addedNodes].some(n => n instanceof Element &&
        (n.matches?.('tr, tbody, table, .scrollGrid') || n.querySelector?.('tr input[name^="notaFiscalKey"]'))))) {
        agendarVarredura(420);
      }
    });
    obs.observe(document.body, {childList:true,subtree:true});
    setInterval(() => agendarVarredura(20), 3200);
  }

  carregarCache();
  estilos();
  observar();
  agendarVarredura(200);
  // NÃO chama Firebase, não depende de eventos dos compradores e não cria C? nas linhas.
  } // iniciar
})();
