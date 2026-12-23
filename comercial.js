// Comercial • Pausa temporária • Publicar como comercial.teste.js
// Substitui todo o aplicativo. Para retomar, restaure a versão anterior no mesmo arquivo.
(function () {
  'use strict';

  const TITULO = 'Pausa temporária';
  const TEXTO = 'Até segunda ordem, não é preciso anotar as divergências comerciais.';
  const DURACAO_MS = 15000;
  const ID = 'comercial-v2-modal'; // Identificador exigido pelo loader 3.0.0.

  if (window.__COMERCIAL_APP_RUNNING__ || document.getElementById(ID)) return;

  // O loader verifica a existência deste elemento. Ele mantém o ícone disponível durante a pausa.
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
  const abrir = document.createElement('button');
  abrir.type = 'button';
  abrir.title = 'Divergências comerciais';
  abrir.setAttribute('aria-label', 'Divergências comerciais');
  abrir.setAttribute('aria-expanded', 'false');
  abrir.setAttribute('aria-controls', 'aviso-comercial');
  abrir.style.cssText = [
    'position:relative', 'display:grid', 'place-items:center', 'margin-left:auto',
    'width:38px', 'height:38px', 'border-radius:50%', 'padding:0', 'cursor:pointer',
    'background:white', 'color:#a45508', 'border:1px solid #e2e8f0',
    'box-shadow:0 3px 12px #0f172a22', 'pointer-events:auto', 'outline-offset:3px'
  ].join(';');
  const marca = document.createElement('img');
  marca.alt = '';
  marca.style.cssText = 'width:28px;height:28px;object-fit:contain;border-radius:50%';
  marca.referrerPolicy = 'no-referrer';
  const mini = document.createElement('span');
  mini.style.cssText = 'display:grid;place-items:center;position:absolute;right:-3px;bottom:-2px;background:#ffdf91;border:2px solid white;border-radius:50%;width:14px;height:14px';
  mini.append(icone('M8 6v12 M16 6v12', 12, 4));
  abrir.append(icone('M8 6v12 M16 6v12', 21, 4));
  marca.addEventListener('load', () => abrir.replaceChildren(marca, mini), { once:true });
  marca.src = 'https://unix-page.github.io/comercial/comercial.png';
  caixa.id = 'aviso-comercial';
  caixa.style.marginTop = '10px';
  raiz.append(abrir);
  (document.body || document.documentElement).append(host);


  // Compatibilidade com a checagem de montagem do loader. A grade fica em pausa.
  window.__COMERCIAL_APP_VERSION__ = 'pausa-1.1.0';
  window.__COMERCIAL_APP_PAUSED__ = true;
  window.__COMERCIAL_APP_RUNNING__ = true;
  if (location.pathname.includes('/lista') && !window.__COMERCIAL_SIGMA_BRIDGE__) {
    window.__COMERCIAL_SIGMA_BRIDGE__ = { paused: true, isReady: () => true };
  }

  const reduzir = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  barra.hidden = reduzir;
  let restante, inicio, progresso;
  let timer = null;
  let sobre = false;

  function exibir() {
    if (caixa.isConnected) return;
    restante = DURACAO_MS;
    sobre = false;
    abrir.setAttribute('aria-expanded', 'true');
    raiz.append(caixa);
    mensagem.replaceChildren(titulo, TEXTO);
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
    abrir.setAttribute('aria-expanded', 'false');
    clearTimeout(timer);
    timer = null;
    progresso?.cancel();
    progresso = null;
    if (devolverFoco) abrir.focus({preventScroll:true});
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
  abrir.addEventListener('click', exibir);
  raiz.addEventListener('keydown', (evento) => {
    if (evento.key === 'Escape' && caixa.isConnected) {
      evento.stopPropagation();
      encerrar();
    }
  });
})();
