// Comercial • Pausa temporária • Publicar como comercial.teste.js
// Substitui todo o aplicativo. Para retomar, restaure a versão anterior no mesmo arquivo.
(function () {
  'use strict';

  const TITULO = 'Pausa temporária';
  const TEXTO = 'Até segunda ordem, não é preciso anotar as divergências comerciais.';
  const DURACAO_MS = 15000;
  const ID = 'comercial-v2-modal'; // Identificador exigido pelo loader 3.0.0.

  if (window.__COMERCIAL_APP_RUNNING__ || document.getElementById(ID)) return;

  // O loader verifica a existência deste elemento. O aviso começa vazio, sem botão flutuante.
  const host = document.createElement('div');
  host.id = ID;
  host.dataset.modo = 'pausa';
  host.lang = 'pt-BR';
  host.style.cssText = [
    'all:initial', 'position:fixed', 'top:18px', 'right:min(18px,4vw)',
    'width:min(392px,92vw)', 'z-index:2147483646', 'display:block',
    'pointer-events:none'
  ].join(';');
  const raiz = host.attachShadow({ mode: 'open' });
  const caixa = document.createElement('div');
  caixa.style.cssText = [
    'display:flex', 'align-items:flex-start', 'gap:12px', 'padding:16px 12px 17px 16px',
    'background:#fff', 'border:1px solid #e2e8f0', 'border-radius:16px',
    'box-shadow:0 10px 35px #0f172a20,0 2px 5px #0f172a0a',
    'font:14px/1.45 system-ui,sans-serif', 'color:#425269', 'pointer-events:auto',
    'position:relative', 'overflow:hidden'
  ].join(';');

  function icone(d, tamanho, largura) {
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('width', tamanho);
    svg.setAttribute('height', tamanho);
    svg.setAttribute('aria-hidden', 'true');
    const linha = document.createElementNS(ns, 'path');
    linha.setAttribute('d', d);
    linha.setAttribute('stroke', 'currentColor');
    linha.setAttribute('stroke-width', largura);
    linha.setAttribute('stroke-linecap', 'round');
    svg.append(linha);
    return svg;
  }

  const selo = document.createElement('div');
  selo.style.cssText = 'display:grid;place-items:center;flex:none;width:36px;height:36px;border-radius:50%;background:#fff1cd;color:#a45508';
  selo.append(icone('M8 6v12 M16 6v12', 22, 4));
  const mensagem = document.createElement('div');
  mensagem.setAttribute('role', 'status');
  mensagem.setAttribute('aria-atomic', 'true');
  const titulo = document.createElement('strong');
  titulo.style.cssText = 'display:block;color:#162538;font-size:16px;line-height:1.3;margin:0 0 4px;font-weight:700';
  titulo.textContent = TITULO;
  const fechar = document.createElement('button');
  fechar.type = 'button';
  fechar.setAttribute('aria-label', 'Fechar aviso');
  fechar.style.cssText = 'display:grid;place-items:center;flex:none;width:30px;height:30px;padding:0;border:0;border-radius:9px;background:#f1f5f9;color:#51627a;cursor:pointer;outline-offset:2px';
  fechar.append(icone('M6 6l12 12 M18 6L6 18', 16, 2));
  const barra = document.createElement('div');
  barra.style.cssText = 'position:absolute;bottom:0;left:0;right:0;height:3px;background:#e59a27;transform-origin:left';
  caixa.append(selo, mensagem, fechar, barra);
  (document.body || document.documentElement).append(host);

  const reduzir = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  barra.hidden = reduzir;
  let restante, inicio, progresso;
  let timer = null;
  let sobre = false;

  let origem;
  function exibir(botao) {
    if (caixa.isConnected) return;
    restante = DURACAO_MS;
    sobre = false;
    origem = botao;
    raiz.append(caixa);
    mensagem.replaceChildren(titulo, TEXTO);
    // Se a nota estiver no canto superior direito, deixar o ícone livre.
    host.style.top = '18px';
    host.style.bottom = 'auto';
    const alvo = botao?.getBoundingClientRect();
    const aviso = caixa.getBoundingClientRect();
    if (alvo && alvo.right > aviso.left && alvo.top < aviso.bottom &&
        alvo.bottom > aviso.top && alvo.bottom + aviso.height + 18 < innerHeight) {
      host.style.top = 'auto';
      host.style.bottom = '18px';
    }
    if (!reduzir) {
      caixa.animate([{opacity:0, transform:'translateX(22px)'}, {opacity:1, transform:'none'}],
        {duration:250, easing:'ease-out'});
    }
    document.addEventListener('visibilitychange', atualizar);
    atualizar();
  }

  function encerrar() {
    if (!caixa.isConnected) return;
    const devolverFoco = raiz.activeElement === fechar;
    document.removeEventListener('visibilitychange', atualizar);
    caixa.remove();

    clearTimeout(timer);
    timer = null;
    progresso?.cancel();
    progresso = null;
    if (devolverFoco && origem?.isConnected) origem.focus({preventScroll:true});
    origem = null;
  }

  function atualizar() {
    if (!caixa.isConnected) return;
    const pausar = document.hidden || sobre || raiz.activeElement === fechar;
    if (pausar && timer !== null) {
      clearTimeout(timer);
      timer = null;
      restante = Math.max(0, restante - (performance.now() - inicio));
      progresso?.pause();
    } else if (!pausar && timer === null) {
      inicio = performance.now();
      timer = setTimeout(encerrar, restante);
      if (!reduzir) {
        if (progresso) progresso.play();
        else progresso = barra.animate([{transform:'scaleX(1)'}, {transform:'scaleX(0)'}],
          {duration:DURACAO_MS, fill:'forwards'});
      }
    }
  }
  fechar.addEventListener('click', encerrar);
  fechar.addEventListener('focus', atualizar);
  fechar.addEventListener('blur', atualizar);
  caixa.addEventListener('mouseenter', () => { sobre = true; atualizar(); });
  caixa.addEventListener('mouseleave', () => { sobre = false; atualizar(); });

  // Posição, aparência e critério da nota conforme o Comercial 2.5.8.
  const ICON = 'https://unix-page.github.io/comercial/comercial.png';
  const onlyDigits = s => String(s ?? '').replace(/\D/g, '');
  const trim = s => String(s ?? '').replace(/\s+/g, ' ').trim();
  const KANBAN_STATUS_ID = '6'; // Xabuia: Em Análise Terceiro.
  const KANBAN_STATUS_LABEL = 'em analise terceiro';
  function parseKey(v) {
    const s = onlyDigits(v);
    if (s.length !== 44 || /^(\d)\1{43}$/.test(s)) return null;
    let sum = 0, mult = 2;
    for (let i = 42; i >= 0; i--) { sum += Number(s[i]) * mult; mult = mult === 9 ? 2 : mult + 1; }
    const rem = sum % 11;
    if (Number(s[43]) !== (rem < 2 ? 0 : 11 - rem)) return null;
    return { chave: s, cnpj: s.slice(6,20), numeroNf: String(Number(s.slice(25,34))), serie: s.slice(22,25) };
  }
  function kanbanColumn(card) {
    return card?.closest?.('ul.list-status-chamados[data-status-id], ul[data-status-id]');
  }
  function isTargetCard(card) {
    const col = kanbanColumn(card);
    const id = trim(col?.getAttribute('data-status-id') || '');
    const desc = trim(col?.getAttribute('data-status-descricao') || '')
      .normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase();
    return id === KANBAN_STATUS_ID || desc.includes(KANBAN_STATUS_LABEL);
  }

  const estilo = document.createElement('style');
  if (document.currentScript?.nonce) estilo.nonce = document.currentScript.nonce;
  estilo.textContent = `
      .comercial-v2-button{width:24px!important;height:24px!important;padding:1px!important;border:1px solid #ec9dc7!important;background:#ffe9f3!important;border-radius:5px!important;display:inline-flex!important;align-items:center!important;justify-content:center!important;vertical-align:middle!important;margin-left:2px!important;cursor:pointer!important}
      .comercial-v2-button:hover{background:#ffd7e7!important;border-color:#d91e74!important}.comercial-v2-button img{width:18px!important;height:18px!important;display:block!important;border-radius:4px!important}
  `;
  (document.head || document.documentElement).append(estilo);
  const CARD = '.chamado-item[data-chamado-id]';
  const BOTAO = '.comercial-v2-button';
  const SIGMA = 'tr[data-sigma-chamado-id] [data-acao="comercial"]';
  const $ = (seletor, el) => el.querySelector(seletor);

  function sincronizar(card) {
    const atual = card.querySelector(BOTAO);
    if (!isTargetCard(card)) { atual?.remove(); return; }
    const text = card.innerText || card.textContent || '';
    const match = text.match(/\b\d{44}\b/) || text.match(/(?:\d[\s.\-]*){44}/);
    const parsed = parseKey(match?.[0]);
    if (!parsed) { atual?.remove(); return; }
    const toolbar=$('.list-toolbar .toolbar-atendente',card)||$('.toolbar-atendente',card)||$('.list-toolbar',card)||card;
    const anchor = $('.btn-anexo',toolbar);
    const button = atual || document.createElement('button');
    if (!atual) {
      button.type = 'button';
      button.className = 'comercial-v2-button';
      button.title = 'Comercial';
      button.setAttribute('aria-label', 'Comercial');
      const icon = document.createElement('img');
      icon.src = ICON;
      icon.alt = 'Comercial';
      button.append(icon);
    }
    if (anchor?.parentElement) {
      if (anchor.previousElementSibling !== button) anchor.insertAdjacentElement('beforebegin',button);
    } else if (button.parentElement !== toolbar) toolbar.append(button);
  }

  // Acompanhar somente os cartões inseridos ou alterados pelo Infradesk.
  const pendentes = new Set();
  let agendado = false;
  function marcar(no) {
    const el = no.nodeType === 1 ? no : no.parentElement;
    if (!el) return;
    const card = el.closest(CARD);
    if (card) pendentes.add(card);
    else el.querySelectorAll(CARD).forEach(c => pendentes.add(c));
  }
  const observer = new MutationObserver(mudancas => {
    for (const m of mudancas) {
      if (m.type === 'childList') {
        const card = m.target.closest?.(CARD);
        if (card) pendentes.add(card);
        else m.addedNodes.forEach(no => { if (no.nodeType === 1) marcar(no); });
      } else if (m.type === 'characterData') {
        const card = m.target.parentElement?.closest(CARD);
        if (card) pendentes.add(card);
      } else marcar(m.target);
    }
    if (!pendentes.size || agendado) return;
    agendado = true;
    requestAnimationFrame(() => {
      agendado = false;
      for (const card of pendentes) if (card.isConnected) sincronizar(card);
      pendentes.clear();
    });
  });
  document.querySelectorAll(CARD).forEach(sincronizar);
  observer.observe(document.body || document.documentElement, {
    subtree:true, childList:true, characterData:true,
    attributeFilter:['data-status-id','data-status-descricao','data-chamado-id']
  });

  // O SIGMA já possui seu próprio ícone. Não criar uma segunda ação na linha.
  function controle(evento) {
    for (const el of evento.composedPath()) {
      if (!(el instanceof Element)) continue;
      if (el.matches(BOTAO) && el.closest(CARD)) return el;
      if (el.matches(SIGMA) && el.closest('.sigma-grade, #sigma-corpo-tabela')) return el;
    }
    return null;
  }
  function ativar(evento) {
    const botao = controle(evento);
    if (!botao) return;
    evento.preventDefault();
    evento.stopImmediatePropagation();
    exibir(botao);
  }
  window.addEventListener('click', ativar, true);
  window.addEventListener('keydown', evento => {
    if (evento.key === 'Escape' && caixa.isConnected) {
      evento.stopImmediatePropagation();
      encerrar();
    } else if (evento.key === 'Enter' || evento.key === ' ') ativar(evento);
  }, true);

  // O loader 3.0.0 confere o identificador da interface e a ponte da grade.
  window.__COMERCIAL_APP_VERSION__ = 'pausa-1.2.0';
  window.__COMERCIAL_APP_PAUSED__ = true;
  window.__COMERCIAL_APP_RUNNING__ = true;
  function abrirNaGrade(input) {
    const row = input instanceof Element ? input.closest('tr[data-sigma-chamado-id]') :
      Array.from(document.querySelectorAll('#sigma-corpo-tabela tr[data-sigma-chamado-id]'))
        .find(tr => tr.dataset.sigmaChamadoId === String(input));
    if (!row) return false;
    exibir(row.querySelector('[data-acao="comercial"]'));
    return true;
  }
  window.__COMERCIAL_SIGMA_BRIDGE__ = {
    version:window.__COMERCIAL_APP_VERSION__, paused:true,
    isReady:() => host.isConnected,
    openChamado:abrirNaGrade, abrir:abrirNaGrade,
    diagnostico:() => ({ app:window.__COMERCIAL_APP_VERSION__, pausa:true,
      modalAberto:false, avisoAberto:caixa.isConnected })
  };
})();
