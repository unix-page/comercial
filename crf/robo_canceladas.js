// ==UserScript==
// @name         Bluesoft • Verificador SEFAZ Independente
// @namespace    clncentral/bluesoft-sefaz-independente
// @version      1.5.1
// @description  Canceladas pela grade 623 e mensagens nativas de recebimento; sempre ativo; zero consultas adicionais.
// @match        https://erp.bluesoft.com.br/flex/*
// @run-at       document-start
// @grant        none
// ==/UserScript==

(() => {
  'use strict';
  const CACHE = 'cln:sefaz-independente:resultados:v1';
  const TTL_C = 365 * 24 * 3600e3, TTL_I = 12 * 3600e3;
  const INSTANCE = '__CLN_CANCELADAS_GRADE_V151__';
  const BOTAO = 'cln-sefaz-isolado-toggle', ESTILO = 'cln-sefaz-isolado-estilo';
  const MARCA = 'cln-sefaz-isolado-cancelada';
  const INPUT = 'input[type="hidden"][name^="notaFiscalKey"], input[type="hidden"][id^="notaFiscalKey"]';
  const normal = s => String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().replace(/\s+/g,' ').trim();
  const idValido = s => /^\d+$/.test(String(s)) && Number(s)>0;
  function tela(doc) {
    const form = [...doc.querySelectorAll('form#formIndex')].find(f => f.querySelector('[name="filtroDeStatusDaNotaFiscal"]') && f.querySelector('[name="tipoStatusArquivoKey"]') && f.querySelector('[name="tipoArquivoNfeKey"]') && f.querySelector('#reportUrlConsultaProcessamentoNfe'));
    const resultado = doc.querySelector('#resultado');
    return form && resultado ? {form,resultado} : null;
  }
  function lerCache(storage, agora=Date.now()) {
    const mapa = new Map();
    try {
      const c=JSON.parse(storage.getItem(CACHE)||'null');
      if(c?.v!==1 || !Array.isArray(c.r)) return mapa;
      for(const r of c.r) {
        if(!Array.isArray(r)||r.length!==3) continue;
        const [id,v,t]=r;
        if(!idValido(id)||!['C','I'].includes(v)||!Number.isFinite(t)||t>agora||agora-t >= (v==='C'?TTL_C:TTL_I)) continue;
        const k=String(id), old=mapa.get(k);
        if(!old || (old[0]!=='C'&&v==='C') || (old[0]===v&&t>old[1])) mapa.set(k,[v,t]);
      }
    } catch(e) { console.warn('[Canceladas grade] Cache indisponível:',e); }
    return mapa;
  }
  function persistirNovas(storage, ids, agora=Date.now()) {
    // Relê antes de gravar: preserva as confirmações de outras telas/abas e o formato CRF.
    const mapa=lerCache(storage,agora); let novas=0;
    for(const id of ids) if(idValido(id)&&mapa.get(String(id))?.[0]!=='C') {mapa.set(String(id),['C',agora]);novas++;}
    if(novas) storage.setItem(CACHE,JSON.stringify({v:1,r:[...mapa].map(([id,[v,t]])=>[id,v,t])}));
    return {mapa,novas};
  }
  function iconeCancelado(el) {
    const label=[el.getAttribute('title'),el.getAttribute('alt')].map(normal);
    const fontes=[el.getAttribute('src'),el.getAttribute('normalicon')];
    return fontes.some(src=>/(?:^|\/)status_nota_fiscal_cancelada\.png(?:[?#]|$)/i.test(String(src||''))) || label.some(t=>/^(?:nota fiscal cancelada|nf-e cancelada|cancelada pelo emitente na sefaz|nota fiscal cancelada pelo emitente na sefaz|nota fiscal fechada\s*[-–]\s*cancelada na sefaz|cancelada na sefaz)(?:[.!])?$/.test(t));
  }
  function logCancelado(tr) {
    const id=String(tr.id||''); if(!idValido(id)) return false;
    const log=tr.nextElementSibling;
    if(!log||log.id!==`log_${id}`||!log.classList.contains('logs')) return false;
    // Exige mensagem positiva explícita na própria nota, não busca palavras soltas.
    const mensagens=[...log.querySelectorAll('li')].map(li=>normal(`${li.getAttribute('title')||''} ${li.textContent||''}`));
    return (mensagens.some(t=>/cancelamento\s+de\s+nf[\s.\-]*e\s+homologado/.test(t))&&mensagens.some(t=>/nao\s+pode\s+ser\s+recebida[\s\S]{0,280}cancelada\s+na\s+sefaz/.test(t))) || [...log.querySelectorAll('img[title],img[alt],img[src]')].some(iconeCancelado);
  }
  function evidencia(tr) {
    return [...tr.querySelectorAll('td.colunaDeStatus img, .iconeNota img')].some(iconeCancelado)||logCancelado(tr);
  }
  function linhas(resultado) {
    const out=new Map();
    for(const campo of resultado.querySelectorAll(INPUT)) {
      const tr=campo.closest('tr'), nf=String(campo.value||'').trim();
      if(!tr||!idValido(nf)||!tr.querySelector('td.linkNotaFiscal, .coluna-remetente, .coluna-cpf-cnpj')) continue;
      // Não ler linhas antigas ocultas por uma tabela/resultado anterior. Logs podem estar recolhidos.
      let oculto=false;
      for(let el=tr;el;el=el.parentElement){const css=el.ownerDocument.defaultView.getComputedStyle(el);if(el.hidden||css.display==='none'||css.visibility==='hidden'){oculto=true;break;}if(el===resultado)break;}
      if(oculto) continue;
      if(!out.has(nf))out.set(nf,[]);out.get(nf).push(tr);
    }
    return out;
  }
  function instalarEstilo(doc) {
    if(!doc.head||doc.getElementById(ESTILO))return;
    const css=doc.createElement('style');css.id=ESTILO;
    css.textContent=`#${BOTAO}{margin-left:4px;padding:1px 4px;height:17px;border:1px solid #86efac;border-radius:4px;background:#dcfce7;color:#166534;font:700 9px/13px Arial,sans-serif;cursor:pointer;vertical-align:middle}tr.${MARCA} td.colunaDeStatus::after{content:'✕';display:inline-block;margin-left:3px;padding:0 3px;border-radius:4px;border:1px solid #fecaca;background:#fee2e2;color:#991b1b;font:800 11px/16px Arial,sans-serif;vertical-align:middle}`;
    doc.head.appendChild(css);
  }
  function painel(doc,resultado,agendar,total,confirmadas,novas,erro) {
    const th=resultado.querySelector('.scrollGrid.headerTable th[title="Status de processamento do XML"], thead th[title="Status de processamento do XML"], .scrollGrid.headerTable th[title*="Status"]');
    if(!th)return;
    let btn=doc.getElementById(BOTAO);
    if(!btn){btn=doc.createElement('button');btn.id=BOTAO;btn.type='button';btn.textContent='C';btn.className='ligado';btn.setAttribute('aria-pressed','true');btn.addEventListener('click',e=>{e.preventDefault();e.stopPropagation();agendar(0);});}
    if(btn.parentElement!==th)th.appendChild(btn);
    const title=`Canceladas: SEMPRE ATIVO • ${total} NF(s) na grade • ${confirmadas} cancelada(s) conhecidas • ${novas} nova(s) neste ciclo.\nSomente HTML da grade e da abertura natural de NF; zero requisições adicionais. Clique para reler a grade localmente.${erro?'\nFalha ao gravar cache: '+erro:''}`;
    if(btn.title!==title)btn.title=title;
  }
  // Somente a abertura natural do recebimento, identificada pela NF da própria URL.
  // Nunca abre outra nota, nunca consulta SEFAZ, nunca interpreta manifestação.
  function nfDaAbertura(href) {
    try {
      const url=new URL(href);
      if(url.origin!=='https://erp.bluesoft.com.br'||url.pathname.replace(/\/{2,}/g,'/')!=='/flex/comercial/recebimentoMercadorias/prosseguirComRecebimento.action')return '';
      const ids=url.searchParams.getAll('nfKey');
      return ids.length===1&&idValido(ids[0])?ids[0]:'';
    }catch(_){return '';}
  }
  function mensagemCancelamentoConfirmado(texto) {
    const t=normal(texto);
    // As duas provas devem constar na MESMA mensagem nativa. Rejeição não é cancelamento.
    if(/consumo indevido|rejeicao\s*:|nao esta autorizada|nao esta cancelada/.test(t))return false;
    return /^a\s+nf[\s.\-]*e\s+nao\s+pode\s+ser\s+recebida\s+(?:porque|pois)\s+(?:ja\s+)?esta\s+cancelada\s+na\s+sefaz[.!]?\s*a\s+resposta\s+da\s+sefaz\s*foi\s*:\s*cancelamento\s+de\s+nf[\s.\-]*e\s+homologado[.!]?$/.test(t);
  }
  function capturarAbertura(win,doc,nf) {
    if(!nf||nfDaAbertura(win.location.href)!==nf)return false;
    if(lerCache(win.localStorage).get(nf)?.[0]==='C')return true;
    const mensagens=doc.querySelectorAll('.errorBox li,.toast-message,.toast-body,.noty_body,.ui-pnotify-text,[role="alert"]');
    if(![...mensagens].some(el=>mensagemCancelamentoConfirmado(el.textContent)))return false;
    try{
      const r=persistirNovas(win.localStorage,[nf]);
      if(r.mapa.get(nf)?.[0]!=='C')return false;
      if(r.novas)console.info('[Canceladas grade] Cancelamento homologado capturado na abertura:',nf);
      return true;
    }catch(e){console.warn('[Canceladas grade] Falha ao gravar cancelamento da abertura:',e);return false;}
  }
  function observarAbertura(win,doc,nf) {
    // Não depende de visibilidade: a própria Bluesoft oculta a errorBox após 20 s.
    let obs;
    function conferir(){if(capturarAbertura(win,doc,nf))obs?.disconnect();}
    obs=new win.MutationObserver(conferir);
    obs.observe(doc,{childList:true,subtree:true,characterData:true});
    conferir();
    // Só precisa acompanhar a montagem inicial da mensagem nativa; não faz polling.
    win.setTimeout(()=>obs.disconnect(),30000);
    return obs;
  }
  function instalar(win) {
    let doc;try{doc=win.document;if(!doc||doc[INSTANCE])return;doc[INSTANCE]=true;}catch(_){return;}
    const nfAbertura=nfDaAbertura(win.location.href);
    if(nfAbertura){observarAbertura(win,doc,nfAbertura);return;}
    let timer=null, resultadoAnterior=null, totalNovas=0;
    const frames=new WeakSet();
    function descobrirFrames(){for(const f of doc.querySelectorAll('iframe,frame')){if(!frames.has(f)){frames.add(f);f.addEventListener('load',()=>{try{instalar(f.contentWindow);}catch(_){}});}try{instalar(f.contentWindow);}catch(_){}}}
    function executar(){
      timer=null;const t=tela(doc);if(!t){resultadoAnterior=null;return;}
      try {
        if(resultadoAnterior!==t.resultado){resultadoAnterior=t.resultado;totalNovas=0;}
        instalarEstilo(doc);
        const l=linhas(t.resultado), cache=lerCache(win.localStorage), novasIds=[];
        for(const [nf,trs] of l)if(cache.get(nf)?.[0]!=='C'&&trs.some(evidencia))novasIds.push(nf);
        let final=cache,erro='';
        try{if(novasIds.length){const res=persistirNovas(win.localStorage,novasIds);final=res.mapa;totalNovas+=res.novas;}}catch(e){erro=String(e.message||e);for(const nf of novasIds)final.set(nf,['C',Date.now()]);console.warn('[Canceladas grade] Não foi possível persistir:',e);}
        let confirmadas=0;for(const [nf,trs] of l){const c=final.get(nf)?.[0]==='C';if(c)confirmadas++;for(const tr of trs)tr.classList.toggle(MARCA,c);}
        painel(doc,t.resultado,agendar,l.size,confirmadas,totalNovas,erro);
      }catch(e){console.warn('[Canceladas grade] Falha de leitura:',e);}
    }
    function agendar(ms=100){if(timer!==null)return;timer=win.setTimeout(executar,ms);}
    function elemento(n){return n?.nodeType===1?n:n?.parentElement;}
    function temEstrutura(n){return n?.nodeType===1&&(n.matches('iframe,frame,#resultado,form#formIndex')||!!n.querySelector('iframe,frame,#resultado,form#formIndex'));}
    const obs=new win.MutationObserver(ms=>{
      const t=tela(doc);let scan=false,framesMudaram=false;
      for(const m of ms){const e=elemento(m.target);const dentro=!!(t&&e&&t.resultado.contains(e));
        if(m.type==='childList'){
          const nodes=[...m.addedNodes,...m.removedNodes];
          if(nodes.some(temEstrutura)){framesMudaram=true;scan=true;}
          if(dentro && !e?.closest(`#${BOTAO}`) && nodes.some(n=>n.nodeType===3?!!e?.closest('tr.logs,td.colunaDeStatus,.iconeNota'):n.nodeType===1&&n.id!==BOTAO&&(n.matches('tr,tbody,table,td.colunaDeStatus,.iconeNota,img,li')||n.querySelector('tr,td.colunaDeStatus,img,li'))))scan=true;
        }else if(dentro && e && !e.closest(`#${BOTAO}`) && (e.closest('tr.logs,td.colunaDeStatus,.iconeNota')||e.matches(INPUT)||e.matches('tr,tbody,table')||e===t.resultado))scan=true;
      }
      if(framesMudaram)descobrirFrames();
      if(t&&(scan||resultadoAnterior!==t.resultado))agendar();
      else if(!t)resultadoAnterior=null;
    });
    obs.observe(doc,{childList:true,subtree:true,characterData:true,attributes:true,attributeFilter:['title','alt','src','normalicon','value','hidden','style']});
    doc.addEventListener('click',e=>{if(e.target?.closest?.('#btnBuscar'))agendar(150);},true);
    doc.addEventListener('submit',e=>{if(e.target===tela(doc)?.form)agendar(150);},true);
    win.addEventListener('storage',e=>{if(e.key===CACHE||e.key===null)agendar(0);});
    descobrirFrames();agendar(0);
  }
  instalar(window);
})();
