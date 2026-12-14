// ==UserScript==
// @name         CRF | Loader Bluesoft
// @namespace    https://unix-page.github.io/comercial/crf/
// @version      1.0.0
// @description  Carrega os módulos CRF publicados nos nomes fixos do GitHub Pages.
// @author       CLN Central
// @match        https://erp.bluesoft.com.br/*
// @run-at       document-start
// @sandbox      raw
// @grant        unsafeWindow
// @grant        GM_xmlhttpRequest
// @grant        GM_addElement
// @grant        GM_registerMenuCommand
// @connect      unix-page.github.io
// @connect      www.gstatic.com
// ==/UserScript==

(function () {
  'use strict';
  const page = unsafeWindow;
  if (location.origin !== 'https://erp.bluesoft.com.br') return;
  const BASE = 'https://unix-page.github.io/comercial/crf/';
  const SDK = 'https://www.gstatic.com/firebasejs/10.12.5/';
  const KEY = '__CRF_LOADER_V1__';
  const path = location.pathname.replace(/\/{2,}/g, '/');
  const consulta = path === '/flex/operacao/consultaErrosImportacaoNfe/index.action';
  const historico = path === '/flex/comercial/statusRecebimentoMercadorias/exibirHistorico.action';
  const popup = page.name === 'bs_robo_lancamento_nota_unica';
  const relatorio = path === '/flex/report/index/estoquenfe/entrada/NotaFiscalRecebidaReport.report';
  const menu = /^\/flex\/app\/?$/.test(path) || /^\/flex\/menu\/623\/?$/.test(path);
  // Não utilizar @noframes: o ERP usa iframes e popups próprios.
  if (!consulta && !historico && !popup && !relatorio && !menu) return;
  if (page[KEY]) return;
  const status = {loader:'1.0.0', tela:path, popup, inicio:new Date().toISOString(), modulos:{}, firebase:'não solicitado', fim:null};
  page[KEY] = status;
  const log = (msg, ...args) => console.info('[CRF Loader] '+msg, ...args);
  const warn = (msg, ...args) => console.warn('[CRF Loader] '+msg, ...args);
  const modules = {
    compradores:{files:['robo_compradores.js'],ns:'clncentral/bluesoft-comprador-nfe'},
    canceladas:{files:['robo_canceladas.js'],ns:'clncentral/bluesoft-sefaz-independente'},
    central:{files:['robo_central_auditoria.js'],ns:'clncentral/bluesoft-central-auditoria'},
    lancador:{files:['robo_robo_lancamento.js'],ns:'https://erp.bluesoft.com.br/'},
    relatorio:{files:['robo_relatorio_recebidas.user','robo_relatorio_recebidas.user.js'],ns:'clncentral/bluesoft'}
  };
  const ready = () => document.readyState !== 'loading' ? Promise.resolve() : new Promise(r=>document.addEventListener('DOMContentLoaded',r,{once:true}));
  const safeMsg = e => String(e?.message || e || 'erro desconhecido').slice(0,250);
  function get(url, fresh) {
    return new Promise((resolve,reject)=>{
      const requested=new URL(url);
      // Revalidar módulos em cada documento. Não armazenar código no localStorage.
      if(fresh) requested.searchParams.set('_crf',String(Date.now()));
      let finished=false;
      let handle;
      const finish=(fn,v)=>{if(finished)return;finished=true;clearTimeout(timer);fn(v);};
      const timer=setTimeout(()=>{finish(reject,new Error('Tempo limite: '+requested.pathname));try{handle?.abort();}catch(_){}},25000);
      try {
        handle=GM_xmlhttpRequest({method:'GET',url:requested.href,anonymous:true,timeout:24000,responseType:'text',
          headers:fresh?{'Cache-Control':'no-cache'}:{},
          onload:r=>{
            try {
              if(r.status!==200){const e=new Error('HTTP '+r.status+' — '+requested.pathname);e.http=r.status;throw e;}
              const final=new URL(r.finalUrl || requested.href);
              if(final.origin!==requested.origin || final.pathname!==requested.pathname)throw new Error('Redirecionamento inesperado');
              const code=String(r.responseText||'').replace(/^\uFEFF/,'');
              if(!code.trim() || /^\s*<(?:!doctype|html|head|body)/i.test(code)||code.length>4*1024*1024)throw new Error('Resposta não é JavaScript válido ou excede o limite');
              finish(resolve,code);
            }catch(e){finish(reject,e);}
          },onerror:()=>finish(reject,new Error('Falha de rede: '+requested.pathname)),
          ontimeout:()=>finish(reject,new Error('Tempo limite: '+requested.pathname)),
          onabort:()=>finish(reject,new Error('Consulta interrompida: '+requested.pathname))});
      }catch(e){finish(reject,e);}
    });
  }
  function metadata(code,ns){
    const m=code.slice(0,8192).match(/\/\/\s*==UserScript==([\s\S]*?)\/\/\s*==\/UserScript==/);
    if(!m)throw new Error('Cabeçalho UserScript ausente');
    const field=k=>m[1].match(new RegExp('^\\s*//\\s*@'+k+'\\s+([^\\r\\n]+)','m'))?.[1].trim();
    const versao=field('version');
    if(field('namespace')!==ns || !versao || !/^\d+(?:\.\d+)+(?:[-+.][\w.-]+)?$/.test(versao))throw new Error('Identidade/versão do módulo não reconhecida');
    return versao;
  }
  // Executar no contexto real do ERP: jQuery, Firebase, fetch, alert e storage nativos.
  // Não passar GM_xmlhttpRequest ou outras APIs privilegiadas aos módulos remotos.
  function execute(code, label){
    const source=code+'\n//# sourceURL='+label+'\n';
    let fn;
    try {fn=new page.Function(source);} catch(e){
      if(e?.name==='SyntaxError')throw e;
      // Alternativa de injeção suportada pelo Tampermonkey, se Function for bloqueada.
      // Só tentar antes de executar qualquer parte do módulo; nunca repetir após erro de runtime.
      const token='__crf_loader_exec_'+Date.now()+'_'+Math.random().toString(36).slice(2);
      let element;
      try {
        page[token]={ok:false,error:'Injeção não executada'};
        const wrapped='try { (function(){\n'+source+'\n}).call(window); window['+JSON.stringify(token)+']={ok:true}; } catch(e) { window['+JSON.stringify(token)+']={ok:false,error:String(e && e.message || e)}; }';
        element=GM_addElement('script',{textContent:wrapped});
        if(!page[token]?.ok)throw new Error(page[token]?.error || 'Injeção bloqueada');
        return;
      }finally{try{element?.remove();delete page[token];}catch(_){}}
    }
    fn.call(page);
  }
  async function downloadModule(id){
    const def=modules[id];
    status.modulos[id]={estado:'baixando'};
    try{
      let code,file;
      for(const f of def.files){
        try{code=await get(BASE+f,true);file=f;break;}
        catch(e){if(e.http!==404 || f===def.files.at(-1))throw e;}
      }
      const versao=metadata(code,def.ns);
      status.modulos[id]={estado:'baixado',versao,arquivo:file};
      return {code,file,versao};
    }catch(e){status.modulos[id]={estado:'erro',erro:safeMsg(e)};warn(id+': '+safeMsg(e));return null;}
  }
  const sdkChecks=[['firebase-app-compat.js',()=>typeof page.firebase?.initializeApp==='function'],['firebase-auth-compat.js',()=>typeof page.firebase?.auth==='function'],['firebase-firestore-compat.js',()=>typeof page.firebase?.firestore==='function']];
  async function firebase(){
    status.firebase='carregando';
    try{
      for(const [file,ok] of sdkChecks){
        if(ok())continue;
        const code=await get(SDK+file,false);
        execute(code,SDK+file);
        if(!ok())throw new Error('SDK não inicializado: '+file);
      }
      status.firebase='pronto ('+(page.firebase.SDK_VERSION||'SDK existente')+')';
      return true;
    }catch(e){status.firebase='erro: '+safeMsg(e);warn(status.firebase);return false;}
  }
  async function run(id, pending, idle, dependency){
    const mod=await pending;
    if(!mod)return false;
    if(dependency && !(await dependency)){
      status.modulos[id].estado='bloqueado';status.modulos[id].erro='Firebase indisponível';return false;
    }
    if(idle)await ready();
    try{
      // Se a versão avulsa estiver presente, evitar ao menos as instâncias detectáveis.
      if((id==='compradores' && typeof page.__clnDiagnosticoItensNf==='function') || (id==='central' && document.getElementById('cln-ca-link')) || (id==='canceladas' && document.__CLN_SEFAZ_DETECTOR_V14__)){
        status.modulos[id].estado='já presente';warn(id+': versão avulsa detectada; desative os scripts antigos.');return true;
      }
      execute(mod.code,BASE+mod.file);
      status.modulos[id].estado='executado';log(id+' v'+mod.versao+' executado');return true;
    }catch(e){status.modulos[id].estado='erro';status.modulos[id].erro=safeMsg(e);warn(id+': '+safeMsg(e));return false;}
  }
  // Diagnóstico local: não inclui NF, cookies, usuário, chaves ou conteúdo dos scripts.
  try{GM_registerMenuCommand('CRF: baixar diagnóstico do Loader',async()=>{
    await ready();const url=URL.createObjectURL(new Blob([JSON.stringify(status,null,2)],{type:'text/plain;charset=utf-8'}));
    const a=document.createElement('a');a.href=url;a.download='CRF_Loader_'+Date.now()+'.txt';document.body.appendChild(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);
  });}catch(_){}
  async function main(){
    const ids=consulta?['compradores','canceladas','central','lancador']:popup||historico?['lancador']:relatorio?['relatorio']:['canceladas'];
    const downloads=Object.fromEntries(ids.map(id=>[id,downloadModule(id)]));
    const fb=ids.some(id=>id==='lancador'||id==='compradores')?firebase():null;
    const tasks=[];
    if(ids.includes('canceladas'))tasks.push(run('canceladas',downloads.canceladas,true));
    if(ids.includes('relatorio'))tasks.push(run('relatorio',downloads.relatorio,true));
    if(ids.includes('compradores')){
      // Lançador e Central dependem da integração com a grade de compradores.
      const compradores=run('compradores',downloads.compradores,true,fb);
      tasks.push(compradores);
      tasks.push((async()=>{await compradores;return run('central',downloads.central,true);})());
      tasks.push((async()=>{if(!await compradores){await downloads.lancador;status.modulos.lancador={...status.modulos.lancador,estado:'bloqueado',erro:'Compradores não inicializado'};return false;}return run('lancador',downloads.lancador,false,fb);})());
    }else if(ids.includes('lancador'))tasks.push(run('lancador',downloads.lancador,false,fb));
    await Promise.allSettled(tasks);
    status.fim=new Date().toISOString();log('Diagnóstico:',status);
  }
  main().catch(e=>{status.erro=safeMsg(e);status.fim=new Date().toISOString();warn(status.erro);});
})();
