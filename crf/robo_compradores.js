// ==UserScript==
// @name         Bluesoft • Comprador na Consulta de NF-e
// @namespace    clncentral/bluesoft-comprador-nfe
// @version      2.9.2
// @description  CRF: catálogo dinâmico de setores, revalidação seletiva, identidade nativa da caixa e integrações preservadas.
// @author       CLN Central
// @match        https://erp.bluesoft.com.br/flex/operacao/consultaErrosImportacaoNfe/index.action*
// @run-at       document-idle
// @grant        none
// @require      https://www.gstatic.com/firebasejs/10.12.5/firebase-app-compat.js
// @require      https://www.gstatic.com/firebasejs/10.12.5/firebase-auth-compat.js
// @require      https://www.gstatic.com/firebasejs/10.12.5/firebase-firestore-compat.js
// ==/UserScript==
// robo_compradores.js — teste local 2.9.2

(function () {
    "use strict";

    // CRF 2.9.2 — catálogo oficial via tela 111. O mapa legado abaixo é
    // usado EXCLUSIVAMENTE para identificar quais caches da v2.8 ficaram antigos.
    // Nunca é usado para atribuir comprador ou publicar catálogo.
    const MAPA_LEGADO_280 = Object.freeze({
        "1": "REGINALDO S MARTINS",
        "21": "ADAO AGNELO",
        "22": "ADAO AGNELO",
        "23": "ROSANGELA",
        "24": "CAROL MAZIERO",
        "25": "PAULO CESAR SANTANA",
        "26": "CAMILA HATORI LANGNER",
        "27": "REGINALDO S MARTINS",
        "28": "WAGNER BERLOFFA",
        "29": "MATEUS BRENO",
        "30": "TATIANA CARDOSO",
        "31": "GISLAINE MACIEL",
        "32": "VALDENIR",
        "41": "CAMILA LOVIZARO",
        "61": "PATRICIA TAKATA",
        "81": "ZILDA SALICANO",
        "101": "CAMILA LOVIZARO",
        "121": "DENI MARCOS DE CARVALHO",
        "122": "ADAO AGNELO",
        "123": "THIAGO HIDEO",
        "124": "MATEUS BRENO",
        "125": "GISLAINE MACIEL",
        "126": "RAFAEL GOMES"
    });
    const CHAVE_CATALOGO_COMPRADORES_ROBO = "bs.roboLancadorNotas.compradoresCatalogo.v1";
    const CHAVE_CATALOGO_SETORES = "crf:compradores:setores:v1";
    const TTL_CATALOGO = 60 * 60 * 1000;
    const RETRY_CATALOGO = 60 * 1000;
    let catalogo = null, consultaCatalogo = null, erroCatalogo = "", ultimaTentativaCatalogo = 0;
    let MAPA_DE_COMPRADORES = Object.freeze({}); // somente setores ativos confirmados
    let ASSINATURA_MAPA = "";
    const ASSINATURA_LEGADA = assinaturaMapa(MAPA_LEGADO_280);
    const filaCadastro = [];
    let cadastrosAtivos = 0;
    async function limitarCadastro(fn) {
        if (cadastrosAtivos >= 2) await new Promise(resolve => filaCadastro.push(resolve));
        else cadastrosAtivos++;
        try { return await fn(); } finally {
            const proximo = filaCadastro.shift();
            if (proximo) proximo(); else cadastrosAtivos--;
        }
    }
    function assinaturaMapa(mapa) {
        return hashCurto(JSON.stringify(Object.entries(mapa).map(([k,v])=>[String(k),limparEspacos(v)])
            .sort((a,b)=>a[0].localeCompare(b[0],"pt-BR",{numeric:true}))));
    }
    function versaoSetor(setor) {
        return setor ? hashCurto(JSON.stringify([setor.setorKey, normalizarTexto(setor.comprador), setor.ativo])) : "";
    }
    function setorAtual(key) { return catalogo?.porKey?.[String(key)] || null; }
    function catalogoVigente() { return !!catalogo && Date.now() >= catalogo.coletadoEm && Date.now()-catalogo.coletadoEm < TTL_CATALOGO; }
    function validarCatalogo(linhas) {
        if (!Array.isArray(linhas) || !linhas.length) throw new Error("Tabela de setores vazia");
        const porKey = Object.create(null);
        for (const l of linhas) {
            if (!codigoProdutoValido(l.setorKey) || typeof l.ativo !== "boolean" || !limparEspacos(l.descricao) ||
                (l.ativo && !limparEspacos(l.comprador)) || porKey[l.setorKey]) throw new Error("Cadastro de setores incompleto/duplicado");
            porKey[l.setorKey] = {setorKey:String(l.setorKey),descricao:limparEspacos(l.descricao),comprador:limparEspacos(l.comprador),ativo:l.ativo};
        }
        if (!Object.values(porKey).some(l=>l.ativo)) throw new Error("Nenhum setor ativo confirmado");
        return porKey;
    }
    function lerTabelaSetores(doc) {
        const tabelas=doc.querySelectorAll("#setoresDeCompra");
        if (tabelas.length !== 1) throw new Error("Tabela 111 não localizada de forma única");
        const tabela=tabelas[0];
        const h=[...tabela.querySelectorAll("thead th")].map(e=>normalizarTexto(e.textContent));
        if (h[0]!=="codigo" || h[1]!=="descricao" || h[2]!=="comprador") throw new Error("Cabeçalho da tabela 111 inesperado");
        return [...tabela.querySelectorAll("tbody tr")].map(tr=>{
            const td=tr.cells, icones=tr.querySelectorAll('img[name="imgStatus"]');
            const setorKey=limparEspacos(td[0]?.textContent);
            const status=normalizarTexto(icones[0]?.getAttribute("title"));
            if(td.length!==4 || icones.length!==1 || icones[0].getAttribute("key")!==setorKey || !/^status: (ativo|inativo)\b/.test(status)) throw new Error("Status de setor não confirmado: "+setorKey);
            return {setorKey,descricao:limparEspacos(td[1].textContent),comprador:limparEspacos(td[2].textContent),ativo:status.startsWith("status: ativo")};
        });
    }
    function publicarCatalogoDeCompradoresDoRobo() {
        const nomes = catalogoVigente() ? [...new Set(Object.values(MAPA_DE_COMPRADORES))].sort((a,b)=>a.localeCompare(b,"pt-BR")) : [];
        try {const txt=JSON.stringify(nomes); if(localStorage.getItem(CHAVE_CATALOGO_COMPRADORES_ROBO)!==txt) localStorage.setItem(CHAVE_CATALOGO_COMPRADORES_ROBO,txt);} catch(_){}
    }
    function instalarCatalogo(linhas, coletadoEm) {
        const porKey=validarCatalogo(linhas);
        const nomes=new Map(); const mapa={};
        for(const l of Object.values(porKey)) if(l.ativo){const n=normalizarTexto(l.comprador); if(!nomes.has(n)) nomes.set(n,l.comprador); mapa[l.setorKey]=nomes.get(n);}
        const anterior=ASSINATURA_MAPA;
        catalogo={porKey,coletadoEm}; MAPA_DE_COMPRADORES=Object.freeze(mapa);
        ASSINATURA_MAPA=assinaturaMapa(mapa);
        erroCatalogo=""; publicarCatalogoDeCompradoresDoRobo(); verificarMudancaDoMapa();
        if(anterior!==ASSINATURA_MAPA) revisarPontesCompradores();
        atualizarControlesFirebase();
    }
    function registroSetorAtual(reg, assinatura="") {
        if (!catalogoVigente() || !reg || reg.revalidar) return false;
        const key=String(reg.setorKey||""), atual=setorAtual(key);
        if (!atual?.ativo) return false;
        const nome=limparEspacos(reg.compradorSalvo || reg.comprador || "");
        if (nome && normalizarTexto(nome)!==normalizarTexto(atual.comprador)) return false;
        if (reg.setorVersao) return reg.setorVersao===versaoSetor(atual);
        const sig=reg.mapaAssinatura || assinatura;
        if (sig===ASSINATURA_MAPA) return true;
        // Migração seletiva: setor que permaneceu com o mesmo responsável.
        if (sig===ASSINATURA_LEGADA) return normalizarTexto(MAPA_LEGADO_280[key])===normalizarTexto(atual.comprador);
        return false; // proveniência desconhecida: confirmar cadastro antes de atribuir
    }
    function vinculoAtualDaNota(reg) {
        const ps=reg?.produtoCompradores;
        if(!Array.isArray(ps)||!ps.length||!Array.isArray(reg.produtoCodigos)||ps.length!==reg.produtoCodigos.length) return false;
        const nomesAtuais=[...new Set(ps.map(p=>normalizarTexto(MAPA_DE_COMPRADORES[p.setorKey])))].sort();
        const nomesSalvos=[...new Set((reg.compradores||[]).map(normalizarTexto))].sort();
        if(JSON.stringify(nomesAtuais)!==JSON.stringify(nomesSalvos)) return false;
        return reg.produtoCodigos.every(c=>{
            const p=ps.find(x=>String(x.codigo)===String(c));
            if(!registroSetorAtual(p,reg.mapaAssinatura)) return false;
            const local=cache.produtos[String(c)];
            return !local || (registroSetorAtual(local) && String(local.setorKey)===String(p.setorKey));
        });
    }
    function revisarPontesCompradores() {
        // Preserva a estrutura de itens, invalida apenas a associação desatualizada.
        for(const [storage,key] of [[localStorage,CHAVE_COMPRADORES_POR_NF_LOCAL],[sessionStorage,CHAVE_COMPRADORES_POR_NF]]) try {
            const m=JSON.parse(storage.getItem(key)||"null"); if(!m?.registros) continue;
            let alterou=false;
            for(const [nf,r] of Object.entries(m.registros)) if(r.expiraEm>Date.now()&&!vinculoAtualDaNota(r)){
                if(dadosItensValidos(r.dadosItensNf,nf)&&!estruturaNotaValida(cache.notas[nf],nf)) cache.notas[nf]={produtos:produtosDosItensNf(r.dadosItensNf),dadosItensNf:r.dadosItensNf,salvoEm:r.dadosItensNf.coletadoEm};
                r.expiraEm=0; r.revalidarCompradores=true; alterou=true;
            }
            if(alterou) storage.setItem(key,JSON.stringify(m));
        } catch(_){}
        gravarCache(false);
        // Não reseta fila em curso. Resultados antigos são recalculados apenas se afetados.
        for(const [nf,e] of estados) if(e.tipo==="concluido" && !vinculoAtualDaNota({...e,mapaAssinatura:e.mapaAssinatura||""})){
            estados.delete(nf); const linha=linhaDaNotaFiscalKey(nf); if(linha){linha.querySelector(`td.${CLASSE_CELULA}`)?.remove(); prepararLinha(linha,nf);}
        }
    }
    async function atualizarCatalogo(forcar=false) {
        if(consultaCatalogo) return consultaCatalogo;
        if(!forcar && catalogoVigente()) return true;
        if(!forcar && Date.now()-ultimaTentativaCatalogo<RETRY_CATALOGO) return false;
        ultimaTentativaCatalogo=Date.now();
        consultaCatalogo=(async()=>{
            const ctrl=new AbortController(), timer=setTimeout(()=>ctrl.abort(),15000);
            try {
                const resp=await fetch("/flex/comercial/setorDeCompra/index.action",{method:"GET",credentials:"same-origin",cache:"no-store",redirect:"error",signal:ctrl.signal});
                if(!resp.ok) throw new Error("HTTP "+resp.status);
                const linhas=lerTabelaSetores(new DOMParser().parseFromString(await resp.text(),"text/html"));
                const t=Date.now(); instalarCatalogo(linhas,t);
                try {localStorage.setItem(CHAVE_CATALOGO_SETORES,JSON.stringify({v:1,coletadoEm:t,linhas}));}catch(_){}
                return true;
            }catch(e){erroCatalogo=resumirErro(e); publicarCatalogoDeCompradoresDoRobo(); atualizarControlesFirebase(); return catalogoVigente();}
            finally{clearTimeout(timer);}
        })();
        try{return await consultaCatalogo;}finally{consultaCatalogo=null;}
    }
    function iniciarCatalogo() {
        try {const c=JSON.parse(localStorage.getItem(CHAVE_CATALOGO_SETORES)||"null"); if(c?.v===1&&Date.now()>=c.coletadoEm&&Date.now()-c.coletadoEm<TTL_CATALOGO) instalarCatalogo(c.linhas,c.coletadoEm);}catch(_){}
        if(!catalogoVigente()) publicarCatalogoDeCompradoresDoRobo();
        atualizarCatalogo().then(()=>varrerTabela());
    }

    // ============================================================
    // FIREBASE COMPARTILHADO — CTRL + F: FIREBASE_CONFIG
    // ============================================================
    const FIREBASE_CONFIG = Object.freeze({
        apiKey: "AIzaSyBGqqtT6_cK-m3NqePOHgJP-ADYBcXnE6I",
        authDomain: "compradores-c0537.firebaseapp.com",
        projectId: "compradores-c0537",
        storageBucket: "compradores-c0537.firebasestorage.app",
        messagingSenderId: "886343500856",
        appId: "1:886343500856:web:99aa530915f3f61b21d2cd"
    });

    // ============================================================
    // MODO DE CONSULTA — CTRL + F: MODO_FIREBASE_BLUESOFT
    // FB = Firebase primeiro; BS = Bluesoft primeiro.
    // O botão pequeno no cabeçalho alterna entre os dois.
    // ============================================================
    const CHAVE_MODO_FONTE = "cln:bluesoft:comprador-nfe:fonte:v1";
    const CHAVE_ASSINATURA_MAPA_LOCAL = "cln:bluesoft:comprador-nfe:mapa-assinatura:v1";
    const CHAVE_MAPA_PENDENTE = "cln:bluesoft:comprador-nfe:mapa-pendente:v1";
    const REVISAO_DADOS = 1;
    // Revisão da APURAÇÃO por NF (não invalida produtos já aprendidos).
    // v1 considerava apenas o primeiro produto e podia omitir compradores.
    const REVISAO_APURACAO_COMPRADORES_NF = 2;
    // v2.8: revisão independente da estrutura da NF; não invalida o cache de setores.
    const VERSAO_DADOS_ITENS_NF = 1;
    const TTL_ITENS_SEM_CADASTRO_MS = 5 * 60 * 1000;
    const TTL_ITENS_FALLBACK_MS = 60 * 1000;
    const MODO_PADRAO = "firebase";

    // ============================================================
    // ECONOMIA / VELOCIDADE — CTRL + F: PERFIL_ECONOMICO
    // ============================================================
    // NF já conhecida localmente: 0 Firebase / 0 Bluesoft.
    // Produto conhecido localmente: 0 Firebase.
    // A geração global é consultada no máximo a cada 30 min por navegador.
    const CACHE_TTL_NOTAS_MS = 7 * 24 * 60 * 60 * 1000;
    const CACHE_TTL_PRODUTOS_MS = 24 * 60 * 60 * 1000;
    const TTL_GERACAO_FIREBASE_MS = 30 * 60 * 1000;
    const TTL_SYNC_RELACOES_MS = 7 * 24 * 60 * 60 * 1000;

    // ============================================================
    // STATUS + CHAVE NO FIREBASE — CTRL + F: SYNC_METADADOS_NF
    // ============================================================
    // Econômico:
    // - sem leitura Firebase só para conferir status;
    // - grava somente quando chave/status mudarem nesta máquina;
    // - o estado sincronizado fica no localStorage para sobreviver a recargas;
    // - mudanças no DOM são agrupadas por debounce.
    const CHAVE_SYNC_METADADOS_NF = "cln:bluesoft:comprador-nfe:sync-metadados-nf:v4";
    const MAX_SYNC_METADADOS_NF = 3000;

    // PONTE SEFAZ INDEPENDENTE — NÃO consulta a Bluesoft nem cria fila fiscal.
    // O verificador separado v1.3.x guarda [nfKey, 'C'/'I', horario].
    // Apenas 'C' (cancelamento COMPROVADO) pode alterar a situação no Firebase.
    const CHAVE_CACHE_SEFAZ_INDEPENDENTE = "cln:sefaz-independente:resultados:v1";
    const TTL_CANCELAMENTO_SEFAZ_MS = 365 * 24 * 60 * 60 * 1000;
    let assinaturaCacheSefazIndependente = null;
    let cancelamentosSefazIndependentes = new Map();
    const gravacoesMetadadosEmCurso = new Set();

    // PERFIL_MINIMO_V2_7
    // A página já tem chave/status/carga na própria linha:
    // não precisamos abrir carga nem ler Firestore para decidir se grava.
    const ATRASO_SYNC_METADADOS_INICIAL_MS = 650;
    const ATRASO_SYNC_METADADOS_MUDANCA_MS = 220;
    const RETENTATIVA_SYNC_METADADOS_MS = 30 * 1000;

    const CHAVE_GERACAO_FIREBASE_LOCAL = "cln:bluesoft:comprador-nfe:geracao-firebase:v1";
    const CHAVE_SYNC_RELACOES = "cln:bluesoft:comprador-nfe:sync-relacoes:v1";
    const GERACAO_PADRAO = 1;
    // O Firestore reserva nomes de documento no padrão __...__.
    // Use o MESMO ID valido tanto na leitura como na transacao do botao L.
    // Este controle e independente dos documentos dos produtos, cujos IDs sao codigos.
    const DOCUMENTO_CONTROLE_GERACAO = "controle_geracao_v1";

    let firestore = null;
    let firebaseInicializacao = null;
    let firebaseEstado = "iniciando";
    let firebaseErroCurto = "";
    let mapaMudouDesdeUltimoUso = false;
    let houveMudancaCompradorNestaSessao = false;

    const geracaoLocalInicial = carregarGeracaoFirebaseLocal();
    let geracaoDadosAtual = geracaoLocalInicial.geracao;
    let geracaoConsultadaEm = geracaoLocalInicial.consultadoEm;
    let syncRelacoes = carregarSyncRelacoes();

    // CTRL + F: SYNC_METADADOS_NF
    let syncMetadadosNf = carregarSyncMetadadosNf();
    const timersSyncMetadadosNf = new Map();
    const falhasSyncMetadadosNf = new Map();

    // ============================================================
    // COMUNICAÇÃO COM A TELA DE PEDIDOS
    // O contexto da NF clicada continua temporário (sessionStorage) com as MESMAS
    // chaves da v1.5 para não quebrar a tela de pedidos. Em paralelo, NF -> comprador
    // também fica persistido localmente. Produto/comprador/fornecedor é compartilhado
    // pelo Firebase.
    // ============================================================
    const CHAVE_CONTEXTO_RECEBIMENTO = "bsa:compradores-recebimento:sessao:v1";
    const CHAVE_COMPRADORES_POR_NF = "bsa:compradores-por-nf:sessao:v1";
    const CHAVE_COMPRADORES_POR_NF_LOCAL = "bsa:compradores-por-nf:local:v2";
    const TTL_CONTEXTO_RECEBIMENTO_MS = 2 * 60 * 60 * 1000;



    // ============================================================
    // CACHE_POR_2_DIAS
    // O cache vencido é excluído automaticamente.
    // Também existe um limite para ele nunca crescer sem controle.
    // ============================================================
    const CACHE_KEY = "cln:bluesoft:comprador-nfe:cache:v3";
    const CACHE_MAX_NOTAS = 1500;
    const CACHE_MAX_PRODUTOS = 1800;
    const CACHE_MAX_SYNC_RELACOES = 6000;
    const MAX_CONSULTAS_PRODUTO_SIMULTANEAS = 2;
    const MAX_NOTAS_SIMULTANEAS = 3;

    // ============================================================
    // TURBO ENDPOINT — CTRL + F: TURBO_ENDPOINT
    // ============================================================
    // A v2.4 consulta diretamente o JSON interno que alimenta o Confronto NF-e x Pedido.
    // O iframe antigo continua disponível SOMENTE como fallback automático.
    const TEMPO_LIMITE_ENDPOINT_MS = 12 * 1000;
    const JANELA_RAPIDA_NOTA_FIREBASE_MS = 2500;
    const MAX_FALHAS_ENDPOINT_CONSECUTIVAS = 3;
    const TTL_SUSPENSAO_ENDPOINT_MS = 5 * 60 * 1000;
    let falhasEndpointConsecutivas = 0;
    let endpointSuspensoAte = 0;

    // ============================================================
    // TURBO MESMO PRODUTO — CTRL + F: TURBO_MESMO_PRODUTO
    // ============================================================
    // Se várias NFs descobrirem o mesmo produto ao mesmo tempo, apenas a PRIMEIRA
    // faz Firebase/Bluesoft. As demais aguardam a mesma Promise e reaproveitam o resultado.
    const consultasProdutoEmAndamento = new Map();

    // Dica SOMENTE da sessão atual. Só nasce depois de uma NF desse fornecedor
    // terminar com exatamente 1 produto. A dica mostra uma prévia (~) nas próximas
    // NFs do mesmo fornecedor, mas o confronto continua em segundo plano conferindo.
    // Se aparecer qualquer divergência/múltiplos produtos, a dica é desativada.
    const dicasProdutoFornecedorSessao = new Map();

    // Diagnóstico local: NÃO grava no Firebase. O botão pequeno "D" baixa um .txt
    // com as chamadas de rede observadas dentro do confronto para descobrirmos
    // o endpoint direto da Bluesoft na próxima versão.
    const CHAVE_DIAGNOSTICO_REDE = "cln:bluesoft:comprador-nfe:diagnostico-rede:v1";
    const DIAGNOSTICO_MAX_NFS = 40;
    const DIAGNOSTICO_MAX_RECURSOS_POR_NF = 50;

    const TEMPO_LIMITE_CONFRONTO_MS = 45 * 1000;
    const TEMPO_LIMITE_CADASTRO_MS = 35 * 1000;
    const ESTABILIDADE_PRODUTOS_MS = 1200;
    const PAUSA_ENTRE_NOTAS_MS = 100;
    const MARGEM_DE_CARREGAMENTO_PX = 250;

    const CLASSE_COLUNA = "cln-comprador-nfe-coluna";
    const CLASSE_CELULA = "cln-comprador-nfe-celula";
    const CLASSE_COL = "cln-comprador-nfe-col";

    const fila = [];
    const notasNaFila = new Set();
    const estados = new Map();
    const consultasNfAtivasCRF = new Set();
    const renovacoesNfCRF = new Set();

    // ============================================================
    // CTRL + F: MODO_RELATORIO_CARGAS
    // Integração opcional com o script "Carga + Relatório".
    // Se o outro script não estiver instalado, o comportamento continua normal.
    // ============================================================
    const EVENTO_CONTROLE_FILA_CARGAS = "cln:carga-relatorio:compradores";
    const CHAVE_GLOBAL_CONTROLE_CARGAS = "__CLN_CARGA_RELATORIO_COMPRADORES__";

    let modoRelatorioCargasAtivo = false;
    let nfsPermitidasRelatorio = new Set();

    let notasEmProcessamento = 0;
    const iframesAtivos = new Set();
    let cache = carregarCache();
    const economia292 = {local:0, indexedDB:0, leiturasNF:0, leiturasProduto:0, leiturasTransacao:0, gravacoesNF:0, gravacoesProduto:0, gravacoesMetadados:0, gravacoesRelacoes:0, leiturasGeracao:0, evitadas:0, falhas:0, bluesoftNF:0, timeoutNF:0, revalidacoes:0, ultimoErro:""};
    const remotas292 = new Map(), pendentes292 = new Map(), confirmadas292 = new Map(), forcarEstrutura292 = new Set();
    let dbLocal292 = null, drenando292 = false, filaPronta292 = false, dbDisponivel292 = false;
    function abrirLocal292(){
        if(!dbLocal292) dbLocal292=new Promise(resolve=>{
            try {const r=indexedDB.open("crf-compradores-292",1);
                r.onupgradeneeded=()=>{for(const n of ["notas","pendentes","confirmadas"]) if(!r.result.objectStoreNames.contains(n)) r.result.createObjectStore(n);};
                r.onsuccess=()=>{dbDisponivel292=true;resolve(r.result);}; r.onerror=r.onblocked=()=>resolve(null);
            }catch(_){resolve(null);}
        }); return dbLocal292;
    }
    async function local292(store,key,value){
        const db=await abrirLocal292(); if(!db)return null;
        return new Promise(resolve=>{try{
            const t=db.transaction(store,value===undefined?"readonly":"readwrite"), o=t.objectStore(store);
            const r=value===undefined?o.get(key):value===null?o.delete(key):o.put(value,key);
            t.oncomplete=()=>resolve(value===undefined?r.result??null:true); t.onerror=t.onabort=()=>resolve(null);
        }catch(_){resolve(null);}});
    }
    async function snapshot292(nf,dados){
        const db=await abrirLocal292();if(!db)return false;
        return new Promise(resolve=>{try{
            const t=db.transaction("notas","readwrite"),o=t.objectStore("notas"),r=o.get(nf);
            r.onsuccess=()=>{const ant=r.result;if(!ant || (geracaoDoRegistro(dados)>=geracaoDoRegistro(ant) && Number(dados.dadosItensNf?.coletadoEm||0)>=Number(ant.dadosItensNf?.coletadoEm||0)))o.put(dados,nf);};
            t.oncomplete=()=>resolve(true);t.onerror=t.onabort=()=>resolve(false);
        }catch(_){resolve(false);}});
    }
    async function iniciarFila292(){
        const db=await abrirLocal292();
        if(db) await new Promise(resolve=>{try{const r=db.transaction("pendentes").objectStore("pendentes").openCursor(); r.onsuccess=()=>{const c=r.result;if(!c){resolve();return;}if(!pendentes292.has(String(c.key)))pendentes292.set(String(c.key),c.value);c.continue();};r.onerror=()=>resolve();}catch(_){resolve();}});
        filaPronta292=true; drenar292();
    }
    function assinaturaNota292(d){
        const itens={...d.dadosItensNf}; delete itens.coletadoEm; delete itens.origem;
        return hashCurto(JSON.stringify([itens,d.produtosSetores,d.compradores,d.geracaoDados,d.fornecedorCnpj,d.loja,d.revisaoApuracaoCompradores]));
    }
    function estrutura292(d,nf){
        if(!dadosItensValidos(d?.dadosItensNf,nf,false))return null;
        const produtos=produtosDosItensNf(d.dadosItensNf);
        return {produtos,dadosItensNf:d.dadosItensNf,salvoEm:d.dadosItensNf.coletadoEm,motivo:produtos.length?"":"Sem produto cadastrado"};
    }
    async function drenar292(){
        if(drenando292||!filaPronta292||!pendentes292.size)return;
        drenando292=true;
        try{
            const db=await obterFirestore();
            for(const [nf,p] of [...pendentes292].filter(([,v])=>v.proxima<=Date.now()).slice(0,12)){
                if(p.dados.geracaoDados<geracaoDadosAtual || !catalogoVigente() || !p.dados.produtosSetores.every(x=>registroSetorAtual(x,p.dados.mapaAssinatura))) {
                    if(!catalogoVigente())break;
                    if(pendentes292.get(nf)===p){pendentes292.delete(nf);await local292("pendentes",nf,null);}continue;
                }
                try{
                    const ref=db.collection("notas").doc(nf);
                    const resultado=await db.runTransaction(async tx=>{
                        economia292.leiturasTransacao++;
                        const snap=await tx.get(ref), remoto=snap.exists?snap.data():null;
                        if(remoto && (geracaoDoRegistro(remoto)>p.dados.geracaoDados || Number(remoto.dadosItensNf?.coletadoEm||0)>p.dados.dadosItensNf.coletadoEm))return "mais-novo";
                        if(remoto?.assinaturaEstrutura292===p.dados.assinaturaEstrutura292 && dadosItensValidos(remoto.dadosItensNf,nf,false))return "igual";
                        // Pendências iguais não geram escrita periódica; o cache local conserva a nova conferência.
                        if(remoto?.assinaturaEstrutura292===p.dados.assinaturaEstrutura292 && p.dados.dadosItensNf.possuiItemSemCadastro)return "igual";
                        tx.set(ref,p.dados,{merge:true});return "gravado";
                    });
                    if(resultado==="gravado"){economia292.gravacoesNF++;remotas292.set(nf,p.dados);}else economia292.evitadas++;
                    if(resultado!=="mais-novo"){
                        const c={assinatura:p.dados.assinaturaEstrutura292,em:Date.now()};confirmadas292.set(nf,c);await local292("confirmadas",nf,c);
                    }
                    if(pendentes292.get(nf)===p){pendentes292.delete(nf);await local292("pendentes",nf,null);}
                }catch(e){economia292.falhas++;economia292.ultimoErro=resumirErro(e);p.tentativas=(p.tentativas||0)+1;p.proxima=Date.now()+Math.min(30*60000,60000*2**Math.min(5,p.tentativas-1));if(pendentes292.get(nf)===p)await local292("pendentes",nf,p);console.warn("[CRF 2.9.2] NF pendente de sincronização",nf,economia292.ultimoErro);break;}
            }
        }catch(e){economia292.falhas++;economia292.ultimoErro=resumirErro(e);}
        finally{drenando292=false;}
    }
    async function publicar292(nf,dados){
        dados.assinaturaEstrutura292=assinaturaNota292(dados);
        const sig=dados.assinaturaEstrutura292;
        await snapshot292(nf,dados);
        const remoto=remotas292.get(nf);
        if(remoto?.assinaturaEstrutura292===sig && (dadosItensValidos(remoto.dadosItensNf,nf,false)||dados.dadosItensNf.possuiItemSemCadastro)){economia292.evitadas++;return;}
        const c=confirmadas292.get(nf)||await local292("confirmadas",nf);
        if(c?.assinatura===sig && (!remoto || remoto.assinaturaEstrutura292===sig) && Date.now()-c.em<CACHE_TTL_NOTAS_MS){economia292.evitadas++;return;}
        const anterior=pendentes292.get(nf);
        if(anterior && (anterior.dados.dadosItensNf.coletadoEm>dados.dadosItensNf.coletadoEm || anterior.dados.assinaturaEstrutura292===sig))return;
        const p={dados,tentativas:0,proxima:0};pendentes292.set(nf,p);await local292("pendentes",nf,p);drenar292();
    }
    setInterval(drenar292,15000);
    iniciarFila292();
    let observadorVisibilidade = null;
    let agendamentoVarredura = null;
    let resizeJaDisparado = false;
    let ultimaInteracaoEm = 0;

    // ============================================================
    // PAUSA_MODAL_MANIFESTACAO — CTRL + F: PAUSA_MODAL_MANIFESTACAO
    //
    // A consulta de comprador trabalha em segundo plano e altera a tabela/DOM.
    // Enquanto a modal oficial de manifestação da NF-e estiver abrindo ou aberta,
    // pausamos essas alterações para não disputar com o Bootstrap/Bluesoft.
    // Nenhum clique da manifestação é interceptado ou alterado.
    // ============================================================
    let pausaModalManifestacao = false;
    let timerRetomadaModalManifestacao = null;

    // Primeiro restaura as confirmações fiscais, ANTES de varrer as linhas.
    atualizarCacheSefazIndependente(true);
    iniciarCatalogo();
    inicializarFirebaseDiscretamente();
    sincronizarGeracaoFirebaseDiscretamente();
    inserirEstilos();
    limparCacheVencido(true);
    acompanharInteracaoDoUsuario();
    prepararPausaModalManifestacao();
    prepararObservadorVisibilidade();
    prepararControleFilaRelatorioCargas();
    varrerTabela();
    observarMudancasDaPagina();
    prepararObservadorMetadadosNotas();
    prepararCapturaCompradorParaRecebimento();
    iniciarPonteCacheSefazIndependente();
    instalarPonteRenovacaoNfCRF();

    // Apenas uma conferência de segurança ocasional.
    // As novas linhas normalmente são detectadas pelo MutationObserver.
    setInterval(() => { atualizarCatalogo().then(()=>{ varrerTabela(); processarFila(); }); }, 60000);
    setInterval(() => limparCacheVencido(true), 30 * 60 * 1000);
    setInterval(() => sincronizarGeracaoFirebase(false).catch(() => {}), 5 * 60 * 1000);
    function limparContextoCompradorRecebimento() {
        try {
            sessionStorage.removeItem(CHAVE_CONTEXTO_RECEBIMENTO);
        } catch (_) {}
    }
    function carregarCompradoresPorNf() {
        try {
            const salvo = JSON.parse(
                localStorage.getItem(CHAVE_COMPRADORES_POR_NF_LOCAL) ||
                sessionStorage.getItem(CHAVE_COMPRADORES_POR_NF) ||
                "null"
            );
            if (!salvo || salvo.versao !== 1 || typeof salvo.registros !== "object") {
                return { versao: 1, registros: {} };
            }
            return salvo;
        } catch (_) {
            return { versao: 1, registros: {} };
        }
    }
    function carregarGeracaoFirebaseLocal() {
        try {
            const salvo = JSON.parse(localStorage.getItem(CHAVE_GERACAO_FIREBASE_LOCAL) || "null");
            const geracao = Math.max(GERACAO_PADRAO, Number(salvo?.geracao || GERACAO_PADRAO));
            const consultadoEm = Number(salvo?.consultadoEm || 0);
            return { geracao, consultadoEm };
        } catch (_) {
            return { geracao: GERACAO_PADRAO, consultadoEm: 0 };
        }
    }

    function salvarGeracaoFirebaseLocal(geracao, consultadoEm = Date.now()) {
        geracaoDadosAtual = Math.max(GERACAO_PADRAO, Number(geracao || GERACAO_PADRAO));
        geracaoConsultadaEm = Number(consultadoEm || Date.now());
        try {
            localStorage.setItem(CHAVE_GERACAO_FIREBASE_LOCAL, JSON.stringify({
                geracao: geracaoDadosAtual,
                consultadoEm: geracaoConsultadaEm
            }));
        } catch (_) {}
    }

    function geracaoDoRegistro(registro) {
        const valor = Number(registro?.geracaoDados || GERACAO_PADRAO);
        return Number.isFinite(valor) && valor >= GERACAO_PADRAO ? valor : GERACAO_PADRAO;
    }

    function carregarSyncRelacoes() {
        try {
            const salvo = JSON.parse(localStorage.getItem(CHAVE_SYNC_RELACOES) || "null");
            return salvo && typeof salvo === "object" ? salvo : {};
        } catch (_) {
            return {};
        }
    }

    function syncRelacaoRecente(chave) {
        const quando = Number(syncRelacoes?.[chave] || 0);
        return quando > 0 && Date.now() - quando < TTL_SYNC_RELACOES_MS;
    }

    function marcarSyncRelacao(chaves) {
        const agora = Date.now();
        for (const chave of chaves) syncRelacoes[chave] = agora;

        const entradas = Object.entries(syncRelacoes);
        if (entradas.length > CACHE_MAX_SYNC_RELACOES) {
            entradas
                .sort((a, b) => Number(a[1] || 0) - Number(b[1] || 0))
                .slice(0, entradas.length - CACHE_MAX_SYNC_RELACOES)
                .forEach(([chave]) => delete syncRelacoes[chave]);
        }

        try {
            localStorage.setItem(CHAVE_SYNC_RELACOES, JSON.stringify(syncRelacoes));
        } catch (_) {}
    }

    // ============================================================
    // SYNC_METADADOS_NF
    // Guarda localmente a última assinatura CONFIRMADA no Firebase.
    // Isso evita uma leitura Firebase para cada linha só para comparar status.
    // ============================================================
    function carregarSyncMetadadosNf() {
        try {
            const salvo = JSON.parse(localStorage.getItem(CHAVE_SYNC_METADADOS_NF) || "null");
            return salvo && typeof salvo === "object" ? salvo : {};
        } catch (_) {
            return {};
        }
    }

    function salvarSyncMetadadosNf() {
        const entradas = Object.entries(syncMetadadosNf);

        if (entradas.length > MAX_SYNC_METADADOS_NF) {
            entradas
                .sort((a, b) => Number(a[1]?.salvoEm || 0) - Number(b[1]?.salvoEm || 0))
                .slice(0, entradas.length - MAX_SYNC_METADADOS_NF)
                .forEach(([nfKey]) => delete syncMetadadosNf[nfKey]);
        }

        try {
            localStorage.setItem(CHAVE_SYNC_METADADOS_NF, JSON.stringify(syncMetadadosNf));
        } catch (_) {}
    }

    function obterChaveAcessoDaLinha(linha) {
        if (!linha) return "";

        const candidatos = [
            linha.querySelector("[data-chave]")?.getAttribute("data-chave"),
            linha.querySelector('[onclick*="exibirChave"]')?.getAttribute("onclick"),
            linha.querySelector('[id^="status_manifestacao_"]')?.getAttribute("id")
        ];

        for (const candidato of candidatos) {
            const encontrado = String(candidato || "").match(/(?:^|\D)(\d{44})(?:\D|$)/);
            if (encontrado?.[1]) return encontrado[1];
        }

        // FALLBACK_PESQUISA_POR_CHAVE
        // Em algumas respostas da Bluesoft a linha não repete os 44 dígitos.
        // Se existe exatamente uma chave de 44 dígitos nos inputs da página,
        // usamos a própria chave pesquisada.
        const chavesNosInputs = Array.from(
            document.querySelectorAll('input')
        )
            .map(input => somenteDigitos(input.value || ""))
            .filter(valor => valor.length === 44);

        const unicas = Array.from(new Set(chavesNosInputs));

        if (unicas.length === 1) {
            return unicas[0];
        }

        return "";
    }

    // ============================================================
    // PONTE_CANCELAMENTOS_INDEPENDENTES
    // NÃO usa Firebase para consultar, não altera a fila de compradores.
    // Lê um JSON compacto gravado pelo script SEFAZ Independente v1.3.
    // Uma NF inconclusiva ('I') NUNCA é interpretada como não cancelada.
    // ============================================================
    function atualizarCacheSefazIndependente(inicial = false) {
        let bruto = "";
        try {
            bruto = localStorage.getItem(CHAVE_CACHE_SEFAZ_INDEPENDENTE) || "";
        } catch (_) { return; }
        if (bruto === assinaturaCacheSefazIndependente) return;

        const atual = new Map();
        try {
            const payload = JSON.parse(bruto || "null");
            if (payload?.v === 1 && Array.isArray(payload.r)) {
                const agora = Date.now();
                for (const entrada of payload.r) {
                    if (!Array.isArray(entrada) || entrada.length !== 3) continue;
                    const nf = String(entrada[0] || "").trim();
                    const status = entrada[1];
                    const quando = Number(entrada[2]);
                    if (!/^\d+$/.test(nf) || status !== "C") continue;
                    if (!Number.isFinite(quando) || quando > agora ||
                        agora - quando > TTL_CANCELAMENTO_SEFAZ_MS) continue;
                    atual.set(nf, quando);
                }
            }
        } catch (erro) {
            // Mantém as evidências anteriores se o outro script ainda gravar o JSON.
            console.warn("[Comprador NF-e] Cache fiscal temporariamente inválido:", erro);
            return;
        }

        const anterior = cancelamentosSefazIndependentes;
        cancelamentosSefazIndependentes = atual;
        assinaturaCacheSefazIndependente = bruto;
        if (inicial) return;

        // Apenas novas confirmações que estejam em linhas da página atual.
        // Nenhuma varredura dos 12 mil registros do cache vira escrita em lote.
        const novas = new Set([...atual.keys()].filter(nf => !anterior.has(nf)));
        if (!novas.size) return;
        for (const campo of document.querySelectorAll(
            'tr input[type="hidden"][name^="notaFiscalKey"], ' +
            'tr input[type="hidden"][id^="notaFiscalKey"]'
        )) {
            const nf = String(campo.value || "").trim();
            if (!novas.has(nf)) continue;
            const linha = campo.closest("tr");
            if (!linha || !linha.isConnected || !linha.getClientRects().length) continue;
            agendarSincronizacaoMetadadosNota(linha, nf, 80);
            novas.delete(nf);
            if (!novas.size) break;
        }
    }

    function iniciarPonteCacheSefazIndependente() {
        // A alteração do localStorage em outra aba dispara 'storage'.
        window.addEventListener("storage", evento => {
            if (evento.key === CHAVE_CACHE_SEFAZ_INDEPENDENTE) {
                atualizarCacheSefazIndependente(false);
            }
        });
        // Na mesma aba NÃO existe evento 'storage': só comparamos o texto bruto.
        // Não cria requisição, DOM observer ou temporizadores por nota.
        setInterval(() => atualizarCacheSefazIndependente(false), 1800);
    }

    function obterNfAtualDaLinha(linha) {
        // Input antes de dataset: a Bluesoft pode reutilizar <tr> em outra pesquisa.
        const input = linha?.querySelector(
            'input[type="hidden"][name^="notaFiscalKey"], ' +
            'input[type="hidden"][id^="notaFiscalKey"]'
        );
        const doInput = String(input?.value || "").trim();
        if (/^\d+$/.test(doInput)) return doInput;
        return String(linha?.dataset?.clnCompradorNota || "").trim();
    }

    // ============================================================
    // CTRL + F: STATUS_FECHADA_INDEPENDENTE_DA_CARGA
    //
    // Esta rotina NÃO depende do comprador e NÃO depende do modo
    // "Somente com carga". Ela lê diretamente os ícones da linha.
    //
    // Regra:
    // - "Nota fiscal fechada" + não cancelada => recebida.
    // - "cancelada pelo emitente ... SEFAZ" => cancelada.
    // ============================================================
    function obterEstadoFechamentoDaLinha(linha) {
        if (!linha) {
            return {
                notaFechada: false,
                canceladaSefaz: false,
                recebimentoConfirmado: false,
                estadoRecebimentoDerivado: "desconhecido"
            };
        }

        const imagens = [
            ...linha.querySelectorAll(
                'img[title], img[alt], img[src], [title]'
            )
        ];

        const notaFechada = imagens.some(elemento => {
            const texto = normalizarTexto(
                [
                    elemento.getAttribute?.("title"),
                    elemento.getAttribute?.("alt"),
                    elemento.getAttribute?.("src"),
                    elemento.getAttribute?.("normalicon")
                ]
                    .filter(Boolean)
                    .join(" ")
            );

            return (
                texto.includes("nota fiscal fechada") ||
                /(?:^|\/)lock\.png(?:\?|$)/i.test(
                    String(
                        elemento.getAttribute?.("src") || ""
                    )
                )
            );
        });

        const canceladaPorIcone = imagens.some(elemento => {
            const texto = normalizarTexto(
                [
                    elemento.getAttribute?.("title"),
                    elemento.getAttribute?.("alt")
                ]
                    .filter(Boolean)
                    .join(" ")
            );

            return (
                texto.includes("cancelada") &&
                texto.includes("sefaz")
            );
        });

        const nfAtual = obterNfAtualDaLinha(linha);
        const canceladaSefaz = canceladaPorIcone ||
            cancelamentosSefazIndependentes.has(nfAtual) ||
            syncMetadadosNf?.[nfAtual]?.canceladaSefaz === true;

        // Cadeado significa FECHADA. Sem prova fiscal, não é possível afirmar
        // que está NÃO cancelada; quando houver confirmação C, ela prevalece.
        const recebimentoConfirmado = notaFechada && !canceladaSefaz;

        let estadoRecebimentoDerivado = "pendente";

        if (canceladaSefaz) {
            estadoRecebimentoDerivado =
                "cancelada_sefaz";
        } else if (recebimentoConfirmado) {
            estadoRecebimentoDerivado =
                "recebida";
        }

        return {
            notaFechada,
            canceladaSefaz,
            recebimentoConfirmado,
            estadoRecebimentoDerivado
        };
    }

    // ============================================================
    // CARGA_MINIMA_DA_LINHA — CTRL + F: CARGA_MINIMA_DA_LINHA
    //
    // Não consulta tela de carga. Apenas aproveita o número que a própria
    // Consulta de NF-e já colocou no HTML da linha.
    // ============================================================
    function obterCargaMinimaDaLinha(linha) {
        if (!linha) {
            return {
                conhecida: false,
                numeroCarga: 0
            };
        }

        const html = String(linha.outerHTML || "");

        // Formato conhecido da Bluesoft:
        // visualizarNotaFiscal(nfKey, ..., ..., numeroCarga, ...)
        const match = html.match(
            /visualizarNotaFiscal\s*\(\s*['"]?(\d+)['"]?\s*,\s*(?:true|false)\s*,\s*(?:true|false)\s*,\s*['"]?(\d+)['"]?/i
        );

        if (match) {
            return {
                conhecida: true,
                numeroCarga: Math.max(
                    0,
                    Number(match[2] || 0)
                )
            };
        }

        // Fallback: tenta achar uma célula/atributo que mencione carga.
        const candidato =
            linha.querySelector(
                '[data-carga], .coluna-carga, td.carga'
            );

        if (candidato) {
            const bruto =
                candidato.getAttribute?.("data-carga") ||
                candidato.textContent ||
                "";

            const numero =
                somenteDigitos(bruto);

            return {
                conhecida: true,
                numeroCarga:
                    numero ? Number(numero) : 0
            };
        }

        return {
            conhecida: false,
            numeroCarga: 0
        };
    }

    function obterStatusRecebimentoDaLinha(linha) {
        if (!linha) return "";

        const estado =
            obterEstadoFechamentoDaLinha(linha);

        // Fechada/cancelada é lida diretamente da própria linha,
        // mesmo se não existir alterarStatusDeRecebimento().
        if (estado.notaFechada) {
            return estado.canceladaSefaz
                ? "Nota fiscal fechada - cancelada na SEFAZ"
                : "Nota fiscal fechada";
        }

        if (estado.canceladaSefaz) {
            return "Cancelada na SEFAZ";
        }

        const areaStatus =
            linha.querySelector(
                '[onclick*="alterarStatusDeRecebimento"]'
            );

        if (!areaStatus) return "";

        const elementoComTitulo =
            areaStatus.querySelector(
                '[title*="Status do recebimento"]'
            ) ||
            areaStatus.querySelector("[title]") ||
            areaStatus;

        const titulo = limparEspacos(
            elementoComTitulo?.getAttribute?.("title") ||
            elementoComTitulo?.getAttribute?.("alt") ||
            areaStatus.textContent ||
            ""
        );

        if (!titulo) return "";

        const encontrado = titulo.match(
            /Status\s+do\s+recebimento\s*:\s*([^(]+)/i
        );

        if (encontrado?.[1]) {
            return limparEspacos(encontrado[1]);
        }

        return limparEspacos(titulo);
    }

    function obterMetadadosNotaDaLinha(linha, notaFiscalKey) {
        const nfKey =
            String(
                notaFiscalKey ||
                obterNotaFiscalKey(linha) ||
                ""
            ).trim();

        if (!/^\d+$/.test(nfKey)) return null;

        const chaveAcesso =
            obterChaveAcessoDaLinha(linha);

        const statusRecebimento =
            obterStatusRecebimentoDaLinha(linha);

        const estado =
            obterEstadoFechamentoDaLinha(linha);

        const carga =
            obterCargaMinimaDaLinha(linha);

        if (
            !chaveAcesso &&
            !statusRecebimento &&
            !estado.notaFechada &&
            !estado.canceladaSefaz &&
            !carga.conhecida
        ) {
            return null;
        }

        const assinatura = [
            chaveAcesso,
            normalizarTexto(statusRecebimento),
            estado.notaFechada ? "F1" : "F0",
            estado.canceladaSefaz ? "C1" : "C0",
            estado.recebimentoConfirmado ? "R1" : "R0",
            estado.estadoRecebimentoDerivado,
            carga.conhecida ? `K${Number(carga.numeroCarga || 0)}` : "K?"
        ].join("|");

        return {
            nfKey,
            chaveAcesso,
            statusRecebimento,

            notaFechada:
                estado.notaFechada,

            canceladaSefaz:
                estado.canceladaSefaz,

            recebimentoConfirmado:
                estado.recebimentoConfirmado,

            estadoRecebimentoDerivado:
                estado.estadoRecebimentoDerivado,

            cargaConhecida:
                Boolean(carga.conhecida),

            numeroCarga:
                Number(carga.numeroCarga || 0),

            temCarga:
                Boolean(
                    carga.conhecida &&
                    Number(carga.numeroCarga || 0) > 0
                ),

            assinatura
        };
    }

    function metadadosNfJaSincronizados(metadados) {
        const salvo =
            syncMetadadosNf?.[metadados?.nfKey];

        if (!salvo) return false;

        // NF_FECHADA_TERMINAL
        // Depois de recebida/fechada, não grava novamente só porque a tabela
        // foi redesenhada, recarregada ou a carga mudou.
        //
        // Exceção importante: se posteriormente aparecer cancelamento SEFAZ,
        // permitimos UMA correção terminal.
        if (salvo.terminal === true) {
            const cancelamentoNovo =
                metadados?.canceladaSefaz === true &&
                salvo.canceladaSefaz !== true;

            return !cancelamentoNovo;
        }

        return (
            String(salvo.assinatura || "") ===
            String(metadados?.assinatura || "")
        );
    }

    function cancelarAgendamentoSyncMetadados(notaFiscalKey) {
        const nfKey = String(notaFiscalKey || "").trim();
        const timer = timersSyncMetadadosNf.get(nfKey);
        if (timer) clearTimeout(timer);
        timersSyncMetadadosNf.delete(nfKey);
    }

    function marcarMetadadosNfSincronizados(metadados) {
        if (!metadados?.nfKey || !metadados?.assinatura) return;
        // Uma gravação mais antiga não deve rebaixar confirmação positiva.
        if (syncMetadadosNf?.[metadados.nfKey]?.canceladaSefaz === true &&
            !metadados.canceladaSefaz) return;

        cancelarAgendamentoSyncMetadados(metadados.nfKey);
        falhasSyncMetadadosNf.delete(metadados.nfKey);

        syncMetadadosNf[metadados.nfKey] = {
            assinatura: metadados.assinatura,
            chaveAcesso:
                metadados.chaveAcesso || "",
            statusRecebimento:
                metadados.statusRecebimento || "",

            notaFechada:
                Boolean(metadados.notaFechada),

            canceladaSefaz:
                Boolean(metadados.canceladaSefaz),

            recebimentoConfirmado:
                Boolean(
                    metadados.recebimentoConfirmado
                ),

            estadoRecebimentoDerivado:
                metadados.estadoRecebimentoDerivado ||
                "desconhecido",

            cargaConhecida:
                Boolean(metadados.cargaConhecida),

            numeroCarga:
                Number(metadados.numeroCarga || 0),

            temCarga:
                Boolean(metadados.temCarga),

            // Fechada recebida ou cancelada vira estado terminal.
            terminal:
                Boolean(
                    metadados.recebimentoConfirmado ||
                    metadados.canceladaSefaz
                ),

            salvoEm: Date.now()
        };

        salvarSyncMetadadosNf();
    }

    function agendarSincronizacaoMetadadosNota(
        linha,
        notaFiscalKey,
        atrasoMs = ATRASO_SYNC_METADADOS_INICIAL_MS
    ) {
        const metadados = obterMetadadosNotaDaLinha(linha, notaFiscalKey);
        if (!metadados || metadadosNfJaSincronizados(metadados)) return;

        // FECHADA_PRIORIDADE
        // Cadeado/cancelamento já é informação final: grava praticamente na hora.
        if (
            metadados.notaFechada ||
            metadados.canceladaSefaz
        ) {
            atrasoMs = Math.min(
                Number(atrasoMs || 0),
                80
            );
        }

        const falhouEm = Number(falhasSyncMetadadosNf.get(metadados.nfKey) || 0);
        if (falhouEm && Date.now() - falhouEm < RETENTATIVA_SYNC_METADADOS_MS) return;

        cancelarAgendamentoSyncMetadados(metadados.nfKey);

        const timer = setTimeout(() => {
            timersSyncMetadadosNf.delete(metadados.nfKey);

            const linhaAtual = linhaDaNotaFiscalKey(metadados.nfKey) || linha;
            sincronizarMetadadosNotaFirebase(linhaAtual, metadados.nfKey).catch(() => {});
        }, Math.max(0, Number(atrasoMs || 0)));

        timersSyncMetadadosNf.set(metadados.nfKey, timer);
    }

    async function sincronizarMetadadosNotaFirebase(linha, notaFiscalKey) {
        const metadados = obterMetadadosNotaDaLinha(linha, notaFiscalKey);
        if (!metadados || metadadosNfJaSincronizados(metadados)) return false;
        if (gravacoesMetadadosEmCurso.has(metadados.nfKey)) return false;
        gravacoesMetadadosEmCurso.add(metadados.nfKey);

        try {
            const db = await obterFirestore();
            const agora = Date.now();

            const dados = {
                nfKey: metadados.nfKey,

                // STATUS_FECHADA_INDEPENDENTE_DA_CARGA
                // merge:true => pode coexistir com o script Carga + Relatório.
                notaFechada:
                    Boolean(metadados.notaFechada),

                canceladaSefaz:
                    Boolean(metadados.canceladaSefaz),

                recebimentoConfirmado:
                    Boolean(
                        metadados.recebimentoConfirmado
                    ),

                estadoRecebimentoDerivado:
                    metadados.estadoRecebimentoDerivado ||
                    "desconhecido",

                estadoBluesoftVerificadoEmMs:
                    agora,

                statusRecebimentoAtualizadoEmMs:
                    agora,

                estadoBluesoftSchema: 2,

                metadadosLinhaAtualizadosEmMs:
                    agora,

                // Ajuda outros consumidores a saber que não precisam
                // monitorar novamente uma NF já encerrada.
                estadoTerminal:
                    Boolean(
                        metadados.recebimentoConfirmado ||
                        metadados.canceladaSefaz
                    )
            };

            // REGRA DE SEGURANÇA:
            // Sem evidência de cancelamento, NUNCA escrever false em
            // canceladaSefaz (poderia apagar um true de outro navegador).
            // Cadeado sem cancelamento confirmado não prova recebimento físico.
            if (metadados.canceladaSefaz) {
                dados.recebimentoConfirmado = false;
                dados.estadoRecebimentoDerivado = "cancelada_sefaz";
                dados.estadoTerminal = true;
                dados.cancelamentoSefazOrigem =
                    cancelamentosSefazIndependentes.has(metadados.nfKey)
                        ? "cache-verificador-sefaz-independente"
                        : "icone-bluesoft-ou-confirmacao-anterior";
                dados.cancelamentoSefazConfirmadoEmMs =
                    cancelamentosSefazIndependentes.get(metadados.nfKey) || agora;
            } else {
                delete dados.canceladaSefaz;
                delete dados.recebimentoConfirmado;
                delete dados.estadoRecebimentoDerivado;
                delete dados.estadoTerminal;
            }
            dados.recebimentoInferidoDoCadeado =
                Boolean(metadados.notaFechada && !metadados.canceladaSefaz);

            // CARGA_MINIMA_DA_LINHA
            // Só grava quando a própria linha entregou essa informação.
            if (metadados.cargaConhecida) {
                dados.numeroCarga =
                    Number(metadados.numeroCarga || 0);

                dados.temCarga =
                    Number(metadados.numeroCarga || 0) > 0;

                dados.cargaVerificadaEmMs =
                    agora;

                dados.cargaOrigem =
                    "linha-consulta-nfe";
            }

            if (metadados.chaveAcesso) {
                dados.chaveAcesso =
                    metadados.chaveAcesso;
            }

            if (metadados.statusRecebimento) {
                dados.statusRecebimento =
                    metadados.statusRecebimento;
            }

            await db.collection("notas").doc(metadados.nfKey).set(
                dados,
                { merge: true }
            );

            economia292.gravacoesMetadados++;
            marcarMetadadosNfSincronizados(metadados);
            return true;
        } catch (erro) {
            falhasSyncMetadadosNf.set(metadados.nfKey, Date.now());

            console.warn(
                `[Comprador NF-e] Falha ao gravar status da NF ${metadados.nfKey}: ${resumirErro(erro)}`
            );

            return false;
        } finally {
            gravacoesMetadadosEmCurso.delete(metadados.nfKey);
            // Se o fiscal confirmou cancelamento enquanto uma escrita antiga
            // estava em andamento, programa uma única correção posterior.
            if (!metadados.canceladaSefaz &&
                cancelamentosSefazIndependentes.has(metadados.nfKey)) {
                const atual = linhaDaNotaFiscalKey(metadados.nfKey);
                if (atual) agendarSincronizacaoMetadadosNota(
                    atual, metadados.nfKey, 100
                );
            }
        }
    }

    function prepararObservadorMetadadosNotas() {
        const observer = new MutationObserver(mudancas => {
            if (pausaModalManifestacao) return;
            const nfs = new Set();

            for (const mudanca of mudancas) {
                let linha = null;

                if (mudanca.target instanceof Element) {
                    linha = mudanca.target.closest("tr[data-cln-comprador-nota], tr.nowrap");
                }

                if (!linha && mudanca.type === "childList") {
                    for (const no of mudanca.addedNodes) {
                        if (!(no instanceof Element)) continue;
                        linha = no.matches?.("tr")
                            ? no
                            : no.closest?.("tr[data-cln-comprador-nota], tr.nowrap");

                        if (linha) break;
                    }
                }

                if (!linha) continue;

                const nfKey = obterNotaFiscalKey(linha);
                if (nfKey) nfs.add(nfKey);
            }

            for (const nfKey of nfs) {
                const linha = linhaDaNotaFiscalKey(nfKey);
                if (linha) {
                    agendarSincronizacaoMetadadosNota(
                        linha,
                        nfKey,
                        ATRASO_SYNC_METADADOS_MUDANCA_MS
                    );
                }
            }
        });

        observer.observe(document.body, {
            attributes: true,
            attributeFilter: ["title", "alt", "src", "data-chave"],
            childList: true,
            subtree: true
        });
    }

    // DADOS_ITENS_NF_V1 — somente itens efetivamente faturados.
    function codigoProdutoValido(valor) {
        const texto = String(valor ?? "").trim();
        return /^\d+$/.test(texto) && Number.isSafeInteger(Number(texto)) && Number(texto) > 0
            ? String(Number(texto)) : "";
    }

    function numeroNfOuNulo(valor) {
        return typeof valor === "number" && Number.isFinite(valor) && valor >= 0 ? valor : null;
    }

    function montarDadosItensNf(itens, origem, completa, totalNaoFaturados = null, nfKey = "") {
        const semCadastro = itens.filter(i => i.semCadastro === true).length;
        return {
            versao: VERSAO_DADOS_ITENS_NF,
            notaFiscalKey: String(nfKey),
            analiseCompleta: completa === true,
            coletadoEm: Date.now(),
            origem,
            totalItens: itens.length,
            totalItensSemCadastro: semCadastro,
            possuiItemSemCadastro: semCadastro > 0,
            totalItensNaoFaturados: totalNaoFaturados,
            itens
        };
    }

    function dadosItensValidos(dados, nfKey, aceitarFallback = true) {
        if (!dados || dados.versao !== VERSAO_DADOS_ITENS_NF ||
            String(dados.notaFiscalKey) !== String(nfKey) ||
            !Array.isArray(dados.itens) || !dados.itens.length ||
            dados.totalItens !== dados.itens.length ||
            !Number.isFinite(dados.coletadoEm)) return false;
        const semCadastro = dados.itens.filter(i => i?.semCadastro === true).length;
        if (dados.totalItensSemCadastro !== semCadastro || dados.possuiItemSemCadastro !== (semCadastro > 0)) return false;
        if (dados.analiseCompleta !== true && !aceitarFallback) return false;
        if (!dados.itens.every(i => i && (i.semCadastro === true
            ? i.produtoKey === null : !!codigoProdutoValido(i.produtoKey)))) return false;
        const ttl = dados.analiseCompleta !== true ? TTL_ITENS_FALLBACK_MS
            : semCadastro ? TTL_ITENS_SEM_CADASTRO_MS : CACHE_TTL_NOTAS_MS;
        const idade = Date.now() - dados.coletadoEm;
        return idade >= 0 && idade < ttl;
    }

    function produtosDosItensNf(dados) {
        const mapa = new Map();
        for (const item of dados?.itens || []) {
            const codigo = codigoProdutoValido(item.produtoKey);
            if (codigo && !mapa.has(codigo)) mapa.set(codigo, { codigo, descricao: item.descricao });
        }
        return [...mapa.values()];
    }

    function estruturaNotaValida(registro, nfKey) {
        if (!cacheNotaValido(registro) || !Array.isArray(registro.produtos) ||
            !dadosItensValidos(registro.dadosItensNf, nfKey)) return false;
        const esperados = produtosDosItensNf(registro.dadosItensNf).map(p => p.codigo).sort();
        const salvos = registro.produtos.map(p => String(p.codigo)).sort();
        return JSON.stringify(esperados) === JSON.stringify(salvos);
    }

    function dadosItensParaPublicar(estado, nfKey) {
        return dadosItensValidos(estado?.dadosItensNf, nfKey) ? estado.dadosItensNf : null;
    }

    // Diagnóstico local para suporte. Nenhuma consulta ou escrita adicional.
    window.__crfDiagnosticoCompradores = () => JSON.parse(JSON.stringify({versao:"2.9.2",catalogoVigente:catalogoVigente(),erroCatalogo,coletadoEm:catalogo?.coletadoEm||null,setores:Object.values(catalogo?.porKey||{}),compradores:Object.values(MAPA_DE_COMPRADORES).filter((n,i,a)=>a.indexOf(n)===i),produtosLocais:Object.keys(cache.produtos).length,produtosPendentes:Object.entries(cache.produtos).filter(([,p])=>!registroSetorAtual(p)).map(([codigo,p])=>({codigo,setorKey:p.setorKey,comprador:p.compradorSalvo||p.comprador||"",motivo:"Vínculo a confirmar"})),notasLocais:Object.keys(cache.notas).length,economia:{...economia292,pendentes:pendentes292.size, indexedDBDisponivel:dbDisponivel292}}));
    // Diagnóstico de leitura local, não consulta nem altera a NF/Firebase.
    window.__clnDiagnosticoItensNf = nfKey => {
        const chave = String(nfKey || "");
        const estado = estados.get(chave);
        const dados = estado?.dadosItensNf || cache.notas[chave]?.dadosItensNf ||
            carregarCompradoresPorNf()?.registros?.[chave]?.dadosItensNf || null;
        return JSON.parse(JSON.stringify({
            notaFiscalKey: chave,
            estado: estado?.tipo || null,
            compradores: estado?.compradores || [],
            produtoCodigos: estado?.produtoCodigos || produtosDosItensNf(dados).map(p => p.codigo),
            dadosItensNf: dados,
            dadosItensVigentes: dadosItensValidos(dados, chave)
        }));
    };

    function obterEstadoLocalDaNf(notaFiscalKey) {
        const nfKey = String(notaFiscalKey || "").trim();
        if (!nfKey) return null;

        const mapa = carregarCompradoresPorNf();
        const registro = mapa?.registros?.[nfKey];
        if (!registro) return null;
        if (Number(registro.expiraEm || 0) <= Date.now()) return null;
        if (geracaoDoRegistro(registro) < geracaoDadosAtual) return null;
        if (Number(registro.revisaoApuracaoCompradores || 0) !== REVISAO_APURACAO_COMPRADORES_NF) return null;
        if (!vinculoAtualDaNota(registro)) return null;
        if (!dadosItensValidos(registro.dadosItensNf, nfKey)) return null;
        const codigosFaturados = produtosDosItensNf(registro.dadosItensNf).map(p => p.codigo).sort();
        if (JSON.stringify(codigosFaturados) !== JSON.stringify((registro.produtoCodigos || []).slice().sort())) return null;

        const compradores = Array.isArray(registro.compradores)
            ? registro.compradores.map(limparEspacos).filter(Boolean)
            : [];
        if (!compradores.length) return null;

        const produtoCodigos = Array.isArray(registro.produtoCodigos)
            ? registro.produtoCodigos.map(v => String(v || "").trim()).filter(Boolean)
            : [];

        return {
            tipo: "concluido",
            compradores,
            setores: Array.isArray(registro.setores) ? registro.setores : [],
            produtoCodigos,
            totalProdutos: produtoCodigos.length,
            totalCompradores: compradores.length,
            produtoCompradores: Array.isArray(registro.produtoCompradores) ? registro.produtoCompradores : [],
            cache: true,
            fonte: "local-nf",
            geracaoDados: geracaoDoRegistro(registro),
            coletaCompleta: true,
            dadosItensNf: registro.dadosItensNf
        };
    }

    function obterEstruturaLocalDaNf(notaFiscalKey) {
        const nfKey = String(notaFiscalKey || "").trim();
        if (!nfKey) return null;

        const mapa = carregarCompradoresPorNf();
        const registro = mapa?.registros?.[nfKey];
        if (!registro || Number(registro.expiraEm || 0) <= Date.now()) return null;

        if (!dadosItensValidos(registro.dadosItensNf, nfKey)) return null;
        const produtos = produtosDosItensNf(registro.dadosItensNf);
        return {
            produtos,
            dadosItensNf: registro.dadosItensNf,
            motivo: produtos.length ? "" : "Sem produto cadastrado",
            salvoEm: registro.dadosItensNf.coletadoEm,
            origem: "local-nf-estrutura"
        };
    }

    function salvarCompradorPorNf(notaFiscalKey, estado) {
        const nfKey = String(notaFiscalKey || "").trim();
        const compradores = Array.from(new Set(
            (Array.isArray(estado?.compradores) ? estado.compradores : [])
                .map(limparEspacos)
                .filter(Boolean)
        ));

        if (!/^\d+$/.test(nfKey) || !compradores.length) return false;

        const mapa = carregarCompradoresPorNf();
        const agora = Date.now();
        const dadosPublicados = dadosItensParaPublicar(estado, nfKey);
        if (!dadosPublicados) return false;
        const ttlItens = dadosPublicados.analiseCompleta !== true ? TTL_ITENS_FALLBACK_MS : dadosPublicados.possuiItemSemCadastro ? TTL_ITENS_SEM_CADASTRO_MS : CACHE_TTL_NOTAS_MS;

        mapa.versao = 1;
        mapa.registros = mapa.registros || {};
        const linha = linhaDaNotaFiscalKey(nfKey);
        const fornecedor = obterFornecedorDaLinha(linha);

        mapa.registros[nfKey] = {
            compradores,
            setores: Array.isArray(estado?.setores) ? estado.setores : [],
            produtoCodigos: Array.isArray(estado?.produtoCodigos) ? estado.produtoCodigos : [],
            fornecedor,
            geracaoDados: geracaoDadosAtual,
            mapaAssinatura: ASSINATURA_MAPA,
            revisaoApuracaoCompradores: REVISAO_APURACAO_COMPRADORES_NF,
            produtoCompradores: Array.isArray(estado?.produtoCompradores) ? estado.produtoCompradores : [],
            dadosItensNf: dadosPublicados,
            salvoEm: agora,
            expiraEm: dadosPublicados.coletadoEm + ttlItens
        };

        // Mantém o mapa local sob controle.
        for (const [chave, registro] of Object.entries(mapa.registros)) {
            if (!registro || Number(registro.expiraEm || 0) < agora) delete mapa.registros[chave];
        }
        const chaves = Object.keys(mapa.registros);
        if (chaves.length > CACHE_MAX_NOTAS) {
            chaves
                .sort((a, b) => Number(mapa.registros[a]?.salvoEm || 0) - Number(mapa.registros[b]?.salvoEm || 0))
                .slice(0, chaves.length - CACHE_MAX_NOTAS)
                .forEach(chave => delete mapa.registros[chave]);
        }

        let salvou = false;
        for (const [storage, chave] of [[localStorage, CHAVE_COMPRADORES_POR_NF_LOCAL], [sessionStorage, CHAVE_COMPRADORES_POR_NF]]) {
            try {
                storage.setItem(chave, JSON.stringify(mapa));
                salvou = true;
            } catch (erro) {
                // Os novos itens ocupam espaço: reduz os registros antigos sem perder a NF atual.
                const reduzido = { versao: 1, registros: { ...mapa.registros } };
                limitarRegistros(reduzido.registros, Math.max(1, Math.floor(Object.keys(reduzido.registros).length / 2)));
                reduzido.registros[nfKey] = mapa.registros[nfKey];
                try { storage.setItem(chave, JSON.stringify(reduzido)); salvou = true; }
                catch (_) { console.warn(`[Comprador NF-e] NF→comprador local: ${resumirErro(erro)}`); }
            }
        }
        return salvou;
    }
    function salvarContextoCompradorRecebimento(linha) {
        limparContextoCompradorRecebimento();

        const notaFiscalKey = obterNotaFiscalKey(linha);
        const estado = notaFiscalKey ? estados.get(notaFiscalKey) : null;
        const compradores = Array.from(new Set(
            (
                Array.isArray(estado?.compradores)
                    ? estado.compradores
                    : [...(linha?.querySelectorAll?.(".cln-comprador-nfe-nome") || [])]
                        .map(el => el.textContent)
            )
                .map(limparEspacos)
                .filter(Boolean)
        ));

        if (!notaFiscalKey) {
            console.warn("[Comprador NF-e] Não consegui identificar a NF clicada.");
            return false;
        }

        if (!catalogoVigente() || estado?.tipo !== "concluido" || estado?.coletaCompleta === false || !compradores.length) {
            console.warn(
                `[Comprador NF-e] NF ${notaFiscalKey}: a análise de compradores ainda não terminou.`
            );
            return false;
        }

        const agora = Date.now();
        const produtoCodigos = Array.from(new Set(
            (Array.isArray(estado?.produtoCodigos) ? estado.produtoCodigos : [])
                .map(v => String(v || "").trim())
                .filter(Boolean)
        ));
        const payload = {
            versao: 1,
            notaFiscalKey: String(notaFiscalKey),
            compradores,
            produtoCodigos,
            fornecedor: obterFornecedorDaLinha(linha),
            dadosItensNf: dadosItensParaPublicar(estado, notaFiscalKey),
            salvoEm: agora,
            expiraEm: agora + TTL_CONTEXTO_RECEBIMENTO_MS
        };

        try {
            sessionStorage.setItem(CHAVE_CONTEXTO_RECEBIMENTO, JSON.stringify(payload));
            return true;
        } catch (erro) {
            console.warn(`[Comprador NF-e] Contexto temporário: ${resumirErro(erro)}`);
            return false;
        }
    }

    function prepararCapturaCompradorParaRecebimento() {
        document.addEventListener("click", evento => {
            const alvo = evento.target instanceof Element ? evento.target : null;
            if (!alvo) return;

            const linha = alvo.closest("tr[data-cln-comprador-nota], tr.nowrap");
            if (!linha) return;

            const clicouStatus = Boolean(
                alvo.closest('[onclick*="alterarStatusDeRecebimento"]')
            );

            const clicouLancamento = Boolean(
                alvo.closest(".iconeNotaDespesaConsumo, .iconeNotaBemSemControlePatrimonial")
            );

            if (!clicouStatus && !clicouLancamento) return;

            salvarContextoCompradorRecebimento(linha);
        }, true);
    }

    function inserirEstilos() {
        if (document.getElementById("cln-comprador-nfe-estilos")) {
            return;
        }

        const style = document.createElement("style");
        style.id = "cln-comprador-nfe-estilos";
        style.textContent = `
            th.${CLASSE_COLUNA},
            td.${CLASSE_CELULA} {
                box-sizing: border-box !important;
                width: 180px !important;
                min-width: 180px !important;
                max-width: 180px !important;
                white-space: normal !important;
                vertical-align: middle !important;
            }

            th.${CLASSE_COLUNA} {
                text-align: center !important;
            }

            td.${CLASSE_CELULA} {
                padding: 5px 7px !important;
                text-align: center !important;
                line-height: 1.2 !important;
            }

            .cln-comprador-nfe-nome {
                display: block;
                color: #183b57;
                font-weight: 700;
                overflow-wrap: anywhere;
            }

            .cln-comprador-nfe-detalhe {
                display: block;
                margin-top: 2px;
                color: #687784;
                font-size: 10px;
            }

            .cln-comprador-nfe-status {
                color: #6d7780;
                font-size: 11px;
            }

            .cln-comprador-nfe-status.carregando::before {
                content: "";
                display: inline-block;
                width: 9px;
                height: 9px;
                margin-right: 5px;
                border: 2px solid #b8c6d1;
                border-top-color: #287bb5;
                border-radius: 50%;
                vertical-align: -1px;
                animation: cln-comprador-girar .75s linear infinite;
            }

            .cln-comprador-nfe-erro {
                display: block;
                color: #a63838;
                font-size: 10px;
            }

            .cln-comprador-nfe-repetir {
                margin-top: 4px;
                padding: 2px 7px;
                border: 1px solid #aeb9c2;
                border-radius: 3px;
                background: #fff;
                color: #344957;
                cursor: pointer;
                font-size: 10px;
            }

            .cln-fb-controles {
                display: inline-flex;
                gap: 2px;
                margin-left: 4px;
                vertical-align: middle;
            }

            .cln-fb-btn {
                min-width: 19px;
                height: 17px;
                padding: 0 3px;
                border: 1px solid #b9c3ca;
                border-radius: 3px;
                background: #fff;
                color: #53636f;
                font: 700 9px/15px Arial, sans-serif;
                cursor: pointer;
            }

            .cln-fb-btn.ativo {
                color: #183b57;
                border-color: #829aaa;
                background: #f2f7fa;
            }

            .cln-fb-flag {
                display: none;
                margin-left: 2px;
                color: #9a6300;
                font-size: 10px;
                font-weight: 700;
            }

            .cln-fb-flag.visivel { display: inline; }

            .cln-comprador-nfe-flag {
                margin-left: 3px;
                color: #9a6300;
                font-size: 10px;
                font-weight: 700;
            }

            @keyframes cln-comprador-girar {
                to { transform: rotate(360deg); }
            }
        `;
        document.head.appendChild(style);
    }
    function carregarCache() {
        const vazio = {
            versao: 2,
            notas: {},
            produtos: {}
        };

        try {
            const salvo = JSON.parse(localStorage.getItem(CACHE_KEY) || "null");
            if (!salvo || salvo.versao !== 2) {
                return vazio;
            }

            salvo.notas = salvo.notas && typeof salvo.notas === "object" ? salvo.notas : {};
            salvo.produtos = salvo.produtos && typeof salvo.produtos === "object" ? salvo.produtos : {};
            return salvo;
        } catch (erro) {
            console.warn(`[Comprador NF-e] Cache reiniciado: ${resumirErro(erro)}`);
            return vazio;
        }
    }

    function cacheNotaValido(registro) {
        return Boolean(
            registro &&
            Number.isFinite(Number(registro.salvoEm)) &&
            Date.now() - Number(registro.salvoEm) < CACHE_TTL_NOTAS_MS
        );
    }

    function cacheProdutoValido(registro) {
        return Boolean(
            registro &&
            Number.isFinite(Number(registro.salvoEm)) &&
            Date.now() - Number(registro.salvoEm) < CACHE_TTL_PRODUTOS_MS &&
            registroSetorAtual(registro) &&
            geracaoDoRegistro(registro) >= geracaoDadosAtual
        );
    }

    function limitarRegistros(objeto, limite) {
        const registros = Object.entries(objeto);
        if (registros.length <= limite) {
            return;
        }

        registros
            .sort((a, b) => Number(a[1]?.salvoEm || 0) - Number(b[1]?.salvoEm || 0))
            .slice(0, registros.length - limite)
            .forEach(([chave]) => delete objeto[chave]);
    }

    function limparCacheVencido(gravarDepois) {
        const agora = Date.now();
        let alterou = false;

        for (const [chave, registro] of Object.entries(cache.notas)) {
            if (!registro || agora - Number(registro.salvoEm || 0) >= CACHE_TTL_NOTAS_MS) {
                delete cache.notas[chave];
                alterou = true;
            }
        }

        for (const [chave, registro] of Object.entries(cache.produtos)) {
            if (!registro || agora - Number(registro.salvoEm || 0) >= CACHE_TTL_PRODUTOS_MS) {
                delete cache.produtos[chave];
                alterou = true;
            }
        }

        const notasAntes = Object.keys(cache.notas).length;
        const produtosAntes = Object.keys(cache.produtos).length;

        limitarRegistros(cache.notas, CACHE_MAX_NOTAS);
        limitarRegistros(cache.produtos, CACHE_MAX_PRODUTOS);

        alterou = alterou ||
            notasAntes !== Object.keys(cache.notas).length ||
            produtosAntes !== Object.keys(cache.produtos).length;

        if (gravarDepois && alterou) gravarCache(false);
    }

    function gravarCache(limparAntes = true) {
        if (limparAntes) {
            limparCacheVencido(false);
        }

        try {
            localStorage.setItem(CACHE_KEY, JSON.stringify(cache));
        } catch (erro) {
            console.warn(`[Comprador NF-e] Cache reduzido: ${resumirErro(erro)}`);

            // Se o navegador estiver sem espaço, mantém apenas a metade mais recente.
            limitarRegistros(cache.notas, Math.floor(CACHE_MAX_NOTAS / 2));
            limitarRegistros(cache.produtos, Math.floor(CACHE_MAX_PRODUTOS / 2));

            try {
                localStorage.setItem(CACHE_KEY, JSON.stringify(cache));
            } catch (segundoErro) {
                console.warn(`[Comprador NF-e] Cache indisponível: ${resumirErro(segundoErro)}`);
            }
        }
    }

    // ============================================================
    // CTRL + F: MODO_RELATORIO_CARGAS
    // ============================================================
    function prepararControleFilaRelatorioCargas() {
        let estadoInicial = window[CHAVE_GLOBAL_CONTROLE_CARGAS];

        // Plano B de comunicação: lê o marcador colocado no <html>
        // pelo script Carga + Relatório.
        if (!estadoInicial?.ativo) {
            const raiz = document.documentElement;
            const ativoPeloDom =
                raiz?.dataset?.clnCargaRelatorioAtivo === "1";

            if (ativoPeloDom) {
                estadoInicial = {
                    ativo: true,
                    nfKeys: String(
                        raiz.dataset.clnCargaRelatorioNfkeys || ""
                    )
                        .split(",")
                        .map(v => v.trim())
                        .filter(Boolean)
                };
            }
        }

        if (estadoInicial?.ativo) {
            aplicarControleFilaRelatorioCargas(estadoInicial);
        }

        window.addEventListener(
            EVENTO_CONTROLE_FILA_CARGAS,
            evento => {
                aplicarControleFilaRelatorioCargas(evento?.detail || {});
            }
        );
    }

    function aplicarControleFilaRelatorioCargas(controle) {
        const ativo = Boolean(controle?.ativo);
        const lista = Array.isArray(controle?.nfKeys)
            ? controle.nfKeys
            : [];

        modoRelatorioCargasAtivo = ativo;
        nfsPermitidasRelatorio = new Set(
            lista
                .map(v => String(v || "").trim())
                .filter(v => /^\d+$/.test(v))
        );

        // IMPORTANTE:
        // O modo Carga + Relatório controla SOMENTE a fila pesada
        // de descoberta de comprador/produtos.
        //
        // SYNC_METADADOS_NF continua rodando para TODAS as linhas
        // em varrerTabela(), inclusive as que não possuem carga.
        limparFilaForaDoRelatorio();

        if (!modoRelatorioCargasAtivo) {
            varrerTabela();
            return;
        }

        // Quando o relatório libera uma lista, processamos SOMENTE essas NFs,
        // mesmo que estejam fora da área visível da tela.
        for (const nfKey of nfsPermitidasRelatorio) {
            const linha = linhaDaNotaFiscalKey(nfKey);
            if (!linha) continue;

            observadorVisibilidade?.unobserve(linha);
            enfileirarNota(nfKey);
        }

        processarFila();
    }

    function nfPermitidaNoModoRelatorio(notaFiscalKey) {
        if (!modoRelatorioCargasAtivo) return true;

        const nfKey = String(notaFiscalKey || "").trim();
        return nfsPermitidasRelatorio.has(nfKey);
    }

    function limparFilaForaDoRelatorio() {
        if (!modoRelatorioCargasAtivo) return;

        for (let i = fila.length - 1; i >= 0; i -= 1) {
            const nfKey = String(fila[i] || "").trim();

            if (nfsPermitidasRelatorio.has(nfKey)) continue;

            fila.splice(i, 1);
            notasNaFila.delete(nfKey);

            const estado = estados.get(nfKey);
            if (estado?.tipo === "fila") {
                definirEstado(nfKey, {
                    tipo: "aguardando",
                    mensagem: "Aguardando filtro de cargas"
                });
            }
        }
    }

    function prepararObservadorVisibilidade() {
        if (!("IntersectionObserver" in window)) {
            return;
        }

        observadorVisibilidade = new IntersectionObserver(
            entradas => {
                for (const entrada of entradas) {
                    if (!entrada.isIntersecting) {
                        continue;
                    }

                    const linha = entrada.target;
                    const notaFiscalKey = obterNotaFiscalKey(linha);

                    if (notaFiscalKey && nfPermitidaNoModoRelatorio(notaFiscalKey)) {
                        enfileirarNota(notaFiscalKey);
                    }
                }
            },
            {
                root: null,
                rootMargin: `${MARGEM_DE_CARREGAMENTO_PX}px 0px`,
                threshold: 0
            }
        );
    }

    function acompanharInteracaoDoUsuario() {
        const registrar = () => {
            ultimaInteracaoEm = Date.now();
        };

        document.addEventListener("pointerdown", registrar, {
            capture: true,
            passive: true
        });
        document.addEventListener("keydown", registrar, {
            capture: true
        });
        document.addEventListener("wheel", registrar, {
            capture: true,
            passive: true
        });
        document.addEventListener("touchstart", registrar, {
            capture: true,
            passive: true
        });
    }

    // ============================================================
    // PAUSA_MODAL_MANIFESTACAO
    // ============================================================
    function modalManifestacaoVisivel() {
        const modal = document.querySelector("#modal-manifestacao");
        if (!modal) return false;

        if (
            modal.classList.contains("in") ||
            modal.classList.contains("show") ||
            modal.getAttribute("aria-hidden") === "false"
        ) {
            return true;
        }

        const style = getComputedStyle(modal);
        return (
            style.display !== "none" &&
            style.visibility !== "hidden"
        );
    }

    function pausarParaModalManifestacao(origem = "") {
        clearTimeout(timerRetomadaModalManifestacao);

        if (!pausaModalManifestacao) {
            pausaModalManifestacao = true;
            console.log(
                "[Comprador NF-e] Pausado enquanto a manifestação NF-e está aberta" +
                (origem ? ` (${origem}).` : ".")
            );
        }

        // Segurança: se o clique não chegar a abrir a modal, libera sozinho.
        timerRetomadaModalManifestacao = setTimeout(() => {
            if (!modalManifestacaoVisivel()) {
                retomarDepoisDaModalManifestacao();
            }
        }, 4000);
    }

    function retomarDepoisDaModalManifestacao() {
        clearTimeout(timerRetomadaModalManifestacao);

        timerRetomadaModalManifestacao = setTimeout(() => {
            if (modalManifestacaoVisivel()) {
                pausarParaModalManifestacao("modal ainda visível");
                return;
            }

            if (!pausaModalManifestacao) return;

            pausaModalManifestacao = false;
            console.log("[Comprador NF-e] Manifestação fechada; processamento retomado.");

            // Atualiza apenas agora o que ficou pendente visualmente.
            for (const [nfKey, estado] of estados.entries()) {
                const linha = linhaDaNotaFiscalKey(nfKey);
                const celula = linha?.querySelector(`td.${CLASSE_CELULA}`);
                if (celula) {
                    renderizarEstadoNaCelula(celula, nfKey, estado);
                }
            }

            varrerTabela();
            processarFila();
        }, 350);
    }

    function prepararPausaModalManifestacao() {
        if (document.documentElement.dataset.clnPausaModalManifestacao === "1") {
            return;
        }

        document.documentElement.dataset.clnPausaModalManifestacao = "1";

        // Captura o clique ANTES do Bootstrap abrir a modal.
        document.addEventListener("click", evento => {
            const alvo = evento.target instanceof Element ? evento.target : null;
            if (!alvo) return;

            const disparador = alvo.closest(
                'a[href="#modal-manifestacao"], ' +
                '[data-target="#modal-manifestacao"], ' +
                '[data-toggle="modal"][href="#modal-manifestacao"]'
            );

            if (!disparador) return;

            // Importante: NÃO usamos preventDefault/stopPropagation.
            // A Bluesoft continua abrindo a modal normalmente.
            pausarParaModalManifestacao("clique");
        }, true);

        // Bootstrap da própria Bluesoft: reforça a pausa e detecta o fechamento.
        try {
            if (window.jQuery) {
                window.jQuery(document)
                    .on(
                        "show.bs.modal.clnCompradorNfe shown.bs.modal.clnCompradorNfe",
                        "#modal-manifestacao",
                        () => pausarParaModalManifestacao("Bootstrap")
                    )
                    .on(
                        "hidden.bs.modal.clnCompradorNfe",
                        "#modal-manifestacao",
                        retomarDepoisDaModalManifestacao
                    );
            }
        } catch (_) {}

        // Fallback para versões/telas em que os eventos Bootstrap não chegam.
        const observer = new MutationObserver(() => {
            const modal = document.querySelector("#modal-manifestacao");
            if (!modal) return;

            if (modalManifestacaoVisivel()) {
                pausarParaModalManifestacao("DOM");
            } else if (pausaModalManifestacao) {
                retomarDepoisDaModalManifestacao();
            }
        });

        observer.observe(document.documentElement, {
            attributes: true,
            attributeFilter: ["class", "style", "aria-hidden"],
            subtree: true
        });
    }

    function observarMudancasDaPagina() {
        const observer = new MutationObserver(mudancas => {
            if (pausaModalManifestacao) return;
            if (!mudancas.some(mudancaPodeConterNovaNota)) {
                return;
            }

            clearTimeout(agendamentoVarredura);
            agendamentoVarredura = setTimeout(varrerTabela, 100);
        });

        observer.observe(document.body, {
            childList: true,
            subtree: true
        });
    }

    function mudancaPodeConterNovaNota(mudanca) {
        for (const no of mudanca.addedNodes) {
            if (!(no instanceof Element)) {
                continue;
            }

            if (
                no.matches?.(
                    'input[type="hidden"][name^="notaFiscalKey"], ' +
                    'input[type="hidden"][id^="notaFiscalKey"]'
                ) ||
                no.querySelector?.(
                    'input[type="hidden"][name^="notaFiscalKey"], ' +
                    'input[type="hidden"][id^="notaFiscalKey"]'
                )
            ) {
                return true;
            }

            if (
                no.matches?.("tr") &&
                no.querySelector?.("th") &&
                normalizarTexto(no.textContent).includes("natureza")
            ) {
                return true;
            }
        }

        return false;
    }

    function varrerTabela() {
        if (pausaModalManifestacao) return;

        garantirCabecalho();
        if (!catalogoVigente()) {
            for(const [nf,e] of estados) if(e.tipo==="concluido"){estados.delete(nf);const linha=linhaDaNotaFiscalKey(nf);linha?.querySelector(`td.${CLASSE_CELULA}`)?.remove();}
        }

        const camposNota = document.querySelectorAll(
            'tr input[type="hidden"][name^="notaFiscalKey"], ' +
            'tr input[type="hidden"][id^="notaFiscalKey"]'
        );

        for (const campo of camposNota) {
            const linha = campo.closest("tr");
            if (!linha) {
                continue;
            }

            const notaFiscalKey = String(campo.value || "").trim();
            if (!/^\d+$/.test(notaFiscalKey)) {
                continue;
            }

            // CTRL + F: SYNC_METADADOS_NF
            //
            // NÃO colocar nfPermitidaNoModoRelatorio() aqui.
            // Esta sincronização é independente do comprador/carga.
            // Assim NF fechada é gravada mesmo quando Carga + Relatório
            // está limitando a fila de compradores.
            //
            // A varredura de 60 s é apenas rede de segurança.
            // MutationObserver cuida das mudanças reais.
            // Se a NF já virou terminal (fechada/cancelada), não toca no Firebase.
            agendarSincronizacaoMetadadosNota(
                linha,
                notaFiscalKey,
                ATRASO_SYNC_METADADOS_INICIAL_MS
            );

            if (!catalogoVigente()) continue; // metadados/SEFAZ acima permanecem independentes
            const e292=estados.get(notaFiscalKey), d292=e292?.dadosItensNf;
            if(d292 && ["concluido","vazio"].includes(e292.tipo) && !dadosItensValidos(d292,notaFiscalKey) && linha.getClientRects().length && linha.getBoundingClientRect().bottom>=-250 && linha.getBoundingClientRect().top<=innerHeight+250 && nfPermitidaNoModoRelatorio(notaFiscalKey)){
                if(!notasNaFila.has(notaFiscalKey)&&!consultasNfAtivasCRF.has(notaFiscalKey)&&!renovacoesNfCRF.has(notaFiscalKey)){economia292.revalidacoes++;enfileirarNota(notaFiscalKey,true);}continue;
            }
            if (
                linha.dataset.clnCompradorNota === notaFiscalKey &&
                linha.querySelector(`td.${CLASSE_CELULA}`)
            ) {
                continue;
            }

            prepararLinha(linha, notaFiscalKey);
        }
    }
    function prepararLinha(linha, notaFiscalKey) {
        const notaAnterior = linha.dataset.clnCompradorNota;

        if (notaAnterior && notaAnterior !== notaFiscalKey) {
            observadorVisibilidade?.unobserve(linha);
            linha.querySelector(`td.${CLASSE_CELULA}`)?.remove();
        }

        linha.dataset.clnCompradorNota = notaFiscalKey;
        garantirColunaNaTabela(linha.closest("table"));
        const celula = garantirCelula(linha);

        const estadoExistente = estados.get(notaFiscalKey);
        if (estadoExistente) {
            if (celula.dataset.clnCompradorRenderizado !== notaFiscalKey) {
                renderizarEstadoNaCelula(celula, notaFiscalKey, estadoExistente);
            }

            if (estadoExistente.tipo === "aguardando") {
                observarOuEnfileirar(linha, notaFiscalKey);
            }
            return;
        }

        const notaCache = cache.notas[notaFiscalKey];
        if (estruturaNotaValida(notaCache, notaFiscalKey)) {
            if (!notaCache.produtos.length) {
                definirEstado(notaFiscalKey, {
                    tipo: "vazio",
                    mensagem: notaCache.motivo || "Sem produto cadastrado",
                    dadosItensNf: notaCache.dadosItensNf,
                    cache: true
                });
                gravarNotaFirebase(notaFiscalKey,notaCache,[],obterFornecedorDaLinha(linha)).catch(()=>{});
                return;
            }

            // Atalho local apenas quando TODOS os códigos têm setor conhecido.
            // Cache parcial de versões antigas NÃO pode atribuir a nota inteira
            // ao comprador do primeiro produto.
            if (lerModoFonte() === "firebase") {
                const unicos = produtosUnicosDaNota(notaCache);
                const prontos = unicos.length && unicos.every(p => {
                    const salvo = cache.produtos[p.codigo];
                    return cacheProdutoValido(salvo) && String(salvo?.setorKey || "").trim();
                });
                if (prontos) {
                    const resultados = unicos.map(p => ({
                        ...p, ...cache.produtos[p.codigo], codigo: p.codigo,
                        descricao: p.descricao || cache.produtos[p.codigo]?.descricao || ""
                    }));
                    const estado = criarEstadoTodosProdutos(notaCache, resultados, true);
                    estado.fonte = "local";
                    economia292.local++;
                    definirEstado(notaFiscalKey, estado);
                    // Atualiza a NF compartilhada em segundo plano na nova revisão,
                    // sem abrir cadastros nem fazer leituras de produtos.
                    if (estado.tipo === "concluido") {
                        gravarNotaFirebase(
                            notaFiscalKey, notaCache, resultados, obterFornecedorDaLinha(linha)
                        ).catch(() => {});
                    }
                    return;
                }
            }
        }

        definirEstado(notaFiscalKey, {
            tipo: "aguardando",
            mensagem: "Aguardando produtos"
        });
        observarOuEnfileirar(linha, notaFiscalKey);
    }

    function observarOuEnfileirar(linha, notaFiscalKey) {
        if (!nfPermitidaNoModoRelatorio(notaFiscalKey)) {
            observadorVisibilidade?.unobserve(linha);
            return;
        }

        if (modoRelatorioCargasAtivo) {
            // No modo relatório, a lista permitida é pequena.
            // Não esperamos scroll: processamos diretamente.
            enfileirarNota(notaFiscalKey);
            return;
        }

        if (estaProximoDaTela(linha) || !observadorVisibilidade) {
            enfileirarNota(notaFiscalKey);
        } else {
            observadorVisibilidade.observe(linha);
        }
    }

    function estaProximoDaTela(elemento) {
        const retangulo = elemento.getBoundingClientRect();
        return (
            retangulo.bottom >= -MARGEM_DE_CARREGAMENTO_PX &&
            retangulo.top <= window.innerHeight + MARGEM_DE_CARREGAMENTO_PX
        );
    }

    function obterNotaFiscalKey(linha) {
        const peloDataset = String(linha?.dataset?.clnCompradorNota || "").trim();
        if (/^\d+$/.test(peloDataset)) {
            return peloDataset;
        }

        const campo = linha?.querySelector(
            'input[type="hidden"][name^="notaFiscalKey"], ' +
            'input[type="hidden"][id^="notaFiscalKey"]'
        );
        const peloCampo = String(campo?.value || "").trim();
        if (/^\d+$/.test(peloCampo)) {
            return peloCampo;
        }

        const icone = linha?.querySelector('[onclick*="visualizarConfrontoNotaFiscalXPedido"]');
        const encontrado = String(icone?.getAttribute("onclick") || "")
            .match(/visualizarConfrontoNotaFiscalXPedido\s*\(\s*(\d+)/);

        return encontrado?.[1] || "";
    }

    function linhaDaNotaFiscalKey(notaFiscalKey) {
        const chave = String(notaFiscalKey || "").trim();
        if (!chave) return null;
        return [...document.querySelectorAll("tr.nowrap, tr[data-cln-comprador-nota]")]
            .find(linha => obterNotaFiscalKey(linha) === chave) || null;
    }

    function obterFornecedorDaLinha(linha) {
        if (!linha) return { cnpj: "", cnpjNumeros: "", nome: "", pessoaKey: "", loja: "" };

        const remetente = linha.querySelector(".coluna-remetente");
        const linkPessoa = remetente?.querySelector('a[onclick*="verPessoa"]');
        const onclick = String(linkPessoa?.getAttribute("onclick") || "");
        const pessoaKey = onclick.match(/verPessoa\s*\(\s*(\d+)/)?.[1] || "";
        const nome = limparEspacos(
            remetente?.getAttribute("data-sort-value") ||
            linkPessoa?.textContent ||
            remetente?.textContent ||
            ""
        );
        const cnpj = limparEspacos(linha.querySelector(".coluna-cpf-cnpj")?.textContent || "");
        const cnpjNumeros = somenteDigitos(cnpj);
        const loja = limparEspacos(linha.querySelector(".coluna-loja")?.textContent || "");

        return { cnpj, cnpjNumeros, nome, pessoaKey, loja };
    }

    function garantirCelula(linha) {
        let celula = linha.querySelector(`td.${CLASSE_CELULA}`);
        if (!celula) {
            celula = document.createElement("td");
            celula.className = CLASSE_CELULA;
            linha.appendChild(celula);
        }
        return celula;
    }

    function garantirCabecalho() {
        const existentes = document.querySelectorAll(`th.${CLASSE_COLUNA}`);
        if (existentes.length) {
            for (const th of existentes) montarControlesFirebase(th);
            atualizarControlesFirebase();
            return;
        }

        const linhasCabecalho = [...document.querySelectorAll("tr")].filter(linha => {
            if (linha.querySelector(`th.${CLASSE_COLUNA}`)) {
                return false;
            }

            const texto = normalizarTexto(linha.textContent);
            return (
                linha.querySelectorAll("th").length >= 5 &&
                texto.includes("cnpj") &&
                texto.includes("nota") &&
                texto.includes("valor") &&
                texto.includes("natureza")
            );
        });

        for (const linha of linhasCabecalho) {
            const thNatureza = [...linha.querySelectorAll("th")]
                .find(th => normalizarTexto(th.textContent).includes("natureza"));

            const th = document.createElement("th");
            th.className = CLASSE_COLUNA;

            const titulo = document.createElement("span");
            titulo.textContent = "Comprador";
            th.appendChild(titulo);
            montarControlesFirebase(th);

            if (thNatureza) {
                thNatureza.insertAdjacentElement("afterend", th);
            } else {
                linha.appendChild(th);
            }

            garantirColunaNaTabela(linha.closest("table"));
        }

        if (linhasCabecalho.length && !resizeJaDisparado) {
            resizeJaDisparado = true;
            setTimeout(() => window.dispatchEvent(new Event("resize")), 250);
        }
    }

    function garantirColunaNaTabela(tabela) {
        if (!tabela) {
            return;
        }

        const colgroup = tabela.querySelector(":scope > colgroup");
        if (!colgroup || colgroup.querySelector(`col.${CLASSE_COL}`)) {
            return;
        }

        const col = document.createElement("col");
        col.className = CLASSE_COL;
        col.setAttribute("width", "180px");
        colgroup.appendChild(col);
    }

    // Ponte DOM entre a janela de recebimento (extensão isolada) e sua consulta 623.
    // Só atende uma NF presente na própria grade. Não altera a NF no ERP.
    function invalidarNotaCRF(nf) {
        delete cache.notas[nf];
        for (const [storage, chave] of [[localStorage, CHAVE_COMPRADORES_POR_NF_LOCAL], [sessionStorage, CHAVE_COMPRADORES_POR_NF]]) {
            const m = JSON.parse(storage.getItem(chave) || 'null');
            if (m?.versao === 1 && m.registros && Object.hasOwn(m.registros,nf)) { delete m.registros[nf]; storage.setItem(chave, JSON.stringify(m)); }
        }
        const contexto = JSON.parse(sessionStorage.getItem(CHAVE_CONTEXTO_RECEBIMENTO) || 'null');
        if (String(contexto?.notaFiscalKey) === nf) limparContextoCompradorRecebimento();
        gravarCache();
    }
    async function renovarNotaCRF(req) {
        const nf = req.nfKey;
        if (!linhaDaNotaFiscalKey(nf) || !nfPermitidaNoModoRelatorio(nf)) throw new Error('NF não está na grade de origem.');
        if (pausaModalManifestacao || renovacoesNfCRF.has(nf) || consultasNfAtivasCRF.has(nf)) throw new Error('Compradores ocupado nesta NF; nenhuma seleção autorizada.');
        renovacoesNfCRF.add(nf);
        notasEmProcessamento += 1;
        try {
            for (let i=fila.length-1;i>=0;i--) if(fila[i]===nf) fila.splice(i,1);
            notasNaFila.delete(nf);
            invalidarNotaCRF(nf);
            definirEstado(nf,{tipo:'carregando',mensagem:'Atualizando produtos após mudança cadastral…'});
            if (!catalogoVigente() && !await atualizarCatalogo()) throw new Error('Catálogo de setores indisponível.');
            const dadosItensNf = await buscarTodosProdutosDireto(nf,null,req);
            if (!dadosItensValidos(dadosItensNf,nf,false) || dadosItensNf.possuiItemSemCadastro) throw new Error('Itens atuais incompletos ou sem cadastro; revisão necessária.');
            const produtos = produtosDosItensNf(dadosItensNf);
            const notaCache = {produtos,dadosItensNf,motivo:'',salvoEm:dadosItensNf.coletadoEm};
            const resultados = await resolverTodosProdutosDaNota(nf,notaCache);
            const estado = criarEstadoTodosProdutos(notaCache,resultados,false);
            if (estado.tipo !== 'concluido' || !estado.coletaCompleta || !catalogoVigente() || !linhaDaNotaFiscalKey(nf) || pausaModalManifestacao) throw new Error('Compradores ou grade atual não confirmados.');
            estado.fonte='bluesoft';
            cache.notas[nf]=notaCache; gravarCache();
            definirEstado(nf,estado);
            const registro=carregarCompradoresPorNf().registros?.[nf];
            if (registro?.dadosItensNf?.coletadoEm!==dadosItensNf.coletadoEm) throw new Error('Não foi possível persistir os compradores atualizados.');
            gravarNotaFirebase(nf,notaCache,resultados,obterFornecedorDaLinha(linhaDaNotaFiscalKey(nf))).catch(()=>{});
            return registro;
        } catch (erro) {
            try { invalidarNotaCRF(nf); } catch (_) {}
            definirEstado(nf,{tipo:'erro',mensagem:resumirErro(erro)});
            throw erro;
        } finally {
            renovacoesNfCRF.delete(nf);
            notasEmProcessamento=Math.max(0,notasEmProcessamento-1);
            setTimeout(processarFila,PAUSA_ENTRE_NOTAS_MS);
        }
    }
    function instalarPonteRenovacaoNfCRF() {
        document.documentElement.setAttribute('data-crf-renovar-compradores','1');
        document.addEventListener('crf:renovar-compradores:v1',async ev=>{
            let req; try { req=JSON.parse(ev.detail); } catch (_) { return; }
            if (!req || !/^[a-f0-9-]{36}$/.test(req.id||'') || !['nfKey','lojaKey','fornecedorKey'].every(k=>typeof req[k]==='string' && /^\d+$/.test(req[k])) || !linhaDaNotaFiscalKey(req.nfKey)) return;
            let resp;
            try {resp={id:req.id,nfKey:req.nfKey,ok:true,registro:await renovarNotaCRF(req)};}
            catch (erro) {resp={id:req.id,nfKey:req.nfKey,ok:false,erro:resumirErro(erro)};}
            document.dispatchEvent(new CustomEvent('crf:compradores-renovados:v1',{detail:JSON.stringify(resp)}));
        });
    }

    function enfileirarNota(notaFiscalKey, forcar = false) {
        if (!notaFiscalKey || notasNaFila.has(notaFiscalKey) || renovacoesNfCRF.has(notaFiscalKey) || consultasNfAtivasCRF.has(notaFiscalKey)) {
            return;
        }

        if (!nfPermitidaNoModoRelatorio(notaFiscalKey)) {
            return;
        }

        const estado = estados.get(notaFiscalKey);
        if (!forcar && ["carregando", "concluido", "vazio"].includes(estado?.tipo)) {
            return;
        }

        // Caminho mais rápido possível: NF já conhecida nesta máquina.
        // Não toca no Firebase e não abre tela escondida da Bluesoft.
        if (!forcar && lerModoFonte() === "firebase") {
            const estadoLocal = obterEstadoLocalDaNf(notaFiscalKey);
            if (estadoLocal) {
                economia292.local++;
                definirEstado(notaFiscalKey, estadoLocal);
                gravarNotaFirebase(notaFiscalKey,{produtos:produtosDosItensNf(estadoLocal.dadosItensNf),dadosItensNf:estadoLocal.dadosItensNf},estadoLocal.produtoCompradores,obterFornecedorDaLinha(linhaDaNotaFiscalKey(notaFiscalKey))).catch(()=>{});
                return;
            }
        }

        notasNaFila.add(notaFiscalKey);
        fila.push(notaFiscalKey);
        definirEstado(notaFiscalKey, {
            tipo: "fila",
            mensagem: "Na fila"
        });

        processarFila();
    }

    function processarFila() {
        if (pausaModalManifestacao || !catalogoVigente()) return;

        while (notasEmProcessamento < MAX_NOTAS_SIMULTANEAS && fila.length) {
            const notaFiscalKey = fila.shift();
            notasNaFila.delete(notaFiscalKey);

            if (!nfPermitidaNoModoRelatorio(notaFiscalKey)) {
                continue;
            }

            if (renovacoesNfCRF.has(notaFiscalKey) || consultasNfAtivasCRF.has(notaFiscalKey)) continue;
            notasEmProcessamento += 1;
            consultasNfAtivasCRF.add(notaFiscalKey);

            (async () => {
                try {
                    await aguardarMomentoLivre();
                    await consultarNota(notaFiscalKey);
                } catch (erro) {
                    console.warn(`[Comprador NF-e] NF ${notaFiscalKey}: ${resumirErro(erro)}`);
                    definirEstado(notaFiscalKey, {
                        tipo: "erro",
                        mensagem: resumirErro(erro)
                    });
                } finally {
                    consultasNfAtivasCRF.delete(notaFiscalKey);
                    notasEmProcessamento = Math.max(0, notasEmProcessamento - 1);
                    setTimeout(processarFila, PAUSA_ENTRE_NOTAS_MS);
                }
            })();
        }
    }

    async function resolverPrimeiroProduto(notaFiscalKey, primeiro) {
        const codigo = String(primeiro?.codigo || "").trim();
        if (!codigo) throw new Error("Não encontrei o código do primeiro produto.");

        const descricao = String(primeiro?.descricao || "");
        const fornecedor = obterFornecedorDaLinha(linhaDaNotaFiscalKey(notaFiscalKey));
        let produtoCache = cache.produtos[codigo];
        const modo = lerModoFonte();

        if (modo === "bluesoft" || !cacheProdutoValido(produtoCache) || !String(produtoCache?.setorKey || "").trim()) {
            const chaveCompartilhada = `${modo}|g${geracaoDadosAtual}|${codigo}`;
            let promessa = consultasProdutoEmAndamento.get(chaveCompartilhada);

            if (!promessa) {
                promessa = (async () => {
                    // O fornecedor fica fora da consulta compartilhada. Assim o mesmo
                    // produto em 3, 10 ou 30 NFs faz UMA consulta de comprador.
                    const resultado = await obterProdutoComEstrategia(
                        codigo,
                        descricao,
                        null
                    );
                    resultado.salvoEm = Date.now();
                    resultado.geracaoDados = geracaoDoRegistro(resultado);
                    const anterior=cache.produtos[codigo];
                    cache.produtos[codigo] = resultado;
                    gravarCache();
                    if (resultado.compradorAlterado || (anterior && String(anterior.setorKey)!==String(resultado.setorKey))) revisarPontesCompradores();
                    return resultado;
                })();

                consultasProdutoEmAndamento.set(chaveCompartilhada, promessa);
                promessa.finally(() => {
                    if (consultasProdutoEmAndamento.get(chaveCompartilhada) === promessa) {
                        consultasProdutoEmAndamento.delete(chaveCompartilhada);
                    }
                }).catch(() => {});
            }

            produtoCache = await promessa;
        }

        // Cada NF registra sua própria relação com o fornecedor, mas a trava de 7 dias
        // impede regravações repetidas. Isto nunca segura a coluna do comprador.
        if (fornecedor?.cnpjNumeros) {
            gravarFornecedorVinculoFirebase(codigo, descricao, fornecedor).catch(() => {});
        }

        return {
            codigo,
            descricao,
            ...produtoCache
        };
    }


function produtosUnicosDaNota(notaCache) {
    const unicos = new Map();
    for (const produto of (Array.isArray(notaCache?.produtos) ? notaCache.produtos : [])) {
        const codigo = codigoProdutoValido(produto?.codigo);
        if (!codigo) continue;
        if (!unicos.has(codigo)) unicos.set(codigo, {
            codigo, descricao: limparEspacos(produto?.descricao || "")
        });
    }
    return [...unicos.values()];
}

async function resolverTodosProdutosDaNota(notaFiscalKey, notaCache) {
    const produtos = produtosUnicosDaNota(notaCache);
    if (!produtos.length) return [];
    const resultados = Array(produtos.length);
    const falhas = [];
    let proximo = 0;
    const quantidade = Math.min(MAX_CONSULTAS_PRODUTO_SIMULTANEAS, produtos.length);
    await Promise.all(Array.from({length: quantidade}, async () => {
        while (proximo < produtos.length) {
            const indice = proximo++;
            const produto = produtos[indice];
            try {
                const resultado = await resolverPrimeiroProduto(notaFiscalKey, produto);
                if (!String(resultado?.setorKey || "").trim()) {
                    throw new Error("Setor de compra não identificado");
                }
                resultados[indice] = {
                    ...resultado, codigo: produto.codigo,
                    descricao: produto.descricao || resultado.descricao || ""
                };
            } catch (erro) {
                falhas.push(`${produto.codigo}: ${resumirErro(erro)}`);
            }
        }
    }));
    // Não persistir nem mostrar uma lista que ignore compradores de itens falhados.
    if (falhas.length) {
        throw new Error(`Não foi possível verificar todos os produtos (${falhas.length}/${produtos.length}): ${falhas.slice(0, 3).join("; ")}`);
    }
    return resultados;
}

function resultadosDaNotaFirebase(registro, notaCache) {
    if (Number(registro?.revisaoApuracaoCompradores || 0) !== REVISAO_APURACAO_COMPRADORES_NF) return null;
    const produtos = produtosUnicosDaNota(notaCache);
    const detalhes = new Map(
        (Array.isArray(registro?.produtosSetores) ? registro.produtosSetores : [])
            .map(p => [String(p?.codigo || "").trim(), p])
            .filter(([codigo]) => codigo)
    );
    if (!produtos.length || detalhes.size < produtos.length) return null;
    const resultados = produtos.map(p => {
        const salvo = detalhes.get(p.codigo);
        if (!registroSetorAtual(salvo, registro.mapaAssinatura)) return null;
        const local=cache.produtos[p.codigo];
        if(local && (!registroSetorAtual(local) || String(local.setorKey)!==String(salvo.setorKey))) return null;
        return {
            codigo: p.codigo,
            descricao: p.descricao || limparEspacos(salvo.descricao || ""),
            setorKey: String(salvo.setorKey).trim(),
            setorDescricao: limparEspacos(salvo.setorDescricao || ""),
            fonte: "firebase-nf",
            produtoPrincipalKey: salvo.produtoPrincipalKey || null,
            setorVersao: versaoSetor(setorAtual(salvo.setorKey)),
            compradorSalvo: MAPA_DE_COMPRADORES[salvo.setorKey],
            geracaoDados: geracaoDoRegistro(registro),
            mapaAssinatura: String(registro?.mapaAssinatura || "")
        };
    });
    return resultados.every(Boolean) ? resultados : null;
}

    function chaveDicaFornecedor(fornecedor) {
        if (fornecedor?.cnpjNumeros) return `CNPJ:${fornecedor.cnpjNumeros}`;
        if (fornecedor?.pessoaKey) return `PESSOA:${fornecedor.pessoaKey}`;
        return "";
    }

    function registrarResultadoProdutosDoFornecedor(fornecedor, produtos) {
        const chave = chaveDicaFornecedor(fornecedor);
        if (!chave) return;

        const lista = Array.isArray(produtos)
            ? produtos.filter(p => String(p?.codigo || "").trim())
            : [];

        const anterior = dicasProdutoFornecedorSessao.get(chave);

        // Fornecedor mostrou uma NF com mais de um produto: não fazemos mais
        // qualquer previsão por fornecedor nesta sessão.
        if (lista.length !== 1) {
            if (anterior) {
                dicasProdutoFornecedorSessao.set(chave, {
                    ...anterior,
                    divergente: true
                });
            }
            return;
        }

        const produto = {
            codigo: String(lista[0].codigo || "").trim(),
            descricao: limparEspacos(lista[0].descricao || "")
        };
        if (!produto.codigo) return;

        if (anterior?.divergente) return;

        if (anterior && String(anterior.codigo || "") !== produto.codigo) {
            dicasProdutoFornecedorSessao.set(chave, {
                ...anterior,
                divergente: true
            });
            return;
        }

        dicasProdutoFornecedorSessao.set(chave, {
            codigo: produto.codigo,
            descricao: produto.descricao || anterior?.descricao || "",
            confirmacoes: Number(anterior?.confirmacoes || 0) + 1,
            divergente: false
        });
    }

    function obterPreviaFornecedorSessao(fornecedor) {
        const chave = chaveDicaFornecedor(fornecedor);
        if (!chave) return null;

        const dica = dicasProdutoFornecedorSessao.get(chave);
        if (!dica || dica.divergente || !dica.codigo) return null;

        // Prévia só usa CACHE LOCAL. Não criamos leitura Firebase extra só para prever.
        const produtoCache = cache.produtos[String(dica.codigo)];
        if (!cacheProdutoValido(produtoCache)) return null;

        return {
            produto: {
                codigo: String(dica.codigo),
                descricao: limparEspacos(dica.descricao || produtoCache.descricao || "")
            },
            resultado: {
                codigo: String(dica.codigo),
                descricao: limparEspacos(dica.descricao || produtoCache.descricao || ""),
                ...produtoCache,
                fonte: "previa-fornecedor"
            },
            confirmacoes: Number(dica.confirmacoes || 1)
        };
    }


async function consultarNota(notaFiscalKey) {
    if (!catalogoVigente() && !await atualizarCatalogo()) throw new Error("Catálogo de setores indisponível; comprador não confirmado");
    const modo = lerModoFonte();
    const fornecedor = obterFornecedorDaLinha(linhaDaNotaFiscalKey(notaFiscalKey));
    const forcarEstrutura=forcarEstrutura292.delete(notaFiscalKey);

    if (modo === "firebase" && !forcarEstrutura) {
        const estadoLocal = obterEstadoLocalDaNf(notaFiscalKey);
        if (estadoLocal) {
            economia292.local++;
            definirEstado(notaFiscalKey, estadoLocal);
            gravarNotaFirebase(notaFiscalKey,{produtos:produtosDosItensNf(estadoLocal.dadosItensNf),dadosItensNf:estadoLocal.dadosItensNf},estadoLocal.produtoCompradores,fornecedor).catch(()=>{});
            return;
        }
    }

    let notaCache = forcarEstrutura ? null : cache.notas[notaFiscalKey];
    let notaFirebase = null;
    if (!forcarEstrutura && !estruturaNotaValida(notaCache, notaFiscalKey)) {
        const estruturaLocal = obterEstruturaLocalDaNf(notaFiscalKey);
        if (estruturaLocal) {
            notaCache = estruturaLocal;
            cache.notas[notaFiscalKey] = notaCache;
            gravarCache();
        }
    }

    if (!forcarEstrutura && !estruturaNotaValida(notaCache, notaFiscalKey) && modo === "firebase") {
        // Reutiliza compradores já apurados, mas NUNCA usa a lista legada como
        // prova de itens faturados/sem cadastro. Uma consulta direta migra a NF.
        const anterior = notaCache?.dadosItensNf;
        const local = await local292("notas",String(notaFiscalKey));
        const estrutura = estrutura292(local,notaFiscalKey);
        if(estrutura){notaCache=estrutura;notaFirebase=local;economia292.indexedDB++;}
        else if(!(anterior?.possuiItemSemCadastro || local?.dadosItensNf?.possuiItemSemCadastro)){
            try { notaFirebase = await buscarNotaFirebaseComJanelaRapida(notaFiscalKey); } catch (_) {}
            const compartilhada=estrutura292(notaFirebase,notaFiscalKey);
            if(compartilhada)notaCache=compartilhada;
        }
        if(estruturaNotaValida(notaCache,notaFiscalKey)){cache.notas[notaFiscalKey]=notaCache;gravarCache();}
    }

    if (!estruturaNotaValida(notaCache, notaFiscalKey)) {
        // A prévia é explicitamente incompleta e mantém o Robô aguardando.
        if (modo === "firebase") {
            const previa = obterPreviaFornecedorSessao(fornecedor);
            if (previa) {
                const estadoPrevia = criarEstadoPrimeiroProduto(
                    { produtos: [previa.produto] }, previa.resultado, true
                );
                estadoPrevia.coletaCompleta = false;
                estadoPrevia.previaFornecedor = true;
                estadoPrevia.fonte = "previa-fornecedor";
                definirEstado(notaFiscalKey, estadoPrevia);
            } else {
                definirEstado(notaFiscalKey, { tipo: "carregando", mensagem: "Consultando produtos da NF-e…" });
            }
        } else {
            definirEstado(notaFiscalKey, { tipo: "carregando", mensagem: "Consultando produtos da NF-e…" });
        }

        economia292.bluesoftNF++;
        const dadosItensNf = await buscarTodosProdutosDaNota(notaFiscalKey);
        const produtos = produtosDosItensNf(dadosItensNf);
        // Não aprender uma dica de produto único a partir de uma NF mista/incompleta.
        registrarResultadoProdutosDoFornecedor(fornecedor,
            dadosItensNf.analiseCompleta && !dadosItensNf.possuiItemSemCadastro ? produtos : []);
        notaCache = {
            produtos, dadosItensNf, motivo: produtos.length ? "" : "Sem produto cadastrado",
            salvoEm: Date.now()
        };
        cache.notas[notaFiscalKey] = notaCache;
        gravarCache();
    }

    if (!notaCache.produtos.length) {
        definirEstado(notaFiscalKey, { tipo: "vazio", mensagem: notaCache.motivo || "Sem produto cadastrado", dadosItensNf: notaCache.dadosItensNf });
        gravarNotaFirebase(notaFiscalKey,notaCache,[],fornecedor).catch(()=>{});
        return;
    }

    definirEstado(notaFiscalKey, {
        tipo: "carregando",
        mensagem: `Conferindo comprador de cada produto (${produtosUnicosDaNota(notaCache).length} código(s))…`
    });

    // A migração pode reaproveitar o setor de cada código faturado já conhecido.
    const resultadosFirebase = firebaseNotaCompradorUtilizavel(notaFirebase)
        ? resultadosDaNotaFirebase(notaFirebase, notaCache) : null;
    if (resultadosFirebase) {
        for (const p of resultadosFirebase) cache.produtos[p.codigo] = { ...p, salvoEm: Date.now() };
        gravarCache();
    }
    const resultados = resultadosFirebase || await resolverTodosProdutosDaNota(notaFiscalKey, notaCache);
    const estado = criarEstadoTodosProdutos(notaCache, resultados, false);
    estado.fonte = resultadosFirebase ? "firebase-nf" : modo === "firebase" ? "firebase" : "bluesoft";
    definirEstado(notaFiscalKey, estado);

    // Uma única escrita por NF, agora com todos os vínculos produto/setor.
    gravarNotaFirebase(notaFiscalKey, notaCache, resultados, fornecedor).catch(() => {});
}

    // ============================================================
    // FIREBASE — leitura compartilhada e atualização segura
    // ============================================================
    function hashCurto(texto) {
        let hash = 2166136261;
        const valor = String(texto || "");
        for (let i = 0; i < valor.length; i += 1) {
            hash ^= valor.charCodeAt(i);
            hash = Math.imul(hash, 16777619);
        }
        return (hash >>> 0).toString(36);
    }

    function criarAssinaturaMapa() {
        return hashCurto(
            JSON.stringify(
                Object.entries(MAPA_DE_COMPRADORES)
                    .map(([chave, nome]) => [String(chave), limparEspacos(nome)])
                    .sort((a, b) => a[0].localeCompare(b[0], "pt-BR", { numeric: true }))
            )
        );
    }

    function verificarMudancaDoMapa() {
        try {
            const anterior = localStorage.getItem(CHAVE_ASSINATURA_MAPA_LOCAL) || "";
            if (anterior && anterior !== ASSINATURA_MAPA) {
                localStorage.setItem(CHAVE_MAPA_PENDENTE, "1");
            }
            mapaMudouDesdeUltimoUso = localStorage.getItem(CHAVE_MAPA_PENDENTE) === "1";
            localStorage.setItem(CHAVE_ASSINATURA_MAPA_LOCAL, ASSINATURA_MAPA);
        } catch (_) {
            mapaMudouDesdeUltimoUso = false;
        }
    }

    function limparFlagMapaPendente() {
        try { localStorage.removeItem(CHAVE_MAPA_PENDENTE); } catch (_) {}
        mapaMudouDesdeUltimoUso = false;
        atualizarControlesFirebase();
    }

    function lerModoFonte() {
        try {
            const valor = localStorage.getItem(CHAVE_MODO_FONTE);
            return valor === "bluesoft" ? "bluesoft" : "firebase";
        } catch (_) {
            return MODO_PADRAO;
        }
    }

    function salvarModoFonte(modo) {
        try {
            localStorage.setItem(CHAVE_MODO_FONTE, modo === "bluesoft" ? "bluesoft" : "firebase");
        } catch (_) {}
        atualizarControlesFirebase();
    }

    function inicializarFirebaseDiscretamente() {
        obterFirestore().catch(() => {});
    }

    async function obterFirestore() {
        if (firestore) return firestore;
        if (firebaseInicializacao) return firebaseInicializacao;

        firebaseInicializacao = (async () => {
            try {
                if (!window.firebase?.initializeApp || !window.firebase?.auth || !window.firebase?.firestore) {
                    throw new Error("SDK Firebase não carregou");
                }

                let app;
                try {
                    app = window.firebase.app("cln-compradores");
                } catch (_) {
                    app = window.firebase.initializeApp(FIREBASE_CONFIG, "cln-compradores");
                }

                const auth = app.auth();
                if (!auth.currentUser) await auth.signInAnonymously();

                firestore = app.firestore();
                firebaseEstado = "pronto";
                firebaseErroCurto = "";
                atualizarControlesFirebase();
                return firestore;
            } catch (erro) {
                firebaseEstado = "erro";
                firebaseErroCurto = resumirErro(erro);
                firebaseInicializacao = null;
                atualizarControlesFirebase();
                throw erro;
            }
        })();

        return firebaseInicializacao;
    }

    function sincronizarGeracaoFirebaseDiscretamente() {
        sincronizarGeracaoFirebase(false).catch(() => {});
    }

    function reagirNovaGeracao(geracao) {
        const nova = Math.max(GERACAO_PADRAO, Number(geracao || GERACAO_PADRAO));
        if (nova <= geracaoDadosAtual) {
            salvarGeracaoFirebaseLocal(nova);
            return;
        }

        salvarGeracaoFirebaseLocal(nova);
        cache.produtos = {};
        gravarCache(false);

        // Mantém os códigos das NFs já aprendidos, mas força nova decisão de comprador.
        fila.length = 0;
        notasNaFila.clear();
        estados.clear();

        for (const linha of document.querySelectorAll("tr[data-cln-comprador-nota]")) {
            const nfKey = obterNotaFiscalKey(linha);
            const celula = garantirCelula(linha);
            celula.removeAttribute("data-cln-comprador-renderizado");
            if (nfKey) {
                definirEstado(nfKey, { tipo: "aguardando", mensagem: "Revalidando…" });
                enfileirarNota(nfKey, true);
            }
        }
    }

    async function sincronizarGeracaoFirebase(forcar = false) {
        const agora = Date.now();
        if (!forcar && geracaoConsultadaEm && agora - geracaoConsultadaEm < TTL_GERACAO_FIREBASE_MS) {
            return geracaoDadosAtual;
        }

        const db = await obterFirestore();
        const ref = db.collection("produtos").doc(DOCUMENTO_CONTROLE_GERACAO);
        economia292.leiturasGeracao++;
        const snap = await ref.get();
        const geracaoRemota = snap.exists
            ? Math.max(GERACAO_PADRAO, Number(snap.data()?.geracao || GERACAO_PADRAO))
            : GERACAO_PADRAO;

        if (geracaoRemota > geracaoDadosAtual) {
            reagirNovaGeracao(geracaoRemota);
        } else {
            salvarGeracaoFirebaseLocal(geracaoRemota, agora);
        }
        return geracaoRemota;
    }

    async function buscarNotaFirebase(notaFiscalKey) {
        const db = await obterFirestore();
        economia292.leiturasNF++;
        const snap = await db.collection("notas").doc(String(notaFiscalKey)).get();
        if (!snap.exists) return null;
        const d={ id:snap.id,...snap.data() }; remotas292.set(String(notaFiscalKey),d); if(remotas292.size>2000)remotas292.delete(remotas292.keys().next().value);
        if(estrutura292(d,notaFiscalKey)){
            snapshot292(String(notaFiscalKey),d).catch(()=>{});
        }
        return d;
    }

    async function buscarNotaFirebaseComJanelaRapida(notaFiscalKey) {
        const consulta = buscarNotaFirebase(notaFiscalKey).catch(e => {economia292.falhas++;economia292.ultimoErro=resumirErro(e);return null;});
        let timer = null;

        const limite = new Promise(resolve => {
            timer = setTimeout(() => {economia292.timeoutNF++;resolve(null);}, JANELA_RAPIDA_NOTA_FIREBASE_MS);
        });

        try {
            return await Promise.race([consulta, limite]);
        } finally {
            if (timer) clearTimeout(timer);
        }
    }

    function firebaseNotaEstruturalUtilizavel(registro) {
        return Boolean(
            registro &&
            String(registro.produtoPrincipalCodigo || "").trim() &&
            Array.isArray(registro.produtoCodigos) &&
            registro.produtoCodigos.length
        );
    }

    function firebaseNotaCompradorUtilizavel(registro) {
        return Boolean(
            firebaseNotaEstruturalUtilizavel(registro) &&
            geracaoDoRegistro(registro) >= geracaoDadosAtual &&
            Number(registro.revisaoApuracaoCompradores || 0) === REVISAO_APURACAO_COMPRADORES_NF &&
            Array.isArray(registro.produtosSetores)
        );
    }

    async function gravarNotaFirebase(notaFiscalKey, notaCache, resultados, fornecedor) {
        if(!dadosItensValidos(notaCache?.dadosItensNf,notaFiscalKey,false))return;
        const codigos=produtosUnicosDaNota(notaCache).map(p=>p.codigo);
        const lista=Array.isArray(resultados)?resultados:[];
        const porCodigo=new Map(lista.map(p=>[String(p.codigo),p]));
        if(codigos.some(c=>!registroSetorAtual(porCodigo.get(c))))return;
        const produtosSetores=codigos.map(c=>{const p=porCodigo.get(c);return {codigo:c,descricao:limparEspacos(p.descricao||""),setorKey:String(p.setorKey),setorDescricao:limparEspacos(p.setorDescricao||""),setorVersao:versaoSetor(setorAtual(p.setorKey)),comprador:MAPA_DE_COMPRADORES[p.setorKey]||"",produtoPrincipalKey:p.produtoPrincipalKey||null};});
        const primeiro=produtosSetores[0];
        const dadosNota={nfKey:String(notaFiscalKey),produtoPrincipalCodigo:codigos[0]||"",produtoPrincipalDescricao:primeiro?.descricao||"",produtoCodigos:codigos,produtosSetores,compradores:[...new Set(produtosSetores.map(p=>p.comprador))],revisaoApuracaoCompradores:REVISAO_APURACAO_COMPRADORES_NF,setorKey:primeiro?.setorKey||"",setorDescricao:primeiro?.setorDescricao||"",comprador:primeiro?.comprador||"",geracaoDados:geracaoDadosAtual,mapaAssinatura:ASSINATURA_MAPA,fornecedorCnpj:fornecedor?.cnpjNumeros||"",fornecedorNome:fornecedor?.nome||"",loja:fornecedor?.loja||"",origem:"bluesoft",atualizadoEmMs:Date.now(),dadosItensNf:notaCache.dadosItensNf,pendenteCadastro:notaCache.dadosItensNf.possuiItemSemCadastro};
        await publicar292(String(notaFiscalKey),dadosNota);
    }

    async function buscarProdutoFirebase(codigo) {
        const db = await obterFirestore();
        economia292.leiturasProduto++;
        const snap = await db.collection("produtos").doc(String(codigo)).get();
        if (!snap.exists) return null;
        return { id: snap.id, ...snap.data() };
    }

    function firebaseProdutoUtilizavel(registro) {
        return Boolean(
            registro &&
            registroSetorAtual(registro) &&
            geracaoDoRegistro(registro) >= geracaoDadosAtual &&
            String(registro.setorKey || "").trim()
        );
    }

    async function gravarFornecedorVinculoFirebase(codigo, descricao, fornecedor) {
        if (!fornecedor?.cnpjNumeros) return;

        const chaveFornecedor = `F:${fornecedor.cnpjNumeros}`;
        const chaveVinculo = `V:${String(codigo)}__${fornecedor.cnpjNumeros}`;
        const gravarFornecedor = !syncRelacaoRecente(chaveFornecedor);
        const gravarVinculo = !syncRelacaoRecente(chaveVinculo);

        if (!gravarFornecedor && !gravarVinculo) return;

        try {
            const db = await obterFirestore();
            const batch = db.batch();
            const marcadas = [];

            if (gravarFornecedor) {
                batch.set(db.collection("fornecedores").doc(fornecedor.cnpjNumeros), {
                    cnpj: fornecedor.cnpj || "",
                    cnpjNumeros: fornecedor.cnpjNumeros,
                    nome: fornecedor.nome || "",
                    pessoaKey: fornecedor.pessoaKey || ""
                }, { merge: true });
                marcadas.push(chaveFornecedor);
            }

            if (gravarVinculo) {
                const dadosVinculo = {
                    produtoCodigo: String(codigo),
                    fornecedorCnpj: fornecedor.cnpjNumeros,
                    fornecedorNome: fornecedor.nome || ""
                };
                const descricaoLimpa = limparEspacos(descricao || "");
                if (descricaoLimpa) dadosVinculo.produtoDescricao = descricaoLimpa;

                batch.set(
                    db.collection("produto_fornecedores").doc(`${String(codigo)}__${fornecedor.cnpjNumeros}`),
                    dadosVinculo,
                    { merge: true }
                );
                marcadas.push(chaveVinculo);
            }

            await batch.commit();
            economia292.gravacoesRelacoes+=marcadas.length;
            marcarSyncRelacao(marcadas);
        } catch (_) {
            // Não trava a consulta principal.
        }
    }

    async function gravarProdutoFornecedorFirebase(codigo, descricao, resultado, fornecedor, anterior) {
        try {
            const db = await obterFirestore();
            const agora = Date.now();
            const setorKey = String(resultado?.setorKey || "").trim();
            const setorDescricao = limparEspacos(resultado?.setorDescricao || "");
            const comprador = limparEspacos(MAPA_DE_COMPRADORES[setorKey] || "");
            if (!catalogoVigente() || !comprador || !resultado?.identidadeConfirmada || resultado.setorVersao!==versaoSetor(setorAtual(setorKey))) return false;
            if (anterior && String(anterior.setorKey)===setorKey && anterior.setorVersao===resultado.setorVersao && String(anterior.produtoPrincipalKey||"")===String(resultado.produtoPrincipalKey||"") && normalizarTexto(anterior.comprador)===normalizarTexto(comprador) && geracaoDoRegistro(anterior)>=geracaoDadosAtual && !anterior.revalidar) return false;
            const mudou = Boolean(
                anterior &&
                (
                    String(anterior.setorKey || "") !== setorKey ||
                    normalizarTexto(anterior.comprador || "") !== normalizarTexto(comprador)
                )
            );

            const dadosProduto = {
                codigo: String(codigo),
                descricao: limparEspacos(descricao || anterior?.descricao || ""),
                setorKey,
                setorDescricao,
                comprador,
                revisaoDados: REVISAO_DADOS,
                produtoPrincipalKey: resultado.produtoPrincipalKey,
                setorVersao: resultado.setorVersao,
                geracaoDados: geracaoDadosAtual,
                mapaAssinatura: ASSINATURA_MAPA,
                revalidar: false,
                origem: "bluesoft",
                verificadoEmMs: agora,
                atualizadoEmMs: agora
            };

            if (mudou) {
                dadosProduto.compradorAnterior = limparEspacos(anterior?.comprador || "");
                dadosProduto.setorKeyAnterior = String(anterior?.setorKey || "");
                dadosProduto.alteracaoDetectadaEmMs = agora;
                dadosProduto.totalAlteracoes = Number(anterior?.totalAlteracoes || 0) + 1;
            }

            await db.collection("produtos").doc(String(codigo)).set(
                dadosProduto,
                { merge: true }
            );

            economia292.gravacoesProduto++;
            // Fornecedor/vínculo não atrasam o comprador e não são regravados
            // na mesma máquina durante 7 dias.
            gravarFornecedorVinculoFirebase(codigo, descricao, fornecedor).catch(() => {});
            return mudou;
        } catch (_) {
            // Firebase é acelerador/cache compartilhado. Falha nele nunca bloqueia a Bluesoft.
            return false;
        }
    }

    async function obterProdutoComEstrategia(codigo, descricao, fornecedor) {
        if (!catalogoVigente()) throw new Error("Catálogo de setores indisponível");
        const modo = lerModoFonte();
        let salvo = null;
        let firebaseJaConsultado = false;

        if (modo === "firebase") {
            firebaseJaConsultado = true;
            try {
                salvo = await buscarProdutoFirebase(codigo);
            } catch (_) {
                salvo = null;
            }

            if (firebaseProdutoUtilizavel(salvo)) {
                const mapaDiferente = Boolean(
                    salvo.mapaAssinatura && salvo.mapaAssinatura !== ASSINATURA_MAPA
                );

                gravarFornecedorVinculoFirebase(codigo, descricao, fornecedor).catch(() => {});

                return {
                    setorKey: String(salvo.setorKey || ""),
                    setorDescricao: limparEspacos(salvo.setorDescricao || ""),
                    compradorSalvo: MAPA_DE_COMPRADORES[salvo.setorKey],
                    setorVersao: versaoSetor(setorAtual(salvo.setorKey)),
                    produtoPrincipalKey: salvo.produtoPrincipalKey || null,
                    mapaAssinatura: String(salvo.mapaAssinatura || ""),
                    mapaDesatualizado: mapaDiferente,
                    revalidar: false,
                    fonte: "firebase",
                    geracaoDados: geracaoDoRegistro(salvo)
                };
            }
        }

        // BS significa Bluesoft realmente primeiro. Em FB, este trecho só ocorre
        // quando o produto ainda não foi aprendido ou está em geração antiga.
        const bluesoft = await limitarCadastro(()=>buscarSetorDoProduto(codigo));
        const compradorAtual = limparEspacos(MAPA_DE_COMPRADORES[String(bluesoft.setorKey || "")] || "");
        if (!compradorAtual || !catalogoVigente()) throw new Error("Setor inativo ou não confirmado no catálogo 111");

        // Evita a leitura duplicada que existia na v2.0 quando o Firebase já tinha
        // sido consultado e o produto não existia.
        if (!firebaseJaConsultado) {
            try {
                salvo = await buscarProdutoFirebase(codigo);
            } catch (_) {
                salvo = null;
            }
        }

        const mudou = Boolean(
            salvo &&
            (
                String(salvo.setorKey || "") !== String(bluesoft.setorKey || "") ||
                normalizarTexto(salvo.comprador || "") !== normalizarTexto(compradorAtual)
            )
        );

        if (mudou) houveMudancaCompradorNestaSessao = true;
        atualizarControlesFirebase();

        await gravarProdutoFornecedorFirebase(codigo, descricao, bluesoft, fornecedor, salvo);

        return {
            ...bluesoft,
            compradorSalvo: compradorAtual,
            fonte: "bluesoft",
            compradorAlterado: mudou,
            compradorAnterior: mudou ? limparEspacos(salvo?.comprador || "") : "",
            mapaAssinatura: ASSINATURA_MAPA,
            revalidar: false,
            geracaoDados: geracaoDadosAtual
        };
    }

    function montarControlesFirebase(th) {
        if (th.querySelector(".cln-fb-controles")) return;

        const area = document.createElement("span");
        area.className = "cln-fb-controles";

        const fonte = document.createElement("button");
        fonte.type = "button";
        fonte.className = "cln-fb-btn cln-fb-fonte";
        fonte.addEventListener("click", evento => {
            evento.preventDefault();
            evento.stopPropagation();
            const novo = lerModoFonte() === "firebase" ? "bluesoft" : "firebase";
            salvarModoFonte(novo);
            reiniciarResultadosParaNovaFonte();
        });

        const limpar = document.createElement("button");
        limpar.type = "button";
        limpar.className = "cln-fb-btn cln-fb-limpar";
        limpar.textContent = "L";
        limpar.title = "Nova geração: força revalidação sem varrer todos os produtos";
        limpar.addEventListener("click", async evento => {
            evento.preventDefault();
            evento.stopPropagation();
            await solicitarLimpezaLogicaFirebase(limpar);
        });

        const flag = document.createElement("span");
        flag.className = "cln-fb-flag";
        flag.textContent = "⚑";

        const setores=document.createElement("button");
        setores.type="button"; setores.className="cln-fb-btn crf-setores"; setores.textContent="S";
        setores.addEventListener("click",async e=>{e.preventDefault();e.stopPropagation();if(e.shiftKey){const url=URL.createObjectURL(new Blob([JSON.stringify(window.__crfDiagnosticoCompradores(),null,2)],{type:"text/plain;charset=utf-8"}));const a=document.createElement("a");a.href=url;a.download=`CRF_Compradores_v2.9.2_${Date.now()}.txt`;document.body.appendChild(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),3000);return;}setores.disabled=true;try{await atualizarCatalogo(true);varrerTabela();processarFila();}finally{setores.disabled=false;atualizarControlesFirebase();}});
        area.append(fonte, limpar, setores, flag);
        th.appendChild(area);
        atualizarControlesFirebase();
    }

    function atualizarControlesFirebase() {
        const modo = lerModoFonte();
        for (const botao of document.querySelectorAll(".cln-fb-fonte")) {
            botao.textContent = modo === "firebase" ? "FB" : "BS";
            botao.classList.toggle("ativo", true);
            botao.title = modo === "firebase"
                ? "Firebase primeiro. Clique para usar Bluesoft primeiro."
                : "Bluesoft primeiro. Clique para usar Firebase primeiro.";
        }

        for(const b of document.querySelectorAll(".crf-setores")){b.textContent=catalogoVigente()?"S✓":"S!"; b.title=catalogoVigente()?`Setores 111: ${Object.keys(MAPA_DE_COMPRADORES).length} ativos; ${new Set(Object.values(MAPA_DE_COMPRADORES)).size} compradores. Atualizado ${new Date(catalogo.coletadoEm).toLocaleTimeString("pt-BR")}. Clique para atualizar. Shift+clique: baixar diagnóstico local.`:`Catálogo indisponível: ${erroCatalogo||"aguardando"}. Clique para tentar novamente.`;}
        const mostrarFlag = mapaMudouDesdeUltimoUso || houveMudancaCompradorNestaSessao;
        for (const flag of document.querySelectorAll(".cln-fb-flag")) {
            flag.classList.toggle("visivel", mostrarFlag);
            flag.title = houveMudancaCompradorNestaSessao
                ? "Foi detectada mudança de setor/comprador nesta sessão."
                : "O catálogo de setores mudou. Vínculos afetados serão revalidados ao reaparecer.";
        }

        for (const botao of document.querySelectorAll(".cln-fb-limpar")) {
            botao.disabled = firebaseEstado === "iniciando";
            botao.title = firebaseEstado === "erro"
                ? `Firebase indisponível: ${firebaseErroCurto || "erro"}`
                : "L = nova geração de verificação (1 leitura + 1 gravação)";
        }
    }

    function reiniciarResultadosParaNovaFonte() {
        // BS já consulta a origem; não apagar os produtos conhecidos ao alternar o modo.
        fila.length = 0;
        notasNaFila.clear();
        estados.clear();

        for (const linha of document.querySelectorAll("tr[data-cln-comprador-nota]")) {
            const nfKey = obterNotaFiscalKey(linha);
            const celula = garantirCelula(linha);
            celula.removeAttribute("data-cln-comprador-renderizado");
            if (nfKey) {
                definirEstado(nfKey, { tipo: "aguardando", mensagem: "Aguardando produtos" });
                observarOuEnfileirar(linha, nfKey);
            }
        }
    }

    async function solicitarLimpezaLogicaFirebase(botao) {
        const confirmou = window.confirm(
            "Criar uma NOVA GERAÇÃO de verificação?\n\n" +
            "Nada será apagado e o Firebase NÃO vai percorrer todos os produtos. " +
            "Os dados antigos serão revalidados aos poucos quando reaparecerem."
        );
        if (!confirmou) return;

        const confirmouDeNovo = window.confirm(
            "Confirmar nova geração? Isso afeta todos que usam este robô."
        );
        if (!confirmouDeNovo) return;

        const textoAnterior = botao.textContent;
        botao.disabled = true;
        botao.textContent = "…";

        try {
            const novaGeracao = await incrementarGeracaoFirebase();
            salvarModoFonte("firebase");
            limparFlagMapaPendente();
            reagirNovaGeracao(novaGeracao);
            window.alert(
                `Geração ${novaGeracao} criada. Os produtos/NFs serão revalidados somente quando reaparecerem.`
            );
        } catch (erro) {
            window.alert(`Não consegui criar a nova geração: ${resumirErro(erro)}`);
        } finally {
            botao.disabled = false;
            botao.textContent = textoAnterior;
            atualizarControlesFirebase();
        }
    }

    async function incrementarGeracaoFirebase() {
        const db = await obterFirestore();
        const ref = db.collection("produtos").doc(DOCUMENTO_CONTROLE_GERACAO);

        return db.runTransaction(async transacao => {
            const snap = await transacao.get(ref);
            const atual = snap.exists
                ? Math.max(GERACAO_PADRAO, Number(snap.data()?.geracao || GERACAO_PADRAO))
                : Math.max(GERACAO_PADRAO, geracaoDadosAtual);
            const nova = atual + 1;

            transacao.set(ref, {
                tipo: "controle-revalidacao",
                geracao: nova,
                atualizadoEmMs: Date.now()
            }, { merge: true });

            return nova;
        });
    }

    function carregarDiagnosticoRede() {
        try {
            const salvo = JSON.parse(localStorage.getItem(CHAVE_DIAGNOSTICO_REDE) || "null");
            return salvo && Array.isArray(salvo.nfs)
                ? salvo
                : { versao: 1, nfs: [] };
        } catch (_) {
            return { versao: 1, nfs: [] };
        }
    }

    function salvarDiagnosticoRede(registro) {
        try {
            const historico = carregarDiagnosticoRede();
            historico.versao = 1;

            // Mantém somente a captura mais recente de cada NF para o arquivo ficar pequeno.
            historico.nfs = historico.nfs.filter(
                item => String(item?.nfKey || "") !== String(registro?.nfKey || "")
            );
            historico.nfs.push(registro);
            if (historico.nfs.length > DIAGNOSTICO_MAX_NFS) {
                historico.nfs = historico.nfs.slice(-DIAGNOSTICO_MAX_NFS);
            }

            localStorage.setItem(CHAVE_DIAGNOSTICO_REDE, JSON.stringify(historico));
        } catch (_) {}
    }

    function capturarDiagnosticoDoIframe(iframe, notaFiscalKey) {
        try {
            const perf = iframe?.contentWindow?.performance;
            if (!perf?.getEntriesByType) return;

            const todos = perf.getEntriesByType("resource") || [];
            const vistos = new Set();
            const recursos = [];

            for (const entrada of todos) {
                const nome = String(entrada?.name || "");
                const tipo = String(entrada?.initiatorType || "");
                if (!nome) continue;

                let url;
                try {
                    url = new URL(nome, location.href);
                } catch (_) {
                    continue;
                }

                if (url.origin !== location.origin) continue;

                const caminho = `${url.pathname}${url.search || ""}`;
                const interessante =
                    ["fetch", "xmlhttprequest"].includes(tipo) ||
                    /(confront|receb|pedido|nota|nfe|item|produto|api|rest|json)/i.test(caminho);

                if (!interessante || vistos.has(caminho)) continue;
                vistos.add(caminho);

                recursos.push({
                    tipo: tipo || "?",
                    url: caminho,
                    duracaoMs: Math.round(Number(entrada?.duration || 0))
                });

                if (recursos.length >= DIAGNOSTICO_MAX_RECURSOS_POR_NF) break;
            }

            if (!recursos.length) return;

            salvarDiagnosticoRede({
                nfKey: String(notaFiscalKey || ""),
                capturadoEm: new Date().toISOString(),
                recursos
            });
        } catch (_) {}
    }

    function escolherNotaParaTesteDireto() {
        const linhas = [...document.querySelectorAll("tr[data-cln-comprador-nota]")]
            .filter(linha => /^\d+$/.test(obterNotaFiscalKey(linha)));

        if (!linhas.length) return null;

        const visiveis = linhas.filter(linha => {
            const r = linha.getBoundingClientRect();
            return r.bottom > 0 && r.top < window.innerHeight;
        });

        return visiveis[0] || linhas[0] || null;
    }

    function chaveSensivelDiagnostico(chave) {
        return /(authorization|cookie|session|sessao|token|csrf|xsrf|password|senha|secret|api[-_]?key)/i
            .test(String(chave || ""));
    }

    function sanitizarValorDiagnostico(valor, profundidade = 0) {
        if (profundidade > 6) return "[profundidade-limitada]";
        if (valor === null || valor === undefined) return valor ?? null;
        if (["string", "number", "boolean"].includes(typeof valor)) {
            if (typeof valor === "string" && valor.length > 500) {
                return `${valor.slice(0, 500)}… [${valor.length} caracteres]`;
            }
            return valor;
        }
        if (Array.isArray(valor)) {
            const limite = 8;
            const itens = valor.slice(0, limite).map(item => sanitizarValorDiagnostico(item, profundidade + 1));
            if (valor.length > limite) itens.push(`[+${valor.length - limite} item(ns)]`);
            return itens;
        }
        if (typeof valor === "object") {
            const saida = {};
            const entradas = Object.entries(valor);
            for (const [chave, conteudo] of entradas.slice(0, 100)) {
                saida[chave] = chaveSensivelDiagnostico(chave)
                    ? "[REMOVIDO]"
                    : sanitizarValorDiagnostico(conteudo, profundidade + 1);
            }
            if (entradas.length > 100) saida.__maisCampos = entradas.length - 100;
            return saida;
        }
        return String(valor);
    }

    function descreverEstruturaJson(valor, caminho = "$", profundidade = 0, linhas = []) {
        if (linhas.length >= 300 || profundidade > 7) return linhas;
        if (Array.isArray(valor)) {
            linhas.push(`${caminho}: array(${valor.length})`);
            if (valor.length) descreverEstruturaJson(valor[0], `${caminho}[0]`, profundidade + 1, linhas);
            return linhas;
        }
        if (valor && typeof valor === "object") {
            const chaves = Object.keys(valor);
            linhas.push(`${caminho}: object(${chaves.length})`);
            for (const chave of chaves.slice(0, 80)) {
                if (chaveSensivelDiagnostico(chave)) {
                    linhas.push(`${caminho}.${chave}: [REMOVIDO]`);
                    continue;
                }
                descreverEstruturaJson(valor[chave], `${caminho}.${chave}`, profundidade + 1, linhas);
                if (linhas.length >= 300) break;
            }
            return linhas;
        }
        const tipo = valor === null ? "null" : typeof valor;
        let amostra = "";
        if (["string", "number", "boolean"].includes(tipo)) {
            const texto = String(valor).replace(/\s+/g, " ").trim();
            amostra = texto ? ` = ${texto.slice(0, 120)}${texto.length > 120 ? "…" : ""}` : "";
        }
        linhas.push(`${caminho}: ${tipo}${amostra}`);
        return linhas;
    }

    function coletarCandidatosProdutoJson(valor, caminho = "$", saida = [], profundidade = 0) {
        if (saida.length >= 200 || profundidade > 8 || valor === null || valor === undefined) return saida;
        if (Array.isArray(valor)) {
            valor.slice(0, 30).forEach((item, indice) =>
                coletarCandidatosProdutoJson(item, `${caminho}[${indice}]`, saida, profundidade + 1)
            );
            return saida;
        }
        if (typeof valor !== "object") return saida;

        for (const [chave, conteudo] of Object.entries(valor)) {
            if (chaveSensivelDiagnostico(chave)) continue;
            const novoCaminho = `${caminho}.${chave}`;
            if (/(produto|item|codigo|código|descricao|descrição|sku|ean|gtin|mercadoria|key)/i.test(chave)) {
                if (["string", "number", "boolean"].includes(typeof conteudo) || conteudo === null) {
                    saida.push(`${novoCaminho} = ${String(conteudo ?? "null").slice(0, 300)}`);
                } else if (Array.isArray(conteudo)) {
                    saida.push(`${novoCaminho} = array(${conteudo.length})`);
                } else if (conteudo && typeof conteudo === "object") {
                    saida.push(`${novoCaminho} = object(${Object.keys(conteudo).length})`);
                }
            }
            coletarCandidatosProdutoJson(conteudo, novoCaminho, saida, profundidade + 1);
            if (saida.length >= 200) break;
        }
        return saida;
    }

    function sanitizarTextoResposta(texto) {
        let saida = String(texto || "");
        // Redação conservadora de padrões comuns de segredo/sessão antes de salvar o TXT.
        saida = saida.replace(
            /((?:authorization|cookie|session|sessao|token|csrf|xsrf|password|senha|secret|api[-_]?key)["'\s:=]+)([^\s<>&"']{4,})/gi,
            "$1[REMOVIDO]"
        );
        if (saida.length > 20000) {
            saida = `${saida.slice(0, 20000)}\n… [resposta truncada; ${saida.length} caracteres no total]`;
        }
        return saida;
    }

    function baixarTextoDiagnostico(nome, linhas) {
        const blob = new Blob([linhas.join("\n")], { type: "text/plain;charset=utf-8" });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = nome;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
    }

    async function executarTesteDiretoUmaNota(botao) {
        const linha = escolherNotaParaTesteDireto();
        const nfKey = obterNotaFiscalKey(linha);
        if (!/^\d+$/.test(nfKey)) {
            window.alert("Não encontrei uma NF visível para testar. Role até a tabela e tente novamente.");
            return;
        }

        const textoAnterior = botao.textContent;
        botao.disabled = true;
        botao.textContent = "…";
        const inicio = performance.now();
        const endpoint = `/flex//erp-app/areas/operacao/recebimento/confronto-nfe-x-pedido/${encodeURIComponent(nfKey)}.action`;

        try {
            const resposta = await fetch(endpoint, {
                method: "GET",
                credentials: "same-origin",
                cache: "no-store",
                redirect: "follow",
                headers: {
                    "Accept": "application/json, text/plain, */*"
                }
            });

            const duracaoMs = Math.round(performance.now() - inicio);
            const contentType = String(resposta.headers.get("content-type") || "");
            const contentLength = String(resposta.headers.get("content-length") || "");
            const texto = await resposta.text();
            let json = null;
            let erroJson = "";

            try {
                json = texto ? JSON.parse(texto) : null;
            } catch (erro) {
                erroJson = resumirErro(erro);
            }

            const linhas = [
                "Bluesoft Comprador NF-e — Teste direto do endpoint v2.3.0",
                `Gerado em: ${new Date().toISOString()}`,
                `NF: ${nfKey}`,
                `Método: GET`,
                `Endpoint: ${endpoint}`,
                `HTTP: ${resposta.status} ${resposta.statusText || ""}`.trim(),
                `Duração: ${duracaoMs} ms`,
                `Redirect: ${resposta.redirected ? "sim" : "não"}`,
                `URL final: ${(() => { try { const u = new URL(resposta.url); return `${u.pathname}${u.search}`; } catch (_) { return ""; } })()}`,
                `Content-Type: ${contentType || "(não informado)"}`,
                `Content-Length header: ${contentLength || "(não informado)"}`,
                `Corpo recebido: ${texto.length} caracteres`,
                "",
                "IMPORTANTE: cookies, cabeçalhos de autenticação e tokens NÃO são gravados neste arquivo.",
                ""
            ];

            if (json !== null) {
                const estrutura = descreverEstruturaJson(json);
                const candidatos = coletarCandidatosProdutoJson(json);
                const amostra = sanitizarValorDiagnostico(json);
                let amostraTexto = JSON.stringify(amostra, null, 2);
                if (amostraTexto.length > 40000) {
                    amostraTexto = `${amostraTexto.slice(0, 40000)}\n… [JSON sanitizado truncado]`;
                }

                linhas.push("=== FORMATO ===", "JSON", "");
                linhas.push("=== ESTRUTURA ===", ...estrutura, "");
                linhas.push("=== CANDIDATOS DE PRODUTO/ITEM/CÓDIGO ===");
                linhas.push(...(candidatos.length ? candidatos : ["Nenhum candidato óbvio encontrado pelos nomes dos campos."]));
                linhas.push("", "=== AMOSTRA JSON SANITIZADA ===", amostraTexto);
            } else {
                linhas.push("=== FORMATO ===", "Texto/HTML ou JSON não reconhecido", `Erro ao interpretar JSON: ${erroJson || "-"}`, "");
                linhas.push("=== AMOSTRA DE RESPOSTA SANITIZADA ===", sanitizarTextoResposta(texto));
            }

            baixarTextoDiagnostico(
                `bluesoft_teste_endpoint_nf_${nfKey}_${Date.now()}.txt`,
                linhas
            );

            botao.textContent = "✓";
            setTimeout(() => {
                botao.textContent = textoAnterior;
                botao.disabled = false;
            }, 1200);
        } catch (erro) {
            const duracaoMs = Math.round(performance.now() - inicio);
            baixarTextoDiagnostico(
                `bluesoft_teste_endpoint_nf_${nfKey}_ERRO_${Date.now()}.txt`,
                [
                    "Bluesoft Comprador NF-e — Teste direto do endpoint v2.3.0",
                    `Gerado em: ${new Date().toISOString()}`,
                    `NF: ${nfKey}`,
                    `Endpoint: ${endpoint}`,
                    `Duração até erro: ${duracaoMs} ms`,
                    `Erro: ${resumirErro(erro)}`,
                    "",
                    "Cookies/cabeçalhos de autenticação não foram gravados."
                ]
            );
            botao.textContent = "!";
            setTimeout(() => {
                botao.textContent = textoAnterior;
                botao.disabled = false;
            }, 1500);
        }
    }

    function baixarDiagnosticoRede() {
        const historico = carregarDiagnosticoRede();
        const linhas = [
            "Bluesoft Comprador NF-e — Diagnóstico de rede v2.3.0",
            `Gerado em: ${new Date().toISOString()}`,
            `NFs capturadas: ${historico.nfs.length}`,
            "",
            "Envie este TXT para o ChatGPT. O objetivo é localizar a chamada interna",
            "que entrega os itens/produtos do Confronto NF-e x Pedido sem abrir o iframe.",
            ""
        ];

        for (const nf of historico.nfs) {
            linhas.push(`=== NF ${nf.nfKey || "?"} | ${nf.capturadoEm || ""} ===`);
            for (const recurso of (Array.isArray(nf.recursos) ? nf.recursos : [])) {
                linhas.push(
                    `[${recurso.tipo || "?"}] ${recurso.url || ""}` +
                    (Number.isFinite(Number(recurso.duracaoMs))
                        ? ` | ${Number(recurso.duracaoMs)} ms`
                        : "")
                );
            }
            linhas.push("");
        }

        if (!historico.nfs.length) {
            linhas.push("Nenhuma chamada capturada ainda.");
            linhas.push("Deixe o script analisar algumas NFs novas e clique em D novamente.");
        }

        const blob = new Blob([linhas.join("\\n")], { type: "text/plain;charset=utf-8" });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = `bluesoft_confronto_diagnostico_${Date.now()}.txt`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
    }

    async function mapearComLimite(itens, limite, trabalhador) {
        const lista = Array.from(itens || []);
        const resultados = new Array(lista.length);
        let proximo = 0;

        const quantidade = Math.max(
            1,
            Math.min(Number(limite || 1), lista.length || 1)
        );

        async function executar() {
            while (true) {
                const indice = proximo++;
                if (indice >= lista.length) return;
                resultados[indice] = await trabalhador(lista[indice], indice);
            }
        }

        await Promise.all(
            Array.from({ length: quantidade }, () => executar())
        );

        return resultados;
    }

    function endpointConfrontoDireto(notaFiscalKey) {
        return `/flex//erp-app/areas/operacao/recebimento/confronto-nfe-x-pedido/${encodeURIComponent(notaFiscalKey)}.action`;
    }

    function coletarProdutosDoJsonConfronto(dados, notaFiscalKey) {
        if (!dados || !Array.isArray(dados.itens) || !dados.itens.length ||
            String(dados.nfKey) !== String(notaFiscalKey)) {
            throw new Error("Confronto sem itens faturados confirmados ou NF divergente.");
        }
        const itens = dados.itens.map((item, indice) => {
            if (!item || typeof item !== "object" || !item.nfe || typeof item.nfe !== "object") {
                throw new Error(`Item faturado ${indice + 1} com estrutura desconhecida.`);
            }
            const codigo = codigoProdutoValido(item.produtoKey);
            // Zero explícito é o caso confirmado pela Bluesoft. Campo ausente/inválido
            // não prova falta de cadastro: erro de estrutura, não divergência comercial.
            const semCadastro = item.produtoKey === 0 || item.produtoKey === "0";
            if (!codigo && !semCadastro) throw new Error(`Código inválido no item ${indice + 1}.`);
            return {
                indice: indice + 1,
                produtoKey: codigo || null,
                descricao: limparEspacos(item.produto || item.produtoDescricao || ""),
                quantidadeNF: numeroNfOuNulo(item.nfe.quantidade),
                fatorEstoque: numeroNfOuNulo(item.fatorEstoque),
                semCadastro,
                itemNaoPedido: typeof item.itemNaoPedido === "boolean" ? item.itemNaoPedido : null,
                pedidoKey: codigoProdutoValido(item.pedidoKey) || null,
                itemPedidoKey: codigoProdutoValido(item.itemPedidoKey) || null
            };
        });
        const completa = itens.every(i => i.quantidadeNF !== null);
        return montarDadosItensNf(itens, "json-confronto", completa,
            Array.isArray(dados.itensNaoFaturados) ? dados.itensNaoFaturados.length : null, notaFiscalKey);
    }

    async function buscarTodosProdutosDireto(notaFiscalKey, aoEncontrarPrimeiro = null, identidadeCRF = null) {
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), TEMPO_LIMITE_ENDPOINT_MS);
        const endpoint = endpointConfrontoDireto(notaFiscalKey);

        try {
            const resposta = await fetch(endpoint, {
                method: "GET",
                credentials: "same-origin",
                cache: "no-store",
                redirect: "follow",
                signal: controller.signal,
                headers: {
                    "Accept": "application/json, text/plain, */*"
                }
            });

            if (!resposta.ok) {
                throw new Error(`Endpoint do confronto respondeu HTTP ${resposta.status}.`);
            }

            const contentType = String(resposta.headers.get("content-type") || "");
            const texto = await resposta.text();
            let dados;

            try {
                dados = texto ? JSON.parse(texto) : null;
            } catch (_) {
                throw new Error(
                    contentType.includes("json")
                        ? "Endpoint do confronto devolveu JSON inválido."
                        : "Endpoint do confronto não devolveu JSON."
                );
            }

            // Se a estrutura mudar, não assumimos que uma lista vazia significa NF sem produto.
            // Isso força o fallback antigo e evita concluir algo incorretamente.
            if (!Array.isArray(dados?.itens) && !Array.isArray(dados?.itensNaoFaturados)) {
                throw new Error("Estrutura do endpoint do confronto mudou.");
            }

            if (identidadeCRF && (String(dados?.lojaKey) !== identidadeCRF.lojaKey || String(dados?.dadosNotaFiscal?.fornecedorKey) !== identidadeCRF.fornecedorKey)) throw new Error("Identidade de loja/fornecedor mudou durante a atualização.");
            const dadosItensNf = coletarProdutosDoJsonConfronto(dados, notaFiscalKey);
            const produtos = produtosDosItensNf(dadosItensNf);
            if (produtos.length && typeof aoEncontrarPrimeiro === "function") {
                try { aoEncontrarPrimeiro(produtos[0]); } catch (_) {}
            }

            falhasEndpointConsecutivas = 0;
            endpointSuspensoAte = 0;
            return dadosItensNf;
        } catch (erro) {
            if (erro?.name === "AbortError") {
                throw new Error("Endpoint direto do confronto demorou demais.");
            }
            throw erro;
        } finally {
            clearTimeout(timeout);
        }
    }

    function registrarFalhaEndpointDireto() {
        falhasEndpointConsecutivas += 1;
        if (falhasEndpointConsecutivas >= MAX_FALHAS_ENDPOINT_CONSECUTIVAS) {
            endpointSuspensoAte = Date.now() + TTL_SUSPENSAO_ENDPOINT_MS;
            falhasEndpointConsecutivas = 0;
        }
    }

    async function buscarTodosProdutosDaNota(notaFiscalKey, aoEncontrarPrimeiro = null) {
        const endpointPermitido = Date.now() >= endpointSuspensoAte;

        if (endpointPermitido) {
            try {
                return await buscarTodosProdutosDireto(notaFiscalKey, aoEncontrarPrimeiro);
            } catch (erro) {
                registrarFalhaEndpointDireto();
                console.warn(
                    `[Comprador NF-e] Endpoint direto indisponível na NF ${notaFiscalKey}; usando fallback: ${resumirErro(erro)}`
                );
            }
        }

        // Plano B da v2.3: o mecanismo antigo continua intacto.
        return buscarTodosProdutosNoConfronto(notaFiscalKey, aoEncontrarPrimeiro);
    }

    function buscarTodosProdutosNoConfronto(notaFiscalKey, aoEncontrarPrimeiro = null) {
        return new Promise((resolve, reject) => {
            const iframe = document.createElement("iframe");
            iframesAtivos.add(iframe);

            iframe.setAttribute("aria-hidden", "true");
            iframe.setAttribute("tabindex", "-1");
            iframe.title = "Consulta de compradores em segundo plano";
            iframe.style.cssText = [
                "position:fixed",
                "left:-10000px",
                "top:0",
                "width:1px",
                "height:1px",
                "opacity:0",
                "pointer-events:none",
                "overflow:hidden",
                "border:0",
                "z-index:-2147483647"
            ].join(";");

            const url =
                "/flex/erp-app/areas/operacao/recebimento/" +
                "confronto-nf-e-x-pedido/confronto-nf-e-x-pedido.index.jsp" +
                `#/operacao/recebimento/confronto-nf-e-x-pedido/${encodeURIComponent(notaFiscalKey)}`;

            let finalizado = false;
            let encontrouTelaEm = 0;
            let assinaturaAnterior = "";
            let assinaturaEstavelDesde = 0;
            let primeiroEmitido = false;

            const encerrar = (tipo, valor) => {
                if (finalizado) return;
                finalizado = true;
                clearInterval(intervalo);
                clearTimeout(timeout);

                // Salva apenas localmente as URLs/recursos observados no confronto.
                // Nenhuma informação de diagnóstico é enviada ao Firebase.
                capturarDiagnosticoDoIframe(iframe, notaFiscalKey);

                iframesAtivos.delete(iframe);
                iframe.remove();

                if (tipo === "resolve") resolve(valor);
                else reject(valor);
            };

            const coletarProdutos = doc => {
                const itens = [];
                for (const bloco of doc.querySelectorAll('[ng-repeat="item in vm.dados.itens | filter: filtrarDivergencias"]')) {
                    const cab = bloco.querySelector('h5[ng-if="item.produtoKey"], h5[ng-if="!item.produtoKey"]');
                    if (!cab) continue;
                    const ancora = cab.querySelector('a[ng-click*="abrirCadastroProduto"]');
                    const codigo = codigoProdutoValido(ancora?.textContent);
                    const semCadastro = cab.getAttribute("ng-if") === "!item.produtoKey";
                    if (!codigo && !semCadastro) continue;
                    const descricao = semCadastro ? cab.textContent :
                        cab.querySelector('a[ng-click*="abrirCentralDeProduto"]')?.textContent;
                    itens.push({ indice: itens.length + 1, produtoKey: codigo || null,
                        descricao: limparEspacos(descricao), quantidadeNF: null,
                        fatorEstoque: null, semCadastro, itemNaoPedido: null });
                }
                // DOM filtrado/sem unidade explícita nunca prova que a NF está limpa.
                return montarDadosItensNf(itens, "iframe-confronto", false, null, notaFiscalKey);
            };

            const verificar = () => {
                try {
                    const doc = iframe.contentDocument;
                    if (!doc?.documentElement) return;

                    const itensRenderizados = doc.querySelector(
                        '[ng-repeat*="vm.dados.itens"]'
                    );
                    if (!itensRenderizados) return;

                    if (!encontrouTelaEm) encontrouTelaEm = Date.now();

                    const dadosItensNf = coletarProdutos(doc);
                    const produtos = produtosDosItensNf(dadosItensNf);

                    // A coluna de comprador NÃO espera mais a lista inteira estabilizar.
                    // Assim que o primeiro produto aparece, já dispara cache/Firebase.
                    if (!primeiroEmitido && produtos.length) {
                        primeiroEmitido = true;
                        try {
                            aoEncontrarPrimeiro?.(produtos[0]);
                        } catch (_) {}
                    }

                    const assinatura = JSON.stringify(dadosItensNf.itens);

                    if (assinatura !== assinaturaAnterior) {
                        assinaturaAnterior = assinatura;
                        assinaturaEstavelDesde = Date.now();
                        return;
                    }

                    if (!assinaturaEstavelDesde) {
                        assinaturaEstavelDesde = Date.now();
                        return;
                    }

                    if (
                        dadosItensNf.itens.length &&
                        Date.now() - assinaturaEstavelDesde >= ESTABILIDADE_PRODUTOS_MS
                    ) {
                        encerrar("resolve", dadosItensNf);
                        return;
                    }

                    // Sem itens renderizados não significa NF sem cadastro.
                    // Espera o timeout em vez de publicar um falso resultado vazio.
                } catch (_) {
                    encerrar(
                        "reject",
                        new Error("A tela de confronto não pôde ser lida em segundo plano.")
                    );
                }
            };

            const intervalo = setInterval(verificar, 180);
            const timeout = setTimeout(() => {
                encerrar(
                    "reject",
                    new Error("A Bluesoft demorou demais para carregar todos os produtos do confronto.")
                );
            }, TEMPO_LIMITE_CONFRONTO_MS);

            iframe.addEventListener("load", verificar);
            iframe.src = url;
            document.body.appendChild(iframe);
        });
    }

    async function buscarSetorDoProduto(produtoCodigo) {
        const controller = new AbortController();
        const timeout = setTimeout(
            () => controller.abort(),
            TEMPO_LIMITE_CADASTRO_MS
        );

        try {
            const url =
                `/flex/comercial/produto/editar.action?produtoKey=${encodeURIComponent(produtoCodigo)}`;

            const resposta = await fetch(url, {
                method: "GET",
                credentials: "same-origin",
                cache: "no-store",
                signal: controller.signal,
                headers: {
                    "Accept": "text/html,application/xhtml+xml"
                }
            });

            if (!resposta.ok) {
                throw new Error(`Cadastro do produto respondeu HTTP ${resposta.status}.`);
            }

            const doc = new DOMParser().parseFromString(await resposta.text(), "text/html");
            const principais = [...doc.querySelectorAll('input[id="produtoKey"]')];
            const principal = principais.length===1 ? codigoProdutoValido(principais[0].value) : "";
            const caixas = [...doc.querySelectorAll('#tableCompraCaixa input[name="produtoCaixa.produtoCaixaKey"]')].filter(e=>e.id==='produtoCaixa_produtoCaixaKey_'+produtoCodigo && String(e.value).trim()===String(produtoCodigo) && e.closest('tr'));
            if(!principal || (principal!==String(produtoCodigo) && caixas.length!==1)) throw new Error("Identidade do produto/caixa não confirmada: "+produtoCodigo);
            const selects=doc.querySelectorAll('#compras_setorCompra');
            const opcoes=selects.length===1 ? [...selects[0].querySelectorAll('option[selected]')] : [];
            const key=opcoes.length===1 ? codigoProdutoValido(opcoes[0].value) : "";
            if(!key) throw new Error("Setor de compra não confirmado no cadastro");
            const atual=setorAtual(key);
            if(!atual?.ativo || !catalogoVigente()) throw new Error("Setor inativo/ausente no catálogo: "+key);
            return {setorKey:key,setorDescricao:limparEspacos(opcoes[0].textContent),produtoPrincipalKey:principal,identidadeConfirmada:true,setorVersao:versaoSetor(atual)};
        } catch (erro) {
            if (erro?.name === "AbortError") {
                throw new Error("A Bluesoft demorou demais para abrir o cadastro do produto.");
            }
            throw erro;
        } finally {
            clearTimeout(timeout);
        }
    }

    function extrairSelectDoSetor(html) {
        const marcador = html.search(/id=["']compras_setorCompra["']/i);
        if (marcador < 0) {
            return "";
        }

        const inicio = html.lastIndexOf("<select", marcador);
        const fimTag = html.indexOf("</select>", marcador);
        if (inicio < 0 || fimTag < 0) {
            return "";
        }

        return html.slice(inicio, fimTag + "</select>".length);
    }

function criarEstadoPrimeiroProduto(notaCache, produtoResultado, veioDoCache) {
    const estado = criarEstadoConcluido(
        notaCache,
        produtoResultado ? [produtoResultado] : [],
        veioDoCache
    );
    estado.modoAnalise = "previa-incompleta-primeiro-produto";
    estado.coletaCompleta = false;
    estado.fonte = produtoResultado?.fonte || "previa-fornecedor";
    return estado;
}

function criarEstadoTodosProdutos(notaCache, resultadosProdutos, veioDoCache) {
    const estado = criarEstadoConcluido(notaCache, resultadosProdutos, veioDoCache);
    estado.coletaCompleta = estado.tipo === "concluido";
    estado.mapaAssinatura = ASSINATURA_MAPA;
    estado.dadosItensNf = notaCache?.dadosItensNf || null;
    estado.modoAnalise = "todos-produtos-distintos";
    estado.fonte = veioDoCache ? "local" : "bluesoft";
    estado.mapaDesatualizado = resultadosProdutos.some(p => Boolean(p?.mapaDesatualizado));
    estado.compradorAlterado = resultadosProdutos.some(p => Boolean(p?.compradorAlterado));
    estado.compradorAnterior = [...new Set(resultadosProdutos
        .map(p => limparEspacos(p?.compradorAnterior || "")).filter(Boolean))].join(" | ");
    return estado;
}

function criarEstadoConcluido(notaCache, resultadosProdutos, veioDoCache) {
    const resultados = Array.isArray(resultadosProdutos) ? resultadosProdutos : [];
    const setoresMap = new Map();
    const compradores = [];
    const compradoresSet = new Set();
    const setoresNaoMapeados = new Set();
    const produtoCompradores = [];
    const codigos = produtosUnicosDaNota(notaCache).map(p => p.codigo);

    for (const produto of resultados) {
        const codigo = String(produto?.codigo || "").trim();
        const setorKey = String(produto?.setorKey || "").trim();
        if (!codigo || !setorKey) {
            setoresNaoMapeados.add(codigo || "produto sem código/setor");
            continue;
        }

        if (!setoresMap.has(setorKey)) {
            setoresMap.set(setorKey, {
                setorKey, setorDescricao: limparEspacos(produto?.setorDescricao || "")
            });
        }

        const comprador = registroSetorAtual(produto) ? limparEspacos(MAPA_DE_COMPRADORES[setorKey] || "") : "";
        if (!comprador) setoresNaoMapeados.add(`setor ${setorKey}`);
        else if (!compradoresSet.has(normalizarTexto(comprador))) {
            compradoresSet.add(normalizarTexto(comprador));
            compradores.push(comprador);
        }

        produtoCompradores.push({
            codigo,
            descricao: limparEspacos(produto?.descricao || ""),
            setorKey,
            setorDescricao: limparEspacos(produto?.setorDescricao || ""),
            comprador: comprador || "Não mapeado",
            setorVersao: comprador ? versaoSetor(setorAtual(setorKey)) : "",
            produtoPrincipalKey: produto.produtoPrincipalKey || null
        });
    }

    const setores = [...setoresMap.values()];
    const completo = resultados.length === codigos.length &&
        codigos.every(codigo => produtoCompradores.some(p => p.codigo === codigo));
    if (!completo || setoresNaoMapeados.size) {
        return {
            tipo: "nao-mapeado",
            mensagem: !completo
                ? "Faltou consultar o comprador de um ou mais produtos"
                : `Comprador não mapeado para: ${[...setoresNaoMapeados].join(", ")}`,
            compradores, setores, produtoCodigos: codigos,
            produtoCompradores, totalProdutos: codigos.length,
            cache: veioDoCache
        };
    }

    if (!compradores.length) {
        return {
            tipo: "vazio", mensagem: "Nenhum comprador mapeado nos produtos da NF-e",
            compradores: [], setores, produtoCodigos: codigos,
            produtoCompradores, totalProdutos: codigos.length, cache: veioDoCache
        };
    }
    return {
        tipo: "concluido", compradores, setores,
        produtoCodigos: codigos, produtoCompradores,
        totalProdutos: codigos.length, totalCompradores: compradores.length,
        cache: veioDoCache
    };
}

    function definirEstado(notaFiscalKey, estado) {
        estados.set(notaFiscalKey, estado);

        if (
            estado?.tipo === "concluido" &&
            estado?.coletaCompleta !== false &&
            Array.isArray(estado?.compradores) &&
            estado.compradores.length
        ) {
            salvarCompradorPorNf(notaFiscalKey, estado);
        }

        const linhas = document.querySelectorAll(
            `tr[data-cln-comprador-nota="${CSS.escape(String(notaFiscalKey))}"]`
        );

        for (const linha of linhas) {
            const celula = garantirCelula(linha);
            renderizarEstadoNaCelula(celula, notaFiscalKey, estado);
        }
    }
    function botaoRevalidar292(nf){
        const b=document.createElement("button");b.type="button";b.className="cln-comprador-nfe-repetir";b.textContent="Revalidar itens";b.title="Consulta direta à Bluesoft após cadastrar/reprocessar; não lê novamente a NF no Firebase.";
        b.addEventListener("click",e=>{e.preventDefault();e.stopPropagation();if(consultasNfAtivasCRF.has(nf)||renovacoesNfCRF.has(nf)||notasNaFila.has(nf))return;forcarEstrutura292.add(nf);enfileirarNota(nf,true);});return b;
    }
    function renderizarEstadoNaCelula(celula, notaFiscalKey, estado) {
        if (pausaModalManifestacao) return;

        celula.replaceChildren();
        celula.removeAttribute("title");
        celula.dataset.clnCompradorRenderizado = String(notaFiscalKey);
        const dados = dadosItensParaPublicar(estado, notaFiscalKey);
        celula.dataset.clnItensNfCompleto = dados?.analiseCompleta === true ? "1" : "0";
        delete celula.dataset.clnItensNfTotal;
        delete celula.dataset.clnItensNfSemCadastro;
        if (dados) {
            celula.dataset.clnItensNfTotal = String(dados.totalItens);
            celula.dataset.clnItensNfSemCadastro = String(dados.totalItensSemCadastro);
        }

        if (estado?.coletaCompleta === false && estado.tipo === "concluido") {
            const aviso = document.createElement("span");
            aviso.className = "cln-comprador-nfe-status carregando";
            aviso.textContent = "Conferindo todos os compradores…";
            celula.appendChild(aviso);
            celula.title = "A identificação inicial ainda não contempla todos os produtos da NF.";
            return;
        }

        if (estado.tipo === "concluido") {
            const compradores = Array.isArray(estado.compradores)
                ? estado.compradores
                : [];

            for (const comprador of compradores) {
                const nome = document.createElement("span");
                nome.className = "cln-comprador-nfe-nome";
                nome.textContent = comprador;
                celula.appendChild(nome);
            }

            if (estado.previaFornecedor) {
                const previa = document.createElement("span");
                previa.className = "cln-comprador-nfe-flag";
                previa.textContent = "~";
                previa.title =
                    "Prévia rápida pelo produto único já confirmado para este fornecedor nesta sessão. A NF está sendo conferida em segundo plano.";
                celula.appendChild(previa);
            }

            if (estado.mapaDesatualizado || estado.compradorAlterado) {
                const flag = document.createElement("span");
                flag.className = "cln-comprador-nfe-flag";
                flag.textContent = "⚑";
                flag.title = estado.compradorAlterado
                    ? `Mudança detectada${estado.compradorAnterior ? `: antes ${estado.compradorAnterior}` : ""}`
                    : "O mapa de compradores mudou desde a última verificação deste produto.";
                celula.appendChild(flag);
            }

            if (compradores.length > 1) {
                const detalhe = document.createElement("small");
                detalhe.className = "cln-comprador-nfe-detalhe";
                detalhe.textContent = `${compradores.length} compradores`;// compatibilidade
                celula.appendChild(detalhe);
            }

            if (dados?.analiseCompleta && dados.possuiItemSemCadastro) {
                const alerta = document.createElement("small");
                alerta.className = "cln-comprador-nfe-detalhe";
                alerta.style.color = "#b45309";
                alerta.textContent = `⚠ ${dados.totalItensSemCadastro} item(ns) sem cadastro`;
                celula.appendChild(alerta);
                celula.appendChild(botaoRevalidar292(notaFiscalKey));
            }
            celula.title = montarDetalhes(estado);
            return;
        }

        if (estado.tipo === "erro") {
            const erro = document.createElement("span");
            erro.className = "cln-comprador-nfe-erro";
            erro.textContent = estado.mensagem || "Não foi possível consultar";

            const repetir = document.createElement("button");
            repetir.type = "button";
            repetir.className = "cln-comprador-nfe-repetir";
            repetir.textContent = "Tentar novamente";
            repetir.addEventListener("click", evento => {
                evento.preventDefault();
                evento.stopPropagation();
                enfileirarNota(notaFiscalKey, true);
            });

            celula.append(erro, repetir);
            return;
        }

        if (estado.tipo === "nao-mapeado") {
            const aviso = document.createElement("span");
            aviso.className = "cln-comprador-nfe-erro";
            aviso.textContent = estado.mensagem;

            const detalhe = document.createElement("small");
            detalhe.className = "cln-comprador-nfe-detalhe";
            detalhe.textContent = "Confira o setor de compra na tela 111";

            celula.title = montarDetalhes(estado);
            celula.append(aviso, detalhe);
            return;
        }

        const status = document.createElement("span");
        status.className = "cln-comprador-nfe-status";
        status.textContent = estado.mensagem || "Aguardando";

        if (["carregando", "fila"].includes(estado.tipo)) {
            status.classList.add("carregando");
        }

        celula.appendChild(status);
        if(estado.tipo==="vazio" && dados?.possuiItemSemCadastro)celula.appendChild(botaoRevalidar292(notaFiscalKey));
    }
    function montarDetalhes(estado) {
        const compradores = Array.isArray(estado?.compradores)
            ? estado.compradores
            : [];
        const setores = Array.isArray(estado?.setores)
            ? estado.setores
            : [];

        const itens = Array.isArray(estado?.produtoCompradores)
            ? estado.produtoCompradores : [];
        const detalhesProdutos = itens.slice(0, 20).map(p =>
            `${p.codigo}${p.descricao ? ` - ${p.descricao}` : ""}: ${p.comprador} (setor ${p.setorKey})`
        );
        if (itens.length > 20) detalhesProdutos.push(`… mais ${itens.length - 20} produto(s)`);

        return [
            compradores.length
                ? `Compradores (${compradores.length}): ${compradores.join(" | ")}`
                : "",
            setores.length
                ? `Setores: ${setores.map(s => s.setorDescricao || s.setorKey).filter(Boolean).join(" | ")}`
                : "",
            estado.totalProdutos
                ? `Produtos únicos verificados: ${estado.totalProdutos}`
                : "",
            detalhesProdutos.length ? `Por produto:\n${detalhesProdutos.join("\n")}` : "",
            estado.dadosItensNf ? `Itens faturados: ${estado.dadosItensNf.totalItens} | Sem cadastro: ${estado.dadosItensNf.totalItensSemCadastro} | Não faturados: ${estado.dadosItensNf.totalItensNaoFaturados ?? "?"}` : "",
            estado.dadosItensNf?.analiseCompleta === false ? "Dados de itens incompletos: não usar para bloquear a NF." : "",
            estado.fonte === "firebase" ? "Fonte: produto no Firebase compartilhado." : "",
            estado.fonte === "firebase-nf" ? "Fonte: NF conhecida no Firebase compartilhado." : "",
            estado.fonte === "local-nf" ? "Fonte: NF conhecida no cache local (zero Firebase)." : "",
            estado.fonte === "bluesoft" ? "Fonte: Bluesoft; sincronização Firebase em segundo plano." : "",
            estado.fonte === "previa-fornecedor"
                ? `~ Prévia local pelo fornecedor; conferindo a NF em segundo plano${estado.confirmacoesPrevia ? ` (${estado.confirmacoesPrevia} confirmação(ões) anterior(es))` : ""}.`
                : "",
            estado.cache && !estado.fonte ? "Resultado recuperado do cache local." : "",
            estado.mapaDesatualizado ? "⚑ Catálogo atualizado; setor compatível com o registro salvo." : "",
            estado.compradorAlterado
                ? `⚑ Mudança confirmada na Bluesoft${estado.compradorAnterior ? `; comprador anterior: ${estado.compradorAnterior}` : ""}.`
                : ""
        ].filter(Boolean).join("\n");
    }

    function removerIframesAtivos() {
        for (const iframe of iframesAtivos) {
            try { iframe.remove(); } catch (_) {}
        }
        iframesAtivos.clear();
    }

    function normalizarTexto(valor) {
        return String(valor || "")
            .normalize("NFD")
            .replace(/[\u0300-\u036f]/g, "")
            .toLowerCase()
            .replace(/\s+/g, " ")
            .trim();
    }

    function limparEspacos(valor) {
        return String(valor || "").replace(/\s+/g, " ").trim();
    }

    function somenteDigitos(valor) {
        return String(valor || "").replace(/\D+/g, "");
    }

    function resumirErro(erro) {
        const mensagem = String(erro?.message || erro || "Falha desconhecida");
        return mensagem.length > 110 ? `${mensagem.slice(0, 107)}…` : mensagem;
    }

    function aguardar(ms) {
        return new Promise(resolve => setTimeout(resolve, ms));
    }

    async function aguardarMomentoLivre() {
        const inicio = Date.now();

        // Enquanto a modal oficial de manifestação estiver aberta,
        // nenhuma nova consulta de comprador começa.
        while (pausaModalManifestacao) {
            await aguardar(150);
        }

        // Se o usuário estiver clicando, digitando ou rolando a página,
        // a próxima consulta espera um pouco para não disputar o navegador.
        while (
            Date.now() - ultimaInteracaoEm < 500 &&
            Date.now() - inicio < 3000
        ) {
            await aguardar(120);
        }

        if ("requestIdleCallback" in window) {
            await new Promise(resolve => {
                window.requestIdleCallback(resolve, { timeout: 500 });
            });
        } else {
            await aguardar(0);
        }
    }
})();
