// ==UserScript==
// @name         Bluesoft • Central de Auditoria
// @namespace    clncentral/bluesoft-central-auditoria
// @version      0.1.31
// @description  Auditoria comercial e fiscal independente, somente leitura.
// @author       CLN Central
// @match        https://erp.bluesoft.com.br/flex/operacao/consultaErrosImportacaoNfe/index.action*
// @match        https://erp.bluesoft.com.br/flex//operacao/consultaErrosImportacaoNfe/index.action*
// @run-at       document-idle
// @grant        none
// ==/UserScript==

(() => {
    'use strict';
    if (document.getElementById('cln-ca-link')) return;
    const VERSION = '0.1.31';
    const BASE = '/flex/erp-app/areas/fiscal/regras-fiscais/regras';
    const CONFIG = Object.freeze({ uf: 'SP', lojaRamo: 'VAREJO', paralelas: 2, timeout: 30000, toleranciaPercentual: 0.01, origemInformativa: true, ipiInformativo: false, toleranciaIPI: 0.0001 });
    // Conversões restritas a compras para revenda, por item; não usar o CFOP global da NF.
    const CFOP_ENTRADA = Object.freeze({ '5101': 1102, '5102': 1102, '5401': 1403, '5403': 1403, '5405': 1403 });
    const RAMOS = Object.freeze({ '2': 'INDUSTRIA', '4': 'ATACADO', '5': 'DISTRIBUIDOR', '6': 'VAREJO' });
    const COMPRADORES = Object.freeze({1:'REGINALDO S MARTINS',21:'ADAO AGNELO',22:'ADAO AGNELO',23:'ROSANGELA',24:'CAROL MAZIERO',25:'PAULO CESAR SANTANA',26:'CAMILA HATORI LANGNER',27:'REGINALDO S MARTINS',28:'WAGNER BERLOFFA',29:'MATEUS BRENO',30:'TATIANA CARDOSO',31:'GISLAINE MACIEL',32:'VALDENIR',41:'CAMILA LOVIZARO',61:'PATRICIA TAKATA',81:'ZILDA SALICANO',101:'CAMILA LOVIZARO',121:'DENI MARCOS DE CARVALHO',122:'ADAO AGNELO',123:'THIAGO HIDEO',124:'MATEUS BRENO',125:'GISLAINE MACIEL',126:'RAFAEL GOMES'});
    const norm = v => String(v ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toUpperCase().replace(/[^A-Z0-9]+/g,' ').trim();
    const digits = v => String(v ?? '').replace(/\D/g,'');
    // Código NCM e rótulo de variação são informações distintas.
    function lerCodigoNcm(v, permiteVariacao=false) {
        const m=String(v??'').trim().match(/^(\d{8}|\d{4}\.\d{2}\.\d{2})(?:\s+V\s*:\s*(\d+))?$/i);
        if(!m||(!permiteVariacao&&m[2]!==undefined))return {codigo:'',variacao:null};
        return {codigo:m[1].replace(/\./g,''),variacao:m[2]===undefined?null:Number(m[2])};
    }
    const arr = v => Array.isArray(v) ? v : v == null || v === '' ? [] : [v];
    const positiveId = v => /^\d+$/.test(String(v ?? '')) && Number(v) > 0;
    const num = v => v == null || String(v).trim() === '' || !Number.isFinite(Number(v)) ? null : Number(v);
    const text = (root, sel) => root.querySelector(sel)?.textContent.trim() ?? '';
    const val = (root, sel) => root.querySelector(sel)?.value ?? null;
    const desc = (root, sel) => root.querySelector(sel)?.selectedOptions?.[0]?.textContent.trim() ?? '';
    const sleep = ms => new Promise(r => setTimeout(r, ms));
    const child = (el, tag) => Array.from(el?.children ?? []).find(x => x.localName === tag) ?? null;
    const children = (el, tag) => Array.from(el?.children ?? []).filter(x => x.localName === tag);
    const tx = (el, tag) => child(el, tag)?.textContent.trim() ?? '';
    const nx = (el, tag) => num(tx(el, tag));
    const dateISO = s => /^\d{2}\/\d{2}\/\d{4}$/.test(s ?? '') ? s.split('/').reverse().join('-') : /^\d{4}-\d{2}-\d{2}/.test(s ?? '') ? s.slice(0,10) : null;
    const sale = v => /^(?:VENDAS?|VDA)(?: |$)/.test(norm(v));
    const matchId = (v, key) => arr(v).some(x => String(x?.id ?? x).toUpperCase() === String(key).toUpperCase());
    const eq = (a,b,t=CONFIG.toleranciaPercentual) => a !== null && b !== null && Math.abs(a-b) <= t + 1e-9;
    const money = n => Number(n).toLocaleString('pt-BR',{style:'currency',currency:'BRL'});
    const cst2 = v => v == null || !/^\d{1,2}$/.test(String(v)) ? null : String(v).padStart(2,'0');
    const percent = n => n == null ? 'não informado' : `${n.toLocaleString('pt-BR',{maximumFractionDigits:6})}%`;
    const summary = a => a.map(x => x.campo+': '+x.xml+' → '+x.regra).join('; ');
    let painel = null;

    // Escopo operacional: somente compradores identificados na grade 623.
    // Não consultar produtos para descobrir comprador de uma NF excluída.
    function escopoCompradorGradeCA(row,nfKey){
        const cell=row.querySelector('.cln-comprador-nfe-celula');
        const nomes=[...new Map([...cell?.querySelectorAll('.cln-comprador-nfe-nome')||[]].map(e=>e.textContent.trim()).filter(Boolean).map(n=>[norm(n),n])).values()];
        if(!cell||cell.getAttribute('data-cln-comprador-renderizado')!==nfKey||cell.querySelector('.cln-comprador-nfe-status, .cln-comprador-nfe-erro')||[...cell.querySelectorAll('.cln-comprador-nfe-flag')].some(e=>e.textContent.trim()==='~'))
            return {estado:'PENDENTE_COMPRADOR',nomes,aptos:[]};
        const confirmados=nomes.filter(n=>{const k=norm(n);return k&&!/^(?:SEM COMPRADOR|NAO IDENTIFICADO|NAO ENCONTRADO|BUSCANDO|AGUARDANDO|CONSULTANDO)(?: |$)/.test(k);});
        if(!confirmados.length)return {estado:'SEM_COMPRADOR_GRADE',nomes,aptos:[]};
        const aptos=confirmados.filter(n=>norm(n)!=='REGINALDO S MARTINS'&&norm(n)!=='REGINALDO');
        return {estado:aptos.length?'APTA':'SOMENTE_REGINALDO',nomes:confirmados,aptos};
    }

    // Filtro pré-varredura independente do Lançador. Apenas leitura da grade/cache.
    const CA_BUYERS='cln:central-auditoria:compradoresSelecionados:v1';
    function lerSelecaoCA(){
        const p=storageGet(CA_BUYERS,null);
        return p?.modo==='selecionados'&&Array.isArray(p.nomes)?{modo:'selecionados',nomes:[...new Set(p.nomes.filter(n=>typeof n==='string').map(norm).filter(Boolean))]}:{modo:'todos',nomes:[]};
    }
    function filtrarSnapshotCA(s,sel){
        if(sel.modo==='todos')return s;
        const keys=new Set(sel.nomes.map(norm));
        const ok=n=>arr(n.compradoresGradeElegiveis).some(x=>keys.has(norm(x)));
        return {...s,notas:s.notas.filter(ok),invalid:s.invalid.filter(ok),skipped:s.skipped.filter(ok),
            excluidasComprador:[...s.excluidasComprador,...s.notas.filter(n=>!ok(n)).map(n=>({...n,estado:'FORA_SELECAO_COMPRADOR',motivo:'Nenhum comprador elegível selecionado'}))]};
    }
    function catalogoCompradoresCA(){
        const c=storageGet('crf:compradores:setores:v1',null);
        if(c?.v!==1||!Number.isFinite(c.coletadoEm)||c.coletadoEm>Date.now()||Date.now()-c.coletadoEm>=3600000||!Array.isArray(c.linhas))return [];
        return c.linhas.filter(l=>l?.ativo===true&&typeof l.comprador==='string').map(l=>l.comprador.trim()).filter(n=>n&&norm(n)!=='REGINALDO'&&norm(n)!=='REGINALDO S MARTINS');
    }
    // 0.1.31: excluir canceladas pela evidência local antes de auditar/compor saldo.
    const normalCancelamentoCA = s => String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().replace(/\s+/g,' ').trim();
    function canceladasCacheCA(){
        const c=storageGet('cln:sefaz-independente:resultados:v1',null), agora=Date.now();
        return new Set(c?.v===1&&Array.isArray(c.r)?c.r.filter(r=>Array.isArray(r)&&r.length===3&&positiveId(r[0])&&r[1]==='C'&&Number.isFinite(r[2])&&r[2]<=agora&&agora-r[2]<365*24*3600e3).map(r=>String(r[0])):[]);
    }
  function iconeCanceladoCA(el) {
    const label=[el.getAttribute('title'),el.getAttribute('alt')].map(normalCancelamentoCA);
    const fontes=[el.getAttribute('src'),el.getAttribute('normalicon')];
    return fontes.some(src=>/(?:^|\/)status_nota_fiscal_cancelada\.png(?:[?#]|$)/i.test(String(src||''))) || label.some(t=>/^(?:nota fiscal cancelada|nf-e cancelada|cancelada pelo emitente na sefaz|nota fiscal cancelada pelo emitente na sefaz|nota fiscal fechada\s*[-–]\s*cancelada na sefaz|cancelada na sefaz)(?:[.!])?$/.test(t));
  }
  function logCanceladoCA(tr) {
    const id=String(tr.id||''); if(!positiveId(id)) return false;
    const log=tr.nextElementSibling;
    if(!log||log.id!==`log_${id}`||!log.classList.contains('logs')) return false;
    // Exige mensagem positiva explícita na própria nota, não busca palavras soltas.
    const mensagens=[...log.querySelectorAll('li')].map(li=>normalCancelamentoCA(`${li.getAttribute('title')||''} ${li.textContent||''}`));
    return (mensagens.some(t=>/cancelamento\s+de\s+nf[\s.\-]*e\s+homologado/.test(t))&&mensagens.some(t=>/nao\s+pode\s+ser\s+recebida[\s\S]{0,280}cancelada\s+na\s+sefaz/.test(t))) || [...log.querySelectorAll('img[title],img[alt],img[src]')].some(iconeCanceladoCA);
  }
  function evidenciaCancelamentoCA(tr) {
    return [...tr.querySelectorAll('td.colunaDeStatus img, .iconeNota img')].some(iconeCanceladoCA)||logCanceladoCA(tr);
  }

    function mapear(root = document, comercial = false) {
        const canceladas=canceladasCacheCA();
        const mapped = new Map(), skipped = [], invalid = [], duplicates = new Set(), excluidasComprador = [];
        let total = 0;
        for (const row of root.querySelectorAll('tr')) {
            const input = row.querySelector('input[type="hidden"][name^="notaFiscalKey"], input[type="hidden"][id^="notaFiscalKey"]');
            if (!input) continue;
            total++;
            const nfKey = String(input.value ?? '');
            const naturezaEl = row.querySelector('.coluna-natureza');
            const natureza = naturezaEl?.querySelector('[title]')?.getAttribute('title') || naturezaEl?.textContent.trim() || '';
            const keyValues = [...new Set([...row.querySelectorAll('[data-chave], [onclick*="exibirChave"], [id^="status_manifestacao_"]')].flatMap(el => [el.getAttribute('data-chave'), el.getAttribute('onclick'), el.id].flatMap(v => String(v ?? '').match(/(?<!\d)\d{44}(?!\d)/g) || [])))];
            const acesso = keyValues.length === 1 ? keyValues[0] : '';
            const xmlEl = row.querySelector('.linkNotaFiscal [onclick*="verXML("]');
            const xmlKey = xmlEl?.getAttribute('onclick')?.match(/\bverXML\(\s*['"]?(\d+)['"]?\s*\)/i)?.[1] || '';
            const fornecedorKey = row.querySelector('.coluna-remetente [onclick*="verPessoa("]')?.getAttribute('onclick')?.match(/\bverPessoa\(\s*['"]?(\d+)['"]?\s*\)/i)?.[1] || '';
            const lojaKey = text(row,'.coluna-loja');
            const registro = {nfKey,xmlKey,acesso,fornecedorKey,lojaKey,natureza,fornecedor:text(row,'.coluna-remetente'),cnpj:digits(text(row,'.coluna-cpf-cnpj')),numero:text(row,'.linkNotaFiscal'),comprador:text(row,'.cln-comprador-nfe-nome')};
            const escopo=escopoCompradorGradeCA(row,nfKey);
            registro.comprador=escopo.nomes.join(' / ');
            registro.compradoresGrade=escopo.nomes;
            registro.compradoresGradeElegiveis=escopo.aptos;
            if (!comercial && acesso && !acesso.startsWith('35')) {skipped.push({...registro,motivo:'UF de origem diferente de SP'});continue;}
            if (!comercial && natureza && !sale(natureza)) {skipped.push({...registro,motivo:'Natureza diferente de Venda'});continue;}
            const status = [...row.querySelectorAll('.colunaDeStatus img, .iconeNota img')].map(x=>norm((x.title||'')+' '+(x.alt||''))).join(' ');
            if (canceladas.has(nfKey)||evidenciaCancelamentoCA(row)) {skipped.push({...registro,motivo:'Status cancelado na grade/cache CRF'});continue;}
            if (/CANCELAD|DENEGAD|INUTILIZAD/.test(status)) {skipped.push({...registro,motivo:'Status cancelado/denegado/inutilizado'});continue;}
            if(escopo.estado!=='APTA') {excluidasComprador.push({...registro,estado:escopo.estado,motivo:({PENDENTE_COMPRADOR:'Identificação do comprador na grade não concluída ou indisponível',SEM_COMPRADOR_GRADE:'Sem comprador identificado na grade',SOMENTE_REGINALDO:'Somente Reginaldo na grade'})[escopo.estado]});continue;}
            if (!positiveId(nfKey)||!positiveId(xmlKey)||!positiveId(fornecedorKey)||!positiveId(lojaKey)||!acesso||!natureza||registro.cnpj.length!==14) {invalid.push({...registro,motivo:'Identificadores, CNPJ, chave ou natureza insuficientes na linha'});continue;}
            if (row.id && row.id !== xmlKey) {invalid.push({...registro,motivo:'ID do XML não coincide com a linha'});continue;}
            if (mapped.has(nfKey)) {
                const old = mapped.get(nfKey);
                if (['xmlKey','acesso','fornecedorKey','lojaKey','cnpj'].some(k=>old[k]!==registro[k])) duplicates.add(nfKey);
            } else mapped.set(nfKey,registro);
        }
        for (const id of duplicates) { invalid.push({...mapped.get(id),motivo:'NF repetida com identificadores conflitantes'});mapped.delete(id); }
        return {total,notas:[...mapped.values()],skipped,invalid,excluidasComprador};
    }

    function lerXML(raw, nota, comercial = false) {
        const doc = new DOMParser().parseFromString(raw,'application/xml');
        if (doc.querySelector('parsererror')) throw new Error('Resposta XML inválida ou sessão expirada');
        const infos = Array.from(doc.getElementsByTagNameNS('*','infNFe'));
        if(infos.length!==1) throw new Error('XML sem uma única infNFe');
        const inf = infos[0], ide=child(inf,'ide'), emit=child(inf,'emit'), dest=child(inf,'dest');
        if(inf.getAttribute('Id') !== 'NFe'+nota.acesso || tx(emit,'CNPJ')!==nota.cnpj) throw new Error('Identidade do XML diverge da linha');
        const prot = Array.from(doc.getElementsByTagNameNS('*','infProt'));
        if(prot.length!==1 || tx(prot[0],'chNFe')!==nota.acesso || !['100','150'].includes(tx(prot[0],'cStat'))) throw new Error('Protocolo de autorização ausente ou incompatível');
        const ufOrigem = tx(child(emit,'enderEmit'),'UF'), ufDestino=tx(child(dest,'enderDest'),'UF');
        if(!comercial&&(ufOrigem!==CONFIG.uf||ufDestino!==CONFIG.uf)) return {fora:true,ufOrigem,ufDestino};
        if(!comercial&&(!sale(tx(ide,'natOp')) || tx(ide,'tpNF')!=='1' || tx(ide,'finNFe')!=='1' || tx(ide,'idDest')!=='1')) throw new Error('Operação XML fora do escopo de venda normal interna');
        const items = children(inf,'det').map(det=>{
            const p=child(det,'prod'), imp=child(det,'imposto'), icms=child(imp,'ICMS'), g=icms?.children?.[0], ipi=child(imp,'IPI'), ig=child(ipi,'IPITrib')||child(ipi,'IPINT');
            return {nItem:det.getAttribute('nItem'),pedidoXml:tx(p,'xPed'),itemPedidoXml:tx(p,'nItemPed'),unidade:tx(p,'uCom'),...(comercial?{qTrib:nx(p,'qTrib'),unitTrib:nx(p,'vUnTrib'),unidadeTrib:tx(p,'uTrib')}:{}),codigo:tx(p,'cProd'),nome:tx(p,'xProd'),cfop:tx(p,'CFOP'),ean:tx(p,'cEAN'),eanTrib:tx(p,'cEANTrib'),ncm:tx(p,'NCM'),cest:tx(p,'CEST'),q:nx(p,'qCom'),unit:nx(p,'vUnCom'),bruto:nx(p,'vProd'),orig:nx(g,'orig'),cst:tx(g,'CST'),csosn:tx(g,'CSOSN'),grupo:g?.localName??'',aliq:nx(g,'pICMS'),reducao:nx(g,'pRedBC'),base:nx(g,'vBC'),icms:nx(g,'vICMS'),modST:nx(g,'modBCST'),mva:nx(g,'pMVAST'),redST:nx(g,'pRedBCST'),aliqST:nx(g,'pICMSST'),baseST:nx(g,'vBCST'),st:nx(g,'vICMSST'),stRet:nx(g,'vICMSSTRet'),baseSTRet:nx(g,'vBCSTRet'),aliqRet:nx(g,'pST'),credSN:nx(g,'pCredSN'),valorCredSN:nx(g,'vCredICMSSN'),ipiGrupo:ig?.localName??'',ipiCst:tx(ig,'CST'),ipi:nx(ig,'vIPI'),ipiAliq:nx(ig,'pIPI'),ipiQtd:nx(ig,'qUnid'),ipiValorUnid:nx(ig,'vUnid'),ipiPresente:!!ipi};
        });
        if(!items.length || new Set(items.map(x=>x.nItem)).size!==items.length || items.some(x=>!positiveId(x.nItem))) throw new Error('Itens XML ausentes ou duplicados');
        const crt=tx(emit,'CRT'), data=dateISO(tx(ide,'dhEmi'));
        if(!data) throw new Error('Data de emissão inválida');
        return {items,crt,data,fantasia:tx(emit,'xFant'),razao:tx(emit,'xNome'),numero:tx(ide,'nNF'),serie:tx(ide,'serie'),destCnpj:tx(dest,'CNPJ'),ufOrigem,ufDestino,tpNF:tx(ide,'tpNF'),finNFe:tx(ide,'finNFe')};
    }

    // GTINs em formato comum (8/12/13/14 dígitos); PLU não é GTIN.
    function gtin(v) {
        const s=String(v??'').trim();
        if(!/^(?:\d{8}|\d{12}|\d{13}|\d{14})$/.test(s)||/^0+$/.test(s))return '';
        // Formato normalizado para cruzar EAN e GTIN-14 com zeros à esquerda.
        return s.padStart(14,'0');
    }
    const refExact=v=>String(v??'').trim();
    const refNumeric=v=>/^\d+$/.test(refExact(v))?refExact(v).replace(/^0+(?=\d)/,''):null;
    // A consulta de um código de caixa abre o cadastro da unidade principal.
    // Aceitar somente se o código solicitado constar explicitamente na tabela de caixas.
    function identidadeCadastro(doc,id) {
        const solicitado=String(id), principal=String(val(doc,'#produtoKey')??'');
        if(!positiveId(principal)||!positiveId(solicitado))throw new Error('Código do cadastro ausente: solicitado '+solicitado);
        if(principal===solicitado)return {produtoPrincipal:principal,tipoCadastro:'UNITARIO'};
        const caixas=[...doc.querySelectorAll('#tableCompraCaixa input[name="produtoCaixa.produtoCaixaKey"]')].filter(el=>el.id==='produtoCaixa_produtoCaixaKey_'+solicitado&&el.value===solicitado&&el.closest('tr'));
        if(caixas.length!==1)throw new Error('Cadastro '+principal+' não comprova a embalagem solicitada '+solicitado);
        return {produtoPrincipal:principal,tipoCadastro:'CAIXA'};
    }
    function readIdentidade(doc,id) {
        const identidade=identidadeCadastro(doc,id);
        const eans=new Set(), eansOriginais=new Set(), referencias=[];
        for(const row of doc.querySelectorAll('#tableItem tr')){
            const input=row.querySelector('input[name^="item.barraKey_"]');
            if(!input||norm(row.cells[2]?.textContent)==='PLU')continue;
            const g=gtin(input.value);if(g){eans.add(g);eansOriginais.add(String(input.value).trim());}
        }
        for(const row of doc.querySelectorAll('#tableFornecedorProduto tr, #tableCompraCaixa tr')){
            if(row.closest('tbody[style*="display: none"],tbody[style*="display:none"]')||row.style.display==='none'||row.querySelector('th'))continue;
            const ids=[...new Set([...row.querySelectorAll('input[name*="fornecedorKey"],input[id*="fornecedorKey"]')].filter(e=>positiveId(e.value)).map(e=>String(e.value)).concat([...row.querySelectorAll('[onclick*="editarCadastroFornecedor("]')].map(e=>e.getAttribute('onclick').match(/editarCadastroFornecedor\(\s*['"]?(\d+)/)?.[1]).filter(Boolean)))];
            if(ids.length!==1)continue;
            const input=row.querySelector('input[name*="codigoReferencia"],input[id*="codigoReferencia"]');
            // Na tabela de caixa a coluna de referência é a terceira (a primeira é Produto).
            const caixa=!!row.closest('#tableCompraCaixa');
            // Referências de outras embalagens do mesmo produto não pertencem a esta linha.
            if(caixa){
                const chaves=[...new Set([...row.querySelectorAll('[onclick*="excluirProdutoCaixa("]')].map(el=>el.getAttribute('onclick').match(/excluirProdutoCaixa\(\s*this\s*,\s*(\d+)\s*,/)?.[1]).filter(Boolean))];
                if(chaves.length!==1||chaves[0]!==String(id))continue;
            }
            const codigo=refExact(input?.value??(caixa?row.cells[2]?.textContent:row.cells[1]?.textContent));
            if(codigo)referencias.push({fornecedorKey:ids[0],codigo,tipo:caixa?'CAIXA':'UNITARIA'});
        }
        return {...identidade,eans:[...eans],eansOriginais:[...eansOriginais],referencias};
    }
    // Evidência do EAN efetivamente confrontado; manter os códigos originais e seus zeros.
    function eansConfirmados(x,p) {
        const encontrados=[];
        for(const [campo,valor] of [['cEAN',x.ean],['cEANTrib',x.eanTrib]]){
            const codigo=String(valor??'').trim(), normalizado=gtin(codigo);
            if(!normalizado||!p?.eans?.includes(normalizado))continue;
            for(const cadastro of new Set(arr(p.eansOriginais).filter(v=>gtin(v)===normalizado))){
                const anterior=encontrados.find(v=>v.xml===codigo&&v.cadastro===cadastro);
                if(anterior)anterior.camposXml.push(campo);
                else encontrados.push({xml:codigo,cadastro,camposXml:[campo]});
            }
        }
        return encontrados;
    }
    function formatarEanConfirmado(v){
        const campos=v.camposXml.map(c=>c==='cEAN'?'comercial':'tributável').join(' e ');
        return 'EAN confirmado ('+campos+'): XML '+v.xml+' | Cadastro '+v.cadastro;
    }

    function conferirQuantidade(x,e,forte=false) {
        if(!e.nfe)return null;
        const q=num(e.nfe.quantidade), u=num(e.nfe.valorBruto), f=num(e.fatorEstoque);
        if(q===null||u===null||x.q===null||x.unit===null||x.bruto===null||q<=0||x.q<=0)return null;
        const total=eq(q*u,x.bruto,0.02+q*0.000001);
        if(eq(q,x.q,0.0001)&&eq(u,x.unit,0.01)&&(f===1||forte&&total))return 'Quantidade e unitário';
        if(forte&&total&&f!==null&&f>1){
            if(eq(q,x.q*f,0.0001)&&eq(u,x.unit/f,0.01)||eq(q*f,x.q,0.0001)&&eq(u/f,x.unit,0.01))return 'Conversão de estoque × '+f;
        }
        return null;
    }
    // Identificadores fortes têm precedência; nunca usar posição, imposto ou só valor.
    function associar(xmlItems,erpItems,cadastros=new Map(),fornecedorKey='') {
        const rows=erpItems.map((e,i)=>({e,i,p:cadastros.get(String(e.produtoKey))}));
        const escolhas=xmlItems.map(x=>{
            const eans=[...new Set([gtin(x.ean),gtin(x.eanTrib)].filter(Boolean))];
            const codigo=refExact(x.codigo), rn=refNumeric(codigo);
            const validos=rows.filter(r=>positiveId(r.e.produtoKey)&&r.e.nfe);
            const porEan=validos.filter(r=>eans.some(g=>r.p?.eans?.includes(g)));
            const refs=r=>arr(r.p?.referencias).filter(v=>arr(fornecedorKey).map(String).includes(String(v.fornecedorKey)));
            const porRef=validos.filter(r=>codigo&&refs(r).some(v=>v.codigo===codigo||(rn!==null&&refNumeric(v.codigo)===rn)));
            if(Array.isArray(fornecedorKey)&&eans.length&&!porEan.length&&porRef.some(r=>r.p?.eans?.length&&!eans.some(g=>r.p.eans.includes(g))))return {motivo:'GTIN do XML contradiz cadastro identificado por referência'};
            const ids=r=>new Set(r.map(v=>String(v.e.produtoKey)));
            const eids=ids(porEan), rids=ids(porRef);
            if(eids.size&&rids.size&&![...eids].some(id=>rids.has(id)))return {motivo:'EAN e referência indicam produtos diferentes'};
            let base=porEan.length?porEan:porRef, metodo=porEan.length?'EAN/GTIN':'Referência do fornecedor';
            if(eids.size&&rids.size){base=porEan.filter(r=>rids.has(String(r.e.produtoKey)));metodo='EAN/GTIN + referência do fornecedor';}
            if(ids(base).size>1)return {motivo:'EAN ou referência identifica mais de um produto cadastrado; vínculo ambíguo'};
            if(!base.length){
                base=validos.filter(r=>norm(r.e.produto)===norm(x.nome)&&norm(x.nome));metodo='Descrição + quantidade + valor';
            }
            const forte=metodo!=='Descrição + quantidade + valor';
            const c=base.map(r=>({...r,conferencia:conferirQuantidade(x,r.e,forte)})).filter(r=>r.conferencia);
            if(c.length===1)return {...c[0],metodo,eansConfirmados:eansConfirmados(x,c[0].p)};
            if(c.length>1)return {motivo:'Mais de uma linha do confronto corresponde ao item por '+metodo};
            if(forte)return {motivo:'Produto identificado por '+metodo+', mas quantidade/valor ou conversão não confirmados'};
            const sem=rows.filter(r=>String(r.e.produtoKey)==='0'&&norm(r.e.produto)===norm(x.nome)&&conferirQuantidade(x,r.e,false));
            if(sem.length===1)return {motivo:'Item sem cadastro na Bluesoft (produtoKey 0 confirmado no confronto)'};
            return {motivo:'Não foi possível associar por EAN, referência do fornecedor ou descrição/quantidade/valor'+(validos.some(r=>r.p?.erroIdentidade)?'; há cadastro não consultado':'')};
        });
        const cont=new Map();for(const l of escolhas)if(l.e)cont.set(l.i,(cont.get(l.i)||0)+1);
        return escolhas.map(l=>l.e&&cont.get(l.i)>1?{motivo:'Uma linha do confronto corresponde a mais de um item XML; vínculo ambíguo'}:l);
    }

    function readFornecedor(doc,id) {
        const form=doc.querySelector('#formularioFornecedor');
        if(!form||String(val(form,'input[name="pessoaKey"]'))!==String(id)) throw new Error('Cadastro do fornecedor não identificado');
        const crt=val(form,'#tipoRegimeSimplesKey'), ramo=RAMOS[val(form,'#ramoAtividadeKey')];
        if(!ramo || !['1','3'].includes(crt)) throw new Error('Ramo ausente ou CRT não validado nesta versão: '+crt);
        const rural=val(form,'[name="produtorRural"]');
        if(rural!=='false') throw new Error('Produtor rural ou condição rural não confirmada');
        return {crt,ramo,regime:crt==='3'?'NORMAL':'SIMPLES'};
    }
    function readProduto(doc,id) {
        identidadeCadastro(doc,id);
        const figura=val(doc,'#figuraRegraFiscalKey');
        if(!positiveId(figura)) throw new Error('Produto sem figura fiscal identificada');
        if(val(doc,'[name="cadastroDeRegrasFiscais"]')!=='true'||val(doc,'[name="tributacaoCentralizada"]')!=='true') throw new Error('Tributação centralizada por regras não confirmada');
        const dest=val(doc,'#destinacaoProduto');
        if(dest!=='2') throw new Error('Destinação diferente de mercadoria para revenda ou ausente: '+dest);
        const setor=val(doc,'#compras_setorCompra');
        return {figura:Number(figura),ncm:lerCodigoNcm(val(doc,'#ncm')).codigo,ncmVariacaoKey:val(doc,'#ncmVariacaoKey'),codigoNcmVariacao:lerCodigoNcm(val(doc,'#codigoNcm'),true).codigo,rotuloNcmVariacao:val(doc,'#codigoNcm'),numeroVariacaoNcm:lerCodigoNcm(val(doc,'#codigoNcm'),true).variacao,setor,comprador:COMPRADORES[setor]||desc(doc,'#compras_setorCompra')||'Não identificado'};
    }

    // Listagem e detalhe: não inferir que vazio significa todos sem confirmação no detalhe.
    function possivel(campo, key) {return !arr(campo).length||matchId(campo,key)||matchId(campo,'TODOS')||matchId(campo,'TODAS');}
    function pessoas(campo,id) {return !arr(campo).length||arr(campo).some(x=>String(x?.pessoaKey??x)===String(id));}
    function candidatos(regras,c) {
        return regras.filter(r=>Number(r.figuraRegraFiscalKey)===c.figura&&r.saida===false&&r.ativa===true&&r.status==='APROVADO'&&positiveId(r.regraFiscalKey)&&Number(digits(r.cfopDescricao?.split(' - ')[0]))===c.cfop&&possivel(r.estadosDeOrigem,c.ufOrigem)&&possivel(r.estadosDeDestino,c.ufDestino)&&possivel(r.regimesTributarios,c.regime)&&possivel(r.ramosDeAtividade,c.ramo)&&possivel(r.ramosDeAtividadeLoja,CONFIG.lojaRamo)&&pessoas(r.pessoasKeys,c.fornecedorKey));
    }
    function validarDetalhe(d,c,id) {
        if(Number(d.regraFiscalKey)!==Number(id)||Number(d.figuraRegraFiscalKey)!==c.figura||d.saida!==false||Number(d.cfopKey)!==c.cfop||d.ativa!=='SIM'||norm(d.status)!=='APROVADO') return 'Detalhe da regra incompatível com a listagem';
        const checks=[['estadosDeOrigem',c.ufOrigem,'paraTodosOsEstadosDeOrigem'],['estadosDeDestino',c.ufDestino,'paraTodosOsEstadosDeDestino'],['regimesTributarios',c.regime,'paraTodosOsRegimesTributarios'],['ramosDeAtividadeFornecedor',c.ramo,'paraTodosOsRamosDeAtividadeFornecedor'],['ramosDeAtividadeLoja',CONFIG.lojaRamo,'paraTodosOsRamosDeAtividadeLoja']];
        if(checks.some(([field,key,flag])=>!matchId(d[field],key)&&d[flag]!==true)) return 'Condições de aplicação do detalhe não confirmadas';
        if(!pessoas(d.pessoasKeys,c.fornecedorKey)) return 'Fornecedor do detalhe não corresponde';
        if(arr(d.operacoesFiscais).length||arr(d.operacoesFiscaisKey).length||arr(d.destinacoesFiscais).length||arr(d.destinacoesFiscaisKey).length||d.operacaoEntreLojas===true||d.tipoClienteConsumidor===true) return 'Regra com condições adicionais não validadas';
        const inicio=dateISO(d.vigenciaInicial), fim=dateISO(d.vigenciaFinal);
        if(!inicio||c.data<inicio||(fim&&c.data>fim)||arr(d.vigencias).length) return 'Vigência na data da emissão não confirmada';
        return '';
    }
    const CAMPOS_DIVERGENCIA = Object.freeze(['CST ICMS', 'Redução ICMS', 'IVA/MVA-ST', 'Alíquota IPI']);
    // O NCM da nota deve coincidir com o cadastro; nunca escolher uma variação pelo código sozinho.
    function confirmarNcm(x,p) {
        if(!/^\d{8}$/.test(x.ncm||'')||!/^\d{8}$/.test(p.ncm||'')||x.ncm!==p.ncm)
            throw new Error('NCM XML '+(x.ncm||'ausente')+' | Cadastro '+(p.ncm||'ausente')+'; comparação fiscal bloqueada');
    }
    function validarVinculoNcm(p) {
        if(!positiveId(p.ncmVariacaoKey))throw new Error('ncmVariacaoKey ausente ou inválido: '+(p.ncmVariacaoKey||'ausente'));
        if(!p.codigoNcmVariacao)throw new Error('Código NCM da aba fiscal ausente ou formato não reconhecido: '+(p.rotuloNcmVariacao||'ausente')+' | Variação '+p.ncmVariacaoKey);
        if(p.codigoNcmVariacao!==p.ncm)throw new Error('NCM da aba fiscal '+p.codigoNcmVariacao+' diferente do cadastro '+p.ncm+' | Variação '+p.ncmVariacaoKey);
    }
    function validarNcmIpi(d,p) {
        validarVinculoNcm(p);
        if(!d||String(d.ncmVariacaoKey)!==String(p.ncmVariacaoKey))throw new Error('Central do NCM retornou chave '+(d?.ncmVariacaoKey??'ausente')+' | Esperada '+p.ncmVariacaoKey);
        const rotulo=lerCodigoNcm(d.codigoNcm,true);
        if(rotulo.codigo!==p.ncm||String(d.codigo)!==p.ncm)throw new Error('Central do NCM retornou código '+(d.codigoNcm??'ausente')+' / '+(d.codigo??'ausente')+' | Esperado '+p.ncm);
        if(p.numeroVariacaoNcm!=null&&num(d.variacao)!==p.numeroVariacaoNcm)throw new Error('Número da variação retornada '+(d.variacao??'ausente')+' | Esperado '+p.numeroVariacaoNcm+' (chave '+p.ncmVariacaoKey+')');
        if(rotulo.variacao!==null&&num(d.variacao)!==rotulo.variacao)throw new Error('Rótulo e número da variação retornada pela Central do NCM não coincidem');
        const a=d.porcentagemIpiItemNegociacao;
        if(typeof a!=='number'||!Number.isFinite(a)||a<0)throw new Error('Porcentagem do IPI na Negociação ausente ou inválida');
        return a;
    }
    function compararIPI(x,p,d) {
        confirmarNcm(x,p);
        const esperado=validarNcmIpi(d,p), info={ncm:x.ncm,ncmVariacaoKey:String(p.ncmVariacaoKey),descricaoVariacao:d.descricaoVariacao??'',aliquotaCadastro:esperado,aliquotaXml:null,cstXml:x.ipiCst,grupoXml:x.ipiGrupo,fonte:'Central do NCM: porcentagemIpiItemNegociacao',status:'NAO_COMPARAVEL',motivo:''};
        if(x.ipiGrupo==='IPITrib'&&x.ipiCst==='50'&&x.ipiQtd===null&&x.ipiValorUnid===null&&x.ipiAliq!==null&&x.ipiAliq>=0)info.aliquotaXml=x.ipiAliq;
        else if(x.ipiGrupo==='IPINT'&&x.ipiCst==='51'&&(x.ipi===null||x.ipi===0))info.aliquotaXml=0;
        else {info.motivo=!x.ipiPresente?'XML sem grupo IPI': 'CST ou modalidade de IPI sem comparação percentual validada';return info;}
        info.status=eq(info.aliquotaXml,esperado,CONFIG.toleranciaIPI)?'COMPATIVEL':'DIVERGENTE';
        return info;
    }
    async function verificarIPI(item,x,p,api) {
        try {
            confirmarNcm(x,p);
            validarVinculoNcm(p);
            const info=compararIPI(x,p,await api.ncm(p.ncmVariacaoKey));
            item.conferenciaIPI=info;
            if(info.status==='DIVERGENTE')item.dif.push({campo:'Alíquota IPI',xml:percent(info.aliquotaXml),regra:percent(info.aliquotaCadastro)+' (negociação NCM '+info.ncmVariacaoKey+')'});
            else if(info.status==='COMPATIVEL')item.ok.push('Alíquota IPI (negociação NCM)');
            else if(x.ipiGrupo==='IPITrib'&&x.ipiCst==='50'&&x.ipiQtd===null&&x.ipiValorUnid===null)item.inc.push('IPI: alíquota percentual ausente ou inválida no XML (CST 50)');
            else if(info.aliquotaCadastro>0||x.ipiPresente)item.avisos.push({campo:'IPI não comparável',xml:info.motivo,regra:percent(info.aliquotaCadastro)+' (negociação NCM)'});
        }catch(e){api.check();item.inc.push('IPI: '+e.message);}
    }
    function comparar(x,d,c) {
        const dif=[], inc=[], ok=[], avisos=[];
        function diff(campo,a,b){
            // Somente os três critérios autorizados geram divergência.
            if(CAMPOS_DIVERGENCIA.includes(campo)) dif.push({campo,xml:String(a),regra:String(b)});
            else aviso(campo,a,b);
        }
        function aviso(campo,a,b){avisos.push({campo,xml:String(a),regra:String(b)});}
        function pct(campo,a,b){if(a===null||b===null)inc.push(campo+' ausente');else if(!eq(a,b))diff(campo,percent(a),percent(b));else ok.push(campo);}
        let r=c.regime==='NORMAL'?d.regraIcms:d.regraIcmsSimples;
        if(!Array.isArray(d.excecoesIcms)) return {dif,inc:['Exceções da regra não retornadas'],ok};
        // Não presumir precedência: exceções potencialmente aplicáveis exigem revisão.
        const excecoes=d.excecoesIcms.filter(e=>{
            const regime=e.regimeTributario?.id;
            const origens=arr(e.codigosOrigem);
            const produtos=arr(e.produtosKey);
            return (!regime||regime===c.regime)&&(!origens.length||origens.some(o=>num(o)===x.orig))&&(!produtos.length||produtos.some(p=>[String(c.produtoKey),String(c.produtoPrincipal??c.produtoKey)].includes(String(p?.produtoKey??p))))&&(!positiveId(e.cfopKey)||[Number(x.cfop),c.cfop].includes(Number(e.cfopKey)));
        });
        if(excecoes.length) return {dif,inc:['Exceção de ICMS candidata: '+excecoes.map(e=>e.regraFiscalExcecaoKey||'?').join(', ')+' (prioridade não validada)'],ok};
        if(!r||!positiveId(r.icmKey)) return {dif,inc:['Grupo ICMS da regra não retornado'],ok};
        if(r.usarAliqIcmsUltimaCompra===true||r.icmsAntecipado===true||r.icmsStAntecipadoEmGuia===true||r.geraGuiaRecebimento===true) return {dif,inc:['Regra com ICMS da última compra, antecipação ou guia não validada'],ok};
        let esperado, atual, normal=c.regime==='NORMAL';
        if(normal){esperado=cst2(r.cstTributacao);atual=x.cst;}
        else {esperado=String(r.descricaoIcms||'').match(/\b(?:CSOSN|SN)\s*[-:]?\s*(\d{3})\b/i)?.[1]||null;atual=x.csosn;}
        const suportados=normal?['00','20','40','41','60','90','10','30','70']:['101','102','103','201','202','203','300','400','500','900'];
        if(!esperado||!atual||!suportados.includes(esperado)||!suportados.includes(atual)||x.orig===null||!x.grupo) return {dif,inc:['CST/CSOSN ou grupo ICMS não suportado ou ausente'],ok};
        const origemRegra=num(r.codigoOrigem);
        // Origem permanece na seleção de exceções; isoladamente é apenas informativa.
        if(origemRegra===null) aviso('Origem ICMS',x.orig,'Não informada');
        else if(origemRegra!==x.orig) aviso('Origem ICMS',x.orig,origemRegra+(r.permiteIcmsDiferenteOrigem===true?' (diferença permitida)':r.permiteIcmsDiferenteOrigem===false?' (diferença não permitida na regra)':' (permissão não informada)'));
        else ok.push('Origem ICMS');
        if(atual!==esperado) diff(normal?'CST ICMS':'CSOSN',atual,esperado); else ok.push(normal?'CST ICMS':'CSOSN');
        if(normal){
            const proprio=['00','10','20','70','90'];
            if(proprio.includes(esperado)&&proprio.includes(atual)){
                const xmlAliq=x.aliq===null&&atual==='90'&&x.icms===null?0:x.aliq;
                pct('Alíquota ICMS',xmlAliq,num(r.aliquotaIcms));
                if(['20','70'].includes(esperado)||['20','70'].includes(atual)||num(r.reducao)>0) pct('Redução ICMS',x.reducao??(['00','10'].includes(atual)?0:null),num(r.reducao));
            }
        } else if(['101','201'].includes(esperado)&&['101','201'].includes(atual)) {
            // O campo aliquotaIcms do SN precisa de confirmação como crédito do XML.
            inc.push('Percentual de crédito do Simples Nacional ainda não validado');
        } else if(esperado==='900'||atual==='900') inc.push('CSOSN 900 com composição variável não validado');
        // Retenção anterior não é imposto cobrado na operação.
        const tipo=(v)=>normal?(['10','30','70'].includes(v)?'COBRADO':v==='60'?'RETIDO':v==='90'?'VARIAVEL':'SEM ST'): (['201','202','203'].includes(v)?'COBRADO':v==='500'?'RETIDO':v==='900'?'VARIAVEL':'SEM ST');
        const a=tipo(atual), b=tipo(esperado);
        if(a!=='VARIAVEL'&&b!=='VARIAVEL'&&a!==b)diff('Modalidade ICMS-ST',a,b);
        if(a==='COBRADO'&&b==='COBRADO') {
            if(x.modST===4) pct('IVA/MVA-ST',x.mva,num(r.ivaSt));
            else inc.push('Modalidade de base ST diferente de MVA ou ausente');
            if(num(r.aliquotaInterna)>0) pct('Alíquota ST',x.aliqST,num(r.aliquotaInterna));
            else inc.push('Alíquota ST esperada não confirmada');
            if(r.itemComReducaoNaBaseSt===true) pct('Redução ST',x.redST,num(r.aliquotaReducaoSt));
            else if(num(x.redST)>0) diff('Redução ST',percent(x.redST),'Sem redução configurada');
            inc.push('Valor/base monetária de ST requer validação adicional');
        } else if(a==='VARIAVEL'||b==='VARIAVEL') {
            if(num(x.st)>0||num(x.stRet)>0||num(r.ivaSt)>0||num(r.baseIcmr)>0||num(r.pautaFiscal)>0) inc.push('Composição ST variável não validada');
        } else ok.push('Modalidade ICMS-ST');
        if(arr(d.pautasFiscais).length&&(a==='COBRADO'||b==='COBRADO')) inc.push('Pauta fiscal não calculada nesta versão');
        return {dif,inc,ok,avisos};
    }

    // Sem cadastro é uma pendência operacional confirmada, não uma dúvida fiscal.
    const MOTIVO_SEM_CADASTRO = 'Item sem cadastro na Bluesoft (produtoKey 0 confirmado no confronto)';
    const semCadastro = i => i.semCadastro === true;
    function classificarNota(r) {
        if(r.status==='FORA')return 'FORA';
        if(r.itens.some(i=>i.dif.length))return 'DIVERGENTE';
        if(r.motivos.length||r.itens.some(i=>i.inc.length))return 'INCONCLUSIVA';
        if(r.itens.some(semCadastro))return 'SEM_CADASTRO';
        return 'COMPATIVEL';
    }
    function service(signal,stats) {
        const caches={produto:new Map(),fornecedor:new Map(),figura:new Map(),regra:new Map(),ncm:new Map()};
        const check=()=>{if(signal.aborted)throw new DOMException('Varredura interrompida','AbortError');};
        async function getOriginal(path,format) {
            for(let attempt=0;attempt<2;attempt++){
                check();
                const timer=new AbortController();
                const stop=()=>timer.abort();signal.addEventListener('abort',stop,{once:true});
                const timeout=setTimeout(stop,CONFIG.timeout);
                try{
                    stats.requisicoes++;
                    const res=await fetch(new URL(path,location.origin),{method:'GET',credentials:'same-origin',cache:'no-store',headers:{Accept:format==='json'?'application/json':format==='xml'?'application/xml,text/xml,text/plain,*/*':'text/html,application/xhtml+xml'},signal:timer.signal});
                    if(!res.ok){const err=new Error('HTTP '+res.status);err.retry=[429,502,503,504].includes(res.status);throw err;}
                    if(new URL(res.url).origin!==location.origin||/login|autenticacao/i.test(new URL(res.url).pathname))throw new Error('Sessão indisponível ou redirecionamento inesperado');
                    const raw=await res.text();check();
                    return format==='json'?JSON.parse(raw):format==='html'?new DOMParser().parseFromString(raw,'text/html'):raw;
                }catch(e){check();if(attempt===0&&(e.retry||e.name==='AbortError'||e instanceof TypeError)){await sleep(900);continue;}throw e;}
                finally{clearTimeout(timeout);signal.removeEventListener('abort',stop);}
            }
        }
        const sharedGet=new Map();
        function get(path,format){check();if(format==='raw')return getOriginal(path,format);const k=format+'|'+path;if(sharedGet.has(k)){stats.cache++;return sharedGet.get(k);}const p=getOriginal(path,format).catch(e=>{sharedGet.delete(k);throw e;});sharedGet.set(k,p);return p;}
        function cached(type,key,load){check();const m=caches[type], k=String(key);if(m.has(k)){stats.cache++;return m.get(k);}const p=Promise.resolve().then(load).catch(e=>{m.delete(k);throw e;});m.set(k,p);return p;}
        return {check,get,produto:id=>cached('produto',id,async()=>{const doc=await get('/flex/comercial/produto/editar.action?produtoKey='+id,'html');const identidade=readIdentidade(doc,id);const setor=val(doc,'#compras_setorCompra');const comprador=COMPRADORES[setor]||desc(doc,'#compras_setorCompra')||'';try{return {...identidade,comprador,...readProduto(doc,id),setor};}catch(e){return {...identidade,comprador,setor,erroFiscal:e.message};}}),fornecedor:id=>cached('fornecedor',id,async()=>readFornecedor(await get('/flex/comercial/fornecedor/editar.action?pessoaKey='+id,'html'),id)),figura:id=>cached('figura',id,async()=>{const q=new URLSearchParams({figuraRegraFiscalKey:id,ativa:'SIM',status:'APROVADO',vigencia:'SIM',entradaSaida:'SIM'});const r=await get(BASE+'.action?'+q,'json');if(!Array.isArray(r)||r.some(x=>Number(x.figuraRegraFiscalKey)!==Number(id)))throw new Error('Listagem de regras inválida');return r;}),regra:id=>cached('regra',id,()=>get(BASE+'/'+id+'.action','json')),ncm:id=>cached('ncm',id,()=>get('/flex/fiscal/centralDoNcm/obter.action?ncmVariacaoKey='+encodeURIComponent(id),'json'))};
    }
    async function verificar(nota,api) {
        const result={...nota,status:'INCONCLUSIVA',itens:[],motivos:[],totalItens:0};
        try{
            const xml=lerXML(await api.get('/flex/operacao/consultaErrosImportacaoNfe/verXml.action?arquivoNfeRecebidoKey='+nota.xmlKey,'xml'),nota);
            if(xml.fora){result.status='FORA';result.motivos.push('XML '+xml.ufOrigem+' → '+xml.ufDestino+' fora de SP → SP');return result;}
            result.totalItens=xml.items.length;
            const data=await api.get('/flex//erp-app/areas/operacao/recebimento/confronto-nfe-x-pedido/'+nota.nfKey+'.action','json');
            const h=data.dadosNotaFiscal;
            if(String(data.nfKey)!==nota.nfKey||String(h?.fornecedorKey)!==nota.fornecedorKey||String(data.lojaKey)!==nota.lojaKey||String(h?.numeroDaNota)!==xml.numero||String(h?.serieDaNota)!==xml.serie||data.foraDoEstado!==false||!Array.isArray(data.itens)||!data.itens.length)throw new Error('Identidade ou operação do confronto não confirmada');
            const fornecedor=await api.fornecedor(nota.fornecedorKey);
            if(fornecedor.crt!==xml.crt)throw new Error('CRT do cadastro diverge do XML: '+fornecedor.crt+' / '+xml.crt);
            const cadastros=new Map();
            const ids=[...new Set(data.itens.filter(e=>positiveId(e.produtoKey)).map(e=>String(e.produtoKey)))];
            for(const id of ids){
                api.check();try{cadastros.set(id,await api.produto(Number(id)));}catch(e){api.check();cadastros.set(id,{erroIdentidade:e.message});}
            }
            result.falhasCadastro=[...cadastros].filter(([,p])=>p.erroIdentidade||p.erroFiscal).map(([produtoKey,p])=>({produtoKey,erro:p.erroIdentidade||p.erroFiscal}));
            const links=associar(xml.items,data.itens,cadastros,nota.fornecedorKey);
            if(data.itens.length!==xml.items.length)result.motivos.push('Número de itens XML e confronto diferente');
            for(let i=0;i<xml.items.length;i++){
                api.check();const x=xml.items[i], link=links[i], e=link.e;
                const item={nItem:x.nItem,codigoFornecedor:x.codigo,ean:x.ean,eanTrib:x.eanTrib,eansConfirmados:link.eansConfirmados??[],metodoVinculo:link.metodo??null,conferenciaVinculo:link.conferencia??null,produtoERP:e?.produto??null,produtoKey:e?.produtoKey??null,produto:x.nome,cfopXml:x.cfop,cfopEntrada:CFOP_ENTRADA[x.cfop]??null,comprador:nota.comprador,figura:null,regra:null,xml:{orig:x.orig,cst:x.cst,csosn:x.csosn,aliq:x.aliq,reducao:x.reducao,st:x.st,stRet:x.stRet,ipi:x.ipi,ipiCst:x.ipiCst,ipiAliq:x.ipiAliq,ncm:x.ncm},dif:[],inc:[],ok:[],avisos:[]};
                try{
                    if(!e && link.motivo===MOTIVO_SEM_CADASTRO){
                        item.semCadastro=true;
                        item.motivoSemCadastro=MOTIVO_SEM_CADASTRO;
                        result.itens.push(item);
                        continue;
                    }
                    if(!e)throw new Error(link.motivo||'Item sem vínculo confirmado');
                    if(!item.cfopEntrada)throw new Error('CFOP de saída sem conversão de compra validada: '+x.cfop);
                    const p=cadastros.get(String(e.produtoKey));if(!p||p.erroIdentidade||p.erroFiscal)throw new Error(p?.erroIdentidade||p?.erroFiscal||'Cadastro do produto indisponível');item.figura=p.figura;item.comprador=p.comprador;item.produtoPrincipal=p.produtoPrincipal;item.tipoCadastro=p.tipoCadastro;
                    item.ncmCadastro=p.ncm;item.ncmVariacaoKey=p.ncmVariacaoKey;item.rotuloNcmVariacao=p.rotuloNcmVariacao;item.numeroVariacaoNcm=p.numeroVariacaoNcm;
                    confirmarNcm(x,p);
                    await verificarIPI(item,x,p,api);
                    const ctx={...fornecedor,figura:p.figura,produtoKey:e.produtoKey,produtoPrincipal:p.produtoPrincipal,cfop:item.cfopEntrada,ufOrigem:xml.ufOrigem,ufDestino:xml.ufDestino,fornecedorKey:nota.fornecedorKey,data:xml.data};
                    const regras=candidatos(await api.figura(p.figura),ctx);
                    item.candidatas=regras.map(r=>r.regraFiscalKey);
                    if(regras.length!==1)throw new Error(regras.length?'Regras concorrentes: '+item.candidatas.join(', ')+' (prioridade não validada)':'Nenhuma regra candidata à operação');
                    const d=await api.regra(regras[0].regraFiscalKey);item.regra=d.regraFiscalKey;item.descricaoRegra=(ctx.regime==='NORMAL'?d.regraIcms:d.regraIcmsSimples)?.descricaoIcms||'';
                    const erro=validarDetalhe(d,ctx,regras[0].regraFiscalKey);if(erro)throw new Error(erro);
                    const comp= comparar(x,d,ctx);
                    for(const k of ['dif','inc','ok','avisos'])item[k].push(...arr(comp[k]));
                }catch(e){api.check();item.inc.push(e.message);}
                result.itens.push(item);
            }
            result.status=classificarNota(result);
        }catch(e){api.check();result.motivos.push(e.message);}
        return result;
    }

    // Motor comercial experimental: somente consultas. Nenhuma chamada de vinculação.
    const CA_PREF='cln:central-auditoria:prefs:v1', CA_ID='cln:central-auditoria:identidade:v1';
    const TIPOS={'PEDIDO DE COMPRA':1,'PEDIDO BONIFICADO':2};
    const COMPRA=new Set(['5101','5102','5401','5403','5405','6101','6102','6401','6403','6404']);
    const BONIF=new Set(['5910','6910']);
    const nature=x=>COMPRA.has(x.cfop)?1:BONIF.has(x.cfop)?2:0;
    const near=(a,b,t=0.0001)=>Number.isFinite(a)&&Number.isFinite(b)&&Math.abs(a-b)<=t+1e-9;
    const br=v=>{const s=String(v??'').trim();return /^-?[\d.]+(?:,\d+)?$/.test(s)?Number(s.replace(/\./g,'').replace(',','.')):null;};
    const clean=v=>String(v??'').replace(/\s+/g,' ').trim();
    const refEq=(a,b)=>!!refExact(a)&&!!refExact(b)&& (refExact(a)===refExact(b)||(refNumeric(a)!==null&&refNumeric(a)===refNumeric(b)));
    const dateBR=d=>[String(d.getDate()).padStart(2,'0'),String(d.getMonth()+1).padStart(2,'0'),d.getFullYear()].join('/');
    const isoLocal=s=>new Date(s+'T12:00:00');
    // Regra operacional da Central: saldo em pedido vencido não conta como cobertura.
    // Ano de dois dígitos na 505 refere-se ao século 2000 para as datas deste ERP.
    function dataVigencia(v){
        const t=clean(v), m=t.match(/^(\d{2})\/(\d{2})\/(\d{2}|\d{4})$/);
        let iso=m?`${m[3].length===2?'20'+m[3]:m[3]}-${m[2]}-${m[1]}`:t;
        if(!/^\d{4}-\d{2}-\d{2}$/.test(iso))return null;
        const d=new Date(iso+'T00:00:00Z');
        return Number.isFinite(d.getTime())&&d.toISOString().slice(0,10)===iso?iso:null;
    }
    function avaliarVigencia(p,emissao,recebimento){
        const fim=dataVigencia(p.fim), em=dataVigencia(emissao), rec=dataVigencia(recebimento);
        const base=rec&&(!em||rec>=em)?rec:em;
        return {fim,base,fonte:rec&&base===rec?'recebimento':'emissao',vencido:!!(fim&&base&&fim<base)};
    }
    const pctDelta=(a,b)=>b===0?(a===0?0:null):100*(a-b)/Math.abs(b);
    function storageGet(key,fallback){try{return JSON.parse(localStorage.getItem(key)||'null')??fallback;}catch{return fallback;}}
    function storageSet(key,value){try{localStorage.setItem(key,JSON.stringify(value));return true;}catch{return false;}}
    function prefs(){const p=storageGet(CA_PREF,{});return {q:Number.isFinite(p.q)&&p.q>=0&&p.q<=100?p.q:1,v:Number.isFinite(p.v)&&p.v>=0&&p.v<=100?p.v:1,valorUnitario:Number.isFinite(p.valorUnitario)&&p.valorUnitario>=0&&p.valorUnitario<=100?p.valorUnitario:0.15,dias:Number.isInteger(p.dias)&&p.dias>=1&&p.dias<=365?p.dias:60,ttl:Number.isInteger(p.ttl)&&p.ttl>=0&&p.ttl<=30?p.ttl:7,modo:['fiscal','comercial','ambos'].includes(p.modo)?p.modo:'comercial'};}
    function parseObject(html,prop){
        const re=new RegExp('bluesoft\\.pedido\\.'+prop+'\\s*=\\s*\\{','g');const m=re.exec(html);if(!m)throw new Error('Objeto '+prop+' ausente no cadastro do pedido');
        const start=m.index+m[0].length-1;let depth=0,quoted=false,escaped=false;
        for(let i=start;i<html.length;i++){const c=html[i];if(quoted){if(escaped)escaped=false;else if(c==='\\')escaped=true;else if(c==='"')quoted=false;continue;}if(c==='"')quoted=true;else if(c==='{')depth++;else if(c==='}'&&!--depth)return JSON.parse(html.slice(start,i+1));}
        throw new Error('Objeto '+prop+' incompleto');
    }
    function read505(doc,nota,aliasesSemDivisao=null){
        const table=doc.querySelector('#tableTodosPedidos');if(!table){
            const body=norm(doc.body?.textContent), empty=body.includes('NENHUM RESULTADO ENCONTRADO PARA ESTA CONSULTA')&&body.includes('NENHUM RESULTADO ENCONTRADO PARA ESTA PESQUISA');
            if(empty&&body.includes('TODOS OS PEDIDOS')&&body.includes('EDI ENVIADOS')&&doc.querySelector('#formEnviarPedidosNaoEnviados'))return [];
            throw new Error('Grade 505 ausente; consulta não confirmada');
        }
        const read=t=>Array.from(t?.rows||[]).map(tr=>{const c=Array.from(tr.cells,e=>clean(e.textContent));if(!positiveId(c[1]))return null;
            const a=[...tr.querySelectorAll('[onclick],[title],[alt],[oldtitle]')];const titles=a.map(e=>norm(e.getAttribute('title')||e.getAttribute('oldtitle')||e.getAttribute('alt')));const code=a.map(e=>e.getAttribute('onclick')||'').join('\n');
            const fids=[...new Set([...code.matchAll(/visualizarPendencias\(\s*\d+\s*,\s*(\d+)/g)].map(m=>m[1]))];
            return {id:c[1],fornecedor:c[2],fornecedorKey:fids.length===1?fids[0]:null,comprador:c[3],lojas:c[4],tipoTexto:c[5],tipo:TIPOS[norm(c[5])]||0,distribuicao:c[6],emissao:c[8],entrega:c[9],inicio:c[10],fim:c[11],valor:br(c[13]),evidenciaStatus:{titulos:titles.filter(x=>/PEDIDO (ABERTO|FECHADO|CANCELADO|BLOQUEADO|ENCERRADO)|ESTORN/.test(x)),acoes:code.split('\n').filter(x=>/fecharPedido|alterarStatusDoPedido|reabrirPedido|estornarPedido/i.test(x)).slice(0,5)},status:titles.includes('PEDIDO FECHADO')&&!titles.includes('PEDIDO ABERTO')?'FECHADO':titles.includes('PEDIDO ABERTO')&&!titles.includes('PEDIDO FECHADO')?'ABERTO':'DESCONHECIDO'};
        }).filter(Boolean);
        const alt=new Map(read(doc.querySelector('#tablePedidosNaoEnviados')).map(p=>[p.id,p]));
        const result=read(table).map(p=>({...p,evidenciaStatusAlternativa:alt.get(p.id)?.evidenciaStatus,status:p.status==='DESCONHECIDO'&&alt.has(p.id)?alt.get(p.id).status:p.status}));
        const total=Array.from(table.rows).map(r=>clean(r.textContent)).map(t=>t.match(/Total geral\s*\((\d+)\s+pedido/i)).find(Boolean);
        if(!total||Number(total[1])!==result.length)throw new Error('Total da 505 não coincide com as linhas retornadas');
        if(new Set(result.map(p=>p.id+'|'+p.entrega+'|'+p.lojas)).size!==result.length)throw new Error('Pedidos repetidos na 505');
        if(aliasesSemDivisao){
            const aliases=new Set(aliasesSemDivisao.map(norm));
            return result.filter(p=>{
                const alias=aliases.has(norm(p.fornecedor));
                if(p.fornecedorKey===nota.fornecedorKey)return true;
                if(p.fornecedorKey){if(alias)throw new Error('505: nome do fornecedor coincide, mas código difere no pedido '+p.id);return false;}
                if(!alias)throw new Error('505: fornecedor sem código ou nome inequívoco no pedido '+p.id);
                return true; // Código raiz será conferido no cadastro do pedido, antes de usar saldo.
            });
        }
        return result.filter(p=>p.fornecedorKey?p.fornecedorKey===nota.fornecedorKey:norm(p.fornecedor)===norm(nota.fornecedor));
    }
    function parsePreview(doc){
        const t=doc.querySelector('#dados');
        if(!t)throw new Error('Preview sem tabela de itens');
        // Expandir colspans para preservar a posição lógica de cada coluna.
        const rows=Array.from(t.rows).map(r=>Array.from(r.cells).flatMap(e=>[clean(e.textContent),...Array(Math.max(0,(e.colSpan||1)-1)).fill('')]));
        const wanted={ref:'COD FORN',desc:'DESCRICAO NOTA FISCAL',q:'PEDIDO',recebido:'RECEBIDO',saldo:'SALDO',unit:'CUSTO UNITARIO',total:'VALOR TOTAL',desconto:'TOTAL DESCONTO',ipi:'TOTAL IPI'};
        const essential=['ref','desc','q','recebido','saldo','unit'];
        const h=rows.findIndex(r=>essential.every(k=>r.map(norm).filter(v=>v===wanted[k]).length===1));
        if(h<0)throw new Error('Colunas do preview não reconhecidas: '+JSON.stringify(rows.slice(0,2)).slice(0,600));
        const headers=rows[h].map(norm), pos=Object.fromEntries(Object.entries(wanted).map(([k,v])=>[k,headers.indexOf(v)]));
        const tail=rows.slice(h+1), totals=tail.filter(r=>norm(r[0])==='TOTAL');
        if(totals.length!==1)throw new Error('Preview sem totalizador único');
        const total=totals[0], items=[];
        for(const r of tail){
            if(norm(r[0])==='TOTAL'||!r.some(Boolean))continue;
            if(!r[pos.desc]||r.length<=Math.max(...essential.map(k=>pos[k])))throw new Error('Linha de preview não reconhecida: '+JSON.stringify(r).slice(0,450));
            const item={ref:r[pos.ref],desc:r[pos.desc],q:br(r[pos.q]),recebido:br(r[pos.recebido]),saldo:br(r[pos.saldo]),unit:br(r[pos.unit]),total:br(r[pos.total]),desconto:br(r[pos.desconto]),ipi:br(r[pos.ipi])};
            if([item.q,item.recebido,item.saldo,item.unit].some(v=>v===null||!Number.isFinite(v)||v<0)||!near(Math.max(0,item.q-item.recebido),item.saldo,0.001))throw new Error('Quantidade/saldo do preview não confirmado: '+JSON.stringify(item).slice(0,450));
            items.push(item);
        }
        const soma=items.reduce((n,i)=>n+i.q,0), esperado=br(total[pos.q]);
        if(esperado===null||!near(soma,esperado,0.001))throw new Error('Totalizador de quantidade do preview: linhas '+soma+' / total '+String(total[pos.q]??'ausente')+' / '+items.length+' item(ns)');
        return items;
    }
    function compactar(produtos,itens,preview,p,nota){
        const cat=new Map(), saida=[], erros=[], escoposErros=[];
        for(const [id,v] of Object.entries(produtos)){
            if(!positiveId(id)||String(v?.produtoKey)!==id)continue;
            const refs=[...new Set([v.codigoReferencia,...arr(v.codigoReferenciaSecundaria)].map(refExact).filter(s=>s&&s!=='-'))];
            cat.set(id,{produtoKey:id,produtoPrincipal:String(v.produtoOrigemKey||id),tipoCadastro:v.isCaixa?'CAIXA':'UNITARIO',fator:v.fatorEstoque,embalagem:v.embalagemKey,pesoVariavel:v.pesoVariavel,eans:arr(v.barraKeys).map(gtin).filter(Boolean),eansOriginais:arr(v.barraKeys).map(String).filter(gtin),referencias:refs.map(codigo=>({fornecedorKey:nota.fornecedorKey,codigo,tipo:v.isCaixa?'CAIXA':'UNITARIA'})),descricao:v.descricao,fonte:'cadastro de pedido'});
        }
        const seen=new Set();
        for(const row of preview){if(row.q<=0)continue;const candidates=[];
            for(const [id,c] of cat){const a=itens[id]?.[p.entrega]?.[nota.lojaKey];if(!a||String(a.produtoKey)!==id||String(a.lojaKey)!==nota.lojaKey||String(a.entrega)!==p.entrega||!near(num(a.quantidade),row.q,0.001)||!near(num(a.custoBrutoPorEmbalagem),row.unit,0.011))continue;
                if(c.referencias.some(r=>refEq(r.codigo,row.ref))||(norm(c.descricao)===norm(row.desc)&&norm(row.desc)))candidates.push({id,a});}
            if(candidates.length!==1||seen.has(candidates[0]?.id)){
                const mensagem='Preview sem produto inequívoco: '+row.ref+' '+row.desc;
                const ids=[...cat].filter(([id,c])=>c.referencias.some(r=>refEq(r.codigo,row.ref))||(norm(c.descricao)===norm(row.desc)&&norm(row.desc))).map(([id])=>id);
                // Uma linha repetida que já foi creditada não é mera referência adicional.
                erros.push(mensagem);escoposErros.push({mensagem,ids,global:!ids.length||seen.has(candidates[0]?.id)});continue;
            }
            const {id,a}=candidates[0];seen.add(id);saida.push({produtoKey:id,pedidoKey:p.id,entrega:p.entrega,tipo:p.tipo,compradorPedido:p.comprador,q:row.q,saldo:row.saldo,recebido:row.recebido,unit:num(a.custoBrutoPorEmbalagem),desconto:row.desconto,ipi:row.ipi,embalagem:cat.get(id)?.embalagem,fator:num(cat.get(id)?.fator),produtoPrincipal:cat.get(id)?.produtoPrincipal,unidadeOrigem:cat.get(cat.get(id)?.produtoPrincipal)?.embalagem});
        }
        for(const [id,e] of Object.entries(itens)){const a=e?.[p.entrega]?.[nota.lojaKey];if(num(a?.quantidade)>0&&!seen.has(id)){const mensagem='Produto positivo do cadastro não confirmado no preview: '+id;erros.push(mensagem);escoposErros.push({mensagem,ids:[id],global:!cat.has(id)});}}
        return {p,cat,itens:saida,erros,escoposErros};
    }
    // Matriz declarada pelo ERP, e não inferida por nome, raiz de CNPJ ou referência isolada.
    const cnpjCA=v=>/^(?:\d{14}|\d{2}\.\d{3}\.\d{3}\/\d{4}-\d{2})$/.test(clean(v))?digits(v):null;
    function confirmarPessoaCA(doc,id){
        const ids=[...new Set([...doc.querySelectorAll('input[name="pessoaKey"],input[id="pessoaKey"]')].map(e=>clean(e.value)).filter(Boolean))];
        if(ids.length!==1||ids[0]!==String(id))throw new Error('Identidade do cadastro de pessoa não confirmada: '+id);
    }
    // 0.1.22: vínculo bilateral por IDs nativos e CNPJ da filial autenticado pelo XML.
    function cadastroRelacionamentoCA(doc,id){
        confirmarPessoaCA(doc,id);
        if(doc.querySelector('input[type="password"]'))throw new Error('Cadastro de fornecedor não confirmado: '+id);
        const ed=[...doc.querySelectorAll('[onclick]')].filter(e=>norm(e.getAttribute('title'))==='EDITAR MATRIZ');
        let matriz=null;
        if(ed.length){
            const m=ed.length===1&&(ed[0].getAttribute('onclick')||'').match(/^\s*;*\s*editarFornecedor\(\s*['"](\d+)['"]\s*\)\s*;*\s*$/);
            if(!m||!positiveId(m[1])||m[1]===String(id))throw new Error('Controle de matriz ambíguo: '+id);
            matriz=m[1];
        }else if([...doc.querySelectorAll('#fornecedorMatriz tr')].some(tr=>[...tr.cells].some(c=>cnpjCA(c.textContent))))throw new Error('Matriz declarada sem ID verificável: '+id);
        const tables=[...doc.querySelectorAll('table#filial')],filiais=new Map();
        if(tables.length>1)throw new Error('Tabela de filiais ambígua: '+id);
        if(tables.length){
            const t=tables[0],headers=[...t.querySelectorAll('th')].map(e=>norm(e.textContent));
            if(headers[0]!=='CNPJ'||headers[1]!=='NOME RAZAO SOCIAL')throw new Error('Cabeçalho de filiais não reconhecido: '+id);
            for(const tr of t.querySelectorAll('tr')){
                const td=tr.cells;if(!td.length||td[0].tagName==='TH')continue;
                const controls=[...tr.querySelectorAll('[onclick]')].filter(e=>norm(e.getAttribute('title'))==='EDITAR FILIAIS'),cnpj=cnpjCA(td[0].textContent);
                if(!controls.length&&!cnpj)continue;
                const m=controls.length===1&&(controls[0].getAttribute('onclick')||'').match(/^\s*;*\s*editarFilial\(\s*['"](\d+)['"]\s*,\s*['"](\d+)['"]\s*\)\s*;*\s*$/);
                if(!m||!positiveId(m[1])||m[2]!==String(id)||m[1]===String(id)||!cnpj||filiais.has(m[1]))throw new Error('Linha de filial não confirmada: '+id);
                filiais.set(m[1],{cnpj,razao:clean(td[1]?.textContent)});
            }
        }
        return {matriz,filiais};
    }
    function commercialService(api,signal,stats,config){
        const listCache=new Map(),orderCache=new Map(),divisionCache=new Map(),contractCache=new Map(),linkedCache=new Map(),matrizCache=new Map(),pessoaCache=new Map(),identity=storageGet(CA_ID,{});let changed=false;
        const cached=(m,k,f)=>{api.check();if(m.has(k)){stats.cache++;return m.get(k);}const v=Promise.resolve().then(f).catch(e=>{m.delete(k);throw e;});m.set(k,v);return v;};
        const key=(n,id)=>n.fornecedorKey+'|'+id;
        function persist(){if(!changed)return;const entries=Object.entries(identity).filter(([,v])=>Date.now()-v.at<30*864e5).sort((a,b)=>b[1].at-a[1].at).slice(0,2500);storageSet(CA_ID,Object.fromEntries(entries));}
        let setoresPromise;
        function validarSetores(linhas){if(!Array.isArray(linhas)||!linhas.length)throw new Error('Setores vazios');const m=new Map();for(const l of linhas){const k=String(l.setorKey);if(!positiveId(k)||m.has(k)||typeof l.ativo!=='boolean'||(l.ativo&&!clean(l.comprador)))throw new Error('Setores incompletos');m.set(k,l);}if(![...m.values()].some(l=>l.ativo))throw new Error('Nenhum setor ativo');return m;}
        function setores(){return setoresPromise||=(async()=>{const c=storageGet('crf:compradores:setores:v1',null);if(c?.v===1&&Date.now()>=c.coletadoEm&&Date.now()-c.coletadoEm<3600000){try{return validarSetores(c.linhas);}catch(_){}}
            const doc=await api.get('/flex/comercial/setorDeCompra/index.action','html'),t=doc.querySelector('#setoresDeCompra');if(!t)throw new Error('Grade 111 ausente');const h=[...t.querySelectorAll('thead th')].map(e=>norm(e.textContent));if(h[0]!=='CODIGO'||h[1]!=='DESCRICAO'||h[2]!=='COMPRADOR')throw new Error('Cabeçalho 111 inesperado');
            return validarSetores([...t.querySelectorAll('tbody tr')].map(tr=>{const c=tr.cells,img=tr.querySelectorAll('img[name="imgStatus"]'),k=clean(c[0]?.textContent),st=norm(img[0]?.getAttribute('title'));if(c.length!==4||img.length!==1||img[0].getAttribute('key')!==k||!/^STATUS (ATIVO|INATIVO)( |$)/.test(st))throw new Error('Setor não confirmado: '+k);return {setorKey:k,comprador:clean(c[2].textContent),ativo:st.startsWith('STATUS ATIVO')};}));})().catch(e=>{api.check();return new Map();});}
        async function product(n,id){const k=key(n,id),old=identity[k];let value;
            if(config.ttl&&old?.value&&positiveId(old.value.setor)&&Date.now()-old.at<config.ttl*864e5){stats.cache++;value=old.value;}
            else{const d=await api.produto(id);value={produtoPrincipal:d.produtoPrincipal,tipoCadastro:d.tipoCadastro,eans:d.eans,eansOriginais:d.eansOriginais,referencias:d.referencias.filter(r=>r.fornecedorKey===n.fornecedorKey),setor:d.setor,fonte:'cadastro individual'};identity[k]={at:Date.now(),value};changed=true;}
            const setor=(await setores()).get(String(value.setor));return {...value,comprador:setor?.ativo?setor.comprador:'Não identificado',fonteComprador:setor?.ativo?'Setor ativo confirmado (111)':'Setor não confirmado/ativo'};}

        async function divisions(n){return cached(divisionCache,n.fornecedorKey,async()=>{
            const d=await api.get('/flex/comercial/fornecedor/listarDivisoes.action?fornecedorKey='+encodeURIComponent(n.fornecedorKey),'json');
            if(String(d?.fornecedorKey)!==n.fornecedorKey||!Array.isArray(d.divisoes))throw new Error('Divisões do fornecedor não confirmadas');
            const rows=d.divisoes.map(v=>({fornecedorKey:String(v.fornecedorKey),divisaoKey:String(v.divisaoKey),fornecedorDivisaoKey:String(v.fornecedorDivisaoKey),descricao:clean(v.descricao),ativo:String(v.ativo)}));
            if(rows.some(v=>v.fornecedorKey!==n.fornecedorKey||!positiveId(v.divisaoKey)||!positiveId(v.fornecedorDivisaoKey)||!v.descricao))throw new Error('Identidade de divisão incompleta');
            Object.defineProperty(rows,'descricaoRaiz',{value:clean(d.descricao),enumerable:false});
            return rows;
        });}
        function cadastroRelacionamento(id){return cached(pessoaCache,id,async()=>cadastroRelacionamentoCA(await api.get('/flex/comercial/fornecedor/editar.action?pessoaKey='+encodeURIComponent(id),'html'),id));}
        async function resolverMatriz(n){
            // Cache por fornecedor e CNPJ durante a varredura; não é persistido.
            return cached(matrizCache,n.fornecedorKey+'|'+n.cnpj,async()=>{
                const f=await cadastroRelacionamento(n.fornecedorKey);if(!f.matriz)return null;
                const m=await cadastroRelacionamento(f.matriz),filial=m.filiais.get(n.fornecedorKey);
                if(!filial||filial.cnpj!==n.cnpj)throw new Error('Matriz/filial não confirmada bilateralmente pelo ID e CNPJ da NF');
                const comercial={...n,fornecedorKey:f.matriz},ds=await divisions(comercial);
                const divisoes=ds.filter(d=>d.ativo==='true');
                if(!divisoes.length)throw new Error('Matriz confirmada, mas sem divisões ativas');
                const razao=ds.descricaoRaiz||divisoes[0].descricao;
                return {fornecedorFiscalKey:n.fornecedorKey,fornecedorComercialKey:f.matriz,cnpjFilial:filial.cnpj,razaoMatriz:razao,verificacoes:[{filial:n.fornecedorKey,matriz:f.matriz,cnpjFilial:filial.cnpj,bilateral:true}],fonte:'Editar Matriz + tabela filial + CNPJ do emitente conferido no XML + divisões ativas',divisoes,comercial:{...comercial,fornecedor:razao}};
            });
        }
        async function postConsulta(path,filtros){
            const timer=new AbortController(),abort=()=>timer.abort();signal.addEventListener('abort',abort,{once:true});const timeout=setTimeout(abort,CONFIG.timeout);
            try{api.check();stats.requisicoes++;const r=await fetch(path,{method:'POST',credentials:'same-origin',cache:'no-store',headers:{'Content-Type':'application/x-www-form-urlencoded; charset=UTF-8','X-Requested-With':'XMLHttpRequest'},body:new URLSearchParams(filtros),signal:timer.signal});if(!r.ok||r.redirected)throw new Error('Consulta HTTP '+r.status+' ou redirecionamento');return new DOMParser().parseFromString(await r.text(),'text/html');}finally{clearTimeout(timeout);signal.removeEventListener('abort',abort);}
        }
        async function list(n,xml,erpItems=[]){
            const fim=new Date(),inicio=isoLocal(xml.data);inicio.setDate(inicio.getDate()-config.dias);inicio.setDate(1);
            const start=dateBR(inicio),end=dateBR(fim),k=[n.fornecedorKey,n.cnpj,n.lojaKey,start,end,xml.fantasia||'',xml.razao||''].join('|');
            return cached(listCache,k,async()=>{
                const falhas=[],consultas=[],pedidos=new Map(),conflitos=new Set();let matriz=null,divisaoInicial=[];
                try{divisaoInicial=await divisions(n);}catch(e){api.check();falhas.push('Divisões da filial/emitente: '+e.message);}
                try{matriz=await resolverMatriz(n);}catch(e){api.check();falhas.push('Relacionamento matriz/filial: '+e.message);}
                const grupos=[{nota:n,divisoes:divisaoInicial,matriz:false}];if(matriz)grupos.push({nota:matriz.comercial,divisoes:matriz.divisoes,matriz:true});
                const divisoes=grupos.flatMap(g=>g.divisoes),suspeita=d=>/^(NAO USAR|NAO UTILIZAR|INATIVO|DESATIVADO)( |$)/.test(norm(d.descricao));let buscaSemDivisoes=null;
                for(const grupo of grupos){
                    const ds=grupo.divisoes,semDivisoes=!ds.length,nomes=[...new Set(ds.filter(d=>d.ativo==='true'&&!suspeita(d)).map(d=>d.descricao))];
                    if(semDivisoes||ds.some(suspeita)){
                        if(!grupo.matriz)for(const v of [ds.descricaoRaiz,xml.razao,xml.fantasia,n.fornecedor]){const nome=clean(v);if(nome&&!/\.\.\.|…/.test(nome)&&!suspeita({descricao:nome})&&!nomes.some(a=>norm(a)===norm(nome)))nomes.push(nome);}
                        if(semDivisoes){buscaSemDivisoes={fornecedorKey:grupo.nota.fornecedorKey,descricaoRaiz:ds.descricaoRaiz,nomesConsultados:nomes,escopo:'Busca independente 505 por nomes; ausência de divisão não comprova ausência de pedido'};}
                        else falhas.push('Há divisão com descrição de não utilização; busca independente não garante cobertura completa');
                    }
                    if(!nomes.length){falhas.push('Sem divisão ativa/nome utilizável para pesquisar fornecedor '+grupo.nota.fornecedorKey);continue;}
                    for(const nome of nomes){const filtros={tabNumero:'0',lojaKeySelecionada:n.lojaKey,fornecedorDescricao:nome,compradorKey:'0',statusPedidoKey:'1',lojaKey:n.lojaKey,statusCotaPedido:'TODOS',tipoFinalidadePedidoKey:'0',dataEmissaoInicial:start,dataEmissaoFinal:end,dataEntregaInicial:'',dataEntregaFinal:'',pedidoKey:'',tipoPedidoKey:'-1',exibeMaiorZero:'1',vanEdiKey:'0',tipoDistribuicaoKey:'0',tipoSugestaoCdKey:'0',multidistribuicao:'TODOS',pedidoExternoKey:'',contratoExternoKey:'',transportadoraKey:'',buscarPessoaTagpessoaDescricao:''};
                        try{
                            const rows=read505(await postConsulta('/flex/comercial/consultaPedido/listar.action',filtros),{...grupo.nota,fornecedor:nome},(semDivisoes||grupo.matriz)?[...new Set([...nomes,grupo.nota.fornecedor].filter(Boolean))]:null);
                            consultas.push({descricao:nome,fornecedorKey:grupo.nota.fornecedorKey,origem:grupo.matriz?'MATRIZ':'EMITENTE',total:rows.length});
                            for(const p of rows){const key=[p.id,p.entrega,p.lojas,p.tipo].join('|'),owner=grupo.nota.fornecedorKey,anterior=pedidos.get(key);
                                if(conflitos.has(key))continue;
                                if(anterior&&anterior.fornecedorConsultaKey!==owner){pedidos.delete(key);conflitos.add(key);falhas.push('Pedido '+p.id+' retornado com fornecedores distintos; identidade ambígua');continue;}
                                pedidos.set(key,{...p,fornecedorConsultaKey:owner,matrizConfirmada:grupo.matriz,buscaSemDivisoes:semDivisoes});
                            }
                        }catch(e){api.check();falhas.push('Divisão '+nome+' ('+grupo.nota.fornecedorKey+'): '+e.message);}
                    }
                }
                if(buscaSemDivisoes&&!pedidos.size)falhas.push('Busca sem divisão confirmada e sem candidatos; ausência de pedido não demonstrada');
                return {pedidos:[...pedidos.values()],inicio:start,fim:end,statusFiltro:'1',divisoes,consultas,falhas,matrizConfirmada:matriz?{fornecedorFiscalKey:matriz.fornecedorFiscalKey,fornecedorComercialKey:matriz.fornecedorComercialKey,cnpjFilial:matriz.cnpjFilial,razaoMatriz:matriz.razaoMatriz,verificacoes:matriz.verificacoes,fonte:matriz.fonte}:null,buscaSemDivisoes};
            });
        }
        function contracts(n,d){return cached(contractCache,d.fornecedorDivisaoKey,async()=>{
            const filtros={nomeFornecedor:d.descricao,FORNECEDOR_KEY:n.fornecedorKey,DIVISAO_KEY:d.divisaoKey,fornecedorDivisaoKey:d.fornecedorDivisaoKey,FORNECEDOR_KEYDefault:'',DIVISAO_KEYDefault:'',fornecedorDivisaoKeyDefault:'',contratoKey:'',VIGENCIA:'-1',VIGENCIA_INICIAL:'',VIGENCIA_FINAL:'',STATUS:'T'};
            const doc=await postConsulta('/flex/Fornecimentojsp/contratofornecimentoresultado.jsp',filtros);
            const links=[...doc.querySelectorAll('a[name="numero-contrato"]')];
            if(!links.length)throw new Error('138: nenhum painel de contrato reconhecido; ausência não confirmada');
            const rows=links.map(a=>{const id=clean(a.textContent),panel=a.closest('.panel'),row=panel?.querySelector('.row[id="'+(positiveId(id)?id:'0')+'"]');if(!positiveId(id)||!row)throw new Error('138: painel sem identidade');const campos={};for(const h of row.querySelectorAll('h5')){const v=h.parentElement.querySelector('p');if(v)campos[clean(h.textContent)]=clean(v.textContent);}if(norm(campos['Fornecedor divisão'])!==norm(d.descricao))throw new Error('138: divisão do contrato não confere');return {id,campos};});
            if(new Set(rows.map(c=>c.id)).size!==rows.length)throw new Error('138: contratos duplicados');return rows;
        });}
        function order(n,p){return cached(orderCache,[n.fornecedorKey,n.lojaKey,p.id,p.entrega,p.tipo,p.matrizConfirmada?'MATRIZ':'RAIZ'].join('|'),async()=>{
            const q=new URLSearchParams({pedidoKey:p.id,lojaKey:n.lojaKey,entrega:p.entrega,tipoPedidoKey:p.tipo,peltKey:'0'});const preview=parsePreview(await api.get('/flex/comercial/pedido/previewItens.action?'+q,'html'));
            const temSaldo=preview.some(i=>i.saldo>0);
            if(!temSaldo&&!p.buscaSemDivisoes&&(!p.matrizConfirmada||p.fornecedorKey===n.fornecedorKey))return {p,cat:new Map(),itens:[],erros:[],identidadeRaizConfirmada:p.matrizConfirmada===true};
            const raw=await api.get('/flex/comercial/pedido/obterPedido.action?pedidoKey='+p.id,'raw'),master=parseObject(raw,'pedidoMaster');
            const ds=await divisions(n),divisao=ds.find(d=>d.ativo==='true'&&d.fornecedorDivisaoKey===String(master.fornecedorDivisaoKey));
            if(p.buscaSemDivisoes){
                const fornecedores=[...new Set([...raw.matchAll(/bluesoft\.pedido\.fornecedorKey\s*=\s*['"]?(\d+)/g)].map(m=>m[1]))];
                if(ds.length!==0||String(master.pedidoKey)!==p.id||fornecedores.length!==1||fornecedores[0]!==n.fornecedorKey||String(master.aberto)!=='false')throw new Error('Pedido sem divisão: identidade raiz ou fechamento não confirmados no cadastro');
                if(!temSaldo)return {p,cat:new Map(),itens:[],erros:[],identidadeRaizConfirmada:true};
             }else if(String(master.pedidoKey)!==p.id||!divisao)throw new Error('Pedido/divisão não confirmados no cadastro');
            if(p.matrizConfirmada){
                const fornecedores=[...new Set([...raw.matchAll(/bluesoft\.pedido\.fornecedorKey\s*=\s*['"]?(\d+)/g)].map(m=>m[1]))];
                if((fornecedores.length&&(fornecedores.length!==1||fornecedores[0]!==n.fornecedorKey))||String(master.aberto)!=='false'||!divisao)throw new Error('Pedido da matriz: divisão/código comercial ou fechamento não confirmado');
                if(!temSaldo)return {p,cat:new Map(),itens:[],erros:[],identidadeRaizConfirmada:true};
            }
            const produtos=parseObject(raw,'produtos'),itens=parseObject(raw,'itensPedidos');
            const o=compactar(produtos,itens,preview,p,n);
            if(p.matrizConfirmada){const confirmados=new Set(o.itens.map(i=>i.produtoKey));for(const [id,c] of o.cat)if(!confirmados.has(id))c.referencias=[];}
            return {...o,divisao,identidadeRaizConfirmada:p.buscaSemDivisoes===true||p.matrizConfirmada===true};
        });}
        // Mesmo GET utilizado para a conversão de embalagem, compartilhado por pedido.
        async function linkedData(n,id){return cached(linkedCache,n.fornecedorKey+'|'+id,async()=>{
            const raw=await api.get('/flex/comercial/pedido/obterPedido.action?pedidoKey='+id,'raw'),master=parseObject(raw,'pedidoMaster'),produtos=parseObject(raw,'produtos'),itens=parseObject(raw,'itensPedidos');
            const fornecedor=raw.match(/bluesoft\.pedido\.fornecedorKey\s*=\s*['"]?(\d+)/)?.[1];
            if(String(master.pedidoKey)!==id)throw new Error('Identidade do pedido vinculado não confirmada');
            let owner=n.fornecedorKey;
            if(fornecedor!==owner){const m=await resolverMatriz(n);if(!m||fornecedor&&fornecedor!==m.fornecedorComercialKey||!m.divisoes.some(d=>d.fornecedorDivisaoKey===String(master.fornecedorDivisaoKey)))throw new Error('Identidade do pedido vinculado não confirmada');owner=m.fornecedorComercialKey;}
            return {master,produtos,itens,owner};});}
        async function linkedItem(n,e){const id=String(e.pedidoKey),produto=String(e.produtoKey);
            if(!vinculado(e)||!positiveId(produto)||!positiveId(e.itemPedidoKey))throw new Error('Vínculo nativo sem chaves de item/produto');
            const d=await linkedData(n,id),p=d.produtos[produto],orig=d.produtos[String(p?.produtoOrigemKey)];
            if(String(p?.produtoKey)!==produto)throw new Error('Produto do pedido ausente');
            const matches=Object.values(d.itens[produto]||{}).map(v=>v?.[n.lojaKey]).filter(v=>String(v?.itemPedidoKey)===String(e.itemPedidoKey)&&String(v?.produtoKey)===produto&&String(v?.lojaKey)===n.lojaKey&&num(v.quantidade)>0);
            if(matches.length!==1)throw new Error('Item/loja do pedido vinculado não confirmado');return {p,orig,item:matches[0],owner:d.owner};}
        async function linkedMeta(n,e){const {p,orig,item}=await linkedItem(n,e);
            // Identidade do item foi comprovada por chaves. Valores não são chaves de identidade.
            return {produtoKey:String(p.produtoKey),produtoOrigemKey:String(p.produtoOrigemKey||p.produtoKey),itemPedidoKey:String(item.itemPedidoKey),entrega:item.entrega,lojaKey:item.lojaKey,embalagem:p.embalagemKey,unidadeOrigem:orig?.embalagemKey,descricaoOrigem:p.produtoOrigemDescricao,fator:num(p.fatorEstoque),fatorItem:num(item.fatorEstoque),pesoVariavel:p.pesoVariavel,quantidade:num(item.quantidade),pendenciaQtd:num(item.pendenciaQtd),custoBrutoPorEmbalagem:num(item.custoBrutoPorEmbalagem),custoBrutoUnitario:num(item.custoBrutoUnitario),descricaoEmbalagem:item.descricaoEmbalagemEFatorDistribuicao,referencias:[p.codigoReferencia,...arr(p.codigoReferenciaSecundaria)].filter(v=>typeof v==='string'||typeof v==='number').map(refExact).filter(Boolean)};}
        async function linkedIdentity(n,e){const {p,owner}=await linkedItem(n,e);
            const refs=[...new Set([p.codigoReferencia,...arr(p.codigoReferenciaSecundaria)].filter(v=>typeof v==='string'||typeof v==='number').map(refExact).filter(v=>v&&v!=='-'))];
            return {produtoPrincipal:String(p.produtoOrigemKey||p.produtoKey),tipoCadastro:p.isCaixa?'CAIXA':'UNITARIO',descricao:p.descricao,embalagem:p.embalagemKey,fator:p.fatorEstoque,pesoVariavel:p.pesoVariavel,referencias:refs.map(codigo=>({fornecedorKey:owner,codigo,tipo:p.isCaixa?'CAIXA':'UNITARIA',fonte:'pedido vinculado'})),fontePedidoIdentidade:'Pedido '+e.pedidoKey+' / item '+e.itemPedidoKey};}

        return {list,order,product,persist,contracts,linkedMeta,linkedIdentity,resolverMatriz};
    }
    // Fallback comercial: o ERP já identificou o produto na NF; não usar posição nem preço sozinho.
    function associarComercial(xmlItems,erpItems,cat,fornecedorKey){
        // Reserva a evidência de código zero ANTES de referências de outros produtos.
        const zeros=xmlItems.map(x=>erpItems.map((e,i)=>({e,i})).filter(r=>String(r.e.produtoKey)==='0'&&norm(r.e.produto)===norm(x.nome)&&conferirQuantidade(x,r.e,false)));
        const links=associar(xmlItems,erpItems,cat,fornecedorKey);
        for(let j=0;j<zeros.length;j++)if(zeros[j].length===1&&zeros.filter(a=>a.some(r=>r.i===zeros[j][0].i)).length===1)links[j]={motivo:MOTIVO_SEM_CADASTRO};
        const tokens=v=>new Set(norm(v).replace(/\bMU(?:SS|Z|S)ARELA\b/g,'MUSSARELA').replace(/\bPALIT(?:INHO|O)S?\b/g,'PALITO').replace(/\bFRESC[AO]S?\b/g,'FRESC').split(' ').filter(t=>t.length>=3&&!['QUEIJO','COM','SEM','PARA','UND','UNIDADE','CAIXA','PRODUTO'].includes(t)));
        const nomeConfere=(a,b)=>{const x=tokens(a),y=tokens(b),common=[...x].filter(t=>y.has(t));return common.length>=2&&common.length/Math.min(x.size,y.size)>=0.5;};
        const tripla=(x,e)=>positiveId(e.produtoKey)&&!!conferirQuantidade(x,e,false)&&near(x.q*x.unit,x.bruto,0.02+x.q*0.000001)&&near(num(e.nfe.quantidade)*num(e.nfe.valorBruto),x.bruto,0.02+x.q*0.000001);
        const used=new Set(links.filter(l=>l.e).map(l=>l.i));
        for(let j=0;j<xmlItems.length;j++){
            const x=xmlItems[j],l=links[j],weak=l.metodo==='Descrição + quantidade + valor';if(!weak&&(l.e||!String(l.motivo).startsWith('Não foi possível associar por')))continue;
            const choices=erpItems.map((e,i)=>({e,i})).filter(r=>tripla(x,r.e));
            if(choices.length!==1)continue;const c=choices[0];
            if((used.has(c.i)&&!(weak&&l.i===c.i))||xmlItems.filter(y=>tripla(y,c.e)).length!==1)continue;
            const cadNativo=cat.get(String(c.e.produtoKey));
            // Uma descrição abreviada pode conter apenas uma palavra distintiva (ex.: COSTELA).
            // Aceitar somente com item de pedido comprovado pelas chaves, palavra única nas duas listas,
            // e a correspondência numérica única; a validação de referências abaixo continua obrigatória.
            const comuns=[...tokens(x.nome)].filter(t=>tokens(c.e.produto).has(t)&&t.length>=5&&!['CONGELADO','RESFRIADO','COMPRA','CARNE','SUINO','SUINA','BOVINO','BOVINA','FRESC','INTEIRO','PEDACO','PACOTE'].includes(t));
            const nativoIdentificado=!!cadNativo&&vinculado(c.e)&&positiveId(c.e.itemPedidoKey)&&positiveId(c.e.produtoKey)&&positiveId(cadNativo.produtoPrincipal)&&['CAIXA','UNITARIO'].includes(cadNativo.tipoCadastro);
            const abreviado=nativoIdentificado&&comuns.some(t=>xmlItems.filter(y=>tokens(y.nome).has(t)).length===1&&erpItems.filter(y=>tokens(y.produto).has(t)).length===1);
            const nomeForte=norm(x.nome)===norm(c.e.produto)||nomeConfere(x.nome,c.e.produto);
            if(!nomeForte&&!abreviado)continue;
            // Não sobrepor GTIN/referência conhecida que contradiga a linha escolhida.
            const cad=cat.get(String(c.e.produtoKey)),g=[gtin(x.ean),gtin(x.eanTrib)].filter(Boolean),refs=arr(cad?.referencias).filter(v=>arr(fornecedorKey).map(String).includes(String(v.fornecedorKey)));
            if(g.length&&cad?.eans?.length&&!g.some(v=>cad.eans.includes(v)))continue;
            if(refs.length&&x.codigo&&!refs.some(v=>refEq(v.codigo,x.codigo)))continue;
            links[j]={...c,p:cad,metodo:nomeForte?'Confronto ERP + descrição corroborada + quantidade/unitário/total únicos':'Confronto ERP + chaves nativas + termo distintivo único',conferencia:'Correspondência única em ambas as listas; quantidade, unitário e total conferidos',eansConfirmados:[]};used.add(c.i);
        }return links;
    }
    const vinculado=e=>e?.itemNaoPedido===false&&positiveId(e.pedidoKey);
    function compararEmbalagem(i,p){
        if(norm(i.unidadeXml)!=='KG'||norm(p.embalagem)!=='CX'||norm(p.unidadeOrigem)!=='KG'||!(p.fator>1)||!near(i.q,i.qXml,0.0001))return null;
        return {nf:'KG',pedido:'CX '+p.fator+' KG',fator:p.fator,qOriginal:p.q,saldoOriginal:p.saldo,unitOriginal:p.unit};
    }
    // Comparação exclusivamente com a linha comprovada de cadastro + preview do candidato.
    function basePreviewCA(i,p){
        const u=norm(i.unidadeXml),e=norm(p.embalagem),f=num(p.fator),fc=num(i.fatorCadastro);
        const un=v=>['UN','UNI','UNID','UND','UNIDADE','PC','PCA'].includes(v);
        if(String(i.produtoKey)!==String(p.produtoKey)||i.tipo!==p.tipo||!near(i.q,i.qXml,0.0001)||!Number.isFinite(i.bruto)||!near(i.bruto,i.qXml*i.unitXml,0.031+i.q*0.000001))return false;
        if((un(u)&&un(e)||u===e&&['KG','G','L','LT','ML','MT','M'].includes(u))&&f===1&&(!fc||fc===1))return true;
        const pack=v=>({CAIXA:'CX',FARDO:'FD',SACO:'SC',SACOS:'SC',PACOTE:'PCT'}[v]||v);
        if(pack(u)===pack(e)&&['CX','FD','SC','PCT','BD','BDJA','DZ','DP','KIT','BAG'].includes(pack(u))&&f>0&&(fc===null||near(fc,f)))return true;
        if(pack(u)==='SC'&&e==='CX'&&f>1&&near(fc,f)&&norm(i.unidadeTribXml)==='KG'&&near(i.qTribXml,i.qXml*f,0.001)&&near(i.unitTribXml*f,i.unitXml,0.011))return true;
        return false;
    }
    function saldoPreviewCA(p){return Number.isFinite(p.q)&&p.q>0&&Number.isFinite(p.recebido)&&p.recebido>=0&&p.recebido<=p.q+0.001&&Number.isFinite(p.saldo)&&p.saldo>=0&&near(p.q-p.recebido,p.saldo,0.001);}
    function avaliarCombo(items,orders,config){
        const linhas=items.map(i=>{
            const a=orders.flatMap(o=>o.itens.filter(p=>p.produtoKey===i.produtoKey&&p.tipo===i.tipo&&p.saldo>0)).map(p=>{const embalagem=compararEmbalagem(i,p);return embalagem?{...p,q:p.q*embalagem.fator,saldo:p.saldo*embalagem.fator,recebido:p.recebido*embalagem.fator,unit:p.unit/embalagem.fator,embalagemConversao:embalagem}:p;});
            const dif=[],inc=[];if(!a.length)return {...i,pedidos:[],saldo:0,semPedido:true,dif,inc};
            const saldo=a.reduce((s,p)=>s+p.saldo,0),q=a.reduce((s,p)=>s+p.q,0),p=a[0],parcial=a.some(p=>p.recebido>0),embalagens=a.filter(p=>p.embalagemConversao);
            const base=a.length===1&&!embalagens.length&&basePreviewCA(i,p)&&saldoPreviewCA(p)&&Number.isFinite(p.unit)&&p.unit>=0;
            const convertido=a.length===1&&embalagens.length===1&&saldoPreviewCA(p)&&near(i.q,i.qXml)&&Number.isFinite(p.unit)&&p.unit>=0;
            if(embalagens.length)dif.push({campo:'Embalagem',nf:i.q+' KG',pedido:embalagens.map(p=>p.embalagemConversao.qOriginal+' CX de '+p.embalagemConversao.fator+' KG').join(' + '),detalhe:'Comparação em KG; revisar unidade do recebimento'});
            if(a.length>1)inc.push('Agregação de múltiplos pedidos para o mesmo produto não validada');
            if(!base&&!convertido)inc.push('Base comercial, embalagem, custo ou saldo do preview não confirmado');
            const brutoComparavel=base||convertido?i.q*p.unit:null,dv=brutoComparavel===null?null:pctDelta(i.bruto,brutoComparavel),dq=pctDelta(i.q,q);
            const suficiente=(base||convertido)&&saldo+1e-8>=i.q;
            if((base||convertido)&&!suficiente)dif.push({campo:'Saldo insuficiente',nf:i.q,pedido:saldo,percentual:pctDelta(i.q,saldo)});
            if(i.tipo!==1&&(base||convertido)){if(parcial)inc.push('Bonificação parcialmente recebida; base de quantidade não validada');else if(dq===null||Math.abs(dq)>config.q+1e-8)dif.push({campo:'Quantidade',nf:i.q,pedido:q,percentual:dq});}
            if((base||convertido)&&(dv===null||Math.abs(dv)>config.v+1e-8))dif.push({campo:'Valor bruto',nf:i.bruto,pedido:brutoComparavel,percentual:dv,diferenca:i.bruto-brutoComparavel,baseDiferenca:'Quantidade faturada',estimativa:true});
            return {...i,pedidos:a,semPedido:false,saldo,qPedido:q,brutoPedido:brutoComparavel,percentualQtd:dq,percentualValor:dv,basePreviewConfirmada:base,saldoSuficiente:base&&suficiente&&i.tipo===1,entregaParcialPreview:parcial,politicaQuantidade:base&&suficiente&&i.tipo===1?'Saldo suficiente confirmado no preview; excedente não é divergência de compra':'Comparação do candidato no preview',dif,inc};
        });
        const faltas=linhas.filter(i=>i.semPedido).length,insuf=linhas.filter(i=>i.dif.some(d=>d.campo==='Saldo insuficiente')).length,div=linhas.filter(i=>i.dif.length).length,inc=linhas.filter(i=>i.inc.length).length;
        return {linhas,pedidos:orders.map(o=>o.p.id),score:[faltas,insuf,div,inc]};
    }
    // 0.1.30: manter falhas de leitura no diagnóstico, sem convertê-las em
    // impedimento de outra linha já comprovada. Nenhum saldo ambíguo é creditado.
    function avaliarIncertezasPreviewCA(orders,linhas,identidadeCompleta){
        const bloqueantes=[],informativas=[];
        for(const o of orders){
            const escopos=Array.isArray(o.escoposErros)&&o.escoposErros.length===o.erros.length?o.escoposErros:o.erros.map(mensagem=>({mensagem,ids:[],global:true}));
            for(const e of escopos){
                const ids=new Set(e.ids||[]),principais=new Set([...ids].map(id=>o.cat.get(id)?.produtoPrincipal).filter(Boolean));
                const afetados=linhas.filter(i=>ids.has(i.produtoKey)||(i.produtoPrincipal&&principais.has(i.produtoPrincipal)));
                const pendentes=afetados.filter(i=>!i.basePreviewConfirmada||i.semPedido||i.semCadastro||i.dif?.length||i.inc?.length||i.pedidos?.length!==1||i.pedidos[0].produtoKey!==i.produtoKey||!Number.isFinite(i.saldo)||!Number.isFinite(i.q)||i.q<=0||i.saldo+1e-8<i.q);
                const registro={pedidoKey:o.p.id,mensagem:e.mensagem,produtosPossiveis:[...ids],itensAfetados:afetados.map(i=>i.nItem),itensPendentes:pendentes.map(i=>i.nItem)};
                (identidadeCompleta&&!e.global&&ids.size&&!pendentes.length?informativas:bloqueantes).push(registro);
            }
        }
        return {bloqueantes,informativas};
    }
    function melhorCombo(items,orders,config){
        const candidatos=orders.filter(o=>o.itens.some(p=>p.saldo>0&&items.some(i=>i.produtoKey===p.produtoKey&&i.tipo===p.tipo)));
        const date=o=>Date.parse((dataVigencia(o.p.emissao)||'')+'T00:00:00Z')||0;
        candidatos.sort((a,b)=>date(a)-date(b)||Number(a.p.id)-Number(b.p.id));
        let best=avaliarCombo(items,[],config),bestScore=[0,0,0,0,0,0,0,0,0];
        const superior=(a,b)=>{for(let j=0;j<Math.max(a.length,b.length);j++){const x=a[j]??0,y=b[j]??0;if(Math.abs(x-y)>1e-8)return x>y;}return false;};
        function visitar(inicio,escolhidos,cobertos){
            if(escolhidos.length){const res=avaliarCombo(items,escolhidos,config),ok=res.linhas.filter(i=>!i.semPedido&&!i.dif.length&&!i.inc.length).length;
                const suficientes=res.linhas.filter(i=>!i.semPedido&&i.basePreviewConfirmada&&Number.isFinite(i.saldo)&&i.saldo+1e-8>=i.q).length;
                const bloqueios=res.linhas.filter(i=>i.dif.length).length,incertos=res.linhas.filter(i=>i.inc.length).length;
                const impacto=res.linhas.reduce((v,i)=>v+(Number.isFinite(i.brutoPedido)?Math.abs(i.bruto-i.brutoPedido):0),0);
                const score=[Number(items.length>0&&ok===items.length),ok,suficientes,cobertos.size,-bloqueios,-incertos,-impacto,-escolhidos.length,escolhidos.filter(o=>date(o)).length,-escolhidos.reduce((v,o)=>v+date(o),0),...escolhidos.map(o=>-Number(o.p.id)).sort((a,b)=>b-a)];
                if(superior(score,bestScore)){best=res;bestScore=score;}
            }
            if(escolhidos.length>=3||cobertos.size===items.length)return;
            for(let j=inicio;j<candidatos.length;j++){const o=candidatos[j],keys=new Set(o.itens.filter(p=>p.saldo>0&&items.some(i=>i.produtoKey===p.produtoKey&&i.tipo===p.tipo)).map(p=>p.produtoKey+'|'+p.tipo));if([...keys].some(k=>cobertos.has(k))||escolhidos.some(x=>String(x.p.id)===String(o.p.id)))continue;visitar(j+1,[...escolhidos,o],new Set([...cobertos,...keys]));}
        }
        visitar(0,[],new Set());return {...best,score:bestScore,politica:'Seleção unificada: compatibilidade integral primeiro, itens compatíveis, cobertura, saldo, pendências, impacto, até 3 pedidos sem sobreposição; mais antigo no empate; sem preferência por vínculo'};
    }
    function linhasNativasCA(data){
        if(!Array.isArray(data?.itens)||!data.itens.length)throw new Error('Confronto sem itens faturados confirmados');
        return data.itens.map((e,j)=>{
            const zero=e?.produtoKey===0||e?.produtoKey==='0';
            if(!e?.nfe||typeof e.nfe!=='object'||(!zero&&!positiveId(e.produtoKey))||num(e.nfe.quantidade)===null)throw new Error('Identidade ou quantidade do item faturado '+(j+1)+' não confirmada');
            return {indiceNativo:j+1,produtoKey:zero?null:String(e.produtoKey),produto:e.produto||'',produtoERP:e.produto||'',q:num(e.nfe.quantidade),unitNF:num(e.nfe.valorBruto),semCadastro:zero,itemNaoPedido:e.itemNaoPedido===true,fonteIdentidade:'CONFRONTO ERP (itens faturados)'};
        });
    }
    async function analisarCadastroCA(r,nota,linhas,cs,api){
        const porProduto=new Map();
        for(const id of new Set(linhas.map(i=>i.produtoKey).filter(Boolean))){
            try{api.check();porProduto.set(id,await cs.product(nota,id));}catch(e){api.check();r.motivos.push('Comprador do produto '+id+': '+e.message);}
        }
        r.itens=linhas.map(i=>{const c=porProduto.get(i.produtoKey),comprador=c?.comprador||'Não identificado';return {...i,nItem:String(i.indiceNativo),rotuloItem:'Linha do confronto (não nItem XML)',produtoPrincipal:c?.produtoPrincipal||null,comprador,metodo:i.semCadastro?MOTIVO_SEM_CADASTRO:'Código nativo do confronto',dif:[],inc:[],semPedido:false,semCobertura:false,analisePedidos:'NÃO EXECUTADA — impeditivo de cadastro na NF'};});
        r.compradoresConfirmados=[...new Set(r.itens.map(i=>i.comprador).filter(n=>n&&n!=='Não identificado'))];
        r.comprador=r.compradoresConfirmados.join(' / ');
        r.semComprador=!r.compradoresConfirmados.length;
        // Responsabilidade da NF, não atribuição individual dos produtos sem cadastro.
        for(const i of r.itens)if(i.semCadastro)i.compradoresNotificados=r.compradoresConfirmados.length?[...r.compradoresConfirmados]:['Não identificado'];
        r.totalItens=linhas.length;r.totalItensSemCadastro=linhas.filter(i=>i.semCadastro).length;
        r.status='SEM_CADASTRO';r.fonteBusca='CONFRONTO ERP — pré-checagem de cadastro';
        r.analiseInterrompidaPorCadastro=true;r.pedidos=[];r.pedidosSugeridos=[];
        return r;
    }
    // Cabeçalho em branco não equivale a conflito. XML já autenticado por lerXML.
    function identidadeComercialCA(nota,xml,data){
        const h=data?.dadosNotaFiscal, falhas=[], ausentes=[];
        const check=(campo,a,b)=>{if(!positiveId(a)||String(a)!==String(b))falhas.push(campo+' esperado '+b+' / recebido '+String(a??'ausente'));};
        check('nfKey',data?.nfKey,nota.nfKey);check('fornecedorKey',h?.fornecedorKey,nota.fornecedorKey);check('lojaKey',data?.lojaKey,nota.lojaKey);
        if(h?.lojaKey!=null&&String(h.lojaKey).trim()!=='')check('lojaKey cabeçalho',h.lojaKey,nota.lojaKey);
        const chave=String(nota.acesso||''), grade=String(nota.numero||'').trim().match(/^(\d+)\s*-\s*(\d+)$/);
        const eqNum=(a,b)=>/^\d+$/.test(String(a))&&/^\d+$/.test(String(b))&&Number(a)===Number(b);
        if(!/^\d{44}$/.test(chave)||!eqNum(xml.numero,chave.slice(25,34))||!eqNum(xml.serie,chave.slice(22,25)))falhas.push('Número/série do XML incompatíveis com chave de acesso');
        if(grade&&(!eqNum(grade[1],xml.numero)||!eqNum(grade[2],xml.serie)))falhas.push('Número/série da grade incompatíveis com XML');
        for(const [campo,a,b] of [['numeroDaNota',h?.numeroDaNota,xml.numero],['serieDaNota',h?.serieDaNota,xml.serie]]){
            if(a==null||String(a).trim()==='')ausentes.push(campo);else if(!eqNum(String(a).trim(),b))falhas.push(campo+' esperado '+b+' / recebido '+a);
        }
        const itens=Array.isArray(data?.itens)?data.itens:[], xs=xml.items||[];
        if(!itens.length)falhas.push('Confronto sem itens faturados');
        const brutoXML=xs.length&&xs.every(x=>num(x.bruto)!==null)?xs.reduce((v,x)=>v+num(x.bruto),0):null;
        const brutoERP=itens.length&&itens.every(e=>num(e.nfe?.quantidade)!==null&&num(e.nfe?.valorBruto)!==null)?itens.reduce((v,e)=>v+num(e.nfe.quantidade)*num(e.nfe.valorBruto),0):null;
        const totaisConfirmados=brutoXML!==null&&brutoERP!==null&&near(brutoXML,brutoERP,0.03);
        if(ausentes.length&&(!grade||!totaisConfirmados||itens.length!==xs.length))falhas.push('Cabeçalho incompleto sem confirmação adicional da grade, contagem e total bruto XML/ERP');
        return {ok:!falhas.length,falhas,ausentes,brutoXML,brutoERP,totaisConfirmados,linhasXML:xs.length,linhasERP:itens.length};
    }
    async function verificarComercial(nota,api,cs,config){
        const r={...nota,status:'INCONCLUSIVA',itens:[],motivos:[],totalItens:0,pedidos:[],candidatos:[],criterios:['Quantidade','Saldo','Valor bruto na mesma quantidade faturada (estimativa)','Preço bruto no preview e base comercial confirmada','Embalagem KG/CX (equivalência comprovada)'],escopo:'Estimativa independente; elegibilidade do recebimento não reproduzida integralmente'};
        try{
            const xml=lerXML(await api.get('/flex/operacao/consultaErrosImportacaoNfe/verXml.action?arquivoNfeRecebidoKey='+nota.xmlKey,'xml'),nota,true);r.totalItens=xml.items.length;
            if(xml.tpNF!=='1'||xml.finNFe!=='1'||!xml.items.some(nature)){r.status='FORA';r.motivos.push('Operação fora dos CFOPs comerciais validados');return r;}
            const data=await api.get('/flex//erp-app/areas/operacao/recebimento/confronto-nfe-x-pedido/'+nota.nfKey+'.action','json');const h=data.dadosNotaFiscal;
            r.identidadeConfronto=identidadeComercialCA(nota,xml,data);if(!r.identidadeConfronto.ok)throw new Error('Identidade do confronto não confirmada: '+r.identidadeConfronto.falhas.join('; '));
            r.vinculosNativosCA=data.itens.filter(e=>vinculado(e)&&positiveId(e.itemPedidoKey)&&positiveId(e.produtoKey)).map(e=>({pedidoKey:String(e.pedidoKey),itemPedidoKey:String(e.itemPedidoKey),produtoKey:String(e.produtoKey),quantidadeNF:num(e.nfe?.quantidade),quantidadeConfronto:num(e.pedido?.quantidade),unitNF:num(e.nfe?.valorBruto),unitPedido:num(e.pedido?.valorBruto)}));
            // 0.1.30: o confronto identifica a NF e registra histórico; não decide o pedido nem seu saldo.
            const linhasNativas=linhasNativasCA(data);r.totalItensXML=xml.items.length;r.totalItensNativos=linhasNativas.length;r.totalItensNaoFaturados=Array.isArray(data.itensNaoFaturados)?data.itensNaoFaturados.length:null;
            r.totalItensSemCadastro=linhasNativas.filter(i=>i.semCadastro).length;
            if(r.totalItensSemCadastro)return await analisarCadastroCA(r,nota,linhasNativas,cs,api);
            // Diferença de contagem será tratada como identidade/agrupamento em revisão, sem privilegiar vínculo parcial.
            const tipos=new Set(xml.items.map(nature).filter(Boolean));r.pedidosVinculados=[...new Set(data.itens.filter(vinculado).map(e=>String(e.pedidoKey)))];
            r.fonteBusca='CONFRONTO ERP (identidade da NF) + busca unificada 505 / preview';
            let list={pedidos:[],divisoes:[],consultas:[],falhas:[]};try{list=await cs.list(nota,xml,data.itens);}catch(e){api.check();list.falhas.push('Busca 505: '+e.message);}
            r.periodo=list.inicio?[list.inicio,list.fim]:null;r.candidatos=list.pedidos;r.filtroStatus505=list.statusFiltro;r.divisoes=list.divisoes;r.consultas505=list.consultas;r.buscaSemDivisoes=list.buscaSemDivisoes||null;r.matrizConfirmada=list.matrizConfirmada||null;
            // Não inventar elegibilidade/entrega de um vínculo ausente da 505. A ausência não é prova de indisponibilidade nativa.
            r.historicoVinculosCA={pedidos:r.pedidosVinculados,naoLocalizados505:r.pedidosVinculados.filter(id=>!list.pedidos.some(p=>p.id===id)),politica:'Sem prioridade, sem reaproveitar saldo do confronto; candidato somente com identidade, vigência e preview validados como qualquer outro pedido.'};
            const fornecedoresIdentidade=[nota.fornecedorKey,...(r.matrizConfirmada?[r.matrizConfirmada.fornecedorComercialKey]:[])];
            const notaDoFornecedor=id=>({...nota,fornecedorKey:id,fornecedor:id===nota.fornecedorKey?nota.fornecedor:r.matrizConfirmada?.razaoMatriz});
            r.motivos.push(...list.falhas);r.consultasPedidos=[];
            const orders=[],cat=new Map(),ids=[...new Set(data.itens.filter(e=>positiveId(e.produtoKey)).map(e=>String(e.produtoKey)))];
            const vigencias=new Map(list.pedidos.map(p=>[p,avaliarVigencia(p,xml.data,h.dataRecebimento)]));
            r.regraVigencia={politica:'Excluir prazo final de entrega anterior à data de recebimento (regra operacional, não comprovada como regra nativa do ERP)',dataEmissao:xml.data,dataRecebimento:h.dataRecebimento??null};
            const restantes=list.pedidos.filter(p=>!vigencias.get(p).vencido);
            r.pedidosDescartados=list.pedidos.filter(p=>vigencias.get(p).vencido&&(tipos.has(p.tipo)||!p.tipo)&&p.status!=='ABERTO').map(p=>({id:p.id,tipo:p.tipo,status:p.status,fim:p.fim,...vigencias.get(p),motivo:'Prazo final de entrega vencido; não disponível pela política da Central'}));
            for(const p of r.pedidosDescartados)r.consultasPedidos.push({id:p.id,estado:'VENCIDO',dataFinal:p.fim,dataReferencia:p.base,fonteReferencia:p.fonte,motivo:p.motivo});
            const possiveis=restantes.filter(p=>tipos.has(p.tipo)&&p.status==='FECHADO');
            if(restantes.some(p=>p.status==='DESCONHECIDO'&&(tipos.has(p.tipo)||!p.tipo)))r.motivos.push('Há pedidos com status não identificado na consulta 505');
            if(restantes.some(p=>!p.tipo&&p.status!=='ABERTO'))r.motivos.push('Há modalidades de pedido ainda não suportadas');
            if(possiveis.length>30)r.motivos.push('Limite de 30 pedidos candidatos atingido; busca parcial');
            for(const p of possiveis.slice(0,30)){api.check();if(p.lojas!==nota.lojaKey||!positiveId(p.entrega)||!(norm(p.distribuicao).startsWith('DSD')||norm(p.distribuicao)==='CD CROSS DOCKING')){r.motivos.push('Pedido '+p.id+' com entrega/distribuição não validada');r.consultasPedidos.push({id:p.id,estado:'DISTRIBUICAO_NAO_VALIDADA'});continue;}
                try{const o=await cs.order(notaDoFornecedor(p.fornecedorConsultaKey),p);orders.push(o);r.consultasPedidos.push({id:p.id,estado:o.erros.length?'PARCIAL':o.itens.some(i=>i.saldo>0)?'COM_SALDO':'SEM_SALDO_POSITIVO',itensComSaldo:o.itens.filter(i=>i.saldo>0).map(i=>({produtoKey:i.produtoKey,saldo:i.saldo,q:i.q})),identidadeRaizConfirmada:o.identidadeRaizConfirmada===true,erros:o.erros});for(const [id,c] of o.cat){if(!ids.includes(id))continue;const old=cat.get(id);if(old){old.eans=[...new Set([...old.eans,...c.eans])];old.eansOriginais=[...new Set([...old.eansOriginais,...c.eansOriginais])];old.referencias=[...new Map([...old.referencias,...c.referencias].map(x=>[x.fornecedorKey+'|'+x.codigo,x])).values()];}else cat.set(id,{...c});}}
                catch(e){api.check();r.consultasPedidos.push({id:p.id,estado:'ERRO',erro:e.message});r.motivos.push('Pedido '+p.id+': '+e.message);}}
            // O catálogo de pedido só antecipa identidade. Para itens sem evidência suficiente, consulta produto individual.
            let links=associarComercial(xml.items,data.itens,cat,fornecedoresIdentidade);
            const need=new Set();for(let i=0;i<links.length;i++){if(!links[i].e||links[i].metodo==='Descrição + quantidade + valor')for(const id of ids)need.add(id);}
            // O comprador responsável é obtido do cadastro atual ou do cache de identidade, nunca do comprador que emitiu o pedido.
            for(const id of ids){api.check();try{const cadastros=await Promise.all(fornecedoresIdentidade.map(k=>cs.product(notaDoFornecedor(k),id)));const d={...cadastros[0],referencias:cadastros.flatMap(c=>arr(c.referencias))};const c=cat.get(id);cat.set(id,{...c,...d,eans:[...new Set([...arr(c?.eans),...arr(d.eans)])],eansOriginais:[...new Set([...arr(c?.eansOriginais),...arr(d.eansOriginais)])],referencias:[...new Map([...arr(c?.referencias),...arr(d.referencias)].map(x=>[x.fornecedorKey+'|'+x.codigo,x])).values()]});}catch(e){api.check();if(need.has(id)||!cat.has(id))r.motivos.push('Cadastro '+id+': '+e.message);}}
            links=associarComercial(xml.items,data.itens,cat,fornecedoresIdentidade);
            // Se o cadastro individual não bastou, recuperar referências do pedido que o ERP já vinculou.
            // Não procurar por descrição/preço no pedido, nem consultar a 505 de novo.
            if(links.some(l=>!l.e||l.metodo==='Descrição + quantidade + valor')){
                const strong=l=>l.e&&/EAN|Referência do fornecedor/.test(l.metodo||'');
                const confirmed=new Set(links.filter(strong).map(l=>l.i));
                r.identidadePedidoVinculado=[];
                for(const [idx,e] of data.itens.entries()){
                    if(!vinculado(e)||confirmed.has(idx)||!positiveId(e.produtoKey))continue;
                    api.check();const id=String(e.produtoKey);
                    try{const d=await cs.linkedIdentity(nota,e),c=cat.get(id)||{};
                        // Preservar comprador e GTIN do cadastro; não importar barras/PLU do pedido como GTIN.
                        cat.set(id,{...c,...d,eans:arr(c.eans),eansOriginais:arr(c.eansOriginais),referencias:[...new Map([...arr(c.referencias),...d.referencias].map(v=>[v.fornecedorKey+'|'+v.codigo,v])).values()]});
                        r.identidadePedidoVinculado.push({produtoKey:id,pedidoKey:e.pedidoKey,itemPedidoKey:e.itemPedidoKey,referencias:d.referencias,embalagem:d.embalagem,fator:d.fator});
                    }catch(err){api.check();r.identidadePedidoVinculado.push({produtoKey:id,pedidoKey:e.pedidoKey,itemPedidoKey:e.itemPedidoKey,erro:err.message});}
                }
                links=associarComercial(xml.items,data.itens,cat,fornecedoresIdentidade);
            }
            if(links.some(l=>!l.e||l.metodo==='Descrição + quantidade + valor')){
                r.diagnosticoIdentidade={
                    xml:xml.items.map((x,i)=>({nItem:x.nItem,codigo:x.codigo,nome:x.nome,ean:x.ean,eanTrib:x.eanTrib,cfop:x.cfop,unidade:x.unidade,q:x.q,unit:x.unit,bruto:x.bruto,vinculo:links[i].metodo||links[i].motivo,produtoKey:links[i].e?.produtoKey??null})),
                    confronto:data.itens.map(e=>({produtoKey:e.produtoKey,produto:e.produto,pedidoKey:e.pedidoKey,itemPedidoKey:e.itemPedidoKey,itemNaoPedido:e.itemNaoPedido,fatorEstoque:e.fatorEstoque,q:e.nfe?.quantidade,unit:e.nfe?.valorBruto,pedido:{quantidade:e.pedido?.quantidade,quantidadePedidoTotal:e.pedido?.quantidadePedidoTotal,valorBruto:e.pedido?.valorBruto},campos:Object.keys(e),camposNfe:Object.keys(e.nfe||{})})),
                    catalogo:[...cat].map(([id,c])=>({id,produtoPrincipal:c.produtoPrincipal,tipoCadastro:c.tipoCadastro,referencias:c.referencias,eans:c.eansOriginais,fonte:c.fonte,fontePedidoIdentidade:c.fontePedidoIdentidade,embalagem:c.embalagem,fator:c.fator}))
                };
            }
            const valid=[],unresolved=[];for(let j=0;j<xml.items.length;j++){const x=xml.items[j],l=links[j],e=l.e,id=String(e?.produtoKey??'');const item={nItem:x.nItem,codigoFornecedor:x.codigo,produto:x.nome,produtoERP:e?.produto,produtoKey:id||null,cfop:x.cfop,tipo:nature(x),pedidoXml:x.pedidoXml,pedidoVinculadoHistorico:e?.itemNaoPedido===false&&positiveId(e.pedidoKey)?String(e.pedidoKey):null,produtoPrincipal:cat.get(id)?.produtoPrincipal||null,tipoCadastro:cat.get(id)?.tipoCadastro||null,unidadeXml:x.unidade,qXml:x.q,qTribXml:x.qTrib,unitTribXml:x.unitTrib,unitXml:x.unit,unidadeTribXml:x.unidadeTrib,fatorCadastro:cat.get(id)?.fator??null,comprador:cat.get(id)?.comprador||'Não identificado',metodo:l.metodo,conferencia:l.conferencia,q:num(e?.nfe?.quantidade),bruto:num(e?.nfe?.quantidade)!==null&&num(e?.nfe?.valorBruto)!==null?num(e.nfe.quantidade)*num(e.nfe.valorBruto):null,xmlBruto:x.bruto};
                const motivo=!item.tipo?'CFOP não suportado':!e?(l.motivo||'Identidade não confirmada'):l.metodo==='Descrição + quantidade + valor'?'Associação apenas por descrição, quantidade e valor: confirmar referência/GTIN':!Number.isFinite(item.q)||!Number.isFinite(item.bruto)||!near(item.bruto,x.bruto,0.03+item.q*0.000001)?'Valor/quantidade ERP não confirmado pelo XML':null;
                if(motivo)unresolved.push({...item,dif:[],inc:[motivo],semCadastro:l.motivo===MOTIVO_SEM_CADASTRO});else valid.push(item);}
            // não consumir o mesmo saldo duas vezes em itens repetidos; preservar o nItem e natureza.
            const counts=new Map();for(const i of valid){const k=i.produtoKey+'|'+i.tipo;counts.set(k,(counts.get(k)||0)+1);}const safe=valid.filter(i=>{if(counts.get(i.produtoKey+'|'+i.tipo)>1){unresolved.push({...i,dif:[],inc:['Produto repetido na mesma natureza: alocação de saldo ainda não validada']});return false;}return true;});
            if(data.itens.length!==xml.items.length)r.motivos.push('Quantidade de linhas XML e ERP diferente; agrupamento não validado');
            const combo=melhorCombo(safe,orders,config);
            r.pedidos=[...new Set(combo.pedidos)];r.pedidosSugeridos=[...r.pedidos];r.politicaSelecao=combo.politica;
            r.itens=[...combo.linhas,...unresolved].sort((a,b)=>Number(a.nItem)-Number(b.nItem));
            r.incertezasPreviewCA=avaliarIncertezasPreviewCA(orders,r.itens,unresolved.length===0&&r.itens.length===xml.items.length&&data.itens.length===xml.items.length);
            r.motivos.push(...r.incertezasPreviewCA.bloqueantes.map(e=>'Pedido '+e.pedidoKey+': '+e.mensagem));
            r.itensVinculadosAnalisados=0;r.modoSelecaoCA='UNIFICADO_505_PREVIEW';
            r.historicoVinculosCA.escolhidosTambemVinculados=r.pedidos.filter(id=>r.pedidosVinculados.includes(id));
            r.historicoVinculosCA.escolhidosSemVinculoAnterior=r.pedidos.filter(id=>!r.pedidosVinculados.includes(id));
            if(r.itens.some(i=>i.inc?.length))r.confrontoRevisao=data.itens.map(e=>({produtoKey:e.produtoKey,produto:e.produto,pedidoKey:e.pedidoKey,itemPedidoKey:e.itemPedidoKey,itemNaoPedido:e.itemNaoPedido,fatorEstoque:e.fatorEstoque,nfe:{quantidade:e.nfe?.quantidade,valorBruto:e.nfe?.valorBruto},pedido:{quantidade:e.pedido?.quantidade,quantidadePedidoTotal:e.pedido?.quantidadePedidoTotal,valorBruto:e.pedido?.valorBruto}}));
            r.contratos=[];
            for(const d of [...new Map(orders.filter(o=>r.pedidos.includes(o.p.id)&&o.divisao).map(o=>[o.divisao.fornecedorDivisaoKey,o.divisao])).values()]){
                try{r.contratos.push({divisao:d,pedidos:orders.filter(o=>r.pedidos.includes(o.p.id)&&o.divisao?.fornecedorDivisaoKey===d.fornecedorDivisaoKey).map(o=>o.p.id),candidatos:await cs.contracts(notaDoFornecedor(d.fornecedorKey),d),vinculo:'NÃO CONFIRMADO'});}catch(e){api.check();r.contratos.push({divisao:d,erro:e.message,vinculo:'NÃO CONFIRMADO'});}
            }
            for(const i of r.itens)if(i.semPedido){
                 if(i.produtoPrincipal&&orders.some(o=>o.itens.some(p=>p.produtoKey!==i.produtoKey&&p.produtoPrincipal===i.produtoPrincipal&&p.tipo===i.tipo&&p.saldo>0))){i.semPedido=false;i.semCobertura=true;i.inc.push('Existe outra embalagem do mesmo produto em pedido com saldo; vínculo e conversão entre códigos ainda não confirmados');continue;}
                 i.semCobertura=!orders.some(o=>o.itens.some(p=>p.produtoKey===i.produtoKey&&p.tipo===i.tipo&&p.saldo>0));
                 if(!i.semCobertura){i.semPedido=false;i.inc.push('Produto encontrado em outro candidato, fora da combinação sugerida');}
                 else if(r.motivos.length||combo.limite){i.semPedido=false;i.semCobertura=false;i.inc.push('Sem cobertura nos candidatos confirmados; ausência definitiva não demonstrada');}
             }
            r.semSugestao=!combo.limite&&r.itens.length>0&&!r.pedidos.length;
            const integral=r.totalItens>0&&r.itens.length===r.totalItens&&r.itens.every(i=>i.semPedido);
            r.status=r.itens.some(i=>i.dif.length)?'DIVERGENTE':integral&&!r.motivos.length?'SEM_PEDIDO':r.motivos.length||r.itens.some(i=>i.inc.length)?'INCONCLUSIVA':r.itens.some(i=>i.semPedido)?'SEM_PEDIDO':'COMPATIVEL';
        }catch(e){api.check();r.motivos.push(e.message);}return r;
    }
    // A count of unique affected invoice lines, not a sum of criteria.
    const itemDivergente=i=>!!(i.dif?.length||i.semPedido||i.semCadastro);
    const itemPendente=i=>!!(itemDivergente(i)||i.semCobertura||i.inc?.length);
    function contarItens(items){return {div:items.filter(itemDivergente).length,pend:items.filter(itemPendente).length,valor:items.filter(i=>i.dif?.length).length,sem:items.filter(i=>i.semPedido).length,parcial:items.filter(i=>i.semCobertura&&!i.semPedido).length,inc:items.filter(i=>i.inc?.length).length,sc:items.filter(i=>i.semCadastro).length};}
    // Totalizadores exclusivos: uma NF por motor; conflitos inesperados de status ficam em revisão.
    function resumoMotorCA(resultados,engine){
        const mapa=new Map(),statusValidos=['DIVERGENTE','SEM_PEDIDO','SEM_CADASTRO','INCONCLUSIVA','FORA','COMPATIVEL'];
        for(const r of resultados.filter(r=>r.engine===engine&&r.nfKey!=null)){
            const id=String(r.nfKey),st=statusValidos.includes(r.status)?r.status:'INCONCLUSIVA';
            mapa.set(id,mapa.has(id)&&mapa.get(id)!==st?'INCONCLUSIVA':st);
        }
        const contagem=Object.fromEntries(statusValidos.map(k=>[k,0]));for(const st of mapa.values())contagem[st]++;
        return {total:mapa.size,contagem};
    }
    const alternativaCompativelCA=r=>r.engine==='comercial'&&r.status==='COMPATIVEL'&&arr(r.pedidosVinculados).length>0&&arr(r.pedidos).some(p=>!r.pedidosVinculados.includes(p));
    function avaliarSaldoSugeridoCA(grupo){
        const falha=motivo=>({estado:'REVISAO_NECESSARIA',motivo,saldoReservado:false});
        let saldo=null,demanda=0,unit=null,base=null,fornecedor=null;
        const linhas=new Set();
        for(const {r,i,p} of grupo){
            const k=[r.nfKey,i.nItem].join('|');if(linhas.has(k))return falha('Linha repetida ou ambígua');linhas.add(k);
            if(!r.identidadeConfronto?.ok||!positiveId(r.nfKey)||!positiveId(r.fornecedorKey)||!positiveId(r.lojaKey)||!positiveId(p.pedidoKey)||!positiveId(p.entrega)||!positiveId(p.produtoKey)||String(i.produtoKey)!==String(p.produtoKey)||i.tipo!==1||p.tipo!==1||arr(i.pedidos).length!==1||i.semPedido||i.semCadastro||i.semCobertura||i.dif?.length||i.inc?.length||i.saldoSuficiente!==true||!basePreviewCA(i,p)||!saldoPreviewCA(p)||!near(i.saldo,p.saldo,0.001)||!Number.isFinite(p.unit)||p.unit<=0)return falha('Identidade, preço ou cobertura individual não confirmados');
            const b=[norm(p.embalagem),p.fator,p.produtoPrincipal].join('|');if(base!==null&&base!==b)return falha('Bases de quantidade diferentes');base=b;
            if(fornecedor!==null&&fornecedor!==String(r.fornecedorKey))return falha('Emitentes distintos');fornecedor=String(r.fornecedorKey);
            if(saldo!==null&&!near(saldo,p.saldo,0.0001))return falha('Consultas de saldo contraditórias');saldo=p.saldo;
            if(unit!==null&&!near(unit,p.unit,0.0001))return falha('Custos do mesmo item contraditórios');unit=p.unit;demanda+=i.q;
        }
        if(!Number.isFinite(demanda)||demanda>saldo+1e-7)return {...falha('Demanda acumulada supera saldo consultado'),saldoConsultado:saldo,demandaLote:demanda};
        return {estado:'COBERTURA_ACUMULADA_SUFICIENTE',saldoConsultado:saldo,demandaLote:demanda,restanteEstimado:Math.max(0,saldo-demanda),saldoReservado:false,motivo:'Saldo consultado cobre demanda acumulada dos candidatos selecionados; revalidar antes de vincular'};
    }
    function marcarSaldosSugeridosCA(results){
        const uses=new Map(),historico=new Map();
        for(const r of results.filter(r=>r.engine==='comercial')){
            for(const v of arr(r.vinculosNativosCA)){
                const k=[r.lojaKey,v.pedidoKey,v.produtoKey].join('|');if(!historico.has(k))historico.set(k,new Set());historico.get(k).add(String(r.nfKey));
            }
            for(const i of arr(r.itens))for(const p of arr(i.pedidos)){
                if(p.fonte==='CONFRONTO')continue;
                const nk=[r.lojaKey,p.pedidoKey,p.produtoKey].join('|'),k=[r.lojaKey,p.pedidoKey,p.entrega,p.produtoKey].join('|');
                if(!uses.has(k))uses.set(k,{nk,grupo:[]});uses.get(k).grupo.push({r,i,p});
            }
        }
        const grupos=[...uses].map(([k,g])=>{const selecionadas=new Set(g.grupo.map(x=>String(x.r.nfKey))),outras=[...(historico.get(g.nk)||[])].filter(id=>!selecionadas.has(id));return {k,...g,outras,avaliacao:g.grupo.length>1?avaliarSaldoSugeridoCA(g.grupo):outras.length?{estado:'HISTORICO_SEM_RESERVA_CONFIRMADA',motivo:'Outras NFs têm vínculo anterior com este item; histórico não altera o saldo consultado nem comprova reserva ou liberação',saldoReservado:false}:null};}).filter(g=>g.avaliacao);
        for(const {k,grupo,outras,avaliacao} of grupos)for(const {r,i} of grupo){
            (i.saldosCompartilhadosSugeridos??=[]).push({chave:k,...avaliacao,outrasNFs:[...new Set(grupo.filter(x=>x.r.nfKey!==r.nfKey).map(x=>x.r.numero))],outrasNFsVinculoHistorico:outras});
            if(avaliacao.estado==='REVISAO_NECESSARIA'){
                const msg='Revisar saldo compartilhado ('+k+'): '+avaliacao.motivo;
                if(!i.inc.includes(msg))i.inc.push(msg);if(r.status==='COMPATIVEL')r.status='INCONCLUSIVA';
            }
        }
    }
    function abrir(){
        if(painel&&!painel.closed){painel.focus();return;}
        painel=window.open('about:blank','_blank');if(!painel){alert('Permita pop-ups da Bluesoft.');return;}
        const win=painel,doc=win.document,initial=prefs();
        doc.open();doc.write(`<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><title>Central de Auditoria • Bluesoft</title><style>
        *{box-sizing:border-box}body{margin:0;background:#f3f5f8;color:#253449;font:14px system-ui,Segoe UI,sans-serif}header{background:#172e48;color:white;padding:20px 28px}header h1{font-size:24px;margin:0 0 6px}header small{opacity:.85}main{max-width:1600px;margin:auto;padding:20px 25px}button,input,select{font:inherit}button{border:1px solid #cbd5e1;background:white;color:#233b55;border-radius:6px;padding:9px 13px;cursor:pointer;font-weight:600}button.primary{background:#1e6095;color:white;border-color:#1e6095}button:disabled{opacity:.45;cursor:not-allowed}input,select{border:1px solid #cbd5e1;border-radius:6px;background:white;padding:8px}input[type=number]{width:85px}.toolbar,.filters,.settings{display:flex;gap:9px;align-items:center;flex-wrap:wrap}.settings{margin-top:12px}.settings label{display:flex;align-items:center;gap:5px;font-size:12px;color:#526579}.tiles{display:grid;grid-template-columns:repeat(auto-fit,minmax(125px,1fr));gap:10px;margin:15px 0}.tile,.panel{background:white;border:1px solid #dce3eb;border-radius:9px;padding:15px}.tile small{color:#607084}.tile strong{display:block;font-size:27px;margin-top:5px}.green{color:#18734c}.red{color:#ad302b}.amber{color:#916111}.muted{color:#617084;font-size:12px}.progress{height:8px;background:#e5ebf1;border-radius:8px;overflow:hidden;margin:10px 0}.progress div{height:100%;background:#2680ad;width:0}.panel{margin-top:13px}.scroll{overflow-x:auto}table{width:100%;border-collapse:collapse}th,td{padding:10px 8px;border-bottom:1px solid #e7ecf1;text-align:left;vertical-align:top}th{background:#edf2f7;font-size:12px;white-space:nowrap}td{overflow-wrap:anywhere}a{color:#135a92;text-decoration:none}details summary{cursor:pointer;color:#1d5a88;font-weight:600}details p{margin:6px 0}.item{padding:9px 0;border-bottom:1px solid #e5eaf0}h2{font-size:16px;margin:0 0 12px}.filters input{flex:1;min-width:200px}.tag{font-size:12px;font-weight:600}.nowrap{white-space:nowrap}@media(max-width:650px){main{padding:12px}.tiles{grid-template-columns:repeat(2,1fr)}}

        .note-table{table-layout:fixed}.note-table>thead>tr>th:nth-child(1){width:13%}.note-table>thead>tr>th:nth-child(2){width:27%}.note-table>thead>tr>th:nth-child(3){width:10%}.note-table>thead>tr>th:nth-child(4){width:18%}.note-table>thead>tr>th:nth-child(5){width:32%}.note-table>tbody>.note-row>td{padding:9px 10px;vertical-align:middle}.note-row:hover td{background:#f7fafc}.note-row.expanded td{background:#eaf2f9;border-bottom:0}.note-number{font-weight:650;white-space:nowrap}.note-toggle{border:0;padding:3px 5px;background:transparent;color:#185b89;text-align:left;font-weight:700;font-size:14px;display:flex;align-items:center;gap:6px;max-width:100%}.note-toggle:hover{text-decoration:underline}.note-toggle:focus-visible{outline:2px solid #2680ad}.note-detail>td{padding:0 10px 12px;background:#f7fafc}.detail-box{border:1px solid #dce3eb;border-radius:7px;background:#fff;padding:10px 12px;overflow-x:auto}.detail-toolbar{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;margin-bottom:8px}.detail-toolbar button{padding:4px 8px;font-size:12px}.item-table{table-layout:auto;min-width:680px;font-size:12px}.item-table th,.item-table td{padding:6px 8px;vertical-align:top;overflow-wrap:normal}.item-table th{background:#edf2f7}.item-table tr:nth-child(even){background:#f8fafc}.item-table td:first-child{width:5%;white-space:nowrap}.item-table td:nth-child(2){width:33%;min-width:200px}.item-table td:nth-child(3){width:16%}.item-table td:nth-child(4){width:17%}.item-table td:nth-child(n+5){text-align:right;white-space:nowrap;font-variant-numeric:tabular-nums}.item-table th:nth-child(n+5){text-align:right}.item-table .line{margin:0 0 3px;min-height:16px;line-height:1.3}.item-table .line:last-child{margin-bottom:0}.item-name{font-weight:600;color:#253449}.item-code{font-size:11px;color:#617084}.technical{margin-top:8px;border-top:1px solid #e7ecf1;padding-top:8px;font-size:12px}.technical summary{font-size:12px;font-weight:500}.technical pre{white-space:pre-wrap;overflow-wrap:anywhere;font:12px system-ui;margin:7px 0}.review-list{margin:5px 0;color:#916111;font-size:12px}.summary-count{font-weight:700}.summary-meta{font-size:12px;color:#617084;margin-left:22px}.note-detail[hidden]{display:none!important}@media(max-width:850px){.note-table{min-width:760px}}
        </style></head><body><header><h1>Central de Auditoria <small>v${VERSION}</small></h1><small>Comercial + Fiscal v1.0.9 · dois motores independentes · pré-auditoria somente leitura</small></header><main><div class="toolbar"><label>Executar <select id="mode"><option value="comercial">Somente comercial</option><option value="fiscal">Somente fiscal</option><option value="ambos">Fiscal e comercial</option></select></label><button class="primary" id="start">Iniciar varredura</button><button id="stop" disabled>Interromper</button><button id="refresh">Remapear notas</button><button id="export" disabled>Diagnóstico TXT</button><button id="report" disabled>Relatório por comprador</button><button id="clear">Limpar cache de produtos</button></div><div class="settings"><label>Qtd. ± % <input id="q" type="number" min="0" max="100" step="0.1"></label><label>Hipótese nativa R$/un. (não usada na seleção 505) <input id="valorUnitario" type="number" min="0" max="100" step="0.01"></label><label>Valor bruto ± % <input id="v" type="number" min="0" max="100" step="0.1"></label><label>Dias antes da emissão <input id="dias" type="number" min="1" max="365"></label><label>Cache identidade (dias) <input id="ttl" type="number" min="0" max="30"></label><span class="muted">Fiscal mantém tolerâncias e escopo originais; cache de pedidos somente nesta execução.</span></div><details class="panel" id="buyersScope" open><summary id="scopeTitle">Compradores para auditar</summary><div class="toolbar" style="margin:10px 0"><button type="button" id="scopeAll">Marcar todos</button><button type="button" id="scopeNone">Desmarcar todos</button><span class="muted" id="scopeCount"></span></div><div id="scopeList" style="display:grid;grid-template-columns:repeat(auto-fit,minmax(230px,1fr));gap:7px;max-height:225px;overflow:auto"></div><p class="muted" id="scopeHint"></p></details><p class="muted">Somente NFs da grade 623 com comprador identificado, exceto as exclusivamente do Reginaldo. NFs mistas permanecem inteiras. Se houver compradores pendentes, aguarde a grade concluir e clique em Remapear notas. Nenhuma vinculação, aprovação, lançamento, Firebase ou alteração do ERP. Cadastro nativo tem prioridade. Classificação comercial por quantidade e valor bruto na mesma quantidade faturada; custo líquido e R$ 0,15 são evidências auxiliares, não reproduzem a grade nativa. Busca 505: emitente + matriz bilateralmente confirmada, melhor pedido (até 3 sem sobreposição), estimativa independente. Comercial experimental: DSD e CD Cross Docking de loja única; compra e bonificação comuns; quantidade, saldo, valor bruto e embalagem KG/CX confirmada. Contratos consultados por divisão dos pedidos sugeridos, sem presumir vínculo. Bloqueio custo/preço de venda, outros critérios e elegibilidade ainda não validados. Consulta 505: somente pedidos fechados; cota sem filtro. Pedidos vencidos na data de recebimento não contam como cobertura (regra operacional da Central). Fiscal: compras SP → SP para revenda.</p><h2 style="margin-top:18px">Escopo da grade</h2><div class="tiles" id="tiles"></div><section id="resumoComercial" class="panel"><h2>Resultado comercial — NFs individuais</h2><div class="tiles" id="tilesComercial"></div><p class="muted" id="somaComercial"></p></section><section id="resumoFiscal" class="panel"><h2>Resultado fiscal — NFs individuais</h2><div class="tiles" id="tilesFiscal"></div><p class="muted" id="somaFiscal"></p></section><section class="panel"><h2>Indicadores complementares — podem se sobrepor</h2><div class="tiles" id="tilesComplementares"></div><p class="muted">Não somar estes indicadores ao total de NFs. Notas fora da fila aparecem apenas na visão de resultados, quando aplicável.</p></section><section class="panel"><div id="progressText"></div><div class="progress"><div id="bar"></div></div><div class="muted" id="message"></div></section><section class="panel"><h2>Resultados por nota</h2><div class="filters"><input id="search" placeholder="NF, fornecedor, produto, comprador ou pedido"><select id="engine"><option value="todos">Todos os motores</option><option value="comercial">Comercial</option><option value="fiscal">Fiscal</option></select><select id="view"><option value="PENDENCIAS">Pendências e divergências</option><option value="TODAS">Todas as situações</option><option value="DIVERGENTE">Divergentes (status)</option><option value="SEM_PEDIDO">Sem pedido (status)</option><option value="INCONCLUSIVA">Inconclusivas (status)</option><option value="SEM_CADASTRO">Sem cadastro (status)</option><option value="REVISOES">Todas com revisão / parciais</option><option value="ITENS_SEM_PEDIDO">Com itens sem pedido / cobertura</option><option value="ALTERNATIVA">Alternativa compatível estimada</option><option value="SEM_COMPRADOR">Sem comprador</option><option value="COMPATIVEL">Compatíveis nos critérios</option><option value="FORA">Fora do escopo</option></select><select id="buyer"><option value="">Todos os compradores</option></select><button id="exportHtml" type="button" class="primary" disabled>Exportar HTML</button></div><div class="filters"><button id="copyLaunchJson" type="button" class="primary" disabled>Copiar JSON p/ Robô (0)</button><button id="exportLaunchJson" type="button" disabled>Baixar JSON</button><span id="launchJsonInfo" class="muted"></span></div><p class="muted" id="visible"></p><div class="scroll"><table class="note-table"><thead><tr><th>NF / Loja</th><th>Fornecedor / Comprador</th><th>Motor</th><th>Situação</th><th>Pendências / itens</th></tr></thead><tbody id="rows"></tbody></table></div></section></main></body></html>`);doc.close();
        const $=id=>doc.getElementById(id),el=(tag,t,cls)=>{const n=doc.createElement(tag);if(t!=null)n.textContent=t;if(cls)n.className=cls;return n;};
        $('mode').value=initial.modo;for(const k of ['q','v','valorUnitario','dias','ttl'])$(k).value=initial[k];
        let selecaoCA=lerSelecaoCA(),baseC=mapear(document,true),baseF=mapear(),snapC=filtrarSnapshotCA(baseC,selecaoCA),snapF=filtrarSnapshotCA(baseF,selecaoCA), results=[],running=false,controller=null,stats={requisicoes:0,cache:0},finished=0,total=0,interrupted=false,runConfig=initial,cs=null;
        const labels={DIVERGENTE:'Divergente',INCONCLUSIVA:'Inconclusiva',SEM_CADASTRO:'Sem cadastro',SEM_PEDIDO:'Sem pedido localizado',COMPATIVEL:'Compatível nos critérios',FORA:'Fora do escopo'};
        const color=s=>s==='DIVERGENTE'||s==='SEM_PEDIDO'?'red':s==='COMPATIVEL'?'green':s==='FORA'?'muted':'amber';
        const selected=()=>({q:Number($('q').value),v:Number($('v').value),valorUnitario:Number($('valorUnitario').value),dias:Number($('dias').value),ttl:Number($('ttl').value),modo:$('mode').value});
        function options(){const c=selected();if(['q','v','valorUnitario','dias','ttl'].some(k=>!$(k).value||!$(k).checkValidity())||!Number.isInteger(c.dias)||!Number.isInteger(c.ttl))throw new Error('Confira os limites e a validade do cache.');return c;}
        const active=m=>$('mode').value==='ambos'||$('mode').value===m;
        function aplicarSelecaoCA(){snapC=filtrarSnapshotCA(baseC,selecaoCA);snapF=filtrarSnapshotCA(baseF,selecaoCA);}
        function remapearEscopoCA(){baseC=mapear(document,true);baseF=mapear();aplicarSelecaoCA();}
        function notasUnicasCA(c,f){return [...new Map([...(active('comercial')?c.notas:[]),...(active('fiscal')?f.notas:[])].map(n=>[n.nfKey,n])).values()];}
        function desenharSelecaoCA(){
            const candidatos=notasUnicasCA(baseC,baseF), nomes=new Map();
            for(const n of [...catalogoCompradoresCA(),...baseC.notas.flatMap(n=>arr(n.compradoresGradeElegiveis)),...baseF.notas.flatMap(n=>arr(n.compradoresGradeElegiveis))])if(norm(n))nomes.set(norm(n),n);
            for(const n of selecaoCA.nomes)if(!nomes.has(norm(n)))nomes.set(norm(n),n);
            const chaves=new Set(selecaoCA.nomes),todos=selecaoCA.modo==='todos';
            const lista=[...nomes].sort((a,b)=>a[1].localeCompare(b[1],'pt-BR'));
            $('scopeList').replaceChildren(...lista.map(([k,n])=>{
                const lab=el('label');lab.style.cssText='display:flex;align-items:center;gap:6px';const cb=el('input');cb.type='checkbox';cb.checked=todos||chaves.has(k);
                cb.onchange=()=>{const keys=new Set(todos?lista.map(x=>x[0]):selecaoCA.nomes);if(cb.checked)keys.add(k);else keys.delete(k);mudarSelecaoCA({modo:'selecionados',nomes:[...keys]});};
                const qtd=candidatos.filter(r=>arr(r.compradoresGradeElegiveis).some(x=>norm(x)===k)).length;lab.append(cb,el('span',n+' ('+qtd+')'));return lab;
            }));
            $('scopeTitle').textContent='Compradores para auditar — '+(todos?'Todos':lista.filter(([k])=>chaves.has(k)).length+' selecionado(s)');
            atualizarSelecaoCA();
        }
        function atualizarSelecaoCA(){
            const travado=running||results.length>0||finished>0;
            $('scopeAll').disabled=$('scopeNone').disabled=travado;for(const cb of $('scopeList').querySelectorAll('input'))cb.disabled=travado;
            $('scopeCount').textContent=notasUnicasCA(snapC,snapF).length+' NF(s) selecionada(s) de '+notasUnicasCA(baseC,baseF).length+' aptas';
            $('scopeHint').textContent=travado?'Remapeie as notas para mudar a seleção após a execução.':'Uma NF mista entra inteira se pelo menos um comprador elegível estiver selecionado. Contagens por comprador podem se sobrepor. Compradores pendentes: aguarde e remapeie.';
        }
        function mudarSelecaoCA(s){if(running||results.length||finished)return;selecaoCA=s;storageSet(CA_BUYERS,s);remapearEscopoCA();desenharSelecaoCA();update();render();}
        $('scopeAll').onclick=()=>mudarSelecaoCA({modo:'todos',nomes:[]});
        $('scopeNone').onclick=()=>mudarSelecaoCA({modo:'selecionados',nomes:[]});
        const gruposItem=i=>i.compradoresNotificados?.length?i.compradoresNotificados:[i.comprador||'Não identificado'];
        const buyers=r=>[...new Set(r.itens.flatMap(gruposItem))];
        const partial=r=>r.motivos?.length||r.itens.some(i=>i.inc?.length);
        function all(){return results;}
        function staticRows(){const out=[];for(const [engine,s] of [['comercial',snapC],['fiscal',snapF]])if(active(engine)){for(const n of s.invalid)out.push({...n,engine,status:'INCONCLUSIVA',itens:[],motivos:[n.motivo],totalItens:0});for(const n of s.skipped)out.push({...n,engine,status:'FORA',itens:[],motivos:[n.motivo],totalItens:0});}return out;}
        function update(){if(win.closed)return;const a=all(),c=a.filter(r=>r.engine==='comercial');
            const tiles=[['Notas na grade',snapC.total,''],['Aptas na fila comercial',snapC.notas.length,'green'],['Fora da seleção',snapC.excluidasComprador.filter(n=>n.estado==='FORA_SELECAO_COMPRADOR').length,''],['Excluídas: sem comprador',snapC.excluidasComprador.filter(n=>n.estado==='SEM_COMPRADOR_GRADE').length,''],['Excluídas: somente Reginaldo',snapC.excluidasComprador.filter(n=>n.estado==='SOMENTE_REGINALDO').length,''],['Comprador ainda não confirmado',snapC.excluidasComprador.filter(n=>n.estado==='PENDENTE_COMPRADOR').length,'amber'],['Notas verificadas (únicas)',new Set(a.map(r=>r.nfKey)).size,''],['Canceladas / denegadas / inutilizadas',snapC.skipped.filter(r=>/cancelado/i.test(r.motivo)).length,'']];
            const renderTiles=(id,ts)=>$(id).replaceChildren(...ts.map(([t,v,cor])=>{const n=el('div',null,'tile');n.append(el('small',t),el('strong',v,cor));return n;}));
            renderTiles('tiles',tiles);
            const categorias=[['DIVERGENTE','Divergentes','red'],['SEM_PEDIDO','Sem pedido','red'],['SEM_CADASTRO','Sem cadastro','red'],['INCONCLUSIVA','Inconclusivas','amber'],['FORA','Fora do escopo',''],['COMPATIVEL','Compatíveis','green']];
            for(const [engine,sufixo] of [['comercial','Comercial'],['fiscal','Fiscal']]){
                $('resumo'+sufixo).hidden=!active(engine);
                const {total:unicas,contagem}=resumoMotorCA(a,engine);
                renderTiles('tiles'+sufixo,categorias.map(([k,t,cor])=>[t,contagem[k],cor]));
                $('soma'+sufixo).textContent=categorias.map(([k])=>contagem[k]).join(' + ')+' = '+unicas+' NF(s) únicas verificadas neste motor. Cada NF entra em apenas um status.';
            }
            const contarNF=pred=>new Set(c.filter(pred).map(r=>String(r.nfKey))).size;
            renderTiles('tilesComplementares',[
                ['Itens comerciais',c.reduce((n,r)=>n+r.totalItens,0),''],['Itens comerciais divergentes',c.reduce((n,r)=>n+contarItens(r.itens).div,0),'red'],['NFs com itens divergentes / sem pedido / cadastro',contarNF(r=>r.itens.some(itemDivergente)),'red'],['NFs com item sem pedido',contarNF(r=>r.itens.some(i=>i.semPedido)),'red'],['NF integral sem pedido',contarNF(r=>r.totalItens>0&&r.itens.filter(i=>i.semPedido).length===r.totalItens),'red'],['Itens sem pedido',c.reduce((n,r)=>n+r.itens.filter(i=>i.semPedido).length,0),'red'],['NFs com produto sem cadastro',contarNF(r=>r.itens.some(i=>i.semCadastro)),'red'],['Itens sem cadastro',c.reduce((n,r)=>n+contarItens(r.itens).sc,0),'red'],['Itens sem cobertura (busca parcial)',c.reduce((n,r)=>n+r.itens.filter(i=>i.semCobertura&&!i.semPedido).length,0),'amber'],['NFs sem pedido sugerido',contarNF(r=>r.semSugestao),'amber'],['Divergentes também com revisão',contarNF(r=>r.status==='DIVERGENTE'&&partial(r)),'amber'],['NFs com revisão (inclui divergentes)',contarNF(r=>r.status!=='FORA'&&(r.status==='INCONCLUSIVA'||partial(r))),'amber'],['Compatíveis com melhor pedido diferente do anterior',contarNF(alternativaCompativelCA),'green'],['NFs sem comprador',contarNF(r=>r.status!=='FORA'&&(r.semComprador===true||(!r.comprador&&!r.itens.some(i=>i.comprador&&i.comprador!=='Não identificado')))),'amber']]);
            $('bar').style.width=(total?100*finished/total:0)+'%';$('progressText').textContent=(running?'Verificando':interrupted?'Interrompida':finished?'Finalizada':'Pronto para iniciar')+' · '+finished+'/'+total+' análises';$('message').textContent='Escopo da grade: '+snapC.notas.length+' aptas (comercial), '+snapC.excluidasComprador.length+' excluídas por comprador. '+stats.requisicoes+' requisições · '+stats.cache+' reutilizações de cache · resumos por motor; indicadores complementares não somáveis.';
            $('start').disabled=running||!(active('comercial')&&snapC.notas.length||active('fiscal')&&snapF.notas.length);$('stop').disabled=!running;$('refresh').disabled=running;$('clear').disabled=running;$('export').disabled=running||!(a.length||staticRows().length||snapC.excluidasComprador.length||snapF.excluidasComprador.length);$('report').disabled=running||!a.length;for(const k of ['mode','q','v','valorUnitario','dias','ttl'])$(k).disabled=running||a.length>0;
            atualizarSelecaoCA();
            const prev=$('buyer').value;const names=[...new Set(a.flatMap(buyers))].sort((a,b)=>a.localeCompare(b,'pt-BR'));$('buyer').replaceChildren(new win.Option('Todos os compradores',''),...names.map(n=>new win.Option(n,n)));$('buyer').value=names.includes(prev)?prev:'';
        }
        function visible(){const query=norm($('search').value),engine=$('engine').value,status=$('view').value,buyer=$('buyer').value;
            return [...all(),...staticRows()].filter(r=>(engine==='todos'||engine===r.engine)&&(!buyer||buyers(r).includes(buyer))&&(status==='TODAS'||(status==='PENDENCIAS'&&r.status!=='FORA'&&(r.status!=='COMPATIVEL'||r.itens.some(itemPendente)))||status===r.status||(status==='SEM_COMPRADOR'&&r.engine==='comercial'&&r.status!=='FORA'&&(r.semComprador===true||(!r.comprador&&!r.itens.some(i=>i.comprador&&i.comprador!=='Não identificado'))))||(status==='REVISOES'&&r.status!=='FORA'&&(r.status==='INCONCLUSIVA'||partial(r)))||(status==='ITENS_SEM_PEDIDO'&&r.itens.some(i=>i.semPedido||i.semCobertura))||(status==='ALTERNATIVA'&&alternativaCompativelCA(r)))&&(!query||norm([r.numero,r.nfKey,r.fornecedor,r.comprador,...r.itens.flatMap(i=>[i.produto,i.produtoKey,i.comprador,i.regra,i.pedidoXml,...arr(i.pedidos).map(p=>p.pedidoKey)])].join(' ')).includes(query)));}
        const moneyUnit=n=>Number(n).toLocaleString('pt-BR',{style:'currency',currency:'BRL',minimumFractionDigits:4,maximumFractionDigits:6});
        function diffText(d,engine){if(engine==='fiscal')return d.campo+': XML '+d.xml+' | Regra '+d.regra;return d.campo+': NF '+(['Valor bruto','Preço unitário','Custo líquido / un.'].includes(d.campo)?money(d.nf):d.nf)+' | Pedido '+(['Valor bruto','Preço unitário','Custo líquido / un.'].includes(d.campo)?money(d.pedido):d.pedido)+(d.percentual!=null?' · '+d.percentual.toLocaleString('pt-BR',{maximumFractionDigits:4})+'%':'')+(d.diferenca!=null?' · '+(d.baseDiferenca?'Impacto NF: '+money(d.diferenca):d.diferenca.toLocaleString('pt-BR')):'');}
        const opened=new Set(),showAll=new Set(),techOpened=new Set();
        const fmtNum=n=>n==null?'—':Number(n).toLocaleString('pt-BR',{maximumFractionDigits:6});
        const fmtPct=n=>n==null?'—':(n>0?'+':'')+Number(n).toLocaleString('pt-BR',{maximumFractionDigits:4})+'%';
        const fmtDiff=n=>n==null?'—':(n>0?'+':'')+money(n);
        function itemTable(r,items){
            const t=el('table',null,'item-table'),thead=el('thead'),h=el('tr');
            for(const title of ['Item','Produto','Comprador','Pendência / critério',r.engine==='fiscal'?'XML':'NF',r.engine==='fiscal'?'Regra':'Pedido','Diferença'])h.append(el('th',title));thead.append(h);t.append(thead);const body=el('tbody');
            const line=(td,text,cls)=>td.append(el('div',text,'line '+(cls||'')));
            for(const i of items){const tr=el('tr'),p=el('td'),buyer=el('td',i.comprador||'Não identificado'),reason=el('td'),nf=el('td'),ped=el('td'),diff=el('td');
                p.append(el('div',i.produtoERP||i.produto||'Produto não identificado','item-name'),el('div',(i.produtoKey||'Sem vínculo')+(i.tipo===2?' · Bonificação':''),'item-code'));
                const add=(why,n='—',o='—',delta='—',cls='red',extra='')=>{line(reason,why,cls);line(nf,n);line(ped,o);line(diff,delta,cls);if(extra){line(reason,' ', 'muted');line(nf,' ');line(ped,' ');line(diff,extra,cls);}};
                for(const d of i.dif||[]){if(r.engine==='fiscal')add(d.campo,String(d.xml??'—'),String(d.regra??'—'));else{if(d.campo==='Embalagem'){add('Embalagem',String(d.nf),String(d.pedido),'Revisar');if(!i.inc?.length&&!i.dif.some(x=>x.campo.startsWith('Quantidade')))add(i.entregaParcial?'Qtd. NF / confronto (KG)':'Qtd. equivalente (KG)',fmtNum(i.q),fmtNum(i.qPedido),i.entregaParcial?'Dentro da base':fmtPct(i.percentualQtd),'green');if(!i.inc?.length&&!i.dif.some(x=>['Valor bruto','Preço unitário','Custo líquido / un.'].includes(x.campo))){if(i.precoLiquido?.ok){if(i.precoLiquido.divisorNF===null)add('Igualdade comercial na embalagem',money(i.unitNF),money(i.unitPedido),'0%','green');else add('Custo líquido / un.',moneyUnit(i.precoLiquido.nf),moneyUnit(i.precoLiquido.pedido),moneyUnit(i.precoLiquido.delta),'green');}else if(!i.fontePedido)add('Valor bruto',money(i.bruto),money(i.brutoPedido),fmtPct(i.percentualValor),'green');}continue;}const monetary=['Valor bruto','Preço unitário','Custo líquido / un.'].includes(d.campo)||/Despesas|Frete/.test(d.campo);add(d.campo,d.campo==='Custo líquido / un.'?moneyUnit(d.nf):monetary?money(d.nf):fmtNum(d.nf),d.campo==='Custo líquido / un.'?moneyUnit(d.pedido):monetary?money(d.pedido):fmtNum(d.pedido),d.deltaUnitario!=null?moneyUnit(d.deltaUnitario)+' · '+fmtPct(d.percentual):fmtPct(d.percentual),'red',d.diferenca==null?'':monetary?(d.baseDiferenca?'Impacto NF: ':'')+fmtDiff(d.diferenca):fmtNum(d.diferenca));}}
                if(i.semPedido)add('Sem pedido');else if(i.semCobertura)add('Sem cobertura (parcial)','—','—','—','amber');
                if(i.semCadastro)add('Sem cadastro','—','—','—','amber');
                if(i.inc?.length){const box=el('details');box.append(el('summary','Revisão necessária'));for(const m of i.inc)box.append(el('p',m,'amber'));reason.append(box);}
                if(i.entradaNativaEstimada?.criteriosForaGradeEstimada?.length)add('Fora da grade nativa estimada (não confirmado)',moneyUnit(i.precoLiquido.nf),moneyUnit(i.precoLiquido.pedido),moneyUnit(i.precoLiquido.delta),'amber');
                if(!itemPendente(i)){if(i.analisePedidos)add(i.analisePedidos,'—','—','—','amber');else if(r.engine==='comercial'&&i.qPedido!=null){add(i.coberturaConfrontoSuficiente?'Cobertura no confronto':i.saldoSuficiente?'Saldo suficiente':i.entregaParcial?'Qtd. NF / confronto':'Quantidade',fmtNum(i.q),fmtNum(i.qPedido),i.coberturaConfrontoSuficiente?'Suficiente (saldo não confirmado)':i.saldoSuficiente?'Suficiente':i.entregaParcial?'Dentro da base':fmtPct(i.percentualQtd),'green');{if(i.precoLiquido?.ok){if(i.precoLiquido.divisorNF===null)add('Igualdade comercial na embalagem',money(i.unitNF),money(i.unitPedido),'0%','green');else add('Custo líquido / un.',moneyUnit(i.precoLiquido.nf),moneyUnit(i.precoLiquido.pedido),moneyUnit(i.precoLiquido.delta),'green');}else if(!i.fontePedido)add('Valor bruto',money(i.bruto),money(i.brutoPedido),fmtPct(i.percentualValor),'green');}}else add('Compatível','—','—','—','green');}
                tr.append(el('td',i.nItem||'—'),p,buyer,reason,nf,ped,diff);body.append(tr);
            }t.append(body);return t;
        }
        function technical(r,items,key){const ex=el('details',null,'technical');ex.open=techOpened.has(key);ex.addEventListener('toggle',()=>{if(ex.open)techOpened.add(key);else techOpened.delete(key);});ex.append(el('summary','Detalhes técnicos'+(r.pedidosDescartados?.length?' · '+r.pedidosDescartados.length+' pedidos vencidos descartados':'')));
            if(r.engine==='comercial'){ex.append(el('p','Fonte: '+(r.fonteBusca||'—')+' · Período da busca: '+(r.periodo?.join(' a ')||'—')+' · Estimativa de leitura: não valida a aptidão final do recebimento.','muted'));if(r.matrizConfirmada)ex.append(el('p','Matriz comercial confirmada: '+r.matrizConfirmada.fornecedorFiscalKey+' → '+r.matrizConfirmada.fornecedorComercialKey+' · CNPJ filial '+r.matrizConfirmada.cnpjFilial,'muted'));for(const d of r.divisoes||[])ex.append(el('p','Divisão '+d.descricao+' · '+d.fornecedorDivisaoKey,'muted'));for(const c of r.contratos||[]){ex.append(el('p','Contratos da divisão '+c.divisao.descricao+' — vínculo com pedido não confirmado'+(c.erro?' · '+c.erro:''),'muted'));for(const x of c.candidatos||[])ex.append(el('p','Contrato '+x.id+' · '+(x.campos['Status do contrato']||'—')+' · '+(x.campos['Data de vigência']||'—')+' · '+(x.campos['Prazo de pagamento']||'—'),'muted'));}for(const p of r.pedidosDescartados||[])ex.append(el('p','Pedido '+p.id+' · entrega final '+p.fim+' · referência '+p.fonte+' '+p.base+' · não conta como cobertura','muted'));}
            if(r.identidadeConfronto)ex.append(el('pre','Identidade do confronto: '+JSON.stringify(r.identidadeConfronto,null,2)));
            if(r.historicoVinculosCA)ex.append(el('pre','Histórico de vínculos (não utilizado como saldo ou preço): '+JSON.stringify(r.historicoVinculosCA,null,2)));
            for(const aviso of r.avisosTecnicosCA||[])ex.append(el('p',aviso,'amber'));
            for(const f of r.falhasCadastro||[])ex.append(el('p','Cadastro '+f.produtoKey+': '+f.erro,'amber'));
            for(const i of items){const lines=[i.nItem+' · '+(i.produtoKey||'sem vínculo')+' — '+(i.produtoERP||i.produto),`CFOP ${i.cfopXml||i.cfop||'—'}${i.cfopEntrada?' → '+i.cfopEntrada:''} · ${i.comprador||'Não identificado'} · ${i.metodoVinculo||i.metodo||'identidade não confirmada'}`];if(r.engine==='comercial'){if(i.tipo)lines.push(i.tipo===2?'Bonificação':'Compra');for(const a of arr(i.saldosCompartilhadosSugeridos))lines.push('Saldo compartilhado: '+a.motivo+(Number.isFinite(a.saldoConsultado)?' · saldo '+fmtNum(a.saldoConsultado)+' · demanda '+fmtNum(a.demandaLote):'')+' · não reservado');if(i.pedidoXml)lines.push('Referência informada no XML (não confirma pedido Bluesoft): '+i.pedidoXml);for(const p of i.pedidos||[])lines.push(`Pedido ${p.pedidoKey} · ${p.fonte==='CONFRONTO'?'vínculo nativo · saldo não consultado':(p.compradorPedido||'—')+' · saldo '+p.saldo} · unit. ${p.unit==null?'—':money(p.unit)}`);for(const p of i.pedidos||[])if(p.embalagemConversao){const b=p.embalagemConversao;lines.push(`Embalagem original: ${b.qOriginal} CX de ${b.fator} KG · unit. ${money(b.unitOriginal)} · comparação convertida em KG`);}if(i.qPedido!=null)lines.push(`Quantidade NF ${i.q} / ${i.fontePedido?'confronto':'pedido'} ${i.qPedido} · bruto NF ${money(i.bruto)} / ${i.fontePedido?'pedido na mesma qtd. NF':'pedido'} ${money(i.brutoPedido)}`);if(i.precoLiquido?.ok){const x=i.precoLiquido;if(x.avisoUnidadeTributavel)lines.push('Aviso técnico (unidade tributável): '+x.avisoUnidadeTributavel);lines.push(`Custo líquido/un.: NF ${moneyUnit(x.nf)} / pedido ${moneyUnit(x.pedido)} · diferença ${moneyUnit(x.delta)} · limite ${money(x.limite)} · divisores NF/pedido ${x.divisorNF}/${x.divisorPedido} · ${x.fonte}`);}if(i.entradaNativaEstimada?.criteriosForaGradeEstimada?.length){const x=i.entradaNativaEstimada;lines.push('HIPÓTESE DE ENTRADA NATIVA (não confirmação do ERP): '+moneyUnit(x.deltaUnidade)+' / limite '+money(x.limite));for(const d of x.criteriosForaGradeEstimada)lines.push('Diferença original preservada, fora da grade estimada: '+d.campo+' · '+fmtPct(d.percentual)+' · '+fmtDiff(d.diferenca));}if(i.saldoSuficiente)lines.push('Saldo suficiente no preview: '+i.saldo+' para '+i.q+' faturado(s). Excedente não é divergência.');if(i.entregaParcial)lines.push('Entrega parcial observada no pedido; quantidade do confronto não é saldo confirmado em tempo real.');}else{lines.push(`Figura ${i.figura??'—'} · Regra ${i.regra??'—'} · ${i.descricaoRegra||''}`);for(const x of arr(i.eansConfirmados))lines.push(formatarEanConfirmado(x));if(i.conferenciaIPI){const x=i.conferenciaIPI;lines.push(`IPI NCM ${x.ncm} variação ${x.ncmVariacaoKey}: XML ${percent(x.aliquotaXml)} / cadastro ${percent(x.aliquotaCadastro)} ${x.motivo||''}`);}}for(const a of i.avisos||[])lines.push('Aviso: '+a.campo+' · XML '+a.xml+' | Regra '+a.regra);if(i.ok?.length)lines.push('Compatíveis: '+i.ok.join(', '));ex.append(el('pre',lines.join('\n')));}
            return ex;
        }
        function render(){if(win.closed)return;const v=visible(),frag=doc.createDocumentFragment(),buyer=$('buyer').value;$('visible').textContent=v.length+' resultado(s) de motor nesta visão · divergentes = diferenças, sem pedido ou sem cadastro, sem duplicar itens; revisões isoladas são pendências.';
            for(const r of v){const key=r.engine+'|'+r.nfKey,tr=el('tr',null,'note-row'),td=el('td'),link=el('a',r.numero||r.nfKey,'note-number');link.href=location.origin+'/flex/comercial/recebimentoMercadorias/prosseguirComRecebimento.action?nfKey='+encodeURIComponent(r.nfKey);link.target='_blank';link.rel='noopener noreferrer';td.append(link,el('div','Loja '+r.lojaKey,'muted'));tr.append(td);const f=el('td',r.fornecedor);f.append(el('div',buyers(r).join(' / ')||'Não identificado','muted'));tr.append(f,el('td',r.engine==='fiscal'?'Fiscal':'Comercial','tag'));
                const semN=r.itens.filter(i=>i.semPedido).length,state=el('td',r.status==='SEM_PEDIDO'?(semN===r.totalItens?'NF sem pedido':'Itens sem pedido'):(labels[r.status]||r.status),color(r.status));if(alternativaCompativelCA(r))state.append(el('div','Melhor pedido difere do vínculo anterior — ERP não alterado','green'));if(r.semComprador)state.append(el('div','Sem comprador identificado','amber'));if(partial(r)&&['DIVERGENTE','SEM_PEDIDO'].includes(r.status))state.append(el('div','Análise parcial','amber'));tr.append(state);
                const items=r.itens.filter(i=>!buyer||gruposItem(i).includes(buyer)),c=contarItens(items),den=r.totalItens,meta=[];if(r.vinculoOperacionalCA?.estado==='NAO_CONFIRMADO')meta.push('⚠ Vínculo operacional não confirmado — revisar ERP');if(r.revisaoAlternativas)meta.push((alternativaCompativelCA(r)?'Alternativa compatível estimada: ':'Alternativas: ')+(r.revisaoAlternativas.pedidos.join(', ')||'nenhuma nos consultados')+' · '+r.revisaoAlternativas.suficiente+'/'+r.revisaoAlternativas.totalItens+' itens compatíveis · não reservado');if(r.conflitosVinculosNativos?.length){const vs=r.conflitosVinculosNativos,ok=vs.filter(v=>v.avaliacao?.estado==='COBERTURA_COMERCIAL_COERENTE').length;meta.push('Vínculo compartilhado com '+[...new Set(vs.flatMap(v=>v.outrasNFs.map(n=>n.numero)))].join(', ')+' · '+ok+'/'+vs.length+' com cobertura coerente (saldo livre não confirmado)');}if(r.totalItensNativos!=null&&r.totalItensNativos!==r.totalItens)meta.push(r.totalItensNativos+' linhas faturadas ERP / '+r.totalItens+' linhas analisadas');if(c.valor)meta.push(c.valor+(r.engine==='fiscal'?' com diferença fiscal':alternativaCompativelCA(r)?' com diferença na análise original':' com diferença'));if(c.sem)meta.push(c.sem+' sem pedido');if(c.parcial)meta.push(c.parcial+' sem cobertura parcial');if(c.sc)meta.push(c.sc+' produtos sem cadastro');if(r.analiseInterrompidaPorCadastro)meta.push('Pedidos não analisados');if(r.analiseInterrompidaPorVinculo)meta.push('Sem vínculo atual · outros pedidos e demais critérios não analisados');if(c.inc)meta.push(c.inc+' em revisão');const foraEst=items.filter(i=>i.entradaNativaEstimada?.criteriosForaGradeEstimada?.length).length;if(foraEst)meta.push(foraEst+' fora da grade nativa estimada');
                const detail=el('td'),toggle=el('button',null,'note-toggle'),arrow=el('span',opened.has(key)?'▾':'▸'),count=el('span',!r.itens.length&&r.status==='INCONCLUSIVA'?'Análise não concluída':c.div+'/'+(den||'—')+' divergentes',c.div?'red':c.pend||r.status==='INCONCLUSIVA'?'amber':'green');toggle.type='button';toggle.setAttribute('aria-expanded',String(opened.has(key)));toggle.append(arrow,count);detail.append(toggle);if(meta.length)detail.append(el('div',meta.join(' · '),'summary-meta'));if(c.pend>c.div)detail.append(el('div',c.pend+' itens com pendências no total','summary-meta'));tr.append(detail);frag.append(tr);
                const row=el('tr',null,'note-detail'),cell=el('td'),box=el('div',null,'detail-box');cell.colSpan=5;row.append(cell);cell.append(box);row.hidden=!opened.has(key);tr.classList.toggle('expanded',!row.hidden);
                const build=()=>{box.replaceChildren();const bar=el('div',null,'detail-toolbar'),hidden=items.length-c.pend;const desc=[r.engine==='comercial'?'Pedido(s): '+(r.pedidos?.join(', ')||'nenhum'):'Confronto fiscal',c.pend+'/'+(den||'—')+' com pendências'];if(hidden)desc.push(hidden+(r.analiseInterrompidaPorCadastro||r.analiseInterrompidaPorVinculo?' não analisados':' compatíveis')+(showAll.has(key)?' exibidos':' ocultos'));bar.append(el('span',desc.join(' · '),'muted'));if(hidden){const bt=el('button',showAll.has(key)?'Somente pendências':'Mostrar todos os itens');bt.type='button';bt.onclick=()=>{if(showAll.has(key))showAll.delete(key);else showAll.add(key);build();};bar.append(bt);}box.append(bar);const shown=showAll.has(key)?items:items.filter(itemPendente);if(shown.length)box.append(itemTable(r,shown));else box.append(el('p','Nenhum item com pendência nesta visão.','muted'));for(const m of r.motivos||[])box.append(el('p','Revisão geral: '+m,'review-list'));if(r.incertezasPreviewCA?.informativas?.length)box.append(el('p',r.incertezasPreviewCA.informativas.length+' referência(s)/linha(s) incerta(s) sem impacto na cobertura comprovada — detalhes técnicos no JSON.','muted'));box.append(technical(r,items,key));};
                toggle.onclick=()=>{const open=row.hidden;row.hidden=!open;tr.classList.toggle('expanded',open);toggle.setAttribute('aria-expanded',String(open));arrow.textContent=open?'▾':'▸';if(open){opened.add(key);build();}else opened.delete(key);};if(!row.hidden)build();frag.append(row);
            }if(!v.length){const tr=el('tr'),td=el('td','Nenhum resultado nesta visão.','muted');td.colSpan=5;tr.append(td);frag.append(tr);}$('rows').replaceChildren(frag);$('exportHtml').disabled=running||!v.length;updateLaunchJson();}
        // Export only full-invoice compatibility; the buyer filter never hides blockers.
        // The status/search/engine display filters do not restrict this dedicated queue.
        function launchJsonCandidates(){
            if(running||interrupted||!total||finished!==total||!['comercial','ambos'].includes(runConfig.modo))return [];
            const buyer=norm($('buyer').value), byNf=new Map(), keys=new Map();
            for(const r of all()){
                const id=String(r.nfKey||'');if(!byNf.has(id))byNf.set(id,[]);byNf.get(id).push(r);
                if(/^\d{44}$/.test(r.acesso||'')){if(!keys.has(r.acesso))keys.set(r.acesso,new Set());keys.get(r.acesso).add(id);}
            }
            const complete=r=>r&&r.status==='COMPATIVEL'&&Number.isInteger(r.totalItens)&&r.totalItens>0&&Array.isArray(r.itens)&&r.itens.length===r.totalItens&&!partial(r)&&!r.itens.some(itemPendente)&&!r.analiseInterrompidaPorCadastro&&!r.analiseInterrompidaPorVinculo;
            const out=[],seen=new Set();
            for(const n of snapC.notas){
                const rs=byNf.get(String(n.nfKey))||[], cr=rs.filter(r=>r.engine==='comercial'), fr=rs.filter(r=>r.engine==='fiscal');
                if(cr.length!==1||!complete(cr[0]))continue;
                const r=cr[0],key=r.acesso;
                if(!/^\d{44}$/.test(key||'')||key!==n.acesso||keys.get(key)?.size!==1||seen.has(key))continue;
                if(!r.identidadeConfronto?.ok||r.semComprador||r.semSugestao||!Array.isArray(r.pedidos)||!r.pedidos.length)continue;
                const aptos=arr(n.compradoresGradeElegiveis).map(norm).filter(x=>x&&x!=='REGINALDO'&&x!=='REGINALDO S MARTINS');
                if(!aptos.length||(buyer&&(!aptos.includes(buyer)||!buyers(r).map(norm).includes(buyer))))continue;
                if(runConfig.modo==='ambos'&&(fr.length!==1||!complete(fr[0])||fr[0].acesso!==key))continue;
                seen.add(key);out.push({chaveAcesso:key,numeroNf:key.slice(25,34).replace(/^0+(?=\d)/,''),fornecedor:String(r.fornecedor||'')});
            }
            return out;
        }
        function updateLaunchJson(){
            const n=launchJsonCandidates().length;
            $('copyLaunchJson').textContent='Copiar JSON p/ Robô ('+n+')';$('copyLaunchJson').disabled=$('exportLaunchJson').disabled=!n;
            $('launchJsonInfo').textContent=running?'Aguarde a varredura completa.':interrupted?'Varredura interrompida: fila JSON desabilitada.':runConfig.modo==='fiscal'?'Fila de lançamento exige auditoria comercial.':!total?'Conclua a varredura para gerar a fila.':n+' NF(s) compatível(is) '+(runConfig.modo==='ambos'?'nos dois motores':'no comercial')+' · filtro de comprador aplicado; busca e situação da grade não limitam esta fila. O Robô revalida antes de lançar.';
        }
        function launchJsonPayload(){const chaves=launchJsonCandidates();return chaves.length?{modo:'lancar',chaves}:null;}
        async function copyLaunchJson(){
            const payload=launchJsonPayload();if(!payload)return;
            const content=JSON.stringify(payload,null,2);
            try{await win.navigator.clipboard.writeText(content);win.alert(payload.chaves.length+' NF(s) copiadas. No Robô Lançador, use Colar JSON e carregar.');}
            catch{win.prompt('Copie o JSON abaixo (Ctrl+A, Ctrl+C) ou use Baixar JSON.',content);}
        }
        function exportLaunchJson(){
            const payload=launchJsonPayload();if(!payload)return;
            const u=win.URL.createObjectURL(new win.Blob([JSON.stringify(payload,null,2)],{type:'application/json;charset=utf-8'}));
            const a=el('a');a.href=u;a.download='Central_Auditoria_Compatíveis_'+Date.now()+'.json';doc.body.append(a);a.click();a.remove();setTimeout(()=>win.URL.revokeObjectURL(u),2000);
        }
        // Portable, read-only snapshot of the current Results by note view.
        function exportarResultadosHTML(){
            if(running)return;
            render();
            const rows=visible(),buyer=$('buyer').value;
            if(!rows.length)return;
            const summaries=Array.from($('rows').children).filter(tr=>tr.classList.contains('note-row'));
            if(summaries.length!==rows.length){win.alert('A visão mudou. Atualize os resultados antes de exportar.');return;}
            const out=doc.implementation.createHTMLDocument('Central de Auditoria — Resultados por nota');
            out.documentElement.lang='pt-BR';
            const put=(parent,tag,text,cls)=>{const n=out.createElement(tag);if(text!=null)n.textContent=text;if(cls)n.className=cls;parent.append(n);return n;};
            const charset=out.createElement('meta');charset.setAttribute('charset','utf-8');out.head.prepend(charset);
            const vp=put(out.head,'meta');vp.name='viewport';vp.content='width=device-width, initial-scale=1';
            const csp=put(out.head,'meta');csp.httpEquiv='Content-Security-Policy';csp.content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'";
            put(out.head,'style',`*{box-sizing:border-box}html{color-scheme:light}body{margin:0;background:#f3f5f8;color:#253449;font:14px system-ui,Segoe UI,Arial,sans-serif}main{max-width:1280px;margin:auto;padding:20px}header{background:#172e48;color:white;padding:20px 24px;border-radius:10px}header h1{font-size:21px;margin:0 0 4px}header p{margin:4px 0;line-height:1.5}header .sub{font-size:12px;color:#dce8f4}h2{font-size:17px;margin:22px 0 10px}.notice{color:#916111;background:#fffaf0;border:1px solid #e8d8b3;padding:10px 12px;border-radius:6px}.note{background:#fff;border:1px solid #dce3eb;border-radius:8px;margin:8px 0;overflow:hidden}.note>summary{cursor:pointer;list-style:none;padding:12px 14px}.note>summary::-webkit-details-marker{display:none}.overview{display:grid;grid-template-columns:minmax(110px,13fr) minmax(180px,27fr) minmax(74px,10fr) minmax(115px,18fr) minmax(160px,32fr);gap:12px;align-items:start}.overview>div{min-width:0;overflow-wrap:anywhere}.field-label{display:block;font-size:11px;font-weight:600;color:#617084;margin-bottom:4px}.note-number{font-weight:700}.summary-meta{font-size:12px;color:#617084;margin-top:3px}.tag{font-weight:600}.red{color:#ad302b}.green{color:#18734c}.amber,.review-list{color:#916111}.muted{color:#617084;font-size:12px}.note-toggle{font-weight:700}.expand-hint{font-size:12px;color:#185b89;margin-top:9px}.expand-hint:before{content:'▸ '}.note[open] .expand-hint:before{content:'▾ '}.note[open]>summary{background:#eaf2f9}.detail-box{padding:12px 14px;border-top:1px solid #dce3eb}.detail-box>p{margin:6px 0 10px}.scroll{overflow-x:auto;max-width:100%;-webkit-overflow-scrolling:touch}.item-table{width:100%;border-collapse:collapse;min-width:700px;font-size:12px}.item-table th,.item-table td{padding:8px;vertical-align:top;text-align:left;border-bottom:1px solid #e7ecf1}.item-table th{background:#edf2f7;white-space:nowrap}.item-table tr:nth-child(even){background:#f8fafc}.item-table td:nth-child(2){min-width:180px}.item-table td:nth-child(n+5){text-align:right;white-space:nowrap;font-variant-numeric:tabular-nums}.item-table .line{margin:0 0 3px;min-height:16px;line-height:1.3}.item-name{font-weight:600}.item-code{font-size:11px;color:#617084}a{color:#135a92;text-decoration:none}a:hover{text-decoration:underline}details details summary{cursor:pointer;color:#916111;font-weight:600}details details p{margin:5px 0}footer{margin:18px 0;font-size:12px;color:#617084}@media(max-width:850px){main{padding:12px}header{padding:16px}.overview{grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:12px}.overview>div:nth-child(2),.overview>div:nth-child(5){grid-column:1/-1}.overview>div:nth-child(2){grid-row:2}.note>summary,.detail-box{padding:12px}}@media print{body{background:white}main{padding:0}header{color:#253449;background:white;border-bottom:1px solid #dce3eb;border-radius:0}header .sub{color:#617084}.note>summary{break-inside:avoid}.scroll{overflow:visible}.item-table{min-width:0;font-size:10px}.expand-hint{display:none}}`);
            const main=put(out.body,'main'),header=put(main,'header');
            put(header,'h1','Central de Auditoria v'+VERSION);
            put(header,'p',buyer?'Comprador: '+buyer:'Todos os compradores');
            const filters=[$('engine').selectedOptions[0]?.textContent,$('view').selectedOptions[0]?.textContent];
            if($('search').value.trim())filters.push('Busca: '+$('search').value.trim());
            put(header,'p',filters.filter(Boolean).join(' · '),'sub');
            const stamp=new Date();
            put(header,'p',stamp.toLocaleString('pt-BR')+' · '+new Set(rows.map(r=>r.nfKey)).size+' NF(s) · '+rows.length+' resultado(s) de motor','sub');
            put(main,'h2','Resultados por nota');
            if(interrupted)put(main,'p','Varredura interrompida: exportação parcial ('+finished+'/'+total+' análises).','notice');
            if(buyer)put(main,'p','Itens do comprador selecionado; situação e total de itens referem-se à NF inteira. Produtos sem cadastro são comunicados aos compradores responsáveis pela nota.','muted');
            const titles=['NF / Loja','Fornecedor / Comprador','Motor','Situação da NF','Pendências / itens'];
            rows.forEach((r,j)=>{
                const key=r.engine+'|'+r.nfKey,items=r.itens.filter(i=>!buyer||gruposItem(i).includes(buyer)),c=contarItens(items),note=put(main,'details',null,'note');
                const summary=put(note,'summary'),overview=put(summary,'div',null,'overview');
                Array.from(summaries[j].cells).forEach((source,k)=>{
                    const field=put(overview,'div',null,source.className);put(field,'span',titles[k],'field-label');
                    const copy=source.cloneNode(true);
                    // Use the same counts, status and formatting as the panel, without its controls.
                    const toggle=copy.querySelector('.note-toggle');
                    if(toggle){const span=doc.createElement('span');span.className='note-toggle';const count=toggle.lastElementChild;if(count)span.append(count.cloneNode(true));toggle.replaceWith(span);}
                    if(k===1&&buyer){const who=copy.querySelector('.muted');if(who)who.textContent=buyer;}
                    for(const child of Array.from(copy.childNodes))field.append(out.importNode(child,true));
                });
                put(summary,'div','Detalhes dos itens','expand-hint');
                const box=put(note,'div',null,'detail-box');
                const shown=showAll.has(key)?items:items.filter(itemPendente);
                const omitted=items.length-shown.length;
                put(box,'p',(r.engine==='comercial'?'Pedido(s): '+(r.pedidos?.join(', ')||'nenhum'):'Confronto fiscal')+' · '+c.pend+'/'+(r.totalItens||'—')+' com pendências'+(omitted?' · '+omitted+' item(ns) sem pendência nesta visão não exibido(s)':''),'muted');
                if(shown.length){const wrap=put(box,'div',null,'scroll');wrap.append(out.importNode(itemTable(r,shown),true));}
                else put(box,'p','Nenhum item com pendência nesta visão.','muted');
                for(const m of r.motivos||[])put(box,'p','Revisão geral: '+m,'review-list');
                note.open=opened.has(key);
            });
            put(main,'footer','Pré-auditoria somente leitura. Resultados estimados; não equivalem à aprovação do ERP. Os links de NF exigem acesso autorizado ao Bluesoft.');
            const safe=(buyer||'Todos').normalize('NFD').replace(/[\u0300-\u036f]/g,'').replace(/[^a-zA-Z0-9]+/g,'_').replace(/^_+|_+$/g,'').slice(0,80)||'Comprador';
            const date=[stamp.getFullYear(),String(stamp.getMonth()+1).padStart(2,'0'),String(stamp.getDate()).padStart(2,'0')].join('-');
            const blob=new win.Blob(['<!doctype html>\n'+out.documentElement.outerHTML],{type:'text/html;charset=utf-8'});
            const u=win.URL.createObjectURL(blob),a=el('a');a.href=u;a.download='Central_Auditoria_'+safe+'_'+date+'.html';doc.body.append(a);a.click();a.remove();setTimeout(()=>win.URL.revokeObjectURL(u),2000);
        }
        function download(name,data){const u=win.URL.createObjectURL(new win.Blob([JSON.stringify(data,null,2)],{type:'text/plain;charset=utf-8'}));const a=el('a');a.href=u;a.download=name;doc.body.append(a);a.click();a.remove();setTimeout(()=>win.URL.revokeObjectURL(u),2000);}
        function conflitos(){
            const canceladas=canceladasCacheCA();
            for(const r of results)if(canceladas.has(r.nfKey)&&r.status!=='FORA'){
                r.status='FORA';r.motivos=['Status cancelado na grade/cache CRF durante a varredura'];r.itens=[];r.totalItens=0;r.pedidos=[];r.pedidosSugeridos=[];
            }
            marcarSaldosSugeridosCA(results.filter(r=>!canceladas.has(r.nfKey)));
        }
        function report(){const w=win.open('about:blank','_blank');if(!w){win.alert('Permita pop-ups para o relatório.');return;}const d=w.document;d.open();d.write('<!doctype html><html lang="pt-BR"><meta charset="utf-8"><title>Auditoria por comprador</title><style>body{font:12px Arial;margin:24px;color:#172e48}h1{font-size:21px}h2{font-size:16px;border-bottom:1px solid #aaa;padding-bottom:5px}table{width:100%;border-collapse:collapse;margin-bottom:20px}td,th{padding:7px;text-align:left;border-bottom:1px solid #ddd;vertical-align:top}th{background:#eee}tr{break-inside:avoid}@media print{button{display:none}}</style><body></body></html>');d.close();const make=(tag,t)=>{const x=d.createElement(tag);x.textContent=t;return x;};const b=make('button','Imprimir / salvar PDF');b.onclick=()=>w.print();d.body.append(b,make('h1','Central de Auditoria — Pendências por comprador'),make('p',new Date().toLocaleString('pt-BR')+' · Somente leitura · resultados preliminares; não equivalem à aprovação do ERP.'));
            const group=new Map();for(const r of visible().filter(r=>r.status!=='FORA')){const issues=r.itens.filter(itemPendente).filter(i=>!$('buyer').value||gruposItem(i).includes($('buyer').value));for(const i of issues)for(const n of gruposItem(i)){if($('buyer').value&&$('buyer').value!==n)continue;if(!group.has(n))group.set(n,[]);group.get(n).push({r,i});}if(r.motivos?.length&&!$('buyer').value){const n='Revisão geral (sem item atribuído)';if(!group.has(n))group.set(n,[]);group.get(n).push({r,i:null});}}
            for(const [n,rows] of [...group].sort((a,b)=>a[0].localeCompare(b[0],'pt-BR'))){d.body.append(make('h2',n+' · '+new Set(rows.map(x=>x.r.nfKey)).size+' NF(s) · '+rows.filter(x=>x.i).length+' ocorrência(s) de item/motor'));const t=make('table',''),head=make('tr','');for(const h of ['NF / Loja','Fornecedor','Motor','Item','Pendências'])head.append(make('th',h));t.append(head);for(const {r,i} of rows){const tr=make('tr','');const issues=i?[...arr(i.dif).map(x=>diffText(x,r.engine)),...arr(i.inc),...(i.semPedido?['Sem pedido localizado']:i.semCobertura?['Sem cobertura (busca parcial)']:[]),...(i.semCadastro?['Sem cadastro'+(i.compradoresNotificados?.length&&i.compradoresNotificados[0]!=='Não identificado'?' — comunicado aos compradores confirmados da NF; item sem atribuição individual':'')]:[])]:r.motivos;for(const s of [r.numero+' / '+r.lojaKey,r.fornecedor,r.engine,i?i.nItem+' · '+(i.produtoERP||i.produto):'Geral',arr(issues).join(' | ')])tr.append(make('td',s));t.append(tr);}d.body.append(t);}if(!group.size)d.body.append(make('p','Nenhuma pendência na visão atual.'));}
        for(const k of ['search','engine','view','buyer'])$(k).addEventListener(k==='search'?'input':'change',render);
        $('mode').addEventListener('change',()=>{try{storageSet(CA_PREF,options());}catch{}desenharSelecaoCA();update();render();});for(const k of ['q','v','valorUnitario','dias','ttl'])$(k).addEventListener('change',()=>{try{storageSet(CA_PREF,options());}catch{}});
        $('refresh').onclick=()=>{if(running)return;remapearEscopoCA();opened.clear();showAll.clear();techOpened.clear();results=[];finished=total=0;stats={requisicoes:0,cache:0};interrupted=false;desenharSelecaoCA();update();render();};$('clear').onclick=()=>{if(win.confirm('Limpar somente o cache de identidade da Central de Auditoria?')){try{localStorage.removeItem(CA_ID);}catch{}win.alert('Cache local da Central limpo.');}};
        $('stop').onclick=()=>controller?.abort();win.addEventListener('pagehide',()=>controller?.abort());$('report').onclick=report;$('exportHtml').onclick=exportarResultadosHTML;$('copyLaunchJson').onclick=copyLaunchJson;$('exportLaunchJson').onclick=exportLaunchJson;
        $('export').onclick=()=>download('Bluesoft_Central_Auditoria_'+Date.now()+'.txt',{versao:VERSION,fiscalVersao:'1.0.9',geradoEm:new Date().toISOString(),config:runConfig,configFiscal:CONFIG,stats,interrompida:interrupted,finished,total,notasCarregadas:snapC.total,escopoGrade:{politica:'Somente comprador identificado na grade; exclui NFs exclusivamente do Reginaldo; filtro pré-varredura; NFs mistas preservadas',selecao:selecaoCA,aptasComercial:snapC.notas.length,aptasFiscal:snapF.notas.length,excluidasComercial:snapC.excluidasComprador,excluidasFiscal:snapF.excluidasComprador},resumoStatus:{comercial:resumoMotorCA(all(),'comercial'),fiscal:resumoMotorCA(all(),'fiscal')},resultados:[...all(),...staticRows()],pendentes:{comercial:active('comercial')?snapC.notas.filter(n=>!results.some(r=>r.engine==='comercial'&&r.nfKey===n.nfKey)):[],fiscal:active('fiscal')?snapF.notas.filter(n=>!results.some(r=>r.engine==='fiscal'&&r.nfKey===n.nfKey)):[]}});
        $('start').onclick=async()=>{if(running)return;try{runConfig=options();}catch(e){win.alert(e.message);return;}if(results.length&&!win.confirm('Substituir a análise atual?'))return;remapearEscopoCA();desenharSelecaoCA();if(!(active('comercial')&&snapC.notas.length||active('fiscal')&&snapF.notas.length)){update();render();win.alert('Nenhuma NF apta na grade. Confira a identificação dos compradores e remapeie.');return;}storageSet(CA_PREF,runConfig);running=true;interrupted=false;finished=0;opened.clear();showAll.clear();techOpened.clear();results=[];stats={requisicoes:0,cache:0};controller=new AbortController();const api=service(controller.signal,stats);cs=commercialService(api,controller.signal,stats,runConfig);const jobs=new Map();for(const [engine,s] of [['fiscal',snapF],['comercial',snapC]])if(active(engine))for(const n of s.notas){if(!jobs.has(n.nfKey))jobs.set(n.nfKey,[]);jobs.get(n.nfKey).push({engine,n});}const tasks=[...jobs.values()];total=tasks.reduce((s,j)=>s+j.length,0);let next=0;update();render();
            async function worker(){while(!controller.signal.aborted&&!win.closed){const j=tasks[next++];if(!j)return;for(const {engine,n} of j){try{api.check();if(canceladasCacheCA().has(n.nfKey)){results.push({...n,engine,status:'FORA',itens:[],motivos:['Status cancelado na grade/cache CRF durante a varredura'],totalItens:0});finished++;update();render();continue;}const r=engine==='fiscal'?await verificar(n,api):await verificarComercial(n,api,cs,runConfig);results.push({...r,engine});}catch(e){if(controller.signal.aborted)return;results.push({...n,engine,status:'INCONCLUSIVA',itens:[],motivos:[e.message],totalItens:0});}finished++;update();render();}}}
            try{await Promise.all(Array.from({length:CONFIG.paralelas},worker));}finally{interrupted=controller.signal.aborted||finished<total;running=false;cs.persist();conflitos();update();render();}};
        desenharSelecaoCA();update();render();
    }
    function instalarLink(){if(document.getElementById('cln-ca-link')||!document.body)return;const link=document.createElement('button');link.id='cln-ca-link';link.type='button';link.textContent='Central de Auditoria';link.title='Auditoria comercial e fiscal independente';link.style.cssText='position:fixed;right:18px;bottom:0px;z-index:10020;background:#172e48;color:#fff;border:0;font:600 13px system-ui;padding:11px 16px;border-radius:7px;box-shadow:0 2px 10px #0003;cursor:pointer';link.onclick=abrir;document.body.append(link);}
    instalarLink();
})();
